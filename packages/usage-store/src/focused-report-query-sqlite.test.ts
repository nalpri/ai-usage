import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { harnessProviderAnalyticsKey } from '@ai-usage/report-core/analytics';
import {
  type FocusedBreakdownResult,
  type FocusedOverviewRequest,
  type FocusedReportSupport,
  type FocusedTimelineDimension,
  focusedTimelineDimensions,
  parseFocusedReportQueryResult,
  projectFocusedBreakdown,
  projectFocusedOverview,
  projectFocusedSupport,
} from '@ai-usage/report-core/focused-report-query';
import type { ApiPriceMeasurement } from '@ai-usage/report-core/provenance';
import {
  MAX_BREAKDOWN_REFRESH_BYTES,
  MAX_OVERVIEW_REFRESH_BYTES,
  REPORT_AUDIT_FIXTURE_SEED,
} from '@ai-usage/report-core/report-budgets';
import { type SerializedRow, serializeUsageRow } from '@ai-usage/report-core/report-data';
import {
  enrichSessionPresentationRow,
  isOverviewPresentationRow,
  localTimeCellForTimestamp,
  OVERVIEW_FAST_PATH_KEYS,
  parseSessionPresentationRow,
  type SessionPresentationRow,
  type SessionQueryFilters,
  type SessionQueryRange,
  sessionCampaignIdentityForRow,
  sessionRowIdentity,
} from '@ai-usage/report-core/session-query';
import { localTimeRowFields } from '@ai-usage/report-core/test-fixtures/local-time-row';
import type { UsageModelSegment } from '@ai-usage/report-core/types';
import {
  actualCost,
  approximateApiCost,
  normalizeUsageRow,
  type TokenCounts,
  type UsageCostInput,
} from '@ai-usage/report-core/usage-row';
import { rootOwnedForkCandidateSql } from './counter-coverage-sql';
import { executeFocusedReportQuery } from './focused-report-query-sqlite';
import {
  openServedFixture,
  overviewRequest,
  publishFixture,
  row,
  supportFor,
  type TestQueryDatabase,
} from './focused-report-query-sqlite.test-fixture';
import { createServedRevisionQueryDatabase } from './served-revision';
import {
  parseServedOverviewPresentationRow,
  parseServedPresentationRow,
  resetSessionQueryTotalsCacheForTests,
  type SessionQuerySqliteDatabase,
} from './session-query-sqlite';

const UNBOUNDED_PRESENTATION_SCAN_PATTERN = /SELECT\s+row_json\s+FROM\s+session_rows\s+ORDER BY/u;
const temporaryDirectories = new Set<string>();

afterEach(async () => {
  await Promise.all([...temporaryDirectories].map((directory) => rm(directory, { force: true, recursive: true })));
  temporaryDirectories.clear();
});

interface CollectedRowInput {
  readonly cost: UsageCostInput;
  readonly costApprox?: number;
  readonly costKnown?: boolean;
  readonly day: number;
  readonly harness: 'Claude Code' | 'Codex' | 'Cursor';
  readonly harnessKey: 'claude' | 'codex' | 'cursor';
  readonly model: string;
  readonly modelSegments?: UsageModelSegment[];
  readonly name: string;
  /** A Codex classifier review joins its campaign through its root alone, without a parent. */
  readonly origin?: 'classifier';
  /** A Codex campaign member: its parent and root session ids. */
  readonly parentSourceSessionId?: string;
  readonly provider: string;
  /** The campaign root, when it is not the parent (a classifier review). */
  readonly rootSourceSessionId?: string;
  readonly tokens: TokenCounts;
  readonly usageUnavailable: boolean;
}

/** A row built as the collectors build theirs: `normalizeUsageRow`, then the report serializer. */
const collectedRow = (input: CollectedRowInput): SerializedRow =>
  serializeUsageRow({
    ...normalizeUsageRow({
      calls: 0,
      cost: input.cost,
      ...(input.costApprox === undefined ? {} : { costApprox: input.costApprox }),
      ...(input.costKnown === undefined ? {} : { costKnown: input.costKnown }),
      date: new Date(`2026-07-0${input.day}T09:00:00.000Z`),
      endDate: new Date(`2026-07-0${input.day}T10:00:00.000Z`),
      harness: input.harness,
      linesAdded: null,
      linesDeleted: null,
      model: input.model,
      ...(input.modelSegments === undefined ? {} : { modelSegments: input.modelSegments }),
      name: input.name,
      ...(input.origin === undefined ? {} : { origin: input.origin }),
      project: 'AI Usage — Machine A',
      provider: input.provider,
      tokens: input.tokens,
      tools: 0,
      turns: 2,
      ...(input.usageUnavailable ? { usageUnavailable: true } : {}),
    }),
    source: {
      harnessKey: input.harnessKey,
      machineId: 'machine-a',
      machineLabel: 'Machine A',
      ...(input.parentSourceSessionId === undefined ? {} : { parentSourceSessionId: input.parentSourceSessionId }),
      rootSourceSessionId: input.rootSourceSessionId ?? input.parentSourceSessionId ?? input.name,
      sourceSessionId: input.name,
    },
  });

const NO_TOKENS: TokenCounts = { cr: 0, cw: 0, in: 0, out: 0 };

/** A Claude session known only from prompt history, as the Claude collector's fallback writes it. */
const claudePromptHistoryRow = collectedRow({
  cost: actualCost(null),
  day: 2,
  harness: 'Claude Code',
  harnessKey: 'claude',
  model: 'usage unavailable',
  name: 'claude-history-session',
  provider: 'Anthropic',
  tokens: NO_TOKENS,
  usageUnavailable: true,
});

/** A Cursor composer whose usage is unavailable but which still names a model without a price. */
const cursorUsageUnavailableRow = collectedRow({
  cost: actualCost(null),
  day: 3,
  harness: 'Cursor',
  harnessKey: 'cursor',
  model: 'unpriced-cursor-model',
  name: 'cursor-composer-session',
  provider: 'Cursor sub',
  tokens: NO_TOKENS,
  usageUnavailable: true,
});

/** A session with tokens on a model without a price: the only kind that makes a total a lower bound. */
const tokenedUnpricedRow = collectedRow({
  cost: approximateApiCost,
  day: 4,
  harness: 'Codex',
  harnessKey: 'codex',
  model: 'unpriced-model',
  name: 'tokened-unpriced-session',
  provider: 'Codex API',
  tokens: { cr: 1, cw: 0, in: 3, out: 2 },
  usageUnavailable: false,
});

/** A priced Codex campaign root, as the Codex collector writes a session with token usage. */
const codexCampaignRoot = collectedRow({
  cost: approximateApiCost,
  day: 1,
  harness: 'Codex',
  harnessKey: 'codex',
  model: 'gpt-5.4',
  name: 'codex-campaign-root',
  provider: 'Codex API',
  tokens: { cr: 10, cw: 0, in: 30, out: 20 },
  usageUnavailable: false,
});

/** A Codex fork whose usage its root owns: no model segments, zero tokens and cost, `costKnown`, usage unavailable. */
const codexRootOwnedFork = collectedRow({
  cost: approximateApiCost,
  costApprox: 0,
  costKnown: true,
  day: 4,
  harness: 'Codex',
  harnessKey: 'codex',
  model: 'gpt-5.4',
  name: 'codex-root-owned-fork',
  parentSourceSessionId: 'codex-campaign-root',
  provider: 'Codex API',
  tokens: NO_TOKENS,
  usageUnavailable: true,
});

/** A session-owned Codex child without token usage: the collector keeps its one zero-token model segment. */
const codexChildWithoutUsage = collectedRow({
  cost: approximateApiCost,
  day: 4,
  harness: 'Codex',
  harnessKey: 'codex',
  model: 'gpt-5.4',
  modelSegments: [{ costApprox: 0, costKnown: true, model: 'gpt-5.4', tokCr: 0, tokCw: 0, tokIn: 0, tokOut: 0 }],
  name: 'codex-child-without-usage',
  parentSourceSessionId: 'codex-campaign-root',
  provider: 'Codex API',
  tokens: NO_TOKENS,
  usageUnavailable: true,
});

/**
 * A Codex classifier review of the campaign without token usage. A filter that hides it still rolls its value into
 * the campaign item, but it is outside the item's sessions, so it is outside their unmeasured count too.
 */
const codexClassifierWithoutUsage = collectedRow({
  cost: approximateApiCost,
  day: 4,
  harness: 'Codex',
  harnessKey: 'codex',
  model: 'gpt-5.4',
  modelSegments: [{ costApprox: 0, costKnown: true, model: 'gpt-5.4', tokCr: 0, tokCw: 0, tokIn: 0, tokOut: 0 }],
  name: 'codex-classifier-review',
  origin: 'classifier',
  provider: 'Codex API',
  rootSourceSessionId: 'codex-campaign-root',
  tokens: NO_TOKENS,
  usageUnavailable: true,
});

const collectPriceMeasurements = (value: unknown, found: { state: string }[] = []): { state: string }[] => {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectPriceMeasurements(item, found);
    }
    return found;
  }
  if (value === null || typeof value !== 'object') {
    return found;
  }
  for (const [key, child] of Object.entries(value)) {
    if (key === 'priceMeasurement' && child !== null && typeof child === 'object' && 'state' in child) {
      found.push({ state: String(child.state) });
    } else {
      collectPriceMeasurements(child, found);
    }
  }
  return found;
};

const breakdownOf = (result: ReturnType<typeof executeFocusedReportQuery>): FocusedBreakdownResult => {
  if (!('groups' in result)) {
    throw new Error('The focused Breakdown query must return a Breakdown result');
  }
  return result;
};

const BREAKDOWN_LISTS = ['harnesses', 'harnessProviders', 'models', 'projects', 'providers'] as const;

/** Each Breakdown list's groups by key: the state of the group's price measurement. */
const breakdownStates = (breakdown: FocusedBreakdownResult) =>
  Object.fromEntries(
    BREAKDOWN_LISTS.map((list) => [
      list,
      Object.fromEntries(breakdown.groups[list].map((group) => [group.key, group.priceMeasurement.state] as const)),
    ]),
  );

/** Each Breakdown list's groups by key: the group's sessions without token counters (ADR 0118). */
const breakdownUnmeasured = (breakdown: FocusedBreakdownResult) =>
  Object.fromEntries(
    BREAKDOWN_LISTS.map((list) => [
      list,
      Object.fromEntries(breakdown.groups[list].map((group) => [group.key, group.unmeasuredSessions] as const)),
    ]),
  );

/** The counts and figures of each Breakdown group: they count a session by its own model's price. */
const breakdownFigures = (breakdown: FocusedBreakdownResult) => ({
  ...Object.fromEntries(
    (['harnesses', 'harnessProviders', 'models', 'providers'] as const).map((list) => [
      list,
      Object.fromEntries(
        breakdown.groups[list].map(
          ({ costPerSession, costSum, key, medianCost, priced, unpriced }) =>
            [key, { costPerSession, costSum, medianCost, priced, unpriced }] as const,
        ),
      ),
    ]),
  ),
  projects: Object.fromEntries(
    breakdown.groups.projects.map(({ cost, key, priced, sessions }) => [key, { cost, priced, sessions }] as const),
  ),
});

// The Breakdown's counts and figures for the zero-token and the full dataset of the parity test below, equal to
// those the engines gave before a Breakdown group carried its price measurement.
const BREAKDOWN_FIGURES = {
  'zero-token': {
    harnesses: {
      Codex: { costPerSession: 0.250_094_375, costSum: 1.000_377_5, medianCost: 0.000_188_75, priced: 4, unpriced: 0 },
      'Claude Code': { costPerSession: null, costSum: 0, medianCost: null, priced: 0, unpriced: 1 },
      Cursor: { costPerSession: null, costSum: 0, medianCost: null, priced: 0, unpriced: 1 },
    },
    harnessProviders: {
      '["Codex","Codex API"]': {
        costPerSession: 0.250_094_375,
        costSum: 1.000_377_5,
        medianCost: 0.000_188_75,
        priced: 4,
        unpriced: 0,
      },
      '["Claude Code","Anthropic"]': { costPerSession: null, costSum: 0, medianCost: null, priced: 0, unpriced: 1 },
      '["Cursor","Cursor sub"]': { costPerSession: null, costSum: 0, medianCost: null, priced: 0, unpriced: 1 },
    },
    models: {
      'gpt-5.4': {
        costPerSession: 0.250_094_375,
        costSum: 1.000_377_5,
        medianCost: 0.000_188_75,
        priced: 4,
        unpriced: 0,
      },
      'unpriced-cursor-model': { costPerSession: 0, costSum: 0, medianCost: 0, priced: 1, unpriced: 0 },
      'usage unavailable': { costPerSession: 0, costSum: 0, medianCost: 0, priced: 1, unpriced: 0 },
    },
    providers: {
      'Codex API': {
        costPerSession: 0.250_094_375,
        costSum: 1.000_377_5,
        medianCost: 0.000_188_75,
        priced: 4,
        unpriced: 0,
      },
      Anthropic: { costPerSession: null, costSum: 0, medianCost: null, priced: 0, unpriced: 1 },
      'Cursor sub': { costPerSession: null, costSum: 0, medianCost: null, priced: 0, unpriced: 1 },
    },
    projects: {
      'group:ai-usage': { cost: 1, priced: 1, sessions: 1 },
      'ai usage machine a': { cost: 0.000_377_5, priced: 3, sessions: 5 },
    },
  },
  all: {
    harnesses: {
      Codex: { costPerSession: 0.200_075_5, costSum: 1.000_377_5, medianCost: 0, priced: 5, unpriced: 1 },
      'Claude Code': { costPerSession: null, costSum: 0, medianCost: null, priced: 0, unpriced: 1 },
      Cursor: { costPerSession: null, costSum: 0, medianCost: null, priced: 0, unpriced: 1 },
    },
    harnessProviders: {
      '["Codex","Codex API"]': {
        costPerSession: 0.200_075_5,
        costSum: 1.000_377_5,
        medianCost: 0,
        priced: 5,
        unpriced: 1,
      },
      '["Claude Code","Anthropic"]': { costPerSession: null, costSum: 0, medianCost: null, priced: 0, unpriced: 1 },
      '["Cursor","Cursor sub"]': { costPerSession: null, costSum: 0, medianCost: null, priced: 0, unpriced: 1 },
    },
    models: {
      'gpt-5.4': { costPerSession: 0.200_075_5, costSum: 1.000_377_5, medianCost: 0, priced: 5, unpriced: 0 },
      'unpriced-cursor-model': { costPerSession: 0, costSum: 0, medianCost: 0, priced: 1, unpriced: 0 },
      'unpriced-model': { costPerSession: null, costSum: 0, medianCost: null, priced: 0, unpriced: 1 },
      'usage unavailable': { costPerSession: 0, costSum: 0, medianCost: 0, priced: 1, unpriced: 0 },
    },
    providers: {
      'Codex API': { costPerSession: 0.200_075_5, costSum: 1.000_377_5, medianCost: 0, priced: 5, unpriced: 1 },
      Anthropic: { costPerSession: null, costSum: 0, medianCost: null, priced: 0, unpriced: 1 },
      'Cursor sub': { costPerSession: null, costSum: 0, medianCost: null, priced: 0, unpriced: 1 },
    },
    projects: {
      'group:ai-usage': { cost: 1, priced: 1, sessions: 1 },
      'ai usage machine a': { cost: 0.000_377_5, priced: 4, sessions: 7 },
    },
  },
} as const;
const SUMMARY_FIGURES = {
  'zero-token': { meanCost: 0.250_094_375, pricedSessions: 4, totalCost: 1.000_377_5 },
  all: { meanCost: 0.200_075_5, pricedSessions: 5, totalCost: 1.000_377_5 },
} as const;

const rows = [
  row('one', 1, 1),
  {
    ...row('two', 2, 2),
    costKnown: false,
    modelSegments: [
      {
        costApprox: 2,
        costKnown: true,
        model: 'claude-opus-4-6',
        tokCr: 1,
        tokCw: 1,
        tokIn: 1,
        tokOut: 0,
      },
      {
        costApprox: 0,
        costKnown: false,
        model: 'unpriced-model',
        tokCr: 1,
        tokCw: 1,
        tokIn: 1,
        tokOut: 2,
      },
    ],
  },
  row('three', 3, 3),
  row('four', 4, 4),
];
const support = supportFor(rows.length, 'UTC');

const fixture = async (): Promise<{ database: TestQueryDatabase; revisionDirectory: string }> => {
  const revisionDirectory = await mkdtemp(path.join(tmpdir(), 'ai-usage-focused-query-'));
  temporaryDirectories.add(revisionDirectory);
  const dbPath = await publishFixture(revisionDirectory, rows, support);
  const database = openServedFixture(dbPath, 'revision-a');
  return { database, revisionDirectory };
};

// The reader's fixed prefix, then the row parser's refusal reason: which check or field, never the value.
const invalidPresentationRow = (reason: string): string =>
  `Report revision contains an invalid session presentation row: ${reason}`;

const withoutModelLabel = <T extends { readonly modelLabel: unknown }>(presentationRow: T): Omit<T, 'modelLabel'> => {
  const { modelLabel: _modelLabel, ...rest } = presentationRow;
  return rest;
};

const INVALID_SUPPORT_MESSAGE = 'Report revision session query database contains invalid support context';

/**
 * A published fixture revision with one stored value replaced by a direct write (`null` keeps the stored
 * row). `detachFromCampaign` also clears the row's `campaign_key`, which the writer always sets, so the
 * Overview selects it as a plain session through its own root read rather than through a campaign page.
 */
const fixtureWithStoredValue = async (
  replace:
    | { readonly column: 'row_json'; readonly detachFromCampaign?: boolean; readonly name: string }
    | { readonly column: 'support_json' },
  serialized: string | null,
): Promise<TestQueryDatabase> => {
  const revisionDirectory = await mkdtemp(path.join(tmpdir(), 'ai-usage-focused-malformed-'));
  temporaryDirectories.add(revisionDirectory);
  const dbPath = await publishFixture(revisionDirectory, rows, support);
  const writerDatabase = new Database(dbPath);
  try {
    let changed: { readonly changes: number };
    if (replace.column === 'row_json') {
      const target = rows.find(({ name }) => name === replace.name);
      if (!target) {
        throw new Error(`Missing fixture row ${replace.name}`);
      }
      changed = writerDatabase
        .query(
          'UPDATE served_report_rows SET row_json = COALESCE(?, row_json), campaign_key = CASE WHEN ? THEN NULL ELSE campaign_key END WHERE revision = ? AND row_id = ?',
        )
        .run(serialized, replace.detachFromCampaign === true ? 1 : 0, 'revision-a', sessionRowIdentity(target));
    } else {
      changed = writerDatabase
        .query('UPDATE served_report_support SET support_json = ? WHERE revision = ?')
        .run(serialized, 'revision-a');
    }
    if (changed.changes !== 1) {
      throw new Error('Expected exactly one stored value to replace');
    }
  } finally {
    writerDatabase.close();
  }
  return openServedFixture(dbPath, 'revision-a');
};

/**
 * What a read threw: `<class name>: <message>` when the message is pinned (a decoded refusal is the
 * reader's plain `Error`), `an Error` when only the failure is pinned.
 */
const readFailure = (read: () => unknown, pinnedMessage: string | null): string => {
  try {
    read();
  } catch (error) {
    if (!(error instanceof Error)) {
      return 'not an Error';
    }
    return pinnedMessage === null ? 'an Error' : `${error.constructor.name}: ${error.message}`;
  }
  return 'no failure';
};

const expectedFailure = (pinnedMessage: string | null): string =>
  pinnedMessage === null ? 'an Error' : `Error: ${pinnedMessage}`;

describe('malformed stored values of a served revision', () => {
  // `three` is inside the Overview range and is a top session; `one` is a provider row of the support.
  const rowReads = [
    {
      kind: 'advanced Overview',
      fastPath: true,
      read: (database: TestQueryDatabase) => executeFocusedReportQuery(database, 'overview', overviewRequest),
      target: 'three',
    },
    {
      kind: 'Overview',
      fastPath: false,
      read: (database: TestQueryDatabase) =>
        executeFocusedReportQuery(database, 'overview', { ...overviewRequest, includeAdvanced: false }),
      target: 'three',
    },
    {
      kind: 'support',
      fastPath: false,
      read: (database: TestQueryDatabase) => executeFocusedReportQuery(database, 'support', { revision: 'revision-a' }),
      target: 'one',
    },
  ] as const;
  const malformedRows = [
    {
      kind: 'an object of the wrong shape',
      message: invalidPresentationRow('row_json contains an invalid serialized usage row'),
      serialized: '{"unexpected":true}',
    },
    { kind: 'an array', message: invalidPresentationRow('row_json must be an object'), serialized: '[]' },
    {
      kind: 'a row with a wrongly typed total',
      message: invalidPresentationRow('row_json contains an invalid serialized usage row'),
      serialized: JSON.stringify({ ...enrichSessionPresentationRow(rows[0]!), tokenTotal: 'many' }),
    },
    {
      kind: 'a row missing a presentation field',
      uncheckedByFastPath: true,
      message: invalidPresentationRow('row_json.modelLabel must be a string'),
      serialized: JSON.stringify(withoutModelLabel(enrichSessionPresentationRow(rows[0]!))),
    },
    // Text that is not JSON already failed (SQLite's "malformed JSON" or the runtime's JSON syntax error).
    { kind: 'text that is not JSON', message: null, serialized: '{invalid' },
  ] as const;

  for (const { kind: readKind, fastPath, read, target } of rowReads) {
    const refusedRows = malformedRows.filter((malformed) => !(fastPath && 'uncheckedByFastPath' in malformed));
    test.each(refusedRows)(`fails the ${readKind} read on $kind in a stored presentation row`, async (malformed) => {
      const { database: sound } = await fixture();
      try {
        expect(() => read(sound)).not.toThrow();
      } finally {
        sound.close();
        resetSessionQueryTotalsCacheForTests();
      }
      const database = await fixtureWithStoredValue({ column: 'row_json', name: target }, malformed.serialized);
      try {
        expect(readFailure(() => read(database), malformed.message)).toBe(expectedFailure(malformed.message));
      } finally {
        database.close();
        resetSessionQueryTotalsCacheForTests();
      }
    });
  }

  // The advanced Overview reads every row through its fast path, which leaves `modelLabel` unchecked (no Overview
  // number reads it): the read answers. When the row is shown (`three` as itself is a top session), the answer
  // parser refuses the answer (its JSON-value check meets the row first).
  test('leaves a presentation field the fast path does not check to the answer parser of the advanced Overview', async () => {
    const malformed = malformedRows.find((candidate) => 'uncheckedByFastPath' in candidate);
    if (!malformed) {
      throw new Error('Missing the malformed row the fast path does not check');
    }
    const three = rows.find(({ name }) => name === 'three')!;
    const shown = JSON.stringify(withoutModelLabel(enrichSessionPresentationRow(three)));
    for (const serialized of [malformed.serialized, shown]) {
      const database = await fixtureWithStoredValue({ column: 'row_json', name: 'three' }, serialized);
      try {
        const answer = executeFocusedReportQuery(database, 'overview', overviewRequest);
        const parse = () => parseFocusedReportQueryResult('overview', answer, overviewRequest);
        if (serialized === shown) {
          expect(parse).toThrow('Focused report result has an invalid revision, fingerprint, or JSON value');
        } else {
          expect(parse).not.toThrow();
        }
      } finally {
        database.close();
        resetSessionQueryTotalsCacheForTests();
      }
    }
  });

  // The Overview reads a plain session's root itself; every writer-produced row is in a campaign, whose page
  // read would refuse the row first, so the target (`four`, the most expensive top session) is detached.
  test.each(malformedRows)(
    'fails the Overview session-selection read on $kind in a stored row outside any campaign',
    async (malformed) => {
      const read = (queried: TestQueryDatabase) =>
        executeFocusedReportQuery(queried, 'overview', { ...overviewRequest, includeAdvanced: false });
      const sound = await fixtureWithStoredValue({ column: 'row_json', detachFromCampaign: true, name: 'four' }, null);
      try {
        expect(() => read(sound)).not.toThrow();
      } finally {
        sound.close();
        resetSessionQueryTotalsCacheForTests();
      }
      const database = await fixtureWithStoredValue(
        { column: 'row_json', detachFromCampaign: true, name: 'four' },
        malformed.serialized,
      );
      try {
        expect(readFailure(() => read(database), malformed.message)).toBe(expectedFailure(malformed.message));
      } finally {
        database.close();
        resetSessionQueryTotalsCacheForTests();
      }
    },
  );

  const { generatedAt: _generatedAt, ...supportWithoutGeneratedAt } = support;
  const malformedSupport = [
    { kind: 'an array', message: INVALID_SUPPORT_MESSAGE, serialized: '[]' },
    {
      kind: 'an object with rows',
      message: INVALID_SUPPORT_MESSAGE,
      serialized: JSON.stringify({ ...support, rows: [] }),
    },
    {
      kind: 'an object missing a required field',
      message: INVALID_SUPPORT_MESSAGE,
      serialized: JSON.stringify(supportWithoutGeneratedAt),
    },
    {
      kind: 'an object with an unknown field',
      message: INVALID_SUPPORT_MESSAGE,
      serialized: JSON.stringify({ ...support, unexpected: true }),
    },
    // Text that is not JSON already failed with the runtime's JSON syntax error; it still does.
    { kind: 'text that is not JSON', message: null, serialized: '{invalid' },
  ] as const;
  const supportReads = [
    ...rowReads,
    {
      kind: 'Breakdown',
      read: (database: TestQueryDatabase) =>
        executeFocusedReportQuery(database, 'breakdown', { query: overviewRequest.query }),
    },
  ] as const;

  for (const { kind: readKind, read } of supportReads) {
    test.each(malformedSupport)(`fails the ${readKind} read on $kind as stored support`, async (malformed) => {
      const database = await fixtureWithStoredValue({ column: 'support_json' }, malformed.serialized);
      try {
        expect(readFailure(() => read(database), malformed.message)).toBe(expectedFailure(malformed.message));
      } finally {
        database.close();
        resetSessionQueryTotalsCacheForTests();
      }
    });
  }
});

/** One way to corrupt one stored value: named, and applied to a copy of the stored row. */
interface StoredRowCorruption {
  readonly apply: (stored: Record<string, unknown>) => void;
  /** The corrupted path (`source.machineId`, `modelSegments.0.tokIn`), then the corruption. */
  readonly case: string;
  readonly path: string;
  /** The read must refuse the row with the full reader's failure (no answer, no other failure). */
  readonly refused?: true;
}

type StoredContainer = Record<string, unknown> | unknown[];

const isStoredContainer = (value: unknown): value is StoredContainer => typeof value === 'object' && value !== null;

/** The container that holds the last key of `keys`, inside a copy of the stored row. */
const parentAt = (stored: Record<string, unknown>, keys: readonly (string | number)[]): StoredContainer => {
  let current: unknown = stored;
  for (const key of keys.slice(0, -1)) {
    current = (current as Record<string | number, unknown>)[key];
  }
  if (!isStoredContainer(current)) {
    throw new Error(`No container at ${keys.join('.')}`);
  }
  return current;
};

/**
 * Key deleted (an array element removed), null, wrong type, and for a number negative and ×10 (+1, so a zero
 * changes too), at one path of the stored row.
 */
const corruptionsAt = (keys: readonly (string | number)[], value: unknown): readonly StoredRowCorruption[] => {
  const last = keys.at(-1)!;
  const name = keys.join('.');
  const replace = (corruption: string, next: unknown): StoredRowCorruption => ({
    apply: (stored) => {
      (parentAt(stored, keys) as Record<string | number, unknown>)[last] = next;
    },
    case: `${name}: ${corruption}`,
    path: name,
  });
  const corruptions: StoredRowCorruption[] = [
    {
      apply: (stored) => {
        const parent = parentAt(stored, keys);
        if (Array.isArray(parent)) {
          parent.splice(Number(last), 1);
        } else {
          Reflect.deleteProperty(parent, last);
        }
      },
      case: `${name}: deleted`,
      path: name,
    },
    replace('null', null),
    replace('wrong type', typeof value === 'string' ? 7 : String(value)),
  ];
  if (typeof value === 'number') {
    corruptions.push(replace('negative', -Math.abs(value) - 1), replace('×10', value * 10 + 1));
  }
  return corruptions;
};

/** Every top-level key of a stored row, every key of an object inside it, and every element of a list inside it. */
const corruptionsOfStoredRow = (stored: Record<string, unknown>): readonly StoredRowCorruption[] =>
  Object.entries(stored).flatMap(([key, value]) => [
    ...corruptionsAt([key], value),
    ...(Array.isArray(value)
      ? value.flatMap((element, index) =>
          isStoredContainer(element) && !Array.isArray(element)
            ? Object.entries(element).flatMap(([inner, innerValue]) => corruptionsAt([key, index, inner], innerValue))
            : corruptionsAt([key, index], element),
        )
      : []),
    ...(isStoredContainer(value) && !Array.isArray(value)
      ? Object.entries(value).flatMap(([inner, innerValue]) => corruptionsAt([key, inner], innerValue))
      : []),
  ]);

const setAt =
  (keys: readonly (string | number)[], value: unknown) =>
  (stored: Record<string, unknown>): void => {
    (parentAt(stored, keys) as Record<string | number, unknown>)[keys.at(-1)!] = value;
  };

const storedCase = (
  keys: readonly (string | number)[],
  label: string,
  apply: (stored: Record<string, unknown>) => void,
  refused?: true,
): StoredRowCorruption => ({
  apply,
  case: `${keys.join('.')}: ${label}`,
  path: keys.join('.'),
  ...(refused ? { refused } : {}),
});

/** A valid value of each key the fast path leaves unchecked, added to a stored row that lacks the key. */
const UNCHECKED_SAMPLES: Readonly<Record<string, unknown>> = {
  activeDate: '2026-06-04T10:00:00.000Z',
  date: '2026-06-04T09:00:00.000Z',
  endDate: '2026-06-04T10:00:00.000Z',
  lineDelta: 1,
  modelLabel: 'gpt-5.4',
  originProvenance: 'origin-absent',
  project: 'AI Usage — Machine A',
  projectGroupId: 'group:ai-usage',
  projectSourceId: 'source:guard',
  provider: 'Codex API',
  rawProject: 'ai-usage',
  sessionLabel: 'guard',
  sortHarness: 'codex',
  sortMachine: 'machine a',
  sortModel: 'gpt-5.4',
  sortProject: 'ai usage — machine a',
  sortProvider: 'codex api',
  sortSession: 'guard',
  subagent: true,
  titleSource: 'ai',
};

const UNCHECKED_SOURCE_SAMPLES: Readonly<Record<string, unknown>> = {
  artifactPath: '/synthetic/artifact.jsonl',
  delegatedSessions: [{ harness: 'codex', sourceSessionId: 'delegated-guard' }],
  launchMode: 'exec',
  sourcePath: '/synthetic/source',
  vcs: {
    branches: [
      {
        firstObservedAt: '2026-06-04T09:00:00.000Z',
        lastObservedAt: '2026-06-04T10:00:00.000Z',
        name: 'feature/guard',
        provenance: 'harness-recorded',
        webUrl: 'https://github.com/example/guard/tree/feature/guard',
      },
    ],
    headCommit: {
      hash: '0123456789abcdef0123456789abcdef01234567',
      observedAt: '2026-06-04T10:00:00.000Z',
      provenance: 'local-derived',
      webUrl: 'https://github.com/example/guard/commit/0123456789abcdef0123456789abcdef01234567',
    },
    partial: false,
    pullRequests: [],
    repository: {
      host: 'github.com',
      ownerPath: 'example/guard',
      provenance: 'harness-recorded',
      webUrl: 'https://github.com/example/guard',
    },
  },
};

/** Each unchecked key the stored row lacks, added with its valid sample, then with null and with a wrong kind. */
const additionsOfUncheckedKeys = (stored: Record<string, unknown>): readonly StoredRowCorruption[] => {
  const source = stored.source as Record<string, unknown>;
  const added = (keys: readonly (string | number)[], sample: unknown): readonly StoredRowCorruption[] =>
    [
      ['added', sample],
      ['added as null', null],
      ['added as a wrong kind', typeof sample === 'string' ? 7 : 'text'],
    ].map(([label, value]) => storedCase(keys, String(label), setAt(keys, value)));
  return [
    ...OVERVIEW_FAST_PATH_KEYS.uncheckedRow
      .filter((key) => !Object.hasOwn(stored, key))
      .flatMap((key) => added([key], UNCHECKED_SAMPLES[key])),
    ...OVERVIEW_FAST_PATH_KEYS.uncheckedSource
      .filter((key) => !Object.hasOwn(source, key))
      .flatMap((key) => added(['source', key], UNCHECKED_SOURCE_SAMPLES[key])),
  ];
};

const CAMPAIGN_KEYS_NEVER_STORED: readonly unknown[] = [null, 7, '', ' padded '];

/**
 * Keys the publisher never writes on a stored row (a price measurement, a campaign key, alone and beside a changed
 * total or label), an unknown key, wrong kinds of `usageUnavailable`, a declared parent of a wrong kind added to a
 * source without one (any parent makes a Codex session without token counters a fork its root owns, ADR 0118), and
 * objects where the row holds a string or a number. A row with an object or such a parent is refused with the full
 * reader's failure.
 */
const additionsOfForeignValues = (stored: Record<string, unknown>): readonly StoredRowCorruption[] => {
  const shifted = (value: unknown): unknown =>
    typeof value === 'number' ? value * 10 + 1 : new Date(Date.parse(String(value)) + 3_600_000).toISOString();
  const paired: readonly [string, unknown][] = [
    ['tokenTotal', shifted(stored.tokenTotal)],
    ['freshTokens', 999],
    ['lineDelta', shifted(stored.lineDelta)],
    ['sessionLabel', 'INJECTED'],
    ['activeDate', shifted(stored.activeDate)],
    ['costApprox', shifted(stored.costApprox)],
    ['tokIn', shifted(stored.tokIn)],
  ];
  const hostile = { toString: 1 };
  const hostilePaths: readonly (readonly (string | number)[])[] = [
    ['name'],
    ['tokIn'],
    ['linesAdded'],
    ...(Array.isArray(stored.modelSegments)
      ? [
          ['modelSegments', 0, 'tokOut'],
          ['modelSegments', 0, 'costApprox'],
        ]
      : []),
  ];
  return [
    ...[
      { unpricedFreshTokens: 999 },
      { unpricedFreshTokens: 0 },
      { knownCost: 2, state: 'partially measured', unpricedFreshTokens: 999_999 },
    ].map((value) =>
      storedCase(['priceMeasurement'], `added ${JSON.stringify(value)}`, setAt(['priceMeasurement'], value)),
    ),
    ...CAMPAIGN_KEYS_NEVER_STORED.flatMap((campaignKey) => [
      storedCase(['campaignKey'], `added ${JSON.stringify(campaignKey)}`, setAt(['campaignKey'], campaignKey)),
      ...paired.map(([key, value]) =>
        storedCase(
          ['campaignKey'],
          `added ${JSON.stringify(campaignKey)} with ${key} ${String(value)}`,
          (corrupted) => {
            corrupted.campaignKey = campaignKey;
            corrupted[key] = value;
          },
        ),
      ),
    ]),
    storedCase(['unexpected'], 'added', setAt(['unexpected'], true)),
    ...[1, 0, 'true', 'false', null, {}, []].map((value) =>
      storedCase(['usageUnavailable'], `set to ${JSON.stringify(value)}`, setAt(['usageUnavailable'], value)),
    ),
    ...(Object.hasOwn(stored.source as Record<string, unknown>, 'parentSourceSessionId')
      ? []
      : [7, true].map((value) =>
          storedCase(
            ['source', 'parentSourceSessionId'],
            `added as ${JSON.stringify(value)}`,
            setAt(['source', 'parentSourceSessionId'], value),
            true,
          ),
        )),
    ...hostilePaths.map((keys) => storedCase(keys, 'an object with a toString key', setAt(keys, hostile), true)),
  ];
};

const GUARD_FIRST_DAY = Date.parse('2026-06-04T00:00:00.000Z');
const GUARD_ROOT = 'guard-01';

/**
 * Forty sessions: a main group (Codex) and every fourth row in another (Claude Code), all on Thursdays at 10:00
 * or 11:00 UTC. The trait rows (`index % 5 === 2` in the main group) are children of the `guard-01` campaign,
 * carry two model segments, an origin, a subscription value, RTK counts and the optional flags, so every filter of the Overview can hold one of them with other rows.
 */
const guardRow = (index: number): SerializedRow => {
  const name = `guard-${String(index).padStart(2, '0')}`;
  const tokens = 1 + (index % 4);
  const cost = 1 + (index % 10) / 10;
  const other = index % 4 === 0;
  const trait = !other && index % 5 === 2;
  const start = GUARD_FIRST_DAY + 7 * (index % 5) * 86_400_000 + (index % 3 === 0 ? 11 : 10) * 3_600_000;
  const durationMs = (5 + (index % 10)) * 60_000;
  const end = new Date(start + durationMs).toISOString();
  const base = row(name, tokens, cost);
  const model = other ? 'claude-opus-4-6' : 'gpt-5.4';
  return {
    ...base,
    activeDate: end,
    date: new Date(start).toISOString(),
    durationMs,
    endDate: end,
    harness: other ? 'Claude Code' : 'Codex',
    model,
    project: other ? 'Other — Machine A' : 'AI Usage — Machine A',
    projectGroupId: other ? 'group:other' : 'group:ai-usage',
    provider: other ? 'Anthropic' : 'Codex API',
    rawProject: other ? 'other' : 'ai-usage',
    source: {
      harnessKey: 'codex',
      machineId: 'machine-a',
      machineLabel: 'Machine A',
      ...(trait ? { parentSourceSessionId: GUARD_ROOT } : {}),
      rootSourceSessionId: trait ? GUARD_ROOT : name,
      sourceSessionId: name,
    },
    ...(index % 3 === 1 ? { origin: 'subagent' as const } : {}),
    ...(trait
      ? {
          ambiguous: false,
          costKnown: false,
          costQuota: cost / 4,
          // The row's own model is the second segment, so a session's model series is chosen by its `modelKey`.
          modelSegments: [
            { costApprox: 0, costKnown: false, model: 'unpriced-model', tokCr: 0, tokCw: 0, tokIn: 0, tokOut: 1 },
            {
              costApprox: cost,
              costKnown: true,
              model,
              tokCr: tokens,
              tokCw: tokens,
              tokIn: tokens,
              tokOut: tokens - 1,
            },
          ],
          models: ['unpriced-model', model],
          origin: 'human' as const,
          partial: false,
          rtkCommandCount: 2,
          rtkInputTokens: 10,
          rtkOutputTokens: 4,
          rtkSavedTokens: 6,
          subagent: false,
          usageUnavailable: false,
        }
      : {}),
  };
};

/**
 * A Codex session of the `guard-01` campaign without token counters (ADR 0118), joined through its root alone (no
 * declared parent), with zero tokens, no model segments and a known zero cost: the unmeasured count names it, and a
 * declared parent would make it a fork whose usage its measured root owns (`codexForkUsageOwnedByRoot`).
 */
const guardUnmeasuredRow = (): SerializedRow => {
  const base = guardRow(43);
  return {
    ...base,
    costActual: null,
    costApprox: 0,
    costKnown: true,
    freshTokens: 0,
    source: { ...base.source!, rootSourceSessionId: GUARD_ROOT },
    tokCr: 0,
    tokCw: 0,
    tokIn: 0,
    tokOut: 0,
    tokenTotal: 0,
    usageUnavailable: true,
  };
};

describe('the advanced Overview read of every row of a served revision', () => {
  // The campaign root `guard-01` is stored after its children, so its campaign finds it by its source session id,
  // not as the campaign's first row.
  const guardRows: SerializedRow[] = [
    ...Array.from({ length: 40 }, (_, index) => guardRow(index)).filter(({ name }) => name !== GUARD_ROOT),
    guardUnmeasuredRow(),
    guardRow(1),
  ];
  const guardSupport: FocusedReportSupport = {
    ...support,
    analytics: { ...support.analytics, sessionCount: guardRows.length },
  };
  const guardRevision = 'revision-guard';

  /** The Overview requests of the table, each named by its filter and its timeline dimension. */
  const guardRequests = (
    target: SessionPresentationRow,
  ): readonly { name: string; request: FocusedOverviewRequest }[] => {
    const activeTime = target.activeTime ?? 0;
    const filters: readonly [string, Partial<SessionQueryFilters>][] = [
      ['text query', { query: 'guard' }],
      ['harness', { harness: [target.harness] }],
      ['machine', { machine: [target.source?.machineId ?? ''] }],
      ['local time cell', { localTimeCell: localTimeCellForTimestamp(activeTime, 'UTC') }],
      ['origin', { origin: target.origin === undefined ? [] : [target.origin] }],
      ['campaign', { fields: { campaign: sessionCampaignIdentityForRow(target).campaignKey } }],
      ['provider', { fields: { provider: target.providerDisplay } }],
      ['model', { fields: { model: target.modelKey } }],
      ['project', { fields: { project: target.projectKey } }],
    ];
    const request = (
      filter: Partial<SessionQueryFilters>,
      dimension: FocusedTimelineDimension,
      range: SessionQueryRange = { from: null, to: null },
    ): FocusedOverviewRequest => ({
      includeAdvanced: true,
      query: {
        filters: { fields: {}, harness: [], machine: [], query: '', ...filter },
        range,
        revision: guardRevision,
      },
      timeline: { dimension, granularity: 'day' },
    });
    return [
      ...focusedTimelineDimensions.map((dimension) => ({
        name: `no filter, ${dimension}`,
        request: request({}, dimension),
      })),
      ...filters.map(([name, filter], index) => {
        const dimension = focusedTimelineDimensions[index % focusedTimelineDimensions.length]!;
        return { name: `${name}, ${dimension}`, request: request(filter, dimension) };
      }),
      {
        name: 'range, campaign',
        request: request({}, 'campaign', {
          from: new Date(activeTime - 86_400_000).toISOString(),
          to: new Date(activeTime + 86_400_000).toISOString(),
        }),
      },
    ];
  };

  const requestNames = guardRequests(enrichSessionPresentationRow(guardRow(0))).map(({ name }) => name);
  const targetKinds = [
    'a plain session',
    'a campaign child',
    'a campaign root',
    'a campaign member without token counters',
  ] as const;
  type TargetKind = (typeof targetKinds)[number];
  // A plain session is its own one-row campaign, which the answer shows, so it is read without the campaign filter
  // (the campaign child and the campaign member without token counters cover that filter). The campaign root, shown in every answer, decides which row its campaign
  // shows; the unfiltered requests read it.
  const requestApplies = (kind: TargetKind, name: string): boolean => {
    if (kind === 'a campaign root') {
      return name.startsWith('no filter,');
    }
    return !(kind === 'a plain session' && name.startsWith('campaign,'));
  };

  interface GuardTarget {
    readonly requests: ReadonlyMap<string, { readonly request: FocusedOverviewRequest; readonly sound: string }>;
    readonly rowId: string;
    readonly rowJson: string;
  }

  interface GuardState {
    readonly directory: string;
    readonly read: (request: FocusedOverviewRequest) => string;
    readonly reader: Database;
    readonly targets: Readonly<Record<TargetKind, GuardTarget>>;
    readonly write: (rowJson: string, rowId: string) => void;
    readonly writer: Database;
  }

  let state: GuardState | undefined;

  const guardState = (): GuardState => {
    if (!state) {
      throw new Error('The guard revision was not published');
    }
    return state;
  };

  // One revision, published once for the table; each case rewrites one stored row and puts it back.
  beforeAll(async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'ai-usage-focused-guard-'));
    const dbPath = await publishFixture(directory, guardRows, guardSupport, guardRevision);
    const writer = new Database(dbPath);
    // A disposable file: the table rewrites one row thousands of times, so it does not wait for the disk.
    writer.run('PRAGMA synchronous = OFF');
    const reader = new Database(dbPath, { readonly: true });
    // A served query database counts its statements, so each read gets its own, as each request does.
    const read = (request: FocusedOverviewRequest): string => {
      resetSessionQueryTotalsCacheForTests();
      const database = createServedRevisionQueryDatabase(reader, guardRevision) as SessionQuerySqliteDatabase;
      return JSON.stringify(executeFocusedReportQuery(database, 'overview', request));
    };
    const update = writer.query<never, [string, string, string]>(
      'UPDATE served_report_rows SET row_json = ? WHERE revision = ? AND row_id = ?',
    );
    const storedRows = writer
      .query<{ row_id: string; row_json: string }, [string]>(
        'SELECT row_id, row_json FROM served_report_rows WHERE revision = ? ORDER BY ordinal',
      )
      .all(guardRevision);
    const isKind = (kind: TargetKind, presentation: SessionPresentationRow): boolean => {
      if (kind === 'a campaign root') {
        return presentation.name === GUARD_ROOT;
      }
      if (kind === 'a campaign child') {
        return presentation.source?.parentSourceSessionId !== undefined && presentation.modelSegments !== undefined;
      }
      if (kind === 'a campaign member without token counters') {
        return presentation.usageUnavailable === true;
      }
      return presentation.modelSegments === undefined && presentation.source?.rootSourceSessionId === presentation.name;
    };
    // A plain session, a campaign child or a campaign member without token counters is shown in no answer, and every filtered set holds it and at least one
    // other row.
    const targetOf = (kind: TargetKind): GuardTarget => {
      for (const stored of storedRows) {
        // Read as the served query reads a stored row: decided by the presentation row's parser.
        const presentation = parseSessionPresentationRow(JSON.parse(stored.row_json), 'row_json');
        if (!isKind(kind, presentation)) {
          continue;
        }
        const requests = guardRequests(presentation)
          .filter(({ name }) => requestApplies(kind, name))
          .map((entry) => ({ ...entry, sound: read(entry.request) }));
        const shown = requests.some(({ sound }) => sound.includes(stored.row_id));
        const crowded = requests.every(
          ({ sound }) => (JSON.parse(sound) as { summary: { sessionCount: number } }).summary.sessionCount >= 2,
        );
        if (kind === 'a campaign root' || (!shown && crowded)) {
          return {
            requests: new Map(requests.map(({ name, request, sound }) => [name, { request, sound }])),
            rowId: stored.row_id,
            rowJson: stored.row_json,
          };
        }
      }
      throw new Error(`No fixture row is ${kind} absent from every Overview answer`);
    };
    state = {
      directory,
      read,
      reader,
      targets: {
        'a campaign child': targetOf('a campaign child'),
        'a campaign member without token counters': targetOf('a campaign member without token counters'),
        'a campaign root': targetOf('a campaign root'),
        'a plain session': targetOf('a plain session'),
      },
      write: (rowJson, rowId) => {
        if (update.run(rowJson, guardRevision, rowId).changes !== 1) {
          throw new Error(`Expected to rewrite exactly the stored row ${rowId}`);
        }
      },
      writer,
    };
  });

  afterAll(async () => {
    state?.reader.close();
    state?.writer.close();
    resetSessionQueryTotalsCacheForTests();
    if (state) {
      await rm(state.directory, { force: true, recursive: true });
    }
  });

  /** The full reader's failure on a row, or null when it accepts the row. */
  const fullReaderFailure = (stored: Record<string, unknown>): string | null => {
    try {
      parseServedPresentationRow(JSON.stringify(stored));
      return null;
    } catch (error) {
      if (!(error instanceof Error)) {
        throw error;
      }
      return error.message;
    }
  };

  const targetRow = (kind: TargetKind): Record<string, unknown> =>
    JSON.parse(guardState().targets[kind].rowJson) as Record<string, unknown>;

  /** Every case of the table on a target row: its stored values corrupted, then keys and values added. */
  const casesOf = (storedRow: Record<string, unknown>): readonly StoredRowCorruption[] => [
    ...corruptionsOfStoredRow(storedRow),
    ...additionsOfUncheckedKeys(storedRow),
    ...additionsOfForeignValues(storedRow),
  ];

  test.each(targetKinds)('reaches every unchecked key of %s, stored or added with a valid value', (kind) => {
    const storedRow = targetRow(kind);
    const source = storedRow.source as Record<string, unknown>;
    const invalidSamples = [
      ...OVERVIEW_FAST_PATH_KEYS.uncheckedRow
        .filter((key) => !Object.hasOwn(storedRow, key))
        .filter((key) => {
          // An origin provenance stands only beside an absent origin.
          const { origin: _origin, ...withoutOrigin } = storedRow;
          const sample = UNCHECKED_SAMPLES[key];
          return sample === undefined || fullReaderFailure({ ...withoutOrigin, [key]: sample }) !== null;
        }),
      ...OVERVIEW_FAST_PATH_KEYS.uncheckedSource
        .filter((key) => !Object.hasOwn(source, key))
        .filter((key) => {
          const sample = UNCHECKED_SOURCE_SAMPLES[key];
          return (
            sample === undefined || fullReaderFailure({ ...storedRow, source: { ...source, [key]: sample } }) !== null
          );
        })
        .map((key) => `source.${key}`),
    ];
    expect(invalidSamples).toEqual([]);
  });

  /** What a reader made of one stored text: the row it returned, or the message it threw. */
  const readerOutcome = (parse: (serialized: string) => unknown, serialized: string): string => {
    try {
      return `row ${JSON.stringify(parse(serialized))}`;
    } catch (error) {
      if (!(error instanceof Error)) {
        throw error;
      }
      return `throws ${error.message}`;
    }
  };

  /**
   * Where a corrupted row's read is decided. The Overview reader hands a row its fast path refuses to the full
   * decode, so that read's outcome is the full reader's by construction; a row the full decode accepts can only give
   * an allowed outcome. Only a row the fast path accepts while the full decode refuses can answer wrongly: those go
   * to SQLite under every request.
   */
  type CaseClass = 'decoded in full' | 'accepted by both' | 'accepted by the fast path only';

  interface ClassifiedCase {
    readonly class: CaseClass;
    readonly corruption: StoredRowCorruption;
    readonly failure: string | null;
    readonly serialized: string;
  }

  const classifiedCases = new Map<TargetKind, readonly ClassifiedCase[]>();
  const classifiedCasesOf = (kind: TargetKind): readonly ClassifiedCase[] => {
    const known = classifiedCases.get(kind);
    if (known) {
      return known;
    }
    const storedRow = targetRow(kind);
    const classified = casesOf(storedRow).map((corruption): ClassifiedCase => {
      const corrupted = structuredClone(storedRow);
      corruption.apply(corrupted);
      const serialized = JSON.stringify(corrupted);
      const failure = fullReaderFailure(corrupted);
      let caseClass: CaseClass = 'accepted by both';
      if (!isOverviewPresentationRow(JSON.parse(serialized))) {
        caseClass = 'decoded in full';
      } else if (failure !== null) {
        caseClass = 'accepted by the fast path only';
      }
      return { class: caseClass, corruption, failure, serialized };
    });
    classifiedCases.set(kind, classified);
    return classified;
  };

  const countLine = (label: string, counts: Readonly<Record<string, number>>): string =>
    `${label}: ${Object.entries(counts)
      .map(([name, count]) => `${name} ${count}`)
      .join(', ')}`;

  // Set AI_USAGE_GUARD_TABLE_COUNTS to print the per-class and per-outcome counts of the table.
  const reportCounts = (line: string): void => {
    if (process.env.AI_USAGE_GUARD_TABLE_COUNTS) {
      console.log(line);
    }
  };

  /**
   * The rows decided before any read: a row the fast path refuses gets exactly the full reader's outcome (row or
   * message) from the Overview reader, a row the full decode accepts passes the fast path (never stricter), and a
   * case that must be refused is refused by both.
   */
  test.each(targetKinds)('decides in memory every corrupted row of %s that no read can answer wrongly', (kind) => {
    const cases = classifiedCasesOf(kind);
    const counts: Record<CaseClass, number> = {
      'accepted by both': 0,
      'accepted by the fast path only': 0,
      'decoded in full': 0,
    };
    const violations: string[] = [];
    for (const { class: caseClass, corruption, failure, serialized } of cases) {
      counts[caseClass] += 1;
      const overview = readerOutcome(parseServedOverviewPresentationRow, serialized);
      const full = readerOutcome(parseServedPresentationRow, serialized);
      if (caseClass === 'decoded in full' && overview !== full) {
        violations.push(`${corruption.case}: the Overview reader gave "${overview}", the full reader "${full}"`);
      }
      if (failure === null && caseClass !== 'accepted by both') {
        violations.push(`${corruption.case}: the fast path refuses a row the full decode accepts`);
      }
      if (corruption.refused && caseClass !== 'decoded in full') {
        violations.push(`${corruption.case}: ${caseClass}, not the full reader's refusal`);
      }
      if (corruption.refused && failure === null) {
        violations.push(`${corruption.case}: the full decode accepts a case that must be refused`);
      }
    }
    reportCounts(countLine(`classes of ${kind}`, counts));
    expect(violations).toEqual([]);
    expect(cases.length).toBeGreaterThan(150);
    expect(counts['decoded in full']).toBeGreaterThan(0);
    expect(counts['accepted by both']).toBeGreaterThan(0);
    expect(counts['accepted by the fast path only']).toBeGreaterThan(0);
  });

  /**
   * The read of every row the fast path accepts while the full decode refuses either answers as the uncorrupted
   * revision does for that request, or answers with something the answer parser refuses (visible): it never answers
   * differently and never fails in another way, whatever the filter or the timeline dimension. A sample of the rows
   * decided in memory (one decoded in full, two accepted by both, per request) is read too, to prove the store read
   * applies the reader: a refusal with the full reader's failure and reason, and allowed outcomes only.
   */
  test.each(
    targetKinds.flatMap((kind) =>
      requestNames.filter((name) => requestApplies(kind, name)).map((name) => [kind, name] as const),
    ),
  )('never answers differently on a corrupted row of %s the full decode refuses: %s', (kind, name) => {
    const { read, targets, write } = guardState();
    const target = targets[kind];
    const entry = target.requests.get(name);
    if (!entry) {
      throw new Error(`Missing the request ${name}`);
    }
    const classified = classifiedCasesOf(kind);
    const ofClass = (caseClass: CaseClass) => classified.filter((candidate) => candidate.class === caseClass);
    const requestIndex = requestNames.indexOf(name);
    const decided = ofClass('decoded in full');
    const acceptedByBoth = ofClass('accepted by both');
    const sample = [
      decided[requestIndex % decided.length],
      acceptedByBoth[(2 * requestIndex) % acceptedByBoth.length],
      acceptedByBoth[(2 * requestIndex + 1) % acceptedByBoth.length],
    ].filter((candidate): candidate is ClassifiedCase => candidate !== undefined);
    const cases = [...ofClass('accepted by the fast path only'), ...sample];
    const outcomes: Record<string, number> = {
      different: 0,
      'failed downstream': 0,
      'refused by the answer parser': 0,
      refused: 0,
      same: 0,
    };
    const violations: string[] = [];
    try {
      for (const { corruption, failure, serialized } of cases) {
        write(serialized, target.rowId);
        let outcome: string;
        try {
          const answer = read(entry.request);
          if (answer === entry.sound) {
            outcome = 'same';
          } else {
            try {
              parseFocusedReportQueryResult('overview', JSON.parse(answer), entry.request);
              outcome = 'different';
            } catch {
              outcome = 'refused by the answer parser';
            }
          }
        } catch (error) {
          if (!(error instanceof Error)) {
            throw error;
          }
          outcome = error.message.startsWith(invalidPresentationRow('')) ? 'refused' : 'failed downstream';
          if (outcome === 'refused' && error.message !== failure) {
            violations.push(`${corruption.case}: refused with "${error.message}", not "${failure}"`);
          }
        }
        outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
        if (failure !== null && (outcome === 'different' || outcome === 'failed downstream')) {
          violations.push(`${corruption.case}: ${outcome} on a row the full decode refuses`);
        }
        if (outcome === 'refused' && failure === null) {
          violations.push(`${corruption.case}: refused a row the full decode accepts`);
        }
        if (corruption.refused && outcome !== 'refused') {
          violations.push(`${corruption.case}: ${outcome}, not the full reader's refusal`);
        }
      }
    } finally {
      write(target.rowJson, target.rowId);
    }
    reportCounts(countLine(`reads of ${kind}, ${name} (${cases.length})`, outcomes));
    expect(read(entry.request)).toBe(entry.sound);
    expect(violations).toEqual([]);
    expect(outcomes.refused).toBeGreaterThan(0);
  });

  // The limit of a fast path that does not check every key: a wrong value in an unchecked key, which makes the full
  // decode refuse the row, does not stop a valid change of a checked key in the same row from reaching the answer.
  // What holds is that the unchecked key changes no number: on a row the answer does not show (the plain session),
  // the answer is exactly that of the checked change alone; on a shown row (the campaign root, whose stored fields
  // the campaign row copies), the answer differs from it only by that copy, which the answer parser refuses.
  const uncheckedBesideChecked = [
    {
      checked: { activeTime: 7 },
      name: 'a date without milliseconds beside a changed activeTime',
      unchecked: { date: '2026-06-04T10:00:00Z' },
    },
    {
      checked: { durationMs: null },
      name: 'a text subagent flag beside a removed duration',
      unchecked: { subagent: '7' },
    },
  ] as const;
  test.each(
    uncheckedBesideChecked.flatMap((example) =>
      (['a plain session', 'a campaign root'] as const).map((kind) => ({ ...example, kind })),
    ),
  )(
    'lets a valid change of a checked key through beside a wrong unchecked key the full decode refuses, which changes no number: $name, on $kind',
    ({ checked, kind, unchecked }) => {
      const { read, targets, write } = guardState();
      const target = targets[kind];
      const checkedOnly = { ...targetRow(kind), ...checked };
      const both = { ...checkedOnly, ...unchecked };
      expect(fullReaderFailure(checkedOnly)).toBeNull();
      expect(fullReaderFailure(both)).not.toBeNull();
      const requests = [...target.requests.values()];
      const answersOf = (stored: Record<string, unknown>): string[] => {
        write(JSON.stringify(stored), target.rowId);
        return requests.map(({ request }) => read(request));
      };
      try {
        const checkedAnswers = answersOf(checkedOnly);
        const bothAnswers = answersOf(both);
        expect(checkedAnswers).not.toEqual(requests.map(({ sound }) => sound));
        if (kind === 'a plain session') {
          expect(bothAnswers).toEqual(checkedAnswers);
        } else {
          // Without the unchecked key in the shown rows that copy the root's stored fields (the root's campaign row
          // as a top session, a record and a session-shape point or outlier), the two answers are the same: every
          // other value, the dates of the timeline, heatmap and busiest day included, is compared as it is.
          const withoutUnchecked = (answer: string): string => {
            const parsed = JSON.parse(answer) as {
              view: {
                records: Record<'longest' | 'topCost', { row: Record<string, unknown> } | null>;
                sessionShape: Record<'outliers' | 'points', { row: Record<string, unknown> }[]>;
                topSessions: { row: Record<string, unknown> }[];
              };
            };
            const { records, sessionShape, topSessions } = parsed.view;
            const shownRows = [
              ...topSessions,
              records.topCost,
              records.longest,
              ...sessionShape.points,
              ...sessionShape.outliers,
            ].flatMap((item) => (item?.row.rowId === target.rowId ? [item.row] : []));
            expect(shownRows.length).toBeGreaterThan(0);
            for (const shownRow of shownRows) {
              for (const key of Object.keys(unchecked)) {
                Reflect.deleteProperty(shownRow, key);
              }
            }
            return JSON.stringify(parsed);
          };
          expect(bothAnswers.map(withoutUnchecked)).toEqual(checkedAnswers.map(withoutUnchecked));
          const unrefused = bothAnswers.flatMap((answer, index) => {
            if (answer === checkedAnswers[index]) {
              return [];
            }
            try {
              parseFocusedReportQueryResult('overview', JSON.parse(answer), requests[index]!.request);
              return [index];
            } catch {
              return [];
            }
          });
          expect(unrefused).toEqual([]);
        }
      } finally {
        write(target.rowJson, target.rowId);
      }
    },
  );
});
describe('focused report SQLite queries', () => {
  test('matches pure Overview and Breakdown projections with bounded query counts', async () => {
    const { database } = await fixture();
    const overviewTrace: string[] = [];
    try {
      const overview = executeFocusedReportQuery(database, 'overview', overviewRequest, ({ sql }) =>
        overviewTrace.push(sql),
      );
      expect(overview).toEqual(projectFocusedOverview(rows, support, overviewRequest));
      expect('dateDomain' in overview ? overview.dateDomain : undefined).toEqual({
        first: '2026-07-01T10:00:00.000Z',
        last: '2026-07-04T10:00:00.000Z',
      });
      if (!('view' in overview)) {
        throw new Error('The focused Overview query must return an Overview result');
      }
      expect(overview.summary.priceMeasurement).toEqual({
        knownCost: 9,
        state: 'partially measured',
        unpricedFreshTokens: 4,
      });
      expect(overview.timeline?.priceMeasurement).toEqual({
        knownCost: 10,
        state: 'partially measured',
        unpricedFreshTokens: 4,
      });
      expect(overview.view.topSessions.find(({ label }) => label === 'one')).toMatchObject({
        costApprox: 2,
        costKnown: false,
      });
      expect(overviewTrace).toHaveLength(2);
      expect(overviewTrace.some((sql) => sql.includes('source_row_json'))).toBe(false);
      expect(overviewTrace.some((sql) => sql.includes('LIMIT 50001'))).toBe(true);
      expect(Buffer.byteLength(JSON.stringify(overview))).toBeLessThan(2 * 1024 * 1024);
      const basicOverviewRequest = { ...overviewRequest, includeAdvanced: false };
      const basicOverviewTrace: string[] = [];
      const basicOverview = executeFocusedReportQuery(database, 'overview', basicOverviewRequest, ({ sql }) =>
        basicOverviewTrace.push(sql),
      );
      // Gate G1 (ADR 0118): a stored source row is read only inside the root-owned fork candidate guard.
      const candidateSql = rootOwnedForkCandidateSql();
      expect(basicOverviewTrace.some((sql) => sql.includes(candidateSql))).toBe(true);
      expect(basicOverviewTrace.some((sql) => sql.split(candidateSql).join('').includes('source_row_json'))).toBe(
        false,
      );
      expect(basicOverviewTrace.some((sql) => UNBOUNDED_PRESENTATION_SCAN_PATTERN.test(sql))).toBe(false);
      expect(basicOverviewTrace.every((sql) => !sql.includes('SELECT * FROM session_rows'))).toBe(true);
      expect(basicOverviewTrace.some((sql) => sql.includes('executive_dimensions AS'))).toBe(true);
      const topSessionsSql = basicOverviewTrace.find((sql) => sql.includes('campaign_rollup AS'));
      expect(topSessionsSql).toBeDefined();
      expect(topSessionsSql).not.toContain('FROM visible AS matched');
      expect(topSessionsSql).not.toContain('root.row_json AS row_json');
      // Overview campaign items reuse the served session page (`FROM campaign_rollup AS visible`);
      // at most the five top sessions plus the longest item, memoized by campaign key.
      const campaignPageQueries = basicOverviewTrace.filter((sql) =>
        sql.includes('FROM campaign_rollup AS visible'),
      ).length;
      expect(campaignPageQueries).toBeGreaterThan(0);
      expect(campaignPageQueries).toBeLessThanOrEqual(6);
      if (!('view' in basicOverview)) {
        throw new Error('The focused Overview query must return an Overview result');
      }
      expect(basicOverview.view.advancedSummary).toBeNull();
      expect(basicOverview.view.executive).toEqual({
        harnesses: [
          {
            key: 'Claude Code',
            label: 'Claude Code',
            priceMeasurement: { knownCost: 6, state: 'partially measured', unpricedFreshTokens: 4 },
            processedTokens: 24,
            sessions: 2,
            total: 6,
            unmeasuredSessions: 0,
          },
          {
            key: 'Codex',
            label: 'Codex',
            priceMeasurement: { knownCost: 3, state: 'measured', unpricedFreshTokens: 0 },
            processedTokens: 12,
            sessions: 1,
            total: 3,
            unmeasuredSessions: 0,
          },
        ],
        models: [
          {
            key: 'claude-opus-4-6',
            label: 'claude-opus-4-6',
            priceMeasurement: { knownCost: 6, state: 'measured', unpricedFreshTokens: 0 },
            processedTokens: 19,
            sessions: 2,
            total: 6,
            unmeasuredSessions: 0,
          },
          {
            key: 'gpt-5.4',
            label: 'gpt-5.4',
            priceMeasurement: { knownCost: 3, state: 'measured', unpricedFreshTokens: 0 },
            processedTokens: 12,
            sessions: 1,
            total: 3,
            unmeasuredSessions: 0,
          },
          {
            key: 'unpriced-model',
            label: 'unpriced-model',
            priceMeasurement: { knownCost: 0, state: 'partially measured', unpricedFreshTokens: 4 },
            processedTokens: 5,
            sessions: 1,
            total: 0,
            unmeasuredSessions: 0,
          },
        ],
      });
      expect(basicOverview).toEqual(projectFocusedOverview(rows, support, basicOverviewRequest));
      expect(basicOverview.view.punchcard).toBeNull();
      expect(basicOverview.view.sessionShape).toBeNull();

      const breakdownRequest = { query: overviewRequest.query };
      const breakdownTrace: string[] = [];
      const breakdown = executeFocusedReportQuery(database, 'breakdown', breakdownRequest, ({ sql }) =>
        breakdownTrace.push(sql),
      );
      expect(breakdown).toEqual(projectFocusedBreakdown(rows, support, breakdownRequest));
      expect(breakdownTrace).toHaveLength(3);
      // Gate G1 (ADR 0118): the Breakdown reads no presentation row, and a stored source row only inside the
      // root-owned fork candidate guard that its group counts share.
      const breakdownCandidateSql = rootOwnedForkCandidateSql();
      expect(breakdownTrace.some((sql) => sql.includes(breakdownCandidateSql))).toBe(true);
      expect(breakdownTrace.some((sql) => sql.split(breakdownCandidateSql).join('').includes('row_json'))).toBe(false);
      expect(breakdownTrace.every((sql) => !sql.includes('SELECT * FROM session_rows'))).toBe(true);
    } finally {
      database.close();
    }
  });

  test('keeps complete, partial, absent, and measured-zero project line coverage in pure parity', async () => {
    const projectRow = (
      name: string,
      day: number,
      project: string,
      linesAdded: number | null,
      linesDeleted: number | null,
    ): SerializedRow => ({
      ...row(name, day, 1),
      lineDelta: linesAdded === null && linesDeleted === null ? null : (linesAdded ?? 0) + (linesDeleted ?? 0),
      linesAdded,
      linesDeleted,
      project,
      projectGroupId: `group:${project}`,
      rawProject: project,
    });
    const lineRows: SerializedRow[] = [
      projectRow('complete-a', 2, 'complete', 3, 1),
      projectRow('complete-b', 3, 'complete', 0, 2),
      projectRow('partial-a', 2, 'partial', 4, 1),
      projectRow('partial-b', 3, 'partial', null, 2),
      projectRow('unmeasured', 2, 'unmeasured', null, null),
      projectRow('measured-zero', 2, 'measured-zero', 0, 0),
    ];
    const revisionDirectory = await mkdtemp(path.join(tmpdir(), 'ai-usage-focused-line-coverage-'));
    temporaryDirectories.add(revisionDirectory);
    const dbPath = await publishFixture(revisionDirectory, lineRows, support);
    const database = openServedFixture(dbPath, 'revision-a');
    const request = { query: overviewRequest.query };

    try {
      const result = executeFocusedReportQuery(database, 'breakdown', request);
      expect(result).toEqual(projectFocusedBreakdown(lineRows, support, request));
      if (!('groups' in result)) {
        throw new Error('The focused Breakdown query must return Breakdown groups');
      }
      expect(
        Object.fromEntries(
          result.groups.projects.map(({ key, lineMeasurement, linesAdded, linesDeleted }) => [
            key,
            { lineMeasurement, linesAdded, linesDeleted },
          ]),
        ),
      ).toEqual({
        'group:complete': {
          lineMeasurement: { measuredSessions: 2, totalSessions: 2 },
          linesAdded: 3,
          linesDeleted: 3,
        },
        'group:measured-zero': {
          lineMeasurement: { measuredSessions: 1, totalSessions: 1 },
          linesAdded: 0,
          linesDeleted: 0,
        },
        'group:partial': {
          lineMeasurement: { measuredSessions: 1, totalSessions: 2 },
          linesAdded: 4,
          linesDeleted: 1,
        },
        'group:unmeasured': {
          lineMeasurement: { measuredSessions: 0, totalSessions: 1 },
          linesAdded: 0,
          linesDeleted: 0,
        },
      });
    } finally {
      database.close();
    }
  });

  test('keeps campaign, machine, origin, and project timelines in pure/SQLite parity', async () => {
    const { database } = await fixture();
    const baseRequest: FocusedOverviewRequest = {
      ...overviewRequest,
      includeAdvanced: false,
      query: { ...overviewRequest.query, range: { from: null, to: null } },
    };
    try {
      const results = new Map<string, ReturnType<typeof projectFocusedOverview>>();
      for (const dimension of ['campaign', 'machine', 'origin', 'project'] as const) {
        const request: FocusedOverviewRequest = {
          ...baseRequest,
          timeline: { dimension, granularity: 'day' },
        };
        const overview = executeFocusedReportQuery(database, 'overview', request);
        expect(overview).toEqual(projectFocusedOverview(rows, support, request));
        if (!('timeline' in overview)) {
          throw new Error(`The ${dimension} focused query must return an Overview result`);
        }
        results.set(dimension, overview);
      }

      expect(results.get('campaign')?.timeline?.series.find(({ label }) => label === 'one')).toMatchObject({
        label: 'one',
        sessions: 2,
        total: 3,
      });
      expect(results.get('machine')?.timeline?.series).toEqual([
        expect.objectContaining({ key: 'machine-a', label: 'Machine A', sessions: 4, total: 10 }),
      ]);
      expect(results.get('origin')?.timeline?.series).toEqual([]);
      expect(results.get('origin')?.timeline?.unclassified).toMatchObject({ causes: [], sessions: 4, total: 10 });
      expect(results.get('project')?.timeline?.series).toEqual([
        expect.objectContaining({ key: 'group:ai-usage', label: 'AI Usage — Machine A', sessions: 4, total: 10 }),
      ]);

      const filteredCampaignRequest: FocusedOverviewRequest = {
        ...baseRequest,
        query: {
          ...baseRequest.query,
          filters: { ...baseRequest.query.filters, harness: ['Claude Code'] },
        },
        timeline: { dimension: 'campaign', granularity: 'day' },
      };
      const filteredCampaign = executeFocusedReportQuery(database, 'overview', filteredCampaignRequest);
      expect(filteredCampaign).toEqual(projectFocusedOverview(rows, support, filteredCampaignRequest));
      if (!('timeline' in filteredCampaign)) {
        throw new Error('The filtered campaign query must return an Overview result');
      }
      expect(filteredCampaign.timeline?.series.find(({ label }) => label === 'one')).toMatchObject({
        label: 'one',
        sessions: 1,
        total: 2,
      });
    } finally {
      database.close();
    }
  });

  test('matches exact instants and local-day totals in memory and SQLite across both Paris clock changes', async () => {
    // SQLite localtime and JavaScript Date must both start in Paris, independently of the test runner.
    const directory = await mkdtemp(path.join(tmpdir(), 'ai-usage-focused-calendar-'));
    temporaryDirectories.add(directory);
    const script = path.join(import.meta.dir, 'test-fixtures', 'focused-report-calendar.ts');
    const child = Bun.spawnSync([process.execPath, '--no-env-file', script], {
      env: { TMPDIR: directory, TZ: 'Europe/Paris' },
      maxBuffer: 128 * 1024,
      stderr: 'pipe',
      timeout: 15_000,
    });
    if (!child.success) {
      throw new Error(`Paris calendar fixture failed (${child.signalCode ?? child.exitCode}): ${child.stderr}`);
    }
    const both = (sessionCount: number, totalCost: number, timeline: { rangeTotals: unknown } | null) => {
      const fields = { sessionCount, totalCost, timeline };
      return { memory: fields, sqlite: fields };
    };
    const expectedDay = (day: string, nextDay: string, hours: number) => ({
      day,
      hours,
      hoursBetween: 1,
      full: both(4, 30, { rangeTotals: { firstDay: day, lastDay: day, sessions: 4, total: 30 } }),
      open: both(5, 62, { rangeTotals: { firstDay: day, lastDay: nextDay, sessions: 5, total: 62 } }),
      partialStart: both(3, 28, { rangeTotals: null }),
      partialEnd: both(3, 14, { rangeTotals: null }),
      empty: both(0, 0, null),
    });
    expect(JSON.parse(child.stdout.toString())).toMatchObject({
      days: [
        expectedDay('2026-03-29', '2026-03-30', 23),
        expectedDay('2026-07-14', '2026-07-15', 24),
        expectedDay('2026-10-25', '2026-10-26', 25),
      ],
      zone: 'Europe/Paris',
    });
  }, 20_000);

  test('totals exactly the requested local days of a week timeline in pure/SQLite parity', async () => {
    // Monday 6 July to Sunday 19 July 2026 at local noon; the range runs Wednesday 8 to Tuesday 14 July.
    const fixtureRows = Array.from({ length: 14 }, (_, index) => {
      const activeDate = new Date(2026, 6, 6 + index, 12).toISOString();
      return { ...row(`week-${index}`, (index % 4) + 1, index + 1), activeDate, date: activeDate, endDate: activeDate };
    });
    const revisionDirectory = await mkdtemp(path.join(tmpdir(), 'ai-usage-focused-range-totals-'));
    temporaryDirectories.add(revisionDirectory);
    const dbPath = await publishFixture(revisionDirectory, fixtureRows, support);
    const database = openServedFixture(dbPath, 'revision-a');
    try {
      for (const dimension of ['harness', 'project'] as const) {
        const request: FocusedOverviewRequest = {
          includeAdvanced: false,
          query: {
            ...overviewRequest.query,
            range: {
              from: new Date(2026, 6, 8).toISOString(),
              to: new Date(2026, 6, 14, 23, 59, 59, 999).toISOString(),
            },
          },
          timeline: { dimension, granularity: 'week' },
        };
        const actual = executeFocusedReportQuery(database, 'overview', request);
        expect(actual).toEqual(projectFocusedOverview(fixtureRows, support, request));
        if (!('timeline' in actual)) {
          throw new Error('The week range query must return an Overview result');
        }
        expect(actual.summary.sessionCount).toBe(7);
        expect(actual.timeline?.rangeTotals).toMatchObject({
          firstDay: '2026-07-08',
          lastDay: '2026-07-14',
          sessions: actual.summary.sessionCount,
          total: actual.summary.totalCost,
        });
        expect(actual.timeline?.buckets.reduce((sum, bucket) => sum + bucket.sessions, 0)).toBe(14);
      }
    } finally {
      database.close();
    }
  });

  test('picks the same smallest label and conflict flag for a project key with two labels in pure/SQLite parity', async () => {
    // "notes" and "Notes" normalize to one ungrouped project key; the lowercase label comes first.
    const projectRow = (name: string, day: number, cost: number, project: string): SerializedRow => {
      const { projectGroupId: _group, rawProject: _raw, ...ungrouped } = row(name, day, cost);
      return { ...ungrouped, project };
    };
    const fixtures = {
      differentDays: [projectRow('lower', 1, 2, 'notes'), projectRow('upper', 2, 3, 'Notes')],
      sameDay: [projectRow('lower', 1, 2, 'notes'), projectRow('upper', 1, 3, 'Notes')],
    };
    const request: FocusedOverviewRequest = {
      includeAdvanced: false,
      query: { ...overviewRequest.query, range: { from: null, to: null } },
      timeline: { dimension: 'project', granularity: 'day' },
    };
    for (const [name, fixtureRows] of Object.entries(fixtures)) {
      const revisionDirectory = await mkdtemp(path.join(tmpdir(), `ai-usage-focused-label-${name}-`));
      temporaryDirectories.add(revisionDirectory);
      const dbPath = await publishFixture(revisionDirectory, fixtureRows, support);
      const database = openServedFixture(dbPath, 'revision-a');
      try {
        const actual = executeFocusedReportQuery(database, 'overview', request);
        expect(actual).toEqual(projectFocusedOverview(fixtureRows, support, request));
        if (!('timeline' in actual)) {
          throw new Error('The project timeline query must return an Overview result');
        }
        expect(actual.timeline?.series).toEqual([
          expect.objectContaining({ label: 'Notes', labelConflict: true, sessions: 2, total: 5 }),
        ]);
      } finally {
        database.close();
      }
    }
  });

  test('keeps classified and unclassified processed-token timelines in pure/SQLite parity', async () => {
    const classified: SerializedRow = {
      ...row('classified', 1, 1),
      freshTokens: 15,
      origin: 'human',
      tokCr: 2,
      tokCw: 3,
      tokIn: 5,
      tokOut: 7,
      tokenTotal: 17,
    };
    const unclassified: SerializedRow = {
      ...row('unclassified', 2, 2),
      freshTokens: 49,
      originProvenance: 'origin-unsupported',
      tokCr: 11,
      tokCw: 13,
      tokIn: 17,
      tokOut: 19,
      tokenTotal: 60,
    };
    const fixtureRows = [classified, unclassified];
    const revisionDirectory = await mkdtemp(path.join(tmpdir(), 'ai-usage-focused-timeline-tokens-'));
    temporaryDirectories.add(revisionDirectory);
    const database = openServedFixture(await publishFixture(revisionDirectory, fixtureRows, support), 'revision-a');
    const request: FocusedOverviewRequest = {
      ...overviewRequest,
      includeAdvanced: false,
      query: { ...overviewRequest.query, range: { from: null, to: null } },
      timeline: { dimension: 'origin', granularity: 'day' },
    };
    try {
      const overview = executeFocusedReportQuery(database, 'overview', request);
      const expected = projectFocusedOverview(fixtureRows, support, request);
      expect(overview).toEqual(expected);
      if (!('summary' in overview) || overview.timeline === null) {
        throw new Error('The SQLite token fixture must return an Overview timeline');
      }

      expect(overview.timeline).toMatchObject({
        grandTokens: 77,
        maxBucketTokens: 60,
        unclassified: { sessions: 1, tokens: 60 },
      });
      expect(overview.timeline.series).toEqual([expect.objectContaining({ key: 'human', sessions: 1, tokens: 17 })]);
      expect(overview.timeline.buckets.map(({ tokens }) => tokens)).toEqual([17, 60]);
      expect(overview.timeline.grandTokens).toBe(
        overview.summary.cacheRead + overview.summary.cacheWrite + overview.summary.tokIn + overview.summary.tokOut,
      );
    } finally {
      database.close();
    }
  });

  test('keeps token-only model segments inside the bounded SQLite Other series', async () => {
    const primaryWithTokenOnlySegments: SerializedRow = {
      ...row('primary-with-token-only-segments', 1, 11),
      freshTokens: 13,
      model: 'model-11',
      modelSegments: [
        {
          costApprox: 11,
          costKnown: true,
          model: 'model-11',
          tokCr: 1,
          tokCw: 1,
          tokIn: 1,
          tokOut: 1,
        },
        {
          costApprox: 0,
          costKnown: true,
          model: 'token-only-a',
          tokCr: 2,
          tokCw: 3,
          tokIn: 0,
          tokOut: 0,
        },
        {
          costApprox: 0,
          costKnown: true,
          model: 'token-only-b',
          tokCr: 0,
          tokCw: 0,
          tokIn: 0,
          tokOut: 7,
        },
      ],
      models: ['model-11', 'token-only-a', 'token-only-b'],
      tokCr: 3,
      tokCw: 4,
      tokIn: 1,
      tokOut: 8,
      tokenTotal: 16,
    };
    const fixtureRows = [
      primaryWithTokenOnlySegments,
      ...Array.from({ length: 10 }, (_, index) => {
        const value = 10 - index;
        return { ...row(`model-${value}`, 1, value), model: `model-${value}` };
      }),
    ];
    const revisionDirectory = await mkdtemp(path.join(tmpdir(), 'ai-usage-focused-token-other-'));
    temporaryDirectories.add(revisionDirectory);
    const database = openServedFixture(await publishFixture(revisionDirectory, fixtureRows, support), 'revision-a');
    const request: FocusedOverviewRequest = {
      ...overviewRequest,
      includeAdvanced: false,
      query: { ...overviewRequest.query, range: { from: null, to: null } },
    };
    try {
      const overview = executeFocusedReportQuery(database, 'overview', request);
      expect(overview).toEqual(projectFocusedOverview(fixtureRows, support, request));
      if (!('timeline' in overview) || overview.timeline === null) {
        throw new Error('The bounded SQLite token fixture must return an Overview timeline');
      }
      const other = overview.timeline.series.find(({ label }) => label === 'Other');
      if (other === undefined) {
        throw new Error('The bounded SQLite token fixture must produce an Other series');
      }

      expect(overview.timeline.series).toHaveLength(12);
      expect(other).toMatchObject({
        memberKeys: ['token-only-a', 'token-only-b'],
        sessions: 0,
        tokens: 12,
        total: 0,
      });
      expect(
        overview.timeline.buckets.find(({ byKey }) => byKey[other.key] !== undefined)?.byKey[other.key],
      ).toMatchObject({ cost: 0, sessions: 0, tokens: 12 });
    } finally {
      database.close();
    }
  });

  test('filters local punchcard cells with pure and SQLite focused row identity parity', async () => {
    const timedRow = (name: string, day: number, hour: number, minute: number): SerializedRow => ({
      ...row(name, 1, 1),
      ...localTimeRowFields(day, hour, minute),
    });
    const fixtureRows = [
      timedRow('monday-13:59', 27, 13, 59),
      timedRow('monday-14:00', 27, 14, 0),
      timedRow('monday-14:59', 27, 14, 59),
      timedRow('monday-15:00', 27, 15, 0),
      timedRow('sunday-14:00', 26, 14, 0),
      { ...row('missing-time', 1, 1), activeDate: null, date: null, endDate: null },
    ];
    const revisionDirectory = await mkdtemp(path.join(tmpdir(), 'ai-usage-focused-time-cell-'));
    temporaryDirectories.add(revisionDirectory);
    const dbPath = await publishFixture(revisionDirectory, fixtureRows, support);
    const database = openServedFixture(dbPath, 'revision-a');
    try {
      for (const weekday of [0, 6] as const) {
        const request: FocusedOverviewRequest = {
          includeAdvanced: false,
          query: {
            ...overviewRequest.query,
            filters: { ...overviewRequest.query.filters, localTimeCell: { hour: 14, weekday } },
            range: { from: null, to: null },
          },
          timeline: { dimension: 'model', granularity: 'day' },
        };
        const expected = projectFocusedOverview(fixtureRows, support, request);
        const actual = executeFocusedReportQuery(database, 'overview', request);
        expect(actual).toEqual(expected);
        if (!('view' in actual)) {
          throw new Error('The local time cell query must return an Overview result');
        }
        expect(actual.summary.sessionCount).toBe(weekday === 0 ? 2 : 1);
        expect(actual.view.topSessions.map(({ row: itemRow }) => itemRow.rowId)).toEqual(
          expected.view.topSessions.map(({ row: itemRow }) => itemRow.rowId),
        );
      }
    } finally {
      database.close();
    }
  });

  test('keeps undeclared-origin sessions in filtered Overview and Breakdown projections', async () => {
    const originRows: SerializedRow[] = [
      { ...row('human', 1, 1), origin: 'human' },
      { ...row('delegated', 2, 2), origin: 'subagent' },
      { ...row('undeclared', 3, 3), originProvenance: 'origin-unsupported' },
    ];
    const revisionDirectory = await mkdtemp(path.join(tmpdir(), 'ai-usage-focused-origin-filter-'));
    temporaryDirectories.add(revisionDirectory);
    const database = openServedFixture(await publishFixture(revisionDirectory, originRows, support), 'revision-a');
    const request: FocusedOverviewRequest = {
      includeAdvanced: false,
      query: {
        ...overviewRequest.query,
        filters: { ...overviewRequest.query.filters, origin: ['human'] },
        range: { from: null, to: null },
      },
      timeline: { dimension: 'origin', granularity: 'day' },
    };
    const breakdownRequest = { query: request.query };
    try {
      const overview = executeFocusedReportQuery(database, 'overview', request);
      const breakdown = executeFocusedReportQuery(database, 'breakdown', breakdownRequest);

      expect(overview).toEqual(projectFocusedOverview(originRows, support, request));
      expect(breakdown).toEqual(projectFocusedBreakdown(originRows, support, breakdownRequest));
      expect('summary' in overview ? overview.summary.sessionCount : null).toBe(2);
      expect('groups' in breakdown ? breakdown.groups.harnesses[0]?.sessions : null).toBe(2);
    } finally {
      database.close();
    }
  });

  test('serves pruned bootstrap support with bounded metadata', async () => {
    const { database } = await fixture();
    try {
      const revisionRequest = { revision: 'revision-a' };
      const supportResult = executeFocusedReportQuery(database, 'support', revisionRequest);
      expect(supportResult).toEqual(
        projectFocusedSupport(
          support,
          {
            harness: ['Claude Code', 'Codex'],
            machine: [{ label: 'Machine A', value: 'machine-a' }],
            truncated: false,
          },
          revisionRequest,
          {
            dateDomain: { first: '2026-07-01T10:00:00.000Z', last: '2026-07-04T10:00:00.000Z' },
            providerRows: [enrichSessionPresentationRow(rows[0]!), enrichSessionPresentationRow(rows[1]!)],
          },
        ),
      );
      expect('dateDomain' in supportResult ? supportResult.dateDomain : undefined).toEqual({
        first: '2026-07-01T10:00:00.000Z',
        last: '2026-07-04T10:00:00.000Z',
      });
      expect(Buffer.byteLength(JSON.stringify(supportResult))).toBeLessThan(512 * 1024);
    } finally {
      database.close();
    }
  });

  test('returns null support and Overview date domains when every session is undated', async () => {
    const revisionDirectory = await mkdtemp(path.join(tmpdir(), 'ai-usage-focused-undated-'));
    temporaryDirectories.add(revisionDirectory);
    const undatedRows = rows.map((sourceRow) => ({ ...sourceRow, activeDate: null, date: null, endDate: null }));
    const database = openServedFixture(await publishFixture(revisionDirectory, undatedRows, support), 'revision-a');
    try {
      const revisionRequest = { revision: 'revision-a' };
      const supportResult = executeFocusedReportQuery(database, 'support', revisionRequest);
      expect('dateDomain' in supportResult ? supportResult.dateDomain : undefined).toBeNull();

      const request: FocusedOverviewRequest = {
        ...overviewRequest,
        includeAdvanced: false,
        query: { ...overviewRequest.query, range: { from: null, to: null } },
      };
      const overview = executeFocusedReportQuery(database, 'overview', request);
      if (!('summary' in overview)) {
        throw new Error('The undated focused query fixture must return an Overview result');
      }
      expect(overview.dateDomain).toBeNull();
      expect(overview.timeline).toBeNull();
      expect(overview.summary.sessionCount).toBe(undatedRows.length);
    } finally {
      database.close();
    }
  });

  test('matches segmented model filters, timeline, and Breakdown projections', async () => {
    const segmentedRow: SerializedRow = {
      ...row('multi-model', 3, 6),
      freshTokens: 77,
      model: 'gpt-5.4-high',
      modelSegments: [
        {
          costApprox: 0.5,
          costKnown: true,
          model: 'gpt-5.4-high',
          tokCr: 1,
          tokCw: 1,
          tokIn: 1,
          tokOut: 1,
        },
        {
          costApprox: 1.5,
          costKnown: true,
          model: 'gpt-5.4-fast',
          tokCr: 2,
          tokCw: 3,
          tokIn: 0,
          tokOut: 1,
        },
        {
          costApprox: 4,
          costKnown: true,
          model: 'claude-opus-4-6',
          tokCr: 30,
          tokCw: 40,
          tokIn: 10,
          tokOut: 20,
        },
      ],
      models: ['gpt-5.4-high', 'gpt-5.4-fast', 'claude-opus-4-6'],
      tokCr: 33,
      tokCw: 44,
      tokIn: 11,
      tokOut: 22,
      tokenTotal: 110,
    };
    const fixtureRows = [segmentedRow, { ...row('single-model', 4, 1), model: 'gpt-4.1' }];
    const revisionDirectory = await mkdtemp(path.join(tmpdir(), 'ai-usage-focused-model-segments-'));
    temporaryDirectories.add(revisionDirectory);
    const database = openServedFixture(
      await publishFixture(revisionDirectory, fixtureRows, support, 'revision-segmented'),
      'revision-segmented',
    );
    const request: FocusedOverviewRequest = {
      includeAdvanced: false,
      query: {
        filters: {
          fields: { model: 'claude-opus-4-6' },
          harness: [],
          machine: [],
          query: '',
        },
        range: { from: null, to: null },
        revision: 'revision-segmented',
      },
      timeline: { dimension: 'model', granularity: 'day' },
    };
    try {
      const overview = executeFocusedReportQuery(database, 'overview', request);
      if (!('view' in overview) || overview.timeline === null) {
        throw new Error('The segmented focused query must return an Overview timeline');
      }
      expect(overview.view.executive).toEqual({
        harnesses: [
          {
            key: 'Codex',
            label: 'Codex',
            priceMeasurement: { knownCost: 6, state: 'measured', unpricedFreshTokens: 0 },
            processedTokens: 110,
            sessions: 1,
            total: 6,
            unmeasuredSessions: 0,
          },
        ],
        models: [
          {
            key: 'claude-opus-4-6',
            label: 'claude-opus-4-6',
            priceMeasurement: { knownCost: 4, state: 'measured', unpricedFreshTokens: 0 },
            processedTokens: 100,
            sessions: 1,
            total: 4,
            unmeasuredSessions: 0,
          },
          {
            key: 'gpt-5.4',
            label: 'gpt-5.4',
            priceMeasurement: { knownCost: 2, state: 'measured', unpricedFreshTokens: 0 },
            processedTokens: 10,
            sessions: 1,
            total: 2,
            unmeasuredSessions: 0,
          },
        ],
      });
      expect(overview).toEqual(projectFocusedOverview(fixtureRows, support, request));
      expect(overview.summary.sessionCount).toBe(1);
      expect(overview.timeline.series).toEqual([
        {
          key: 'claude-opus-4-6',
          label: 'claude-opus-4-6',
          priceMeasurement: { knownCost: 4, state: 'measured', unpricedFreshTokens: 0 },
          sessions: 0,
          tokens: 100,
          total: 4,
        },
        {
          key: 'gpt-5.4',
          label: 'gpt-5.4',
          priceMeasurement: { knownCost: 2, state: 'measured', unpricedFreshTokens: 0 },
          sessions: 1,
          tokens: 10,
          total: 2,
        },
      ]);
      expect(overview.timeline.grandSessions).toBe(1);
      expect(overview.timeline.grandTokens).toBe(110);
      expect(overview.timeline.buckets[0]?.sessions).toBe(1);
      expect(overview.timeline.buckets[0]?.tokens).toBe(110);

      const breakdownRequest = { query: request.query };
      const breakdown = executeFocusedReportQuery(database, 'breakdown', breakdownRequest);
      const partitionRequest = {
        query: {
          ...request.query,
          filters: { ...request.query.filters, fields: { model: ['claude-opus-4-6', 'gpt-5.4'] } },
        },
        partition: ['harness', 'model'] as const,
      };
      const partitionReads: string[] = [];
      const grouped = executeFocusedReportQuery(database, 'breakdown', partitionRequest, ({ sql }) =>
        partitionReads.push(sql),
      );
      expect(partitionReads).toHaveLength(partitionRequest.partition.length);
      expect(grouped).toEqual(projectFocusedBreakdown(fixtureRows, support, partitionRequest));
      if (!('partitions' in grouped)) {
        throw new Error('A requested partition must be present');
      }
      expect(grouped.partitions).toEqual(
        projectFocusedBreakdown(fixtureRows, support, partitionRequest).partitions ?? [],
      );
      expect(grouped.partitions?.filter((item) => item.dimension === 'harness')).toEqual([
        { dimension: 'harness', label: 'Codex', key: 'Codex', sessions: 1 },
      ]);
      expect(grouped.partitions?.filter((item) => item.parent === 'Codex')).toHaveLength(2);
      for (const partition of [
        ['harness', 'model'],
        ['model', 'harness'],
      ] as const) {
        const filteredRequest = {
          query: { ...request.query, filters: { ...request.query.filters, fields: { model: 'gpt-5.4' } } },
          partition,
        };
        const scoped = executeFocusedReportQuery(database, 'breakdown', filteredRequest);
        if (!('partitions' in scoped)) {
          throw new Error('Expected model partitions');
        }
        const projected = projectFocusedBreakdown(fixtureRows, support, filteredRequest);
        expect(scoped.partitions).toEqual(projected.partitions ?? []);
        expect(scoped.partitions?.filter((item) => item.dimension === 'model').map((item) => item.key)).toEqual([
          'gpt-5.4',
        ]);
      }
      expect(parseFocusedReportQueryResult('breakdown', grouped, partitionRequest)).toEqual(grouped);
      expect(breakdown).toEqual(projectFocusedBreakdown(fixtureRows, support, breakdownRequest));
      if (!('groups' in breakdown)) {
        throw new Error('The segmented focused query must return Breakdown groups');
      }
      expect(
        breakdown.groups.models.map(({ cache, costSum, inp, key, lineCount, sessions, tools, turns }) => ({
          cache,
          costSum,
          inp,
          key,
          lineCount,
          sessions,
          tools,
          turns,
        })),
      ).toEqual([
        {
          cache: 30,
          costSum: 4,
          inp: 10,
          key: 'claude-opus-4-6',
          lineCount: 0,
          sessions: 1,
          tools: 0,
          turns: 0,
        },
        {
          cache: 3,
          costSum: 2,
          inp: 1,
          key: 'gpt-5.4',
          lineCount: 0,
          sessions: 1,
          tools: 0,
          turns: 0,
        },
      ]);
    } finally {
      database.close();
    }
  });

  test('preserves every exact harness-provider pair and its totals across pure and SQLite projections', async () => {
    const jointRows = [
      { ...row('a-one', 1, 1), harness: 'Harness "A"', provider: 'Provider\nOne' },
      { ...row('a-two', 2, 2), harness: 'Harness "A"', provider: 'Provider Two' },
      { ...row('b-one', 3, 3), harness: 'Harness B', provider: 'Provider\nOne' },
    ];
    const revisionDirectory = await mkdtemp(path.join(tmpdir(), 'ai-usage-focused-joint-distribution-'));
    temporaryDirectories.add(revisionDirectory);
    const revision = 'revision-joint-distribution';
    const dbPath = await publishFixture(revisionDirectory, jointRows, support, revision);
    const database = openServedFixture(dbPath, revision);
    const request = {
      query: {
        filters: { fields: {}, harness: [], machine: [], query: '' },
        range: { from: null, to: null },
        revision,
      },
    };
    try {
      const sqliteResult = executeFocusedReportQuery(database, 'breakdown', request);
      const pureResult = projectFocusedBreakdown(jointRows, support, request);
      expect(sqliteResult).toEqual(pureResult);
      if (!('groups' in sqliteResult)) {
        throw new Error('The joint-distribution query must return Breakdown groups');
      }
      expect(
        sqliteResult.groups.harnessProviders.map(({ costSum, fresh, key, sessions }) => ({
          costSum,
          fresh,
          key,
          sessions,
        })),
      ).toEqual([
        {
          costSum: 3,
          fresh: 9,
          key: harnessProviderAnalyticsKey('Harness B', 'Provider\nOne'),
          sessions: 1,
        },
        {
          costSum: 2,
          fresh: 6,
          key: harnessProviderAnalyticsKey('Harness "A"', 'Provider Two'),
          sessions: 1,
        },
        {
          costSum: 1,
          fresh: 3,
          key: harnessProviderAnalyticsKey('Harness "A"', 'Provider\nOne'),
          sessions: 1,
        },
      ]);
    } finally {
      database.close();
    }
  });

  test('keeps partial API-value lower bounds dimension-invariant in SQLite timelines', async () => {
    const partialRow: SerializedRow = {
      ...row('partially-priced-models', 3, 2),
      costActual: null,
      costKnown: false,
      freshTokens: 2,
      model: 'gpt-5.4-high',
      modelSegments: [
        {
          costApprox: 2,
          costKnown: true,
          model: 'gpt-5.4-high',
          tokCr: 0,
          tokCw: 0,
          tokIn: 1,
          tokOut: 0,
        },
        {
          costApprox: 0,
          costKnown: false,
          model: 'gpt-5.4-fast',
          tokCr: 0,
          tokCw: 0,
          tokIn: 0,
          tokOut: 1,
        },
      ],
      models: ['gpt-5.4-high', 'gpt-5.4-fast'],
      tokCr: 0,
      tokCw: 0,
      tokIn: 1,
      tokOut: 1,
      tokenTotal: 2,
    };
    const revisionDirectory = await mkdtemp(path.join(tmpdir(), 'ai-usage-focused-partial-model-'));
    temporaryDirectories.add(revisionDirectory);
    const database = openServedFixture(await publishFixture(revisionDirectory, [partialRow], support), 'revision-a');
    const modelRequest: FocusedOverviewRequest = {
      includeAdvanced: false,
      query: { ...overviewRequest.query, range: { from: null, to: null } },
      timeline: { dimension: 'model', granularity: 'day' },
    };
    const providerRequest: FocusedOverviewRequest = {
      ...modelRequest,
      timeline: { dimension: 'provider', granularity: 'day' },
    };
    try {
      const modelOverview = executeFocusedReportQuery(database, 'overview', modelRequest);
      const providerOverview = executeFocusedReportQuery(database, 'overview', providerRequest);
      const breakdownRequest = { query: modelRequest.query };
      const breakdown = executeFocusedReportQuery(database, 'breakdown', breakdownRequest);

      expect('view' in modelOverview ? modelOverview.view.executive : null).toEqual({
        harnesses: [
          {
            key: 'Codex',
            label: 'Codex',
            priceMeasurement: { knownCost: 2, state: 'partially measured', unpricedFreshTokens: 1 },
            processedTokens: 2,
            sessions: 1,
            total: 2,
            unmeasuredSessions: 0,
          },
        ],
        models: [
          {
            key: 'gpt-5.4',
            label: 'gpt-5.4',
            priceMeasurement: { knownCost: 2, state: 'partially measured', unpricedFreshTokens: 1 },
            processedTokens: 2,
            sessions: 1,
            total: 2,
            unmeasuredSessions: 0,
          },
        ],
      });
      expect(modelOverview).toEqual(projectFocusedOverview([partialRow], support, modelRequest));
      expect(providerOverview).toEqual(projectFocusedOverview([partialRow], support, providerRequest));
      expect(breakdown).toEqual(projectFocusedBreakdown([partialRow], support, breakdownRequest));
      expect('timeline' in modelOverview ? modelOverview.timeline?.grandTotal : null).toBe(2);
      expect('timeline' in providerOverview ? providerOverview.timeline?.grandTotal : null).toBe(2);
      expect('timeline' in modelOverview ? modelOverview.timeline?.priceMeasurement : null).toEqual({
        knownCost: 2,
        state: 'partially measured',
        unpricedFreshTokens: 1,
      });
      expect('groups' in breakdown ? breakdown.groups.models[0] : null).toMatchObject({
        costPerSession: null,
        costSum: 2,
        key: 'gpt-5.4',
        priced: 0,
        unpriced: 1,
        unpricedFreshTokens: 1,
      });
      expect('groups' in breakdown ? breakdown.groups.harnesses[0] : null).toMatchObject({
        costSum: 2,
        key: 'Codex',
        priced: 0,
        unpriced: 1,
      });
      expect('groups' in breakdown ? breakdown.groups.harnessProviders[0] : null).toMatchObject({
        costSum: 2,
        priced: 0,
        unpriced: 1,
      });
      expect('groups' in breakdown ? breakdown.groups.projects[0] : null).toMatchObject({ cost: 2, priced: 0 });
    } finally {
      database.close();
    }
  });

  test('covers a fork only by a measured campaign root in the same group', async () => {
    // The fork sits in another provider and model than its root: only the harness and project groups hold both.
    const strayFork = collectedRow({
      cost: approximateApiCost,
      costApprox: 0,
      costKnown: true,
      day: 4,
      harness: 'Codex',
      harnessKey: 'codex',
      model: 'gpt-5.4-mini',
      name: 'codex-stray-fork',
      parentSourceSessionId: 'codex-campaign-root',
      provider: 'Other API',
      tokens: NO_TOKENS,
      usageUnavailable: true,
    });
    // Only a measured campaign root covers a fork: an unmeasured root covers none of its forks, and neither does a
    // measured member of a campaign whose root is unmeasured.
    const codexRow = (name: string, overrides: Partial<CollectedRowInput>) =>
      collectedRow({
        cost: approximateApiCost,
        day: 5,
        harness: 'Codex',
        harnessKey: 'codex',
        model: 'gpt-5.4',
        name,
        provider: 'Codex API',
        tokens: NO_TOKENS,
        usageUnavailable: true,
        ...overrides,
      });
    const rootOwned = { costApprox: 0, costKnown: true } as const;
    const unmeasuredRootCampaign = [
      codexRow('codex-unmeasured-root', {}),
      codexRow('codex-unmeasured-root-fork', { ...rootOwned, parentSourceSessionId: 'codex-unmeasured-root' }),
    ];
    const measuredMemberCampaign = [
      codexRow('codex-unmeasured-root-b', {}),
      codexRow('codex-measured-member', {
        parentSourceSessionId: 'codex-unmeasured-root-b',
        tokens: { cr: 10, cw: 0, in: 30, out: 20 },
        usageUnavailable: false,
      }),
      codexRow('codex-member-fork', {
        ...rootOwned,
        parentSourceSessionId: 'codex-measured-member',
        rootSourceSessionId: 'codex-unmeasured-root-b',
      }),
    ];
    const fixtureRows = [codexCampaignRoot, strayFork, ...unmeasuredRootCampaign, ...measuredMemberCampaign];
    const revisionDirectory = await mkdtemp(path.join(tmpdir(), 'ai-usage-focused-stray-fork-'));
    temporaryDirectories.add(revisionDirectory);
    const database = openServedFixture(await publishFixture(revisionDirectory, fixtureRows, support), 'revision-a');
    try {
      const request = { query: { ...overviewRequest.query, range: { from: null, to: null } } };
      const breakdown = breakdownOf(executeFocusedReportQuery(database, 'breakdown', request));
      expect(breakdown).toEqual(projectFocusedBreakdown(fixtureRows, support, request));
      // Codex counts both rows of each campaign with an unmeasured root (4); the stray fork stays out of Codex.
      expect(breakdownUnmeasured(breakdown)).toEqual({
        harnesses: { Codex: 4 },
        harnessProviders: { '["Codex","Codex API"]': 4, '["Codex","Other API"]': 1 },
        models: { 'gpt-5.4': 4, 'gpt-5.4-mini': 1 },
        projects: { 'ai usage machine a': 4 },
        providers: { 'Codex API': 4, 'Other API': 1 },
      });
      const overviewRequestAllTime = { ...overviewRequest, query: request.query };
      expect(executeFocusedReportQuery(database, 'overview', overviewRequestAllTime)).toEqual(
        projectFocusedOverview(fixtureRows, support, overviewRequestAllTime),
      );
    } finally {
      database.close();
    }
  });

  test('keeps the campaign root outside a selected hour and covers its fork only in the full calendar day', async () => {
    const fixtureRows = [
      { ...codexCampaignRoot, ...localTimeRowFields(1, 9, 0) },
      { ...codexRootOwnedFork, ...localTimeRowFields(1, 10, 0) },
      { ...codexClassifierWithoutUsage, ...localTimeRowFields(1, 10, 30) },
    ];
    const revisionDirectory = await mkdtemp(path.join(tmpdir(), 'ai-usage-focused-filtered-root-'));
    temporaryDirectories.add(revisionDirectory);
    const dbPath = await publishFixture(revisionDirectory, fixtureRows, support);
    const database = openServedFixture(dbPath, 'revision-a');
    try {
      for (const from of ['2026-07-01T09:00:00.000Z', '2026-07-01T10:00:00.000Z']) {
        const request: FocusedOverviewRequest = {
          ...overviewRequest,
          includeCounterCoverage: true,
          query: { ...overviewRequest.query, range: { from, to: '2026-07-01T11:00:00.000Z' } },
        };
        const result = executeFocusedReportQuery(database, 'overview', request);
        if (!('view' in result)) {
          throw new Error('Missing overview');
        }
        expect(result).toStrictEqual(projectFocusedOverview(fixtureRows, support, request));
        const selectedRoot = from === '2026-07-01T09:00:00.000Z';
        expect(result.summary.unmeasuredSessions).toBe(selectedRoot ? 1 : 2);
        expect(result.view.previousSummary?.sessionCount).toBe(selectedRoot ? undefined : 1);
        expect(result.view.previousSummary?.unmeasuredSessions).toBe(selectedRoot ? undefined : 0);
        const calendar = result.view.heatmap?.weeks.flatMap((week) => week.days).find((day) => day?.sessions);
        expect(calendar).toMatchObject({ sessions: 3, unmeasuredSessions: 1 });
        const hour = result.view.punchcard?.cells.flat().find((cell) => cell.sessions === 2);
        expect(hour).toMatchObject({ sessions: 2, unmeasuredSessions: 2 });
        const breakdown = breakdownOf(executeFocusedReportQuery(database, 'breakdown', { query: request.query }));
        expect(breakdown).toStrictEqual(projectFocusedBreakdown(fixtureRows, support, { query: request.query }));
        expect(breakdown.groups.models[0]?.unmeasuredSessions).toBe(selectedRoot ? 1 : 2);
      }
    } finally {
      database.close();
    }
  });

  test('counts missing counters within each local day and hour in both Overview paths', async () => {
    const sameDayFork = {
      ...codexRootOwnedFork,
      date: codexCampaignRoot.date,
      activeDate: codexCampaignRoot.activeDate,
      endDate: codexCampaignRoot.endDate,
      source: { ...codexRootOwnedFork.source!, sourceSessionId: 'same-day-fork' },
    };
    const fixtureRows = [
      { ...codexCampaignRoot, durationMs: 4_000_000 },
      sameDayFork,
      claudePromptHistoryRow,
      codexRootOwnedFork,
      codexChildWithoutUsage,
      tokenedUnpricedRow,
    ];
    const revisionDirectory = await mkdtemp(path.join(tmpdir(), 'ai-usage-focused-day-coverage-'));
    temporaryDirectories.add(revisionDirectory);
    const dbPath = await publishFixture(revisionDirectory, fixtureRows, support);
    for (const includeAdvanced of [false, true]) {
      const request: FocusedOverviewRequest = {
        ...overviewRequest,
        includeAdvanced,
        includeCounterCoverage: true,
        query: {
          ...overviewRequest.query,
          range: { from: '2026-07-02T00:00:00.000Z', to: '2026-07-04T23:59:59.999Z' },
        },
      };
      const database = openServedFixture(dbPath, 'revision-a');
      try {
        const overview = executeFocusedReportQuery(database, 'overview', request);
        if (!('view' in overview)) {
          throw new Error('Missing overview');
        }
        expect(overview).toEqual(projectFocusedOverview(fixtureRows, support, request));
        expect(parseFocusedReportQueryResult('overview', overview, request)).toEqual(overview);
        const days = overview.view.heatmap?.weeks.flatMap((week) => week.days.filter((day) => day?.sessions));
        expect(days?.map((day) => [day?.sessions, day?.unmeasuredSessions])).toEqual([
          [2, 0],
          [1, 1],
          [3, 2],
        ]);
        expect(overview.view.records?.busiest).toMatchObject({ sessions: 3, unmeasuredSessions: 2 });
        expect(overview.summary).toMatchObject({ pricedMeasuredSessions: 0, sessionCount: 4, unmeasuredSessions: 3 });
        if (includeAdvanced) {
          const cells = overview.view.punchcard?.cells.flat().filter((cell) => cell.sessions);
          expect(cells?.map(({ unmeasuredSessions }) => unmeasuredSessions).sort()).toEqual([1, 2]);
        }
      } finally {
        database.close();
      }
    }
  });

  const pricedDayRow = (name: string, day: number, segments: UsageModelSegment[]) =>
    collectedRow({
      cost: approximateApiCost,
      costApprox: segments.reduce((sum, segment) => sum + segment.costApprox, 0),
      costKnown: segments.every((segment) => segment.costKnown),
      day,
      harness: 'Codex',
      harnessKey: 'codex',
      model: segments[0]?.model ?? 'unpriced-model',
      modelSegments: segments,
      name,
      provider: 'Codex API',
      tokens: { cr: 0, cw: 0, in: 10 * segments.length, out: 0 },
      usageUnavailable: false,
    });
  const modelSegment = (model: string, costApprox: number, costKnown = true): UsageModelSegment => ({
    costApprox,
    costKnown,
    model,
    tokCr: 0,
    tokCw: 0,
    tokIn: 10,
    tokOut: 0,
  });
  const partlyPriced = pricedDayRow('partly-priced', 3, [
    modelSegment('gpt-5.4', 0.1),
    modelSegment('gpt-5.5', 0.2),
    modelSegment('unpriced-model', 0, false),
  ]);
  const pricedBuckets: { busiest: ApiPriceMeasurement; name: string; rows: SerializedRow[] }[] = [
    {
      name: 'no known price',
      rows: [tokenedUnpricedRow],
      busiest: { knownCost: 0, state: 'partially measured', unpricedFreshTokens: 5 },
    },
    {
      name: 'a session priced in part',
      rows: [partlyPriced, pricedDayRow('same-hour', 3, [modelSegment('gpt-5.4', 0.7)])],
      busiest: { knownCost: 0.7 + (0.1 + 0.2), state: 'partially measured', unpricedFreshTokens: 10 },
    },
    {
      name: 'a free model',
      rows: [pricedDayRow('free', 3, [modelSegment('fixture-free', 0)])],
      busiest: { knownCost: 0, state: 'zero', unpricedFreshTokens: 0 },
    },
  ];
  test.each(pricedBuckets)(
    'prices the busiest day and its hour alike in both Overview paths: $name',
    async ({ rows: fixtureRows, busiest }) => {
      const revisionDirectory = await mkdtemp(path.join(tmpdir(), 'ai-usage-focused-bucket-prices-'));
      temporaryDirectories.add(revisionDirectory);
      const dbPath = await publishFixture(revisionDirectory, fixtureRows, support);
      // The served-revision reader bounds the statements of one connection, so each Overview gets its own.
      const servedOverview = (request: FocusedOverviewRequest) => {
        const database = openServedFixture(dbPath, 'revision-a');
        try {
          const overview = executeFocusedReportQuery(database, 'overview', request);
          if (!('view' in overview)) {
            throw new Error('The focused Overview query must return an Overview result');
          }
          return overview;
        } finally {
          database.close();
        }
      };
      const expectPrice = (bucket: { cost: number; priceMeasurement?: ApiPriceMeasurement } | null | undefined) => {
        expect(bucket?.priceMeasurement?.state).toBe(busiest.state);
        expect(bucket?.priceMeasurement?.unpricedFreshTokens).toBe(busiest.unpricedFreshTokens);
        expect(bucket?.priceMeasurement?.knownCost).toBeCloseTo(busiest.knownCost, 10);
        expect(bucket?.cost).toBe(bucket?.priceMeasurement?.knownCost ?? -1);
      };
      const range = { from: '2026-07-01T00:00:00.000Z', to: '2026-07-04T23:59:59.999Z' };
      for (const includeAdvanced of [false, true]) {
        const plainRequest: FocusedOverviewRequest = {
          ...overviewRequest,
          includeAdvanced,
          query: { ...overviewRequest.query, range },
        };
        const request: FocusedOverviewRequest = { ...plainRequest, includeCounterCoverage: true };
        const overview = servedOverview(request);
        expect(overview).toStrictEqual(projectFocusedOverview(fixtureRows, support, request));
        expect(parseFocusedReportQueryResult('overview', overview, request)).toEqual(overview);
        const busiestDay = overview.view.records?.busiest;
        expectPrice(busiestDay);
        const calendarDay = overview.view.heatmap?.weeks.flatMap(({ days }) => days).find((day) => day?.sessions);
        expect(busiestDay?.priceMeasurement).toEqual(calendarDay?.priceMeasurement);
        if (includeAdvanced) {
          const [hour, ...others] = overview.view.punchcard?.cells.flat().filter((cell) => cell.sessions) ?? [];
          expect(others).toEqual([]);
          expectPrice(hour);
        }

        const plain = servedOverview(plainRequest);
        expect(plain).toStrictEqual(projectFocusedOverview(fixtureRows, support, plainRequest));
        expect(Object.keys(plain.view.records?.busiest ?? {}).sort()).toEqual(['cost', 'date', 'sessions']);
      }
    },
  );

  test('prices zero-token sessions on unpriced models as the pure engine does in every focused aggregate', async () => {
    const pricedRow = row('priced-session', 1, 1);
    const codexCampaign = [codexCampaignRoot, codexRootOwnedFork, codexChildWithoutUsage];
    const zeroTokenRows = [pricedRow, claudePromptHistoryRow, cursorUsageUnavailableRow, ...codexCampaign];
    // The full dataset also holds a classifier review of the Codex campaign without token usage.
    const allRows = [...zeroTokenRows, tokenedUnpricedRow, codexClassifierWithoutUsage];
    expect(claudePromptHistoryRow.costKnown).toBe(false);
    expect(cursorUsageUnavailableRow.costKnown).toBe(false);
    expect(tokenedUnpricedRow.costKnown).toBe(false);
    const dimensions = ['campaign', 'harness', 'machine', 'model', 'origin', 'project', 'provider'] as const;
    // The basic Overview is the one the SQLite aggregates answer; the advanced one projects stored rows purely.
    const requestFor = (
      dimension: (typeof dimensions)[number],
      range: FocusedOverviewRequest['query']['range'] = { from: null, to: null },
      harness: string[] = [],
    ): FocusedOverviewRequest => ({
      includeAdvanced: false,
      query: { ...overviewRequest.query, filters: { ...overviewRequest.query.filters, harness }, range },
      timeline: { dimension, granularity: 'day' },
    });
    // From July 3: the previous period holds the priced session, the Codex campaign root and the prompt-history
    // session; the range keeps the root's two children and leaves the root out.
    const laterRange = { from: '2026-07-03T00:00:00.000Z', to: '2026-07-04T23:59:59.999Z' };
    // July 1 with the Codex harness only: the priced session and the campaign root, no usage-unavailable row.
    const measuredOnly = requestFor('model', { from: '2026-07-01T00:00:00.000Z', to: '2026-07-01T23:59:59.999Z' }, [
      'Codex',
    ]);
    // July 2 and 3: only the prompt-history session and the Cursor composer, both without token counters.
    const unmeasuredOnly = requestFor('model', { from: '2026-07-02T00:00:00.000Z', to: '2026-07-03T23:59:59.999Z' });
    const overviewView = (overview: ReturnType<typeof executeFocusedReportQuery>) => {
      if (!('view' in overview)) {
        throw new Error('The focused Overview query must return an Overview result');
      }
      return overview;
    };
    const groupStates = (groups: readonly { key: string; priceMeasurement: { state: string } }[]) =>
      Object.fromEntries(groups.map(({ key, priceMeasurement }) => [key, priceMeasurement.state]));
    for (const [label, fixtureRows] of [
      ['zero-token', zeroTokenRows],
      ['all', allRows],
    ] as const) {
      const revisionDirectory = await mkdtemp(path.join(tmpdir(), `ai-usage-focused-zero-token-${label}-`));
      temporaryDirectories.add(revisionDirectory);
      const dbPath = await publishFixture(revisionDirectory, fixtureRows, support);
      // The served-revision reader bounds the statements of one connection, so each Overview gets its own.
      const overviewOf = (request: FocusedOverviewRequest) => {
        const connection = openServedFixture(dbPath, 'revision-a');
        try {
          return overviewView(executeFocusedReportQuery(connection, 'overview', request));
        } finally {
          connection.close();
        }
      };
      const database = openServedFixture(dbPath, 'revision-a');
      try {
        for (const request of [
          ...dimensions.map((dimension) => requestFor(dimension)),
          requestFor('model', laterRange),
        ]) {
          const overview = overviewOf(request);
          expect(overview).toEqual(projectFocusedOverview([...fixtureRows], support, request));
          // Every measurement of the Overview, executive harness and model groups included.
          const states = collectPriceMeasurements(overview).map(({ state }) => state);
          expect(states.length).toBeGreaterThan(0);
          if (label === 'zero-token') {
            expect(states).not.toContain('partially measured');
            expect(overview.view.records?.longest?.costKnown).toBe(true);
            expect(overview.view.topSessions.map(({ costKnown }) => costKnown)).not.toContain(false);
          } else {
            expect(overview.summary.priceMeasurement.state).toBe('partially measured');
          }
        }
        const breakdownRequest = { query: requestFor('model').query };
        const breakdown = breakdownOf(executeFocusedReportQuery(database, 'breakdown', breakdownRequest));
        expect(breakdown).toEqual(projectFocusedBreakdown([...fixtureRows], support, breakdownRequest));
        // A Breakdown group is a lower bound only where a session has tokens on a model without a price: none in the
        // zero-token dataset, and in the full one only the groups holding the tokened unpriced Codex session.
        expect(breakdownStates(breakdown)).toEqual(
          label === 'zero-token'
            ? {
                harnesses: { 'Claude Code': 'zero', Codex: 'measured', Cursor: 'zero' },
                harnessProviders: {
                  '["Claude Code","Anthropic"]': 'zero',
                  '["Codex","Codex API"]': 'measured',
                  '["Cursor","Cursor sub"]': 'zero',
                },
                models: { 'gpt-5.4': 'measured', 'unpriced-cursor-model': 'zero', 'usage unavailable': 'zero' },
                projects: { 'ai usage machine a': 'measured', 'group:ai-usage': 'measured' },
                providers: { Anthropic: 'zero', 'Codex API': 'measured', 'Cursor sub': 'zero' },
              }
            : {
                harnesses: { 'Claude Code': 'zero', Codex: 'partially measured', Cursor: 'zero' },
                harnessProviders: {
                  '["Claude Code","Anthropic"]': 'zero',
                  '["Codex","Codex API"]': 'partially measured',
                  '["Cursor","Cursor sub"]': 'zero',
                },
                models: {
                  'gpt-5.4': 'measured',
                  'unpriced-cursor-model': 'zero',
                  'unpriced-model': 'partially measured',
                  'usage unavailable': 'zero',
                },
                projects: { 'ai usage machine a': 'partially measured', 'group:ai-usage': 'measured' },
                providers: { Anthropic: 'zero', 'Codex API': 'partially measured', 'Cursor sub': 'zero' },
              },
        );
        // The counts and figures keep counting a session by its own model's price, as before the rule moved.
        expect(breakdownFigures(breakdown)).toEqual(BREAKDOWN_FIGURES[label]);
        // Each group counts its own sessions without token counters: the root-owned fork is covered by its measured
        // root in every group holding both, the session-owned child without usage counts, and a range that leaves the
        // root out leaves the fork uncovered in every group kind.
        const laterBreakdownRequest = { query: requestFor('model', laterRange).query };
        const laterBreakdown = breakdownOf(executeFocusedReportQuery(database, 'breakdown', laterBreakdownRequest));
        expect(laterBreakdown).toEqual(projectFocusedBreakdown([...fixtureRows], support, laterBreakdownRequest));
        // The full dataset adds the classifier review, one more Codex session without token usage.
        const codex = label === 'all' ? 1 : 0;
        const unpricedModel = label === 'all' ? { 'unpriced-model': 0 } : {};
        expect(breakdownUnmeasured(breakdown)).toEqual({
          harnesses: { 'Claude Code': 1, Codex: 1 + codex, Cursor: 1 },
          harnessProviders: {
            '["Claude Code","Anthropic"]': 1,
            '["Codex","Codex API"]': 1 + codex,
            '["Cursor","Cursor sub"]': 1,
          },
          models: { 'gpt-5.4': 1 + codex, 'unpriced-cursor-model': 1, 'usage unavailable': 1, ...unpricedModel },
          projects: { 'ai usage machine a': 3 + codex, 'group:ai-usage': 0 },
          providers: { Anthropic: 1, 'Codex API': 1 + codex, 'Cursor sub': 1 },
        });
        expect(breakdownUnmeasured(laterBreakdown)).toEqual({
          harnesses: { Codex: 2 + codex, Cursor: 1 },
          harnessProviders: { '["Codex","Codex API"]': 2 + codex, '["Cursor","Cursor sub"]': 1 },
          models: { 'gpt-5.4': 2 + codex, 'unpriced-cursor-model': 1, ...unpricedModel },
          projects: { 'ai usage machine a': 3 + codex },
          providers: { 'Codex API': 2 + codex, 'Cursor sub': 1 },
        });
        // The SQLite Overview's executive groups count the same sessions as the Breakdown groups of the same key.
        for (const [range, counted] of [
          [undefined, breakdown],
          [laterRange, laterBreakdown],
        ] as const) {
          const { executive } = overviewOf(requestFor('model', range)).view;
          const byKey = (groups: readonly { key: string; unmeasuredSessions: number }[]) =>
            Object.fromEntries(groups.map(({ key, unmeasuredSessions }) => [key, unmeasuredSessions]));
          expect(byKey(executive.harnesses)).toEqual(byKey(counted.groups.harnesses));
          expect(byKey(executive.models)).toEqual(byKey(counted.groups.models));
        }
        const overview = overviewOf(requestFor('model', laterRange));
        expect(overview.view.previousSummary?.priceMeasurement.state).toBe('measured');
        expect(groupStates(overview.view.executive.harnesses)).toEqual(
          label === 'zero-token' ? { Codex: 'zero', Cursor: 'zero' } : { Codex: 'partially measured', Cursor: 'zero' },
        );
        // The Breakdown's model groups carry the executive model groups' measurement for the same key.
        const allTimeOverview = overviewOf(requestFor('model'));
        for (const executiveModel of allTimeOverview.view.executive.models) {
          expect(breakdown.groups.models.find(({ key }) => key === executiveModel.key)?.priceMeasurement).toEqual(
            executiveModel.priceMeasurement,
          );
        }
        expect(allTimeOverview.summary).toMatchObject(SUMMARY_FIGURES[label]);
        expect(groupStates(overview.view.executive.models)).toEqual(
          label === 'zero-token'
            ? { 'gpt-5.4': 'zero', 'unpriced-cursor-model': 'zero' }
            : { 'gpt-5.4': 'zero', 'unpriced-cursor-model': 'zero', 'unpriced-model': 'partially measured' },
        );
        expect(overview.summary.priceMeasurement.state).toBe(label === 'zero-token' ? 'zero' : 'partially measured');

        const counted = (request: FocusedOverviewRequest) => {
          const result = overviewOf(request);
          expect(result).toEqual(projectFocusedOverview([...fixtureRows], support, request));
          return result;
        };
        // Sessions without token counters (ADR 0118): the prompt-history session, the Cursor composer and the
        // session-owned Codex child count; the root-owned fork counts only when its measured root is out of range.
        // The full dataset's classifier review is one more visible session without token counters.
        const classifiers = label === 'all' ? 1 : 0;
        const allTime = counted(requestFor('model'));
        expect(allTime.summary).toMatchObject({
          sessionCount: fixtureRows.length,
          unmeasuredSessions: 3 + classifiers,
        });
        expect(
          allTime.view.topSessions.find(({ label: itemLabel }) => itemLabel === 'codex-campaign-root'),
        ).toMatchObject({ kind: 'campaign', sessionCount: 3 + classifiers, unmeasuredSessions: 1 + classifiers });
        // A search that keeps only the root: the hidden classifier review still rolls into the item's value,
        // but neither into its sessions nor into their unmeasured count.
        const rootOnly = counted({
          ...requestFor('model'),
          query: {
            ...requestFor('model').query,
            filters: { ...overviewRequest.query.filters, query: 'campaign-root' },
          },
        });
        expect(rootOnly.view.topSessions).toEqual([
          expect.objectContaining({ kind: 'campaign', sessionCount: 1, unmeasuredSessions: 0 }),
        ]);
        const later = counted(requestFor('model', laterRange));
        expect(later.summary.unmeasuredSessions).toBe(3 + classifiers);
        expect(later.view.previousSummary).toMatchObject({ sessionCount: 3, unmeasuredSessions: 1 });
        const measured = counted(measuredOnly);
        expect(measured.summary).toMatchObject({ sessionCount: 2, unmeasuredSessions: 0 });
        expect(
          [...measured.view.topSessions, measured.view.records?.longest].map((item) => item?.unmeasuredSessions),
        ).toEqual([0, 0, 0]);
        const unmeasured = counted(unmeasuredOnly);
        expect(unmeasured.summary).toMatchObject({ sessionCount: 2, unmeasuredSessions: 2 });
        // The web Overview asks for the advanced view, which projects the stored rows purely: the counts survive
        // the stored row's round trip (no fallback model segment, the parent kept) on that path too.
        const advanced = overviewOf({ ...requestFor('model'), includeAdvanced: true });
        expect(advanced.summary).toMatchObject({
          sessionCount: fixtureRows.length,
          unmeasuredSessions: 3 + classifiers,
        });
        expect(
          advanced.view.topSessions.find(({ label: itemLabel }) => itemLabel === 'codex-campaign-root'),
        ).toMatchObject({ kind: 'campaign', sessionCount: 3 + classifiers, unmeasuredSessions: 1 + classifiers });
        const advancedLater = overviewOf({ ...requestFor('model', laterRange), includeAdvanced: true });
        expect(advancedLater.summary.unmeasuredSessions).toBe(3 + classifiers);
        expect(advancedLater.view.previousSummary).toMatchObject({ sessionCount: 3, unmeasuredSessions: 1 });
      } finally {
        database.close();
      }
    }

    // Tokens in cache read alone, on a model without a price, are tokens to price: every total holding them stays a
    // lower bound, on both engines.
    const cacheReadOnlyRow = collectedRow({
      cost: approximateApiCost,
      day: 2,
      harness: 'Claude Code',
      harnessKey: 'claude',
      model: 'unpriced-cache-model',
      name: 'cache-read-only-session',
      provider: 'Anthropic',
      tokens: { cr: 5, cw: 0, in: 0, out: 0 },
      usageUnavailable: false,
    });
    const cacheReadRows = [pricedRow, claudePromptHistoryRow, cacheReadOnlyRow];
    const cacheReadDirectory = await mkdtemp(path.join(tmpdir(), 'ai-usage-focused-cache-read-'));
    temporaryDirectories.add(cacheReadDirectory);
    const cacheReadPath = await publishFixture(cacheReadDirectory, cacheReadRows, support);
    const cacheReadDatabase = openServedFixture(cacheReadPath, 'revision-a');
    try {
      const request = requestFor('model');
      const overview = overviewView(executeFocusedReportQuery(cacheReadDatabase, 'overview', request));
      expect(overview).toEqual(projectFocusedOverview([...cacheReadRows], support, request));
      expect(overview.summary.priceMeasurement.state).toBe('partially measured');
      expect(groupStates(overview.view.executive.harnesses)).toEqual({
        'Claude Code': 'partially measured',
        Codex: 'measured',
      });
      const breakdownRequest = { query: request.query };
      const breakdown = breakdownOf(executeFocusedReportQuery(cacheReadDatabase, 'breakdown', breakdownRequest));
      expect(breakdown).toEqual(projectFocusedBreakdown([...cacheReadRows], support, breakdownRequest));
      expect(breakdownStates(breakdown)).toEqual({
        harnesses: { 'Claude Code': 'partially measured', Codex: 'measured' },
        harnessProviders: { '["Claude Code","Anthropic"]': 'partially measured', '["Codex","Codex API"]': 'measured' },
        models: { 'gpt-5.4': 'measured', 'unpriced-cache-model': 'partially measured', 'usage unavailable': 'zero' },
        projects: { 'ai usage machine a': 'partially measured', 'group:ai-usage': 'measured' },
        providers: { Anthropic: 'partially measured', 'Codex API': 'measured' },
      });
    } finally {
      cacheReadDatabase.close();
    }
  });

  test('never puts a campaign without any token counters on a value surface at a zero value, on both engines', async () => {
    // A Codex rollout without a usable token count (no `token_count` total) is collected with one zero-token model
    // segment and `usageUnavailable`, root and session-owned child alike: no fork its root covers, so both count.
    const zeroTokenSegment = [
      { costApprox: 0, costKnown: true, model: 'gpt-5.4', tokCr: 0, tokCw: 0, tokIn: 0, tokOut: 0 },
    ];
    const unmeasuredRoot = collectedRow({
      cost: approximateApiCost,
      day: 5,
      harness: 'Codex',
      harnessKey: 'codex',
      model: 'gpt-5.4',
      modelSegments: zeroTokenSegment,
      name: 'codex-unmeasured-root',
      provider: 'Codex API',
      tokens: NO_TOKENS,
      usageUnavailable: true,
    });
    const unmeasuredChild = collectedRow({
      cost: approximateApiCost,
      day: 5,
      harness: 'Codex',
      harnessKey: 'codex',
      model: 'gpt-5.4',
      modelSegments: zeroTokenSegment,
      name: 'codex-unmeasured-child',
      parentSourceSessionId: 'codex-unmeasured-root',
      provider: 'Codex API',
      tokens: NO_TOKENS,
      usageUnavailable: true,
    });
    /** A measured classifier review of that campaign, a day later: a July 5 range hides it but rolls it up. */
    const measuredClassifier = collectedRow({
      cost: approximateApiCost,
      day: 6,
      harness: 'Codex',
      harnessKey: 'codex',
      model: 'gpt-5.4',
      name: 'codex-measured-classifier',
      origin: 'classifier',
      provider: 'Codex API',
      rootSourceSessionId: 'codex-unmeasured-root',
      tokens: { cr: 10, cw: 0, in: 30, out: 20 },
      usageUnavailable: false,
    });
    const requestFor = (range: FocusedOverviewRequest['query']['range'], includeAdvanced: boolean) => ({
      includeAdvanced,
      query: { ...overviewRequest.query, range },
      timeline: { dimension: 'campaign' as const, granularity: 'day' as const },
    });
    const fifthOfJuly = { from: '2026-07-05T00:00:00.000Z', to: '2026-07-05T23:59:59.999Z' };
    const allTime = { from: null, to: null };
    const withoutClassifier = [codexCampaignRoot, codexChildWithoutUsage, unmeasuredRoot, unmeasuredChild];
    for (const fixtureRows of [withoutClassifier, [...withoutClassifier, measuredClassifier]]) {
      const revisionDirectory = await mkdtemp(path.join(tmpdir(), 'ai-usage-focused-unmeasured-campaign-'));
      temporaryDirectories.add(revisionDirectory);
      const dbPath = await publishFixture(revisionDirectory, fixtureRows, support);
      const overviewOf = (request: FocusedOverviewRequest) => {
        const connection = openServedFixture(dbPath, 'revision-a');
        try {
          const overview = executeFocusedReportQuery(connection, 'overview', request);
          if (!('view' in overview)) {
            throw new Error('The focused Overview query must return an Overview result');
          }
          expect(overview).toEqual(projectFocusedOverview([...fixtureRows], support, request));
          return overview;
        } finally {
          connection.close();
        }
      };
      for (const includeAdvanced of [false, true]) {
        const unmeasured = overviewOf(requestFor(fifthOfJuly, includeAdvanced));
        expect(unmeasured.summary).toMatchObject({ sessionCount: 2, totalCost: 0, unmeasuredSessions: 2 });
        const allUnmeasured = { costKnown: true, kind: 'campaign', sessionCount: 2, unmeasuredSessions: 2 };
        if (fixtureRows === withoutClassifier) {
          // Its known zero (zero-token segments are priced, #176) keeps it off the Top sessions and the Top session
          // card, which both take only items above zero. Only the Longest session card can hold it, without a value.
          expect(unmeasured.view.topSessions).toEqual([]);
          expect(unmeasured.view.records?.topCost).toBeNull();
          expect(unmeasured.view.records?.longest).toMatchObject({ ...allUnmeasured, costApprox: 0 });
          expect(overviewOf(requestFor(allTime, includeAdvanced)).view.topSessions.map(({ label }) => label)).toEqual([
            'codex-campaign-root',
          ]);
        } else {
          // The one route to a value beside "2 of 2": a measured classifier review the range hides rolls into the
          // campaign's value but not into its sessions. That value is measured, not a zero for the unknown.
          expect(unmeasured.view.topSessions).toEqual([expect.objectContaining(allUnmeasured)]);
          expect(unmeasured.view.topSessions[0]?.costApprox).toBe(measuredClassifier.costApprox);
          expect(measuredClassifier.costApprox).toBeGreaterThan(0);
        }

        // A mixed campaign keeps its measured root's figure as a known value beside its one unmeasured child.
        const mixed = overviewOf(requestFor(allTime, includeAdvanced)).view.topSessions.find(
          ({ label }) => label === 'codex-campaign-root',
        );
        expect(mixed).toMatchObject({ costKnown: true, kind: 'campaign', sessionCount: 2, unmeasuredSessions: 1 });
        expect(mixed?.costApprox).toBe(codexCampaignRoot.costApprox);
        expect(codexCampaignRoot.costApprox).toBeGreaterThan(0);
      }
    }
  });

  test('keeps two machines reporting the same campaign session ids as two Overview campaigns', async () => {
    // Machine identity is part of the storage primary key while collector session ids are not
    // machine-scoped. The Overview campaign lookup memoizes by `campaign_key`, so a key that
    // was not machine-scoped would serve one machine's aggregate for the other's item.
    const sharedCampaignRows: SerializedRow[] = ['machine-a', 'machine-b'].flatMap((machineId) => {
      const [rootCost, childCost] = machineId === 'machine-a' ? [3, 4] : [11, 13];
      return [
        {
          ...row(`${machineId}-root`, 3, rootCost),
          source: {
            harnessKey: 'codex',
            machineId,
            machineLabel: machineId,
            rootSourceSessionId: 'shared-root',
            sourceSessionId: 'shared-root',
          },
        },
        {
          ...row(`${machineId}-child`, 4, childCost),
          source: {
            harnessKey: 'codex',
            machineId,
            machineLabel: machineId,
            parentSourceSessionId: 'shared-root',
            rootSourceSessionId: 'shared-root',
            sourceSessionId: 'shared-child',
          },
        },
      ];
    });
    const revisionDirectory = await mkdtemp(path.join(tmpdir(), 'ai-usage-focused-two-machine-'));
    temporaryDirectories.add(revisionDirectory);
    const database = openServedFixture(
      await publishFixture(revisionDirectory, sharedCampaignRows, support),
      'revision-a',
    );
    const request: FocusedOverviewRequest = {
      includeAdvanced: false,
      query: { ...overviewRequest.query, range: { from: null, to: null } },
      timeline: { dimension: 'campaign', granularity: 'day' },
    };
    try {
      const overview = executeFocusedReportQuery(database, 'overview', request);
      if (!('view' in overview)) {
        throw new Error('The focused Overview query must return an Overview result');
      }
      const campaignItems = overview.view.topSessions.filter((item) => item.kind === 'campaign');

      expect(campaignItems.map((item) => item.row.campaignKey).sort()).toEqual([
        'machine-a:codex:shared-root',
        'machine-b:codex:shared-root',
      ]);
      // Different per-machine totals make an accidental memoization collision observable.
      expect(Object.fromEntries(campaignItems.map((item) => [item.row.campaignKey, item.sessionCount]))).toEqual({
        'machine-a:codex:shared-root': 2,
        'machine-b:codex:shared-root': 2,
      });
      expect(Object.fromEntries(campaignItems.map((item) => [item.row.campaignKey, item.costApprox]))).toEqual({
        'machine-a:codex:shared-root': 7,
        'machine-b:codex:shared-root': 24,
      });
      expect(new Set(campaignItems.map((item) => item.row.rowId)).size).toBe(2);
      expect(overview.summary.sessionCount).toBe(4);
      expect(overview).toEqual(projectFocusedOverview(sharedCampaignRows, support, request));
    } finally {
      database.close();
    }
  });

  test('orders equal model aggregates deterministically across pure and SQLite projections', async () => {
    const tieRows = [
      { ...row('z-row', 1, 1), model: 'z-model' },
      { ...row('a-row', 1, 1), model: 'a-model' },
      { ...row('accent-row', 1, 1), model: 'ä-model' },
    ];
    const revisionDirectory = await mkdtemp(path.join(tmpdir(), 'ai-usage-focused-model-ties-'));
    temporaryDirectories.add(revisionDirectory);
    const database = openServedFixture(await publishFixture(revisionDirectory, tieRows, support), 'revision-a');
    const request: FocusedOverviewRequest = {
      includeAdvanced: false,
      query: { ...overviewRequest.query, range: { from: null, to: null } },
      timeline: { dimension: 'model', granularity: 'day' },
    };
    const breakdownRequest = { query: request.query };
    try {
      const overview = executeFocusedReportQuery(database, 'overview', request);
      const breakdown = executeFocusedReportQuery(database, 'breakdown', breakdownRequest);

      expect('view' in overview ? overview.view.executive.models.map(({ key }) => key) : []).toEqual([
        'a-model',
        'z-model',
        'ä-model',
      ]);
      expect(overview).toEqual(projectFocusedOverview(tieRows, support, request));
      expect(breakdown).toEqual(projectFocusedBreakdown(tieRows, support, breakdownRequest));
      expect('timeline' in overview ? overview.timeline?.series.map(({ key }) => key) : []).toEqual([
        'a-model',
        'z-model',
        'ä-model',
      ]);
      expect('groups' in breakdown ? breakdown.groups.models.map(({ key }) => key) : []).toEqual([
        'a-model',
        'z-model',
        'ä-model',
      ]);
    } finally {
      database.close();
    }
  });

  test('bounds SQLite executive groups and combines the complete harness remainder into Other', async () => {
    const fixtureRows: SerializedRow[] = [6, 5, 4, 3, 2].map((cost) => ({
      ...row(`harness-${cost}`, cost, cost),
      harness: `Harness ${cost}`,
      model: `model-${cost}`,
    }));
    fixtureRows.push({
      ...row('reserved-harness', 1, 1),
      costKnown: false,
      harness: '__ai_usage_other__',
      model: 'model-1',
      modelSegments: [
        {
          costApprox: 1,
          costKnown: true,
          model: 'model-1',
          tokCr: 0,
          tokCw: 0,
          tokIn: 1,
          tokOut: 0,
        },
        {
          costApprox: 0,
          costKnown: false,
          model: 'unpriced-other',
          tokCr: 1,
          tokCw: 1,
          tokIn: 0,
          tokOut: 1,
        },
      ],
      models: ['model-1', 'unpriced-other'],
    });
    const revisionDirectory = await mkdtemp(path.join(tmpdir(), 'ai-usage-focused-executive-bounds-'));
    temporaryDirectories.add(revisionDirectory);
    const database = openServedFixture(await publishFixture(revisionDirectory, fixtureRows, support), 'revision-a');
    const request: FocusedOverviewRequest = {
      includeAdvanced: false,
      query: { ...overviewRequest.query, range: { from: null, to: null } },
      timeline: { dimension: 'model', granularity: 'day' },
    };
    try {
      const overview = executeFocusedReportQuery(database, 'overview', request);
      if (!('view' in overview)) {
        throw new Error('The executive bounds fixture must return an Overview result');
      }

      expect(overview.view.executive.harnesses.slice(0, 4).map(({ key }) => key)).toEqual([
        'Harness 6',
        'Harness 5',
        'Harness 4',
        'Harness 3',
      ]);
      expect(overview.view.executive.harnesses[4]).toEqual({
        key: '___ai_usage_other__',
        label: 'Other',
        priceMeasurement: { knownCost: 3, state: 'partially measured', unpricedFreshTokens: 2 },
        processedTokens: 12,
        sessions: 2,
        total: 3,
        unmeasuredSessions: 0,
      });
      expect(overview.view.executive.models.map(({ key }) => key)).toEqual([
        'model-6',
        'model-5',
        'model-4',
        'model-3',
        'model-2',
      ]);
      expect(overview.view.executive.models.some(({ label }) => label === 'Other')).toBe(false);
      expect(overview).toEqual(projectFocusedOverview(fixtureRows, support, request));
    } finally {
      database.close();
    }
  });

  test('returns mandatory empty SQLite executive groups when filters match no sessions', async () => {
    const { database } = await fixture();
    const request: FocusedOverviewRequest = {
      includeAdvanced: false,
      query: {
        ...overviewRequest.query,
        filters: { ...overviewRequest.query.filters, harness: ['Missing Harness'] },
        range: { from: null, to: null },
      },
      timeline: { dimension: 'model', granularity: 'day' },
    };
    try {
      const overview = executeFocusedReportQuery(database, 'overview', request);

      expect('view' in overview ? overview.view.executive : null).toEqual({ harnesses: [], models: [] });
      expect(overview).toEqual(projectFocusedOverview(rows, support, request));
    } finally {
      database.close();
    }
  });

  test('filters legacy multi-model sessions by observed models without inventing attribution', async () => {
    const legacyMultiModelRow: SerializedRow = {
      ...row('legacy-multi-model', 3, 6),
      model: 'gpt-5.4',
      models: ['gpt-5.4', 'claude-opus-4-6'],
    };
    const fixtureRows = [legacyMultiModelRow];
    const revisionDirectory = await mkdtemp(path.join(tmpdir(), 'ai-usage-focused-observed-models-'));
    temporaryDirectories.add(revisionDirectory);
    const database = openServedFixture(
      await publishFixture(revisionDirectory, fixtureRows, support, 'revision-legacy-models'),
      'revision-legacy-models',
    );
    try {
      for (const model of ['gpt-5.4', 'claude-opus-4-6']) {
        const breakdownRequest = {
          query: {
            filters: { fields: { model }, harness: [], machine: [], query: '' },
            range: { from: null, to: null },
            revision: 'revision-legacy-models',
          },
        };
        const breakdown = executeFocusedReportQuery(database, 'breakdown', breakdownRequest);
        expect(breakdown).toEqual(projectFocusedBreakdown(fixtureRows, support, breakdownRequest));
        if (!('groups' in breakdown)) {
          throw new Error('The legacy multi-model query must return Breakdown groups');
        }
        expect(breakdown.groups.models.map(({ key, sessions }) => ({ key, sessions }))).toEqual([
          { key: '(multi-model, unsegmented)', sessions: 1 },
        ]);
      }
    } finally {
      database.close();
    }
  });

  test('reports exact support omissions while enforcing the frozen bootstrap byte budget', async () => {
    const revisionDirectory = await mkdtemp(path.join(tmpdir(), 'ai-usage-focused-support-'));
    temporaryDirectories.add(revisionDirectory);
    const scopedRows = Array.from({ length: 205 }, (_, index) => {
      const base = row(`scope-${index}`, (index % 4) + 1, 1);
      return {
        ...base,
        harness: `Harness ${index}`,
        provider: `Provider ${index}`,
        source: {
          harnessKey: `harness-${index}`,
          machineId: `machine-${index}`,
          machineLabel: `Machine ${index}`,
          rootSourceSessionId: `scope-${index}`,
          sourceSessionId: `scope-${index}`,
        },
      };
    });
    const oversizedText = 'x'.repeat(8000);
    const oversizedSupport: FocusedReportSupport = {
      ...support,
      datasets: {
        providerStatus: {
          generatedAt: support.generatedAt,
          providers: Array.from({ length: 150 }, (_, index) => ({
            generatedAt: support.generatedAt,
            key: `provider-${index}`,
            label: `Provider ${index}`,
            source: 'manual' as const,
            state: 'ok' as const,
            warnings: [oversizedText],
            windows: [],
          })),
          schemaVersion: 1,
        },
      },
      filters: { ...support.filters, project: oversizedText },
      warnings: Array.from({ length: 150 }, (_, index) => ({ message: `${index}:${oversizedText}` })),
    };
    const database = openServedFixture(
      await publishFixture(revisionDirectory, scopedRows, oversizedSupport),
      'revision-a',
    );
    try {
      const trace: string[] = [];
      const result = executeFocusedReportQuery(database, 'support', { revision: 'revision-a' }, ({ sql }) =>
        trace.push(sql),
      );
      if (!('truncation' in result)) {
        throw new Error('The focused support query must return support truncation metadata');
      }
      expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(512 * 1024);
      expect(result.filterOptions.truncated).toBe(true);
      expect(result.truncation.filterProjectOmitted).toBe(1);
      expect(result.truncation.harnessOptionsOmitted).toBe(105);
      expect(result.truncation.machineOptionsOmitted).toBe(105);
      expect(result.truncation.providerRowsOmitted).toBe(105);
      expect(result.truncation.providerStatusesOmitted).toBeGreaterThan(0);
      expect(result.truncation.warningsOmitted).toBeGreaterThan(0);
      expect(trace.some((sql) => sql.includes('source_row_json'))).toBe(false);
      expect(trace.filter((sql) => sql.includes('row_json')).every((sql) => sql.includes('LIMIT 100'))).toBe(true);
    } finally {
      database.close();
    }
  });

  test('keeps 50,000-row date-filtered focused reads column-driven and inside frozen result budgets', async () => {
    const revisionDirectory = await mkdtemp(path.join(tmpdir(), 'ai-usage-focused-maximum-'));
    temporaryDirectories.add(revisionDirectory);
    const maximumRows = Array.from({ length: 50_000 }, (_, index) => ({
      ...row(`audit-${REPORT_AUDIT_FIXTURE_SEED}-${index}`, (index % 4) + 1, (index % 1000) / 100),
      project: `project-${index}`,
      projectGroupId: `group:project-${index}`,
    }));
    const maximumSupport = {
      ...support,
      analytics: { ...support.analytics, sessionCount: maximumRows.length },
    };
    const database = openServedFixture(
      await publishFixture(revisionDirectory, maximumRows, maximumSupport, 'audit-revision'),
      'audit-revision',
    );
    try {
      const request: FocusedOverviewRequest = {
        includeAdvanced: false,
        includeCounterCoverage: true,
        query: {
          filters: { fields: {}, harness: [], machine: [], query: '' },
          range: { from: '2026-07-01T00:00:00.000Z', to: '2026-07-04T23:59:59.999Z' },
          revision: 'audit-revision',
        },
        timeline: { dimension: 'harness', granularity: 'day' },
      };
      const overviewTrace: string[] = [];
      const overview = executeFocusedReportQuery(database, 'overview', request, ({ sql }) => overviewTrace.push(sql));
      // Gate G1 (ADR 0118): the Overview reads a stored source row only inside the root-owned fork candidate guard,
      // which parses it for Codex fork candidates alone; every other column read stays column-driven.
      const candidateSql = rootOwnedForkCandidateSql();
      expect(overviewTrace.some((sql) => sql.includes(candidateSql))).toBe(true);
      expect(overviewTrace.some((sql) => sql.split(candidateSql).join('').includes('source_row_json'))).toBe(false);
      expect(overviewTrace.some((sql) => sql.includes('LIMIT 50001'))).toBe(false);
      expect(Buffer.byteLength(JSON.stringify(overview))).toBeLessThanOrEqual(MAX_OVERVIEW_REFRESH_BYTES);
      if (!('summary' in overview)) {
        throw new Error('The maximum focused query fixture must return an Overview result');
      }
      expect(overview.summary.sessionCount).toBe(maximumRows.length);
      expect(overview.view.executive.harnesses.length).toBeLessThanOrEqual(5);
      expect(overview.view.executive.models.length).toBeLessThanOrEqual(5);

      const breakdownTrace: string[] = [];
      const breakdown = executeFocusedReportQuery(database, 'breakdown', { query: request.query }, ({ sql }) =>
        breakdownTrace.push(sql),
      );
      // Gate G1 (ADR 0118): no presentation row, and a stored source row only inside the candidate guard.
      expect(breakdownTrace.some((sql) => sql.includes(candidateSql))).toBe(true);
      expect(breakdownTrace.some((sql) => sql.split(candidateSql).join('').includes('row_json'))).toBe(false);
      expect(Buffer.byteLength(JSON.stringify(breakdown))).toBeLessThanOrEqual(MAX_BREAKDOWN_REFRESH_BYTES);
      if (!('groups' in breakdown)) {
        throw new Error('The maximum focused query fixture must return a Breakdown result');
      }
      expect(breakdown.groups.projects).toHaveLength(maximumRows.length);
    } finally {
      database.close();
    }
  }, 180_000);

  test('runs through the revision-keyed durable query and strict result parser', async () => {
    const { database } = await fixture();
    const result = executeFocusedReportQuery(database, 'overview', overviewRequest);
    database.close();

    expect(parseFocusedReportQueryResult('overview', result, overviewRequest)).toEqual(
      projectFocusedOverview(rows, support, overviewRequest),
    );
  });
});

test('observatory joint distribution uses all matching canonical rows and keeps its own request identity', async () => {
  const { database } = await fixture();
  try {
    const request = { query: overviewRequest.query, includeObservatory: true as const };
    const result = executeFocusedReportQuery(database, 'breakdown', request);
    expect(result).toEqual(projectFocusedBreakdown(rows, support, request));
    expect(result).toEqual(parseFocusedReportQueryResult('breakdown', result, request));
    expect(result).not.toHaveProperty('rows');
    expect(() => parseFocusedReportQueryResult('breakdown', result, { query: request.query })).toThrow();
    const ordinary = executeFocusedReportQuery(database, 'breakdown', { query: request.query });
    expect(ordinary).not.toHaveProperty('tokenFlow');
  } finally {
    database.close();
  }
});
