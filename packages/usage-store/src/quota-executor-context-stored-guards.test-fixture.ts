/**
 * Store cases of the stored provider quota, executor observation and served local context guards (plan 148,
 * packet E2): a valid row is written through the store's own writer, then one column is rewritten (the store's
 * CHECK constraints set aside, as an older or damaged store could hold it) and the row is read back through the
 * store's reads. Each outcome is the digest of the exact value read (the skipped count included), or the read
 * failure's reason and the message of its cause. The failure policies are pinned with them: a quota or executor
 * row that fails its guard is counted in `skipped`; a served local context that fails fails the read.
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { FocusedReportSupport } from '@ai-usage/report-core/focused-report-query';
import type { ProviderQuotaObservation } from '@ai-usage/report-core/provider-quota';
import { Effect, Result } from 'effect';
import {
  queryLatestExecutorObservations,
  queryLatestProviderQuotaObservations,
  queryProviderQuotaObservations,
  queryServedReportRevisionLocalSnapshot,
  queryServedReportRevisionPortableConfig,
  type UsageStoreError,
} from './reader';
import {
  importLocalRows,
  importProviderQuotaBatch,
  initializeUsageStore,
  publishServedReportRevision,
  queryExecutorObservationHistory,
  updateUsageMachineLabel,
} from './writer';

const AT = '2026-07-01T10:00:00.000Z';
const LATER = '2026-07-01T12:00:00.000Z';
const FINGERPRINT = 'a'.repeat(16);

/** A text that keeps apart what `JSON.stringify` merges: `undefined` keys, holes, `-0`. */
const describeValue = (value: unknown): string => {
  if (value === undefined) {
    return 'undefined';
  }
  if (typeof value === 'number') {
    return Object.is(value, -0) ? '-0' : String(value);
  }
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const items: string[] = [];
    for (let index = 0; index < value.length; index += 1) {
      items.push(Object.hasOwn(value, index) ? describeValue(value[index]) : '<hole>');
    }
    return `[${items.join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .map((key) => `${JSON.stringify(key)}:${describeValue(record[key])}`)
    .join(',')}}`;
};

const digest = (value: unknown): string => createHash('sha256').update(describeValue(value)).digest('hex').slice(0, 24);

/** The value read, or the failure's reason and the message of its cause (never the store path). */
const outcomeOf = async (effect: Effect.Effect<unknown, UsageStoreError>): Promise<string> => {
  const result = await Effect.runPromise(Effect.result(effect));
  if (Result.isSuccess(result)) {
    return `read ${digest(result.success)}`;
  }
  const cause = result.failure.cause;
  return `failed ${result.failure.reason}: ${cause instanceof Error ? `${cause.constructor.name}: ${cause.message}` : String(cause)}`;
};

type Row = Record<string, unknown>;

const planterFor = (dbPath: string): Database => {
  const planter = new Database(dbPath);
  planter.exec('PRAGMA ignore_check_constraints = ON');
  planter.exec('PRAGMA foreign_keys = OFF');
  return planter;
};

const setColumns = (planter: Database, table: string, columns: Row, where: string, ...params: unknown[]): void => {
  const names = Object.keys(columns);
  planter
    .query(`UPDATE ${table} SET ${names.map((name) => `${name} = ?`).join(', ')} WHERE ${where}`)
    .run(...(Object.values(columns) as never[]), ...(params as never[]));
};

// --- Provider quota observations -------------------------------------------------------------------------

const quotaObservation = (machineId: string): ProviderQuotaObservation => ({
  accountScope: FINGERPRINT,
  machineId,
  machineLabel: 'Machine',
  observedAt: AT,
  plan: 'pro',
  providerGeneratedAt: null,
  providerKey: 'codex',
  providerLabel: 'Codex',
  source: { confidence: 'authoritative', key: 'codex-app-server', mode: 'poll' },
  state: 'ok',
  windows: [
    {
      blocked: false,
      group: '5h',
      id: 'primary',
      label: '5h',
      limitSeconds: 18_000,
      remainingPercent: 60,
      resetsAt: LATER,
      scope: 'provider',
      usedPercent: 40,
    },
    {
      blocked: true,
      group: null,
      id: 'secondary',
      label: 'Weekly',
      limitSeconds: null,
      remainingPercent: null,
      resetsAt: null,
      scope: 'model',
      usedPercent: null,
    },
  ],
});

/** One rewrite of the stored observation (`observation`) or of its `primary` window (`window`). */
interface QuotaCase {
  readonly name: string;
  readonly observation?: Row;
  readonly window?: Row;
}

const quotaCases: readonly QuotaCase[] = [
  { name: 'unchanged' },
  { name: 'unscoped', observation: { account_scope: null } },
  { name: 'empty account scope', observation: { account_scope: '' } },
  { name: 'blank account scope', observation: { account_scope: '   ' } },
  { name: 'no machine label', observation: { machine_label: null } },
  { name: 'empty machine label', observation: { machine_label: '' } },
  { name: 'no plan', observation: { plan: null } },
  { name: 'blank provider label', observation: { provider_label: '  ' } },
  { name: 'padded provider label', observation: { provider_label: ' Codex ' } },
  { name: 'empty provider label', observation: { provider_label: '' } },
  { name: 'blank source key', observation: { source_key: ' ' } },
  { name: 'unknown source mode', observation: { source_mode: 'stream' } },
  { name: 'unknown source confidence', observation: { source_confidence: 'guessed' } },
  ...['ok', 'partial', 'auth-required', 'unsupported', 'stale', 'error', 'unknown'].map(
    (state): QuotaCase => ({ name: `state ${state}`, observation: { state } }),
  ),
  { name: 'canonical provider time', observation: { provider_generated_at: LATER } },
  { name: 'non-canonical provider time', observation: { provider_generated_at: '2026-07-01T12:00:00Z' } },
  { name: 'unreadable provider time', observation: { provider_generated_at: 'later' } },
  { name: 'non-canonical first observation', observation: { first_observed_at: '2026-07-01T10:00:00Z' } },
  { name: 'blank window id', window: { provider_window_id: ' ' } },
  { name: 'padded window id', window: { provider_window_id: ' primary ' } },
  { name: 'window id with a lone surrogate', window: { provider_window_id: '\uD800:primary' } },
  { name: 'blank window label', window: { label: '  ' } },
  { name: 'blank window group', window: { semantic_group: ' ' } },
  { name: 'unknown window scope', window: { scope: 'account' } },
  { name: 'window used at 100', window: { used_percent: 100 } },
  { name: 'window used over 100', window: { used_percent: 100.5 } },
  { name: 'window remaining below 0', window: { remaining_percent: -1 } },
  { name: 'window limit 0', window: { limit_seconds: 0 } },
  { name: 'window limit negative', window: { limit_seconds: -5 } },
  { name: 'window limit as text', window: { limit_seconds: 'long' } },
  { name: 'window reset non-canonical', window: { reset_at: '2026-07-01T14:00:00+02:00' } },
  { name: 'window reset unreadable', window: { reset_at: 'soon' } },
  { name: 'window blocked as 2', window: { blocked: 2 } },
];

const quotaOutcomes = async (dbPath: string): Promise<Record<string, string>> => {
  const outcomes: Record<string, string> = {};
  for (const [index, quotaCase] of quotaCases.entries()) {
    const machineId = `quota-machine-${index}`;
    await Effect.runPromise(
      importProviderQuotaBatch({
        checkpointUpdates: [],
        dbPath,
        items: [{ observation: quotaObservation(machineId), sourceEventKey: `event-${index}` }],
      }),
    );
    const planter = planterFor(dbPath);
    try {
      const { id } = planter
        .query('SELECT id FROM provider_quota_observations WHERE machine_id = ?')
        .get(machineId) as { id: number };
      if (quotaCase.observation !== undefined) {
        setColumns(planter, 'provider_quota_observations', quotaCase.observation, 'id = ?', id);
      }
      // The latest head follows its observation, as the writer keeps it, so the latest read reaches the guard.
      planter
        .query(
          `UPDATE provider_quota_latest_heads SET
             account_scope_key = (SELECT COALESCE(account_scope, '') FROM provider_quota_observations WHERE id = ?),
             first_observed_at = (SELECT first_observed_at FROM provider_quota_observations WHERE id = ?),
             confidence_rank = (SELECT CASE source_confidence WHEN 'authoritative' THEN 0 WHEN 'derived' THEN 1 ELSE 2 END
                                FROM provider_quota_observations WHERE id = ?)
           WHERE observation_id = ?`,
        )
        .run(id, id, id, id);
      if (quotaCase.window !== undefined) {
        setColumns(
          planter,
          'provider_quota_windows',
          quotaCase.window,
          'observation_id = ? AND provider_window_id = ?',
          id,
          'primary',
        );
      }
    } finally {
      planter.close();
    }
    outcomes[`quota history | ${quotaCase.name}`] = await outcomeOf(
      queryProviderQuotaObservations({
        dbPath,
        from: '2026-01-01T00:00:00.000Z',
        machineId,
        to: '2027-01-01T00:00:00.000Z',
      }),
    );
    outcomes[`quota latest | ${quotaCase.name}`] = await outcomeOf(
      queryLatestProviderQuotaObservations({ dbPath, machineId }),
    );
  }
  return outcomes;
};

// --- Executor observations -------------------------------------------------------------------------------

const executorRow = (machineId: string): Row => ({
  account_fingerprint: FINGERPRINT,
  auth_evidence: 'codex login status exit 0',
  auth_method: 'chatgpt',
  auth_state: 'logged-in',
  binary_path: '/usr/local/bin/codex',
  harness: 'codex',
  machine_id: machineId,
  observed_at: AT,
  outcome: 'observed',
  version: 'codex-cli 1.0.0',
});

const executorCases: readonly (readonly [name: string, columns: Row])[] = [
  ['unchanged', {}],
  ['claude-code harness', { harness: 'claude-code' }],
  ['unknown harness', { harness: 'cursor' }],
  ...['logged-in', 'logged-out', 'unknown', 'expired'].map(
    (state) => [`auth state ${state}`, { auth_state: state }] as const,
  ),
  ...['observed', 'unavailable', 'timeout', 'invalid', 'crashed'].map(
    (outcome) => [`outcome ${outcome}`, { outcome }] as const,
  ),
  ['no auth method', { auth_method: null }],
  ['blank auth method', { auth_method: '  ' }],
  ['auth method at its bound', { auth_method: 'm'.repeat(64) }],
  ['auth method over its bound', { auth_method: 'm'.repeat(65) }],
  ['no fingerprint', { account_fingerprint: null }],
  ['uppercase fingerprint', { account_fingerprint: 'A'.repeat(16) }],
  ['short fingerprint', { account_fingerprint: 'a'.repeat(15) }],
  ['no binary path', { binary_path: null }],
  ['blank binary path', { binary_path: ' ' }],
  ['binary path with a control character', { binary_path: '/bin/\u0007codex' }],
  ['no version', { version: null }],
  ['version over its bound', { version: 'v'.repeat(257) }],
  ['blank evidence', { auth_evidence: ' ' }],
  ['evidence at its bound', { auth_evidence: 'e'.repeat(256) }],
  ['observed with an offset', { observed_at: '2026-07-01T12:00:00+02:00' }],
  ['observed without milliseconds', { observed_at: '2026-07-01T10:00:00Z' }],
  ['observed unreadable', { observed_at: 'yesterday' }],
  ['observed as a number', { observed_at: 1_700_000_000_000 }],
];

const executorOutcomes = async (dbPath: string): Promise<Record<string, string>> => {
  const planter = planterFor(dbPath);
  try {
    for (const [index, [, columns]] of executorCases.entries()) {
      const row = { ...executorRow(`executor-machine-${index}`), ...columns };
      const names = Object.keys(row);
      planter
        .query(`INSERT INTO executor_observations (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
        .run(...(Object.values(row) as never[]));
    }
  } finally {
    planter.close();
  }
  const outcomes: Record<string, string> = {};
  for (const [index, [name]] of executorCases.entries()) {
    const machineId = `executor-machine-${index}`;
    outcomes[`executor latest | ${name}`] = await outcomeOf(queryLatestExecutorObservations({ dbPath, machineId }));
    outcomes[`executor history | ${name}`] = await outcomeOf(queryExecutorObservationHistory({ dbPath, machineId }));
  }
  return outcomes;
};

// --- Served report local context -------------------------------------------------------------------------

const MACHINE = { id: 'served-machine', label: 'Served Machine' };

const support = (): FocusedReportSupport => ({
  analytics: {
    averageDurationMs: null,
    byHarness: [],
    byModel: [],
    byProvider: [],
    costPer100Lines: null,
    durationMs: 0,
    durationRows: 0,
    lineCount: 0,
    linesA: 0,
    linesD: 0,
    meanCost: 0,
    medianCost: 0,
    pricedCount: 0,
    recentSessions: 0,
    sessionCount: 0,
    tools: 0,
    totalCost: 0,
    turns: 0,
    unpricedCount: 0,
  },
  filters: { limit: null, minTokens: 0, project: null, since: null, sort: 'date' },
  generatedAt: '2026-07-29T12:00:00.000Z',
  machineFreshness: {
    kind: 'available',
    machines: [{ id: MACHINE.id, label: MACHINE.label, lastSeenAt: '2026-07-29T12:00:00.000Z' }],
    observedAt: '2026-07-29T12:00:00.000Z',
    omittedMachines: 0,
    skippedRows: 0,
  },
  omittedRows: 0,
  timeZone: 'UTC',
});

const ALIASES = [{ match: ['alpha', 'alpha-*'], name: 'Alpha' }];
const GROUPS = [
  { id: 'group-a', name: 'Group A', sources: [{ machineId: MACHINE.id, project: 'alpha' }] },
  {
    id: 'group-b',
    name: 'Group B',
    sources: [
      { gitRemote: 'github.com/acme/beta', machineId: 'other-machine' },
      { machineId: 'other-machine', sourcePath: '/work/gamma' },
    ],
  },
];

const publish = (dbPath: string, revision: string, projectAliases: unknown, projectGroupConfigs: unknown) =>
  publishServedReportRevision({
    assemble: () => ({
      configFingerprint: 'c'.repeat(64),
      generatedAt: '2026-07-29T12:00:00.000Z',
      projectAliases: projectAliases as never,
      projectGroupConfigs: projectGroupConfigs as never,
      rows: [],
      sourceAuthorities: [],
      support: support(),
    }),
    dbPath,
    now: 1000,
    revision,
    ttlMs: 300_000,
  });

/** Local contexts written over a published one: the parsed JSON a damaged or older store could hold. */
const contextCases = (): readonly (readonly [name: string, context: unknown])[] => {
  const context = (overrides: Row): Row => ({
    machine: { ...MACHINE },
    projectAliases: ALIASES,
    projectGroupConfigs: GROUPS,
    ...overrides,
  });
  return [
    ['as published', context({})],
    [
      'keys in another order',
      { projectGroupConfigs: GROUPS, projectAliases: ALIASES, machine: { label: MACHINE.label, id: MACHINE.id } },
    ],
    ['no alias and no group', context({ projectAliases: [], projectGroupConfigs: [] })],
    ['an unknown key', context({ extra: 1 })],
    ['an own __proto__ key', JSON.parse(`{"__proto__":{},${JSON.stringify(context({})).slice(1)}`)],
    ['no machine', Object.fromEntries(Object.entries(context({})).filter(([key]) => key !== 'machine'))],
    ['a machine with an unknown key', context({ machine: { ...MACHINE, extra: 1 } })],
    ['a machine with an empty id', context({ machine: { id: '', label: MACHINE.label } })],
    ['a machine with an empty label', context({ machine: { id: MACHINE.id, label: '' } })],
    ['a machine with a numeric label', context({ machine: { id: MACHINE.id, label: 7 } })],
    ['another machine', context({ machine: { id: 'other-machine', label: MACHINE.label } })],
    ['a machine as a list', context({ machine: [MACHINE.id, MACHINE.label] })],
    ['aliases not a list', context({ projectAliases: {} })],
    ['an alias with an empty name', context({ projectAliases: [{ match: ['alpha'], name: '' }] })],
    ['an alias with a blank name', context({ projectAliases: [{ match: ['alpha'], name: ' ' }] })],
    ['an alias with no pattern', context({ projectAliases: [{ match: [], name: 'Alpha' }] })],
    ['an alias with an empty pattern', context({ projectAliases: [{ match: [''], name: 'Alpha' }] })],
    ['an alias with an unknown key', context({ projectAliases: [{ ...ALIASES[0], extra: 1 }] })],
    ['an alias as a list', context({ projectAliases: [['alpha']] })],
    ['an alias that is null', context({ projectAliases: [null] })],
    ['groups not a list', context({ projectGroupConfigs: null })],
    ['a group with an unknown key', context({ projectGroupConfigs: [{ ...GROUPS[0], color: 'red' }] })],
    [
      'a group selector with an unknown key',
      context({ projectGroupConfigs: [{ ...GROUPS[0], sources: [{ owner: 'x', project: 'alpha' }] }] }),
    ],
    ['a group with no source', context({ projectGroupConfigs: [{ ...GROUPS[0], sources: [] }] })],
    ['a group with an empty selector', context({ projectGroupConfigs: [{ ...GROUPS[0], sources: [{}] }] })],
    ['a group selector with a null source', context({ projectGroupConfigs: [{ ...GROUPS[0], sources: [null] }] })],
    ['duplicate group ids', context({ projectGroupConfigs: [GROUPS[0], { ...GROUPS[1], id: 'group-a' }] })],
    [
      'overlapping groups',
      context({ projectGroupConfigs: [GROUPS[0], { ...GROUPS[1], sources: [{ project: 'ALPHA' }] }] }),
    ],
    ['a group that is null', context({ projectGroupConfigs: [null] })],
    ['a context that is a list', [context({})]],
    ['a context that is null', null],
  ];
};

/** Captures given to the publication, which checks them with the same parser before it writes. */
const publicationCases: readonly (readonly [name: string, aliases: unknown, groups: unknown])[] = [
  ['as published', ALIASES, GROUPS],
  ['no alias and no group', [], []],
  ['an alias with an unknown key', [{ ...ALIASES[0], extra: 1 }], GROUPS],
  ['an alias with an empty pattern', [{ match: [''], name: 'Alpha' }], GROUPS],
  ['aliases not a list', null, GROUPS],
  ['a group with an unknown key', ALIASES, [{ ...GROUPS[0], color: 'red' }]],
  ['a group selector with an unknown key', ALIASES, [{ ...GROUPS[0], sources: [{ owner: 'x', project: 'alpha' }] }]],
  ['duplicate group ids', ALIASES, [GROUPS[0], { ...GROUPS[1], id: 'group-a' }]],
  ['overlapping groups', ALIASES, [GROUPS[0], { ...GROUPS[1], sources: [{ project: 'ALPHA' }] }]],
  ['a group with no source', ALIASES, [{ ...GROUPS[0], sources: [] }]],
  ['groups not a list', ALIASES, {}],
];

const servedContextOutcomes = async (root: string): Promise<Record<string, string>> => {
  const outcomes: Record<string, string> = {};
  for (const [index, [name, aliases, groups]] of publicationCases.entries()) {
    const dbPath = path.join(root, `served-publication-${index}.sqlite`);
    await Effect.runPromise(importLocalRows({ dbPath, machine: MACHINE, rows: [] }));
    await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine: MACHINE }));
    const published = await outcomeOf(
      publish(dbPath, 'revision-publication', aliases, groups).pipe(Effect.map(() => 'published')),
    );
    outcomes[`served publication | ${name}`] = published;
    outcomes[`served publication config | ${name}`] = await outcomeOf(
      queryServedReportRevisionPortableConfig({ dbPath, now: 2000, revision: 'revision-publication' }),
    );
  }
  for (const [index, [name, context]] of contextCases().entries()) {
    // One store per case: a second publication of the same capture renews the current revision instead.
    const dbPath = path.join(root, `served-context-${index}.sqlite`);
    await Effect.runPromise(importLocalRows({ dbPath, machine: MACHINE, rows: [] }));
    await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine: MACHINE }));
    const revision = 'revision-context';
    await Effect.runPromise(publish(dbPath, revision, ALIASES, GROUPS));
    const json = JSON.stringify(context);
    const planter = planterFor(dbPath);
    try {
      setColumns(
        planter,
        'served_report_local_context',
        { context_bytes: Buffer.byteLength(json), context_json: json },
        'revision = ?',
        revision,
      );
    } finally {
      planter.close();
    }
    outcomes[`served config | ${name}`] = await outcomeOf(
      queryServedReportRevisionPortableConfig({ dbPath, now: 2000, revision }),
    );
    outcomes[`served snapshot | ${name}`] = await outcomeOf(
      queryServedReportRevisionLocalSnapshot({ dbPath, now: 2000, revision }).pipe(
        // Keep the original snapshot digest. The config read above pins the two fields added for local merges.
        Effect.map(({ projectAliases: _aliases, projectGroupConfigs: _groups, ...snapshot }) => snapshot),
      ),
    );
  }
  return outcomes;
};

/** Every store case of the three families, run on stores created under `root`. */
export const storedGuardOutcomes = async (root: string): Promise<Record<string, string>> => {
  const dbPath = path.join(root, 'quota-executors.sqlite');
  await Effect.runPromise(initializeUsageStore({ dbPath }));
  return {
    ...(await quotaOutcomes(dbPath)),
    ...(await executorOutcomes(dbPath)),
    ...(await servedContextOutcomes(root)),
  };
};
