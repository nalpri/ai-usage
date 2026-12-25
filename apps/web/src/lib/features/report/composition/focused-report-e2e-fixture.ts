import { calculateAnalytics } from '@ai-usage/report-core/analytics';
import type { FocusedReportSupport } from '@ai-usage/report-core/focused-report-query';
import { enrichSessionPresentationRow } from '@ai-usage/report-core/session-query';
import type { WebContractClient } from '@ai-usage/web-contract';
import { ORPCError } from '@orpc/client';
import { demoReportPayload } from '../../../foundation/report-data';
import type { SyntheticReportRuntime } from '../core/report-clients';
import { createInMemoryReportRpc, type InMemoryReportRpcOptions } from './in-memory-report-rpc';

export const FOCUSED_REPORT_E2E_FAILURE_KEY = '__aiUsageE2EFocusedReportFailure';

export const FOCUSED_REPORT_E2E_CONTROL_KEY = '__aiUsageE2EFocusedReportControl';
export const FOCUSED_REPORT_E2E_ENABLED_KEY = '__aiUsageE2EFocusedReportEnabled';
export const FOCUSED_REPORT_E2E_NINETY_DAY_COMPARISON_KEY = '__aiUsageE2ENinetyDayComparison';
export const FOCUSED_REPORT_E2E_NO_LOCAL_DATA_KEY = '__aiUsageE2ENoLocalData';
export const FOCUSED_REPORT_E2E_VISIBLE_TREND_KEY = '__aiUsageE2EFocusedReportVisibleTrend';
/**
 * Opt-in only. The shared rows yield at most a handful of categories in any
 * dimension, so no timeline ever aggregates a tail into `Other`. This flag
 * appends one row per distinct model, inside the default report period, and
 * touches nothing else: the shared rows and every default-view total stay
 * exactly as they were, and the settled visual snapshots capture the harness
 * dimension, which this never widens.
 */
export const FOCUSED_REPORT_E2E_MODEL_TAIL_KEY = '__aiUsageE2EModelTail';
/**
 * Opt-in only. Session shape needs three timed, fully priced items with distinct lineages; the
 * shared rows form one campaign plus one priced session, so the Advanced analysis row renders
 * Punchcard alone. This appends three roots inside the default period and touches nothing else.
 */
export const FOCUSED_REPORT_E2E_SESSION_SHAPE_KEY = '__aiUsageE2ESessionShape';
/**
 * Opt-in only. No shared row lacks token counters, so no Overview total names such sessions (ADR 0118). This
 * appends, inside the default report period and touching nothing else, one Claude session known only from
 * prompt history, and two Codex children of the shared campaign: one whose usage its measured root owns (not
 * counted) and one session-owned child without token usage (counted).
 */
export const FOCUSED_REPORT_E2E_MISSING_TOKEN_COUNTERS_KEY = '__aiUsageE2EMissingTokenCounters';

/** Revision of the isolated shell activity fixture. */
export const FOCUSED_REPORT_E2E_REVISION = 'focused-e2e-revision';

interface FocusedResponseGate {
  arm: () => void;
  release: () => void;
  waitUntilBlocked: () => Promise<void>;
}

interface ResolvablePromise {
  promise: Promise<void>;
  resolve: () => void;
}

interface PendingResponseGate {
  blocked: ResolvablePromise;
  released: ResolvablePromise;
  settled: boolean;
}

const createResolvablePromise = (): ResolvablePromise => {
  let resolvePromise: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
};

const reportSupport = (rows: typeof demoReportPayload.rows): FocusedReportSupport => {
  const { rows: initial, tableRows: _tableRows, ...support } = demoReportPayload;
  if (rows === initial) {
    return support;
  }
  return {
    ...support,
    analytics: calculateAnalytics(
      rows.map((row) => ({
        ...row,
        date: row.date ? new Date(row.date) : null,
        endDate: row.endDate ? new Date(row.endDate) : null,
      })),
      Date.parse(support.generatedAt),
    ),
  };
};

const createResponseGate = (): { control: FocusedResponseGate; waitForResponse: () => Promise<void> } => {
  let pending: PendingResponseGate | undefined;

  const arm = (): void => {
    if (pending && !pending.settled) {
      throw new Error('A focused E2E response gate is already armed');
    }
    pending = {
      blocked: createResolvablePromise(),
      released: createResolvablePromise(),
      settled: false,
    };
  };

  const release = (): void => {
    if (!pending) {
      throw new Error('No focused E2E response gate is armed');
    }
    pending.settled = true;
    pending.released.resolve();
  };

  const waitUntilBlocked = async (): Promise<void> => {
    if (!pending) {
      throw new Error('No focused E2E response gate is armed');
    }
    await pending.blocked.promise;
  };

  const waitForResponse = async (): Promise<void> => {
    const current = pending;
    if (!current || current.settled) {
      return;
    }
    current.blocked.resolve();
    await current.released.promise;
  };

  return {
    control: { arm, release, waitUntilBlocked },
    waitForResponse,
  };
};

/** Enough distinct models to cross MAX_TIMELINE_SERIES and leave a truncated tail. */
const MODEL_TAIL_ROW_COUNT = 20;
/**
 * One lineage for every appended row. Campaign identity is derived from the root
 * session ID, so distinct roots here would widen the campaign dimension too and
 * this addition would no longer be isolated to models.
 */
const MODEL_TAIL_ROOT_SESSION_ID = 'model-tail-root';

const withModelTail = (rows: typeof demoReportPayload.rows): typeof demoReportPayload.rows => {
  const template = rows[0];
  if (!template) {
    return rows;
  }
  const tail = Array.from({ length: MODEL_TAIL_ROW_COUNT }, (_, index) => {
    const ordinal = String(MODEL_TAIL_ROW_COUNT - index).padStart(2, '0');
    // Cheaper than every shared row, so the aggregated tail is exactly these models.
    const cost = (MODEL_TAIL_ROW_COUNT - index) / 100;
    const id = index === 0 ? MODEL_TAIL_ROOT_SESSION_ID : `model-tail-${ordinal}`;
    return {
      ...template,
      activeDate: '2026-06-05T09:00:00.000Z',
      costActual: cost,
      costApprox: cost,
      date: '2026-06-05T08:00:00.000Z',
      endDate: '2026-06-05T09:00:00.000Z',
      model: `tail-model-${ordinal}`,
      name: id,
      sessionLabel: id,
      source: {
        harnessKey: 'codex',
        machineId: 'fixture-machine',
        machineLabel: 'Fixture Machine',
        rootSourceSessionId: MODEL_TAIL_ROOT_SESSION_ID,
        sourceSessionId: id,
      },
    };
  });
  return [...rows, ...tail];
};

const SESSION_SHAPE_ROWS = [
  {
    cost: 0.45,
    durationMs: 900_000,
    harness: 'Codex',
    harnessKey: 'codex',
    id: 'shape-fixture-01',
    provider: 'Codex API',
  },
  {
    cost: 2.1,
    durationMs: 5_400_000,
    harness: 'Claude',
    harnessKey: 'claude',
    id: 'shape-fixture-02',
    provider: 'Claude sub',
  },
  {
    cost: 6.3,
    durationMs: 14_400_000,
    harness: 'Codex',
    harnessKey: 'codex',
    id: 'shape-fixture-03',
    provider: 'Codex API',
  },
] as const;

const withSessionShape = (rows: typeof demoReportPayload.rows): typeof demoReportPayload.rows => {
  const template = rows[0];
  if (!template) {
    return rows;
  }
  return [
    ...rows,
    ...SESSION_SHAPE_ROWS.map((entry, index) => ({
      ...template,
      activeDate: `2026-06-0${index + 2}T10:00:00.000Z`,
      costActual: entry.cost,
      costApprox: entry.cost,
      costKnown: true,
      date: `2026-06-0${index + 2}T08:00:00.000Z`,
      durationMs: entry.durationMs,
      endDate: `2026-06-0${index + 2}T10:00:00.000Z`,
      harness: entry.harness,
      name: entry.id,
      provider: entry.provider,
      sessionLabel: entry.id,
      source: {
        harnessKey: entry.harnessKey,
        machineId: 'fixture-machine',
        machineLabel: 'Fixture Machine',
        rootSourceSessionId: entry.id,
        sourceSessionId: entry.id,
      },
    })),
  ];
};

/** The shared campaign whose root is priced above zero and which Top sessions lists. */
const MISSING_COUNTERS_CAMPAIGN_ROOT = 'campaign-root';

const withMissingTokenCounters = (rows: typeof demoReportPayload.rows): typeof demoReportPayload.rows => {
  const template = rows[0];
  if (!template) {
    return rows;
  }
  const withoutUsage = {
    ...template,
    calls: 0,
    costActual: 0,
    costApprox: 0,
    freshTokens: 0,
    linesAdded: null,
    linesDeleted: null,
    lineDelta: null,
    tokCr: 0,
    tokCw: 0,
    tokenTotal: 0,
    tokIn: 0,
    tokOut: 0,
    tools: 0,
    turns: 0,
    usageUnavailable: true,
  };
  const codexChild = (id: string, day: string) => ({
    ...withoutUsage,
    activeDate: `2026-06-${day}T11:00:00.000Z`,
    costKnown: true,
    date: `2026-06-${day}T10:00:00.000Z`,
    endDate: `2026-06-${day}T11:00:00.000Z`,
    name: id,
    origin: 'subagent' as const,
    sessionLabel: id,
    source: {
      harnessKey: 'codex',
      machineId: 'fixture-machine',
      machineLabel: 'Fixture Machine',
      parentSourceSessionId: MISSING_COUNTERS_CAMPAIGN_ROOT,
      rootSourceSessionId: MISSING_COUNTERS_CAMPAIGN_ROOT,
      sourceSessionId: id,
    },
  });
  // As the collector writes it, this session records no origin.
  const { origin: _origin, ...withoutOrigin } = withoutUsage;
  return [
    ...rows,
    {
      ...withoutOrigin,
      activeDate: '2026-06-08T09:00:00.000Z',
      costActual: null,
      costKnown: false,
      date: '2026-06-08T09:00:00.000Z',
      endDate: '2026-06-08T09:00:00.000Z',
      harness: 'Claude',
      model: 'usage unavailable',
      name: 'Prompt history fixture',
      originProvenance: 'origin-degraded',
      provider: 'Claude sub',
      sessionLabel: 'Prompt history fixture',
      source: {
        harnessKey: 'claude',
        machineId: 'fixture-machine',
        machineLabel: 'Fixture Machine',
        rootSourceSessionId: 'prompt-history-fixture',
        sourceSessionId: 'prompt-history-fixture',
      },
    },
    // Its usage is in the root's counters: no model segments, a known zero cost (not counted).
    codexChild('root-owned-fork-fixture', '07'),
    // A session-owned child without token usage keeps its one zero-token model segment, as the collector writes
    // it (counted).
    {
      ...codexChild('session-owned-child-fixture', '06'),
      modelSegments: [
        { costApprox: 0, costKnown: true, model: template.model, tokCr: 0, tokCw: 0, tokIn: 0, tokOut: 0 },
      ],
    },
  ];
};

const focusedOverviewRows = (): typeof demoReportPayload.rows => {
  const rows =
    Reflect.get(globalThis, FOCUSED_REPORT_E2E_VISIBLE_TREND_KEY) === true
      ? demoReportPayload.rows.map((row) =>
          row.date === '2026-06-10T18:15:00.000Z'
            ? {
                ...row,
                costActual: 1.6,
                costApprox: 1.6,
                harness: 'Codex',
                model: 'gpt-5.3-codex',
                name: 'Build previous report UI',
                provider: 'Codex API',
                sessionLabel: 'Build previous report UI',
                source: { ...row.source, harnessKey: 'codex', sourceSessionId: 'trend-previous' },
              }
            : row,
        )
      : demoReportPayload.rows;
  const widened = Reflect.get(globalThis, FOCUSED_REPORT_E2E_MODEL_TAIL_KEY) === true ? withModelTail(rows) : rows;
  const withShape =
    Reflect.get(globalThis, FOCUSED_REPORT_E2E_SESSION_SHAPE_KEY) === true ? withSessionShape(widened) : widened;
  const shaped =
    Reflect.get(globalThis, FOCUSED_REPORT_E2E_MISSING_TOKEN_COUNTERS_KEY) === true
      ? withMissingTokenCounters(withShape)
      : withShape;
  if (Reflect.get(globalThis, FOCUSED_REPORT_E2E_NINETY_DAY_COMPARISON_KEY) !== true) {
    return shaped;
  }
  return shaped.map((row) => {
    if (row.date === '2026-05-25T13:05:00.000Z') {
      return {
        ...row,
        activeDate: '2026-02-12T14:18:00.000Z',
        date: '2026-02-12T13:05:00.000Z',
        endDate: '2026-02-12T14:18:00.000Z',
        name: 'Build previous 90-day report UI',
        sessionLabel: 'Build previous 90-day report UI',
      };
    }
    if (row.date === '2026-04-12T09:20:00.000Z') {
      return {
        ...row,
        activeDate: '2025-12-12T10:05:00.000Z',
        date: '2025-12-12T09:20:00.000Z',
        endDate: '2025-12-12T10:05:00.000Z',
      };
    }
    return row;
  });
};

const installResponseGate = () => {
  const gate = createResponseGate();
  Reflect.set(globalThis, FOCUSED_REPORT_E2E_CONTROL_KEY, gate.control);
  return async (): Promise<void> => {
    await gate.waitForResponse();
    if (Reflect.get(globalThis, FOCUSED_REPORT_E2E_FAILURE_KEY) === true) {
      Reflect.deleteProperty(globalThis, FOCUSED_REPORT_E2E_FAILURE_KEY);
      throw new ORPCError('Unavailable', { message: 'The report request is temporarily unavailable.' });
    }
  };
};

export const syntheticReportRpcOptions = (
  mode: 'demo' | 'e2e',
  publicationRevision: () => string | undefined,
): InMemoryReportRpcOptions => {
  const hooked = mode === 'e2e' && Reflect.get(globalThis, FOCUSED_REPORT_E2E_ENABLED_KEY) === true;
  const empty = hooked && Reflect.get(globalThis, FOCUSED_REPORT_E2E_NO_LOCAL_DATA_KEY) === true;
  let rows = demoReportPayload.rows;
  if (empty) {
    rows = [];
  } else if (hooked) {
    rows = focusedOverviewRows();
  }
  const support = reportSupport(rows);
  const providerRows = rows.map(enrichSessionPresentationRow);
  const machines = new Map<string, string>();
  for (const { source } of providerRows) {
    if (source?.machineId) {
      machines.set(source.machineId, source.machineLabel ?? source.machineId);
    }
  }
  const machine = Array.from(machines, ([value, label]) => ({ value, label }));
  const harness = [...new Set(providerRows.map((row) => row.harness))].sort();
  const options = { filterOptions: { harness, machine, truncated: false }, rows, support, providerRows };
  if (mode === 'demo') {
    return { ...options, revision: () => 'synthetic-demo' };
  }
  const revision = () => publicationRevision() ?? 'synthetic-e2e';
  if (hooked) {
    // Hooked scenarios exercise the absence of an observation. The default fixture
    // instead carries a dated observation so machine filters can present its age.
    return { ...options, revision, beforeAnswer: installResponseGate() };
  }
  return {
    ...options,
    machineFreshness: {
      kind: 'available',
      machines: [{ id: 'fixture-machine', label: 'Fixture Machine', lastSeenAt: '2026-05-11T12:00:00.000Z' }],
      observedAt: support.generatedAt,
      omittedMachines: 0,
      skippedRows: 0,
    },
    revision,
  };
};

// The shell's browser RPC and Query cache survive route changes together. Reuse the
// in-memory transport for the same lifetime so cached revisions and labels stay readable.
const transports = new WeakMap<WebContractClient, { mode: 'demo' | 'e2e'; client: WebContractClient }>();

// The server renders from hydration only. Install browser hooks when a client is actually requested.
export const createSyntheticReportRuntime: SyntheticReportRuntime = (mode, publicationRevision, rpc) => ({
  presentation:
    mode === 'demo'
      ? { isDemo: true, freshnessStatus: 'Synthetic data', providerStatus: false, quotaHistory: 'hidden' }
      : { isDemo: false, freshnessStatus: null, providerStatus: true, quotaHistory: 'offered' },
  client: () => {
    const cached = rpc && transports.get(rpc);
    if (cached?.mode === mode) {
      return cached.client;
    }
    const client = createInMemoryReportRpc({
      ...syntheticReportRpcOptions(mode, publicationRevision),
      ...(mode === 'e2e' && rpc ? { quotaHistory: rpc.quota.history } : {}),
    });
    if (rpc) {
      transports.set(rpc, { mode, client });
    }
    return client;
  },
});
