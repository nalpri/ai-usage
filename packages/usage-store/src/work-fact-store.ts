// biome-ignore-all lint/style/noExcessiveLinesPerFile: legacy, plan 127
import type { CanonicalInstant } from '@ai-usage/report-core/canonical-instant';
import { normalizeIsoTimestamp } from '@ai-usage/report-core/provider-status';
import { storedGuard } from '@ai-usage/report-core/schema-boundary';
import {
  type CheckoutStatusObservation,
  JIRA_ISSUE_KEY_PATTERN,
  type JiraIssueObservation,
  type PullRequestObservation,
  parseCheckoutStatusObservation,
  parseJiraIssueObservation,
  parsePullRequestObservation,
  WORK_ATTENTION_BOUNDS,
} from '@ai-usage/report-core/work-attention';
import { WORK_THREAD_BOUNDS } from '@ai-usage/report-core/work-thread';
import { WORK_THREAD_VIEW_BOUNDS } from '@ai-usage/report-core/work-thread-view';
import { Effect, Schema } from 'effect';
import {
  type UsageStoreWriteInput,
  usageStoreWriteTargetOf,
  withUsageStoreReader,
  withUsageStoreWriter,
  withUsageStoreWriteTarget,
} from './connections';
import { type UsageStoreError, usageStoreError, usageStoreReadError } from './errors';
import { booleanColumn, booleanFromColumn } from './sqlite-database';
import { anyJsonValue, decodeNullableStoredJson, decodeStoredJson } from './stored-json';

export type ImportPullRequestObservationsInput = UsageStoreWriteInput & {
  /** Re-validated with `parsePullRequestObservation`; a row that fails is counted as rejected. */
  readonly observations: readonly unknown[];
};

export interface ImportCheckoutStatusObservationsInput {
  readonly dbPath: string;
  /** Re-validated with `parseCheckoutStatusObservation`; a row that fails is counted as rejected. */
  readonly observations: readonly unknown[];
}

export interface ImportJiraIssueObservationsInput {
  readonly dbPath: string;
  /** Re-validated with `parseJiraIssueObservation`; a row that fails is counted as rejected. */
  readonly observations: readonly unknown[];
}

export interface WorkFactImportResult {
  readonly inserted: number;
  /** Rows removed by the per-identity retention after this batch. */
  readonly pruned: number;
  readonly rejected: number;
  /** Rows whose identity and observation time were already stored. */
  readonly unchanged: number;
}

export type RecordWorkFactRunInput = UsageStoreWriteInput & {
  readonly disabled: boolean;
  readonly failed: number;
  readonly machineId: string;
  readonly message: string | null;
  readonly observed: number;
  readonly outcomeCode?: 'unauthenticated' | null;
  readonly ranAt: Date | string;
  readonly sourceId: WorkFactSourceId;
};

export interface WorkFactRunState {
  readonly disabled: boolean;
  readonly failed: number;
  readonly machineId: string;
  readonly message: string | null;
  readonly observed: number;
  readonly outcomeCode?: 'unauthenticated' | null;
  readonly ranAt: PullRequestObservation['observedAt'];
  readonly sourceId: WorkFactSourceId;
}

export interface QueryWorkFactRunStatesInput {
  readonly dbPath: string;
}

export interface WorkFactRunStates {
  readonly runs: readonly WorkFactRunState[];
  readonly skipped: number;
}

export interface QueryLatestPullRequestObservationsInput {
  readonly dbPath: string;
  /** Distinct pull requests returned at most. Default 200, maximum 500. */
  readonly limit?: number;
  readonly links?: readonly { readonly host: string; readonly number: number; readonly repository: string }[];
  readonly machineId?: string;
}

/** Per pull request: the latest observation of any outcome, and the latest successful one when it differs. */
export interface LatestPullRequestObservations {
  readonly items: readonly {
    readonly latest: PullRequestObservation;
    readonly latestObserved: PullRequestObservation | null;
  }[];
  readonly skipped: number;
  readonly truncated: boolean;
}

export interface QueryLatestJiraIssueObservationsInput {
  readonly dbPath: string;
  /** Issue keys as Jira writes them (`XYZ-2090`); no filter means every stored key. */
  readonly keys?: readonly string[];
  /** Distinct issues returned at most. Default 200, maximum 500. */
  readonly limit?: number;
  readonly machineId?: string;
}

/** Per issue: the latest observation of any outcome, and the latest successful one when it differs. */
export interface LatestJiraIssueObservations {
  readonly items: readonly {
    readonly latest: JiraIssueObservation;
    readonly latestObserved: JiraIssueObservation | null;
  }[];
  readonly skipped: number;
  readonly truncated: boolean;
}

export interface QueryLatestCheckoutStatusObservationsInput {
  readonly dbPath: string;
  /** Distinct checkout paths returned at most. Default 200, maximum 500. */
  readonly limit?: number;
  readonly machineId?: string;
  readonly paths?: readonly string[];
}

export interface LatestCheckoutStatusObservations {
  readonly items: readonly {
    readonly countsChangedAt: CheckoutStatusObservation['observedAt'] | null;
    readonly latest: CheckoutStatusObservation;
    readonly latestObserved: CheckoutStatusObservation | null;
  }[];
  readonly skipped: number;
  readonly truncated: boolean;
}

/**
 * Durable storage for the external and local fact family of the Work view (ADR 0051, ADR 0054):
 * dated GitHub pull request observations, dated checkout status observations, dated Jira issue
 * observations, and one run state row per producing source. Modelled on `skill-observation-store.ts`:
 *
 * - **Rows are re-validated on read** with the shared contract parsers; a row that no longer
 *   parses is counted in `skipped`, never silently dropped.
 * - **A failed observation never overwrites a successful one.** Every observation is its own
 *   row; the readers return, per pull request or checkout, both the latest observation and the
 *   latest *successful* one, so a failure stays visible beside the last known state.
 * - **Retention is per identity.** The newest `WORK_FACT_RETENTION_PER_KEY` rows are kept, plus
 *   the newest successful row when a failure streak would otherwise push it out.
 * - **Outside the served revision.** Nothing here touches the store generation or the publication;
 *   these facts are local to the observing machine.
 */

export const WORK_FACT_SOURCE_IDS = ['checkouts.status', 'github.pull-requests', 'jira.issues'] as const;
export type WorkFactSourceId = (typeof WORK_FACT_SOURCE_IDS)[number];

export const WORK_FACT_RETENTION_PER_KEY = 5;
export const MAX_WORK_FACT_BATCH = 500;
export const MAX_WORK_FACT_QUERY_LIMIT = 500;
export const DEFAULT_WORK_FACT_QUERY_LIMIT = 200;

/** Exact page scopes may exceed the generic history browser's 500-identity ceiling. */
export const MAX_WORK_THREAD_FACT_KEYS = WORK_THREAD_VIEW_BOUNDS.maxPageSize * WORK_THREAD_BOUNDS.maxLinksPerThread;
export const MAX_WORK_THREAD_CHECKOUT_KEYS =
  MAX_WORK_THREAD_FACT_KEYS * (WORK_THREAD_VIEW_BOUNDS.maxEpisodeChildren + 1);

export interface QueryPullRequestObservationBatchInput {
  readonly batch: readonly Pick<PullRequestObservation, 'machineId' | 'host' | 'repository' | 'number'>[];
  readonly dbPath: string;
}

export interface QueryJiraIssueObservationBatchInput {
  readonly batch: readonly Pick<JiraIssueObservation, 'machineId' | 'key'>[];
  readonly dbPath: string;
}

export interface QueryCheckoutStatusObservationBatchInput {
  readonly batch: readonly Pick<CheckoutStatusObservation, 'machineId' | 'checkoutPath'>[];
  readonly dbPath: string;
}

export interface JiraSyncState {
  readonly checkedThrough: string;
  readonly fullScanAt: string;
  readonly knownKeys: readonly string[];
  readonly pendingKeys: readonly string[];
}
// The stored-fact schema of a Jira synchronization checkpoint (plan 148 packet E2, decision 6), checked on every
// read of `jira_sync_state.state_json` and on record: a yes/no guard (`storedGuard`) that accepts exactly what the
// hand guard it replaced accepted, pinned by the characterization cases of `work-fact-store.test.ts`. The reader
// returns the stored value itself, unknown keys included, as before.
const isJiraSyncKey = (key: unknown): boolean =>
  typeof key === 'string' &&
  key.length <= WORK_ATTENTION_BOUNDS.maxShortText &&
  JIRA_ISSUE_KEY_PATTERN.test(key) &&
  Number(key.split('-').at(-1)) > 0;
/**
 * Distinct issue keys, at most one query's worth. A declared list rather than `Schema.Array`: the hand guard's
 * `every` skipped an array hole an in-process caller can pass, which `Schema.Array` would refuse.
 */
const JiraSyncKeyList = Schema.declare(
  (value: unknown): value is readonly string[] =>
    Array.isArray(value) &&
    value.length <= MAX_WORK_FACT_QUERY_LIMIT &&
    value.every(isJiraSyncKey) &&
    new Set(value).size === value.length,
  { expected: `at most ${MAX_WORK_FACT_QUERY_LIMIT} distinct Jira issue keys` },
);
const JiraSyncInstant = Schema.String.check(
  Schema.makeFilter((value: string) => normalizeIsoTimestamp(value) !== null, { expected: 'a readable instant' }),
);
const JiraSyncStateSchema = Schema.StructWithRest(
  Schema.Struct({
    checkedThrough: JiraSyncInstant,
    fullScanAt: JiraSyncInstant,
    knownKeys: JiraSyncKeyList,
    pendingKeys: JiraSyncKeyList,
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);
const validJiraSyncState: (state: unknown) => state is JiraSyncState = storedGuard(JiraSyncStateSchema);

interface SqliteStatement {
  all: (...params: unknown[]) => unknown[];
  finalize: () => void;
  get: (...params: unknown[]) => unknown;
  iterate: (...params: unknown[]) => IterableIterator<unknown>;
  run: (...params: unknown[]) => unknown;
}

interface SqliteDatabase {
  clearStatements: () => void;
  close: (throwOnError?: boolean) => void;
  exec: (sql: string) => unknown;
  readonly inTransaction: boolean;
  query: (sql: string) => SqliteStatement;
}

interface PullRequestRecord {
  account_label: string | null;
  base_ref: string | null;
  checks_rollup: string | null;
  closed_at?: string | null;
  created_at?: string | null;
  cross_repository?: number | null;
  discovery_role?: string | null;
  draft: number | null;
  head_ref: string | null;
  /** JSON `PullRequestHistory`; `NULL` when the read did not establish it or predates the column. */
  history?: string | null;
  host: string;
  id: number;
  machine_id: string;
  merge_state_status?: string | null;
  mergeable?: string | null;
  merged_at: string | null;
  number: number;
  observed_at: string;
  outcome: string;
  outcome_message: string | null;
  rank_all: number;
  repository: string;
  review_decision: string | null;
  state: string | null;
  title: string | null;
  unresolved_review_threads?: number | null;
  updated_at: string | null;
  url: string | null;
}

interface CheckoutStatusRecord {
  ahead: number | null;
  behind: number | null;
  branch: string | null;
  checkout_path: string;
  counts_changed_at?: string | null;
  dirty: number | null;
  head_sha: string | null;
  id: number;
  last_commit_at: string | null;
  machine_id: string;
  modified_count: number | null;
  observed_at: string;
  outcome: string;
  rank_all: number;
  staged_count: number | null;
  untracked_count: number | null;
  upstream: string | null;
}

interface JiraIssueRecord {
  assignee_label: string | null;
  comment_count: number | null;
  comments_json: string;
  handed_off?: number | null;
  id: number;
  issue_key: string;
  machine_id: string;
  observed_at: string;
  outcome: string;
  outcome_message: string | null;
  parent_key: string | null;
  rank_all: number;
  sprint: string | null;
  status: string | null;
  status_category: string | null;
  summary: string | null;
  updated_at: string | null;
  url?: string | null;
}

interface RunStateRecord {
  disabled: number;
  failed: number;
  machine_id: string;
  message: string | null;
  observed: number;
  outcome_code?: string | null;
  ran_at: string;
  source_id: string;
}

const pullRequestValue = (record: PullRequestRecord, history: unknown): unknown => ({
  accountLabel: record.account_label,
  baseRef: record.base_ref,
  checksRollup: record.checks_rollup,
  closedAt: record.closed_at,
  createdAt: record.created_at,
  discoveryRole: record.discovery_role,
  draft: booleanFromColumn(record.draft),
  headRef: record.head_ref,
  history,
  host: record.host,
  machineId: record.machine_id,
  mergeable: record.mergeable,
  mergeStateStatus: record.merge_state_status,
  mergedAt: record.merged_at,
  number: record.number,
  observedAt: record.observed_at,
  outcome: record.outcome,
  outcomeMessage: record.outcome_message,
  repository: record.repository,
  reviewDecision: record.review_decision,
  state: record.state,
  title: record.title,
  unresolvedReviewThreads: record.unresolved_review_threads,
  updatedAt: record.updated_at,
  url: record.url,
  ...(record.cross_repository === 0 || record.cross_repository === 1
    ? { crossRepository: record.cross_repository === 1 }
    : {}),
});

const checkoutStatusValue = (record: CheckoutStatusRecord): unknown => ({
  ahead: record.ahead,
  behind: record.behind,
  branch: record.branch,
  checkoutPath: record.checkout_path,
  dirty: booleanFromColumn(record.dirty),
  headSha: record.head_sha,
  lastCommitAt: record.last_commit_at,
  machineId: record.machine_id,
  modifiedCount: record.modified_count,
  observedAt: record.observed_at,
  outcome: record.outcome,
  stagedCount: record.staged_count,
  untrackedCount: record.untracked_count,
  upstream: record.upstream,
});

const CHECKOUT_COUNT_COLUMNS = ['ahead', 'behind', 'staged_count', 'modified_count', 'untracked_count'] as const;

/** Keep the last proven count change on every success so retention cannot turn an unchanged poll into activity. */
const updateCheckoutCountChanges = (
  db: SqliteDatabase,
  key: Pick<CheckoutStatusObservation, 'machineId' | 'checkoutPath'>,
  baselineId: number | null,
): void => {
  const records = db
    .query(`
    SELECT * FROM checkout_status_observations
    WHERE machine_id = ? AND checkout_path = ? AND outcome = 'observed'
    ORDER BY observed_at, id
  `)
    .all(key.machineId, key.checkoutPath) as CheckoutStatusRecord[];
  const first = records[0];
  if (first === undefined) {
    return;
  }
  let previous: CheckoutStatusRecord | undefined;
  let changedAt: string | null = null;
  const update = db.query('UPDATE checkout_status_observations SET counts_changed_at = ? WHERE id = ?');
  for (const record of records) {
    const checkpoint = record.id === baselineId ? record.counts_changed_at : null;
    if (
      previous !== undefined &&
      CHECKOUT_COUNT_COLUMNS.some(
        (column) => previous?.[column] !== null && record[column] !== null && previous?.[column] !== record[column],
      )
    ) {
      // A new sample before retained history must not replace its earlier proven change
      // with the date of the first poll that happens to remain in the retention window.
      changedAt =
        checkpoint && checkpoint > previous.observed_at && checkpoint <= record.observed_at
          ? checkpoint
          : record.observed_at;
    } else if (checkpoint && (changedAt === null || checkpoint > changedAt)) {
      // Only the pre-import retained baseline carries proof from pruned predecessors.
      // Later rows are recomputed so a backfill inside that window can move a change earlier.
      changedAt = checkpoint;
    }
    if ((record.counts_changed_at ?? null) !== changedAt) {
      update.run(changedAt, record.id);
    }
    previous = record;
  }
};

/** A history that no longer decodes refuses the record, counted by `groupLatest`; SQL `NULL` is no history. */
const pullRequestObservationFromRecord = (record: PullRequestRecord): PullRequestObservation | null => {
  const history = decodeNullableStoredJson('pull_request_observations.history', record.history ?? null, anyJsonValue);
  return history.ok ? parsePullRequestObservation(pullRequestValue(record, history.value)) : null;
};

const jiraIssueValue = (record: JiraIssueRecord, comments: unknown): unknown => ({
  ...(record.url ? { url: record.url } : {}),
  assigneeLabel: record.assignee_label,
  commentCount: record.comment_count,
  comments,
  key: record.issue_key,
  machineId: record.machine_id,
  observedAt: record.observed_at,
  outcome: record.outcome,
  outcomeMessage: record.outcome_message,
  parentKey: record.parent_key,
  sprint: record.sprint,
  status: record.status,
  statusCategory: record.status_category,
  summary: record.summary,
  updatedAt: record.updated_at,
  ...(record.handed_off === 1 ? { handedOff: true } : {}),
});

/** Comments that no longer decode refuse the record, counted by `groupLatest`. */
const jiraIssueObservationFromRecord = (record: JiraIssueRecord): JiraIssueObservation | null => {
  const comments = decodeStoredJson('jira_issue_observations.comments_json', record.comments_json, anyJsonValue);
  return comments.ok ? parseJiraIssueObservation(jiraIssueValue(record, comments.value)) : null;
};

const isWorkFactSourceId = (value: unknown): value is WorkFactSourceId =>
  typeof value === 'string' && (WORK_FACT_SOURCE_IDS as readonly string[]).includes(value);

const validLimit = (limit: number | undefined): number | null => {
  if (limit === undefined) {
    return DEFAULT_WORK_FACT_QUERY_LIMIT;
  }
  return Number.isSafeInteger(limit) && limit > 0 && limit <= MAX_WORK_FACT_QUERY_LIMIT ? limit : null;
};

const validMachineId = (machineId: string | undefined): boolean =>
  machineId === undefined || (machineId.trim().length > 0 && machineId.length <= WORK_ATTENTION_BOUNDS.maxId);

const changes = (db: SqliteDatabase): number =>
  (db.query('SELECT changes() AS changed').get() as { changed: number }).changed;

/**
 * Groups the ranked rows of one read into `{ latest, latestObserved }` items. Rows arrive
 * ordered by key then rank, so the first row of a key is its latest observation and a second
 * row, when present, is its latest successful one.
 */
const groupLatest = <Record extends { rank_all: number }, Observation extends { outcome: string }>(
  records: readonly Record[],
  keyOf: (record: Record) => string,
  parse: (record: Record) => Observation | null,
  limit: number,
): {
  items: Array<{ latest: Observation; latestObserved: Observation | null }>;
  skipped: number;
  truncated: boolean;
} => {
  const items: Array<{ latest: Observation; latestObserved: Observation | null }> = [];
  const latestByKey = new Map<string, { latest: Observation; latestObserved: Observation | null }>();
  const keys: string[] = [];
  let skipped = 0;
  for (const record of records) {
    const key = keyOf(record);
    const parsed = parse(record);
    if (parsed === null) {
      skipped += 1;
      continue;
    }
    if (record.rank_all === 1) {
      const item = { latest: parsed, latestObserved: parsed.outcome === 'observed' ? parsed : null };
      latestByKey.set(key, item);
      keys.push(key);
      continue;
    }
    const item = latestByKey.get(key);
    if (item !== undefined && item.latestObserved === null) {
      item.latestObserved = parsed;
    }
  }
  const truncated = keys.length > limit;
  for (const key of keys.slice(0, limit)) {
    const item = latestByKey.get(key);
    if (item !== undefined) {
      items.push(item);
    }
  }
  return { items, skipped, truncated };
};

/**
 * A resumption checkpoint (ADR 0088). One that no longer decodes is `unreadable`, not a failed read: the caller
 * runs a full check and overwrites it, so a damaged row can never stop synchronization for good.
 */
export type JiraSyncStateRead =
  | { readonly kind: 'absent' }
  | { readonly kind: 'present'; readonly state: JiraSyncState }
  | { readonly kind: 'unreadable' };

const jiraSyncStateOrNull = (value: unknown): JiraSyncState | null => (validJiraSyncState(value) ? value : null);

export const queryJiraSyncState = (input: {
  readonly dbPath: string;
  readonly machineId: string;
}): Effect.Effect<JiraSyncStateRead, UsageStoreError> =>
  withUsageStoreReader(input.dbPath, (db) =>
    Effect.try({
      try: (): JiraSyncStateRead => {
        const row = db.query('SELECT state_json FROM jira_sync_state WHERE machine_id = ?').get(input.machineId) as {
          state_json: string;
        } | null;
        if (row === null) {
          return { kind: 'absent' };
        }
        const decoded = decodeStoredJson('jira_sync_state.state_json', row.state_json, jiraSyncStateOrNull);
        return decoded.ok ? { kind: 'present', state: decoded.value } : { kind: 'unreadable' };
      },
      catch: (cause) => usageStoreReadError('queryJiraSyncState', input.dbPath, cause),
    }),
  );

export const recordJiraSyncState = (input: {
  readonly dbPath: string;
  readonly machineId: string;
  readonly state: JiraSyncState;
}): Effect.Effect<void, UsageStoreError> => {
  if (!(typeof input.machineId === 'string' && validMachineId(input.machineId) && validJiraSyncState(input.state))) {
    return Effect.fail(
      usageStoreError('recordJiraSyncState', input.dbPath, 'Invalid Jira synchronization checkpoint', 'invalid-input'),
    );
  }
  return withUsageStoreWriter(input.dbPath, (db) =>
    Effect.try({
      try: () => {
        db.query(
          'INSERT INTO jira_sync_state (machine_id, state_json) VALUES (?, ?) ON CONFLICT(machine_id) DO UPDATE SET state_json = excluded.state_json',
        ).run(input.machineId, JSON.stringify(input.state));
      },
      catch: (cause) => usageStoreError('recordJiraSyncState', input.dbPath, cause, 'storage-failure'),
    }),
  );
};

const retainPullRequest = (
  db: SqliteDatabase,
  key: Pick<PullRequestObservation, 'host' | 'machineId' | 'number' | 'repository'>,
): number => {
  db.query(`
      DELETE FROM pull_request_observations
      WHERE machine_id = ? AND host = ? AND repository = ? AND number = ?
        AND id NOT IN (
          SELECT id FROM pull_request_observations
          WHERE machine_id = ? AND host = ? AND repository = ? AND number = ?
          ORDER BY observed_at DESC, id DESC
          LIMIT ${WORK_FACT_RETENTION_PER_KEY}
        )
        AND id NOT IN (
          SELECT id FROM pull_request_observations
          WHERE machine_id = ? AND host = ? AND repository = ? AND number = ? AND outcome = 'observed'
          ORDER BY observed_at DESC, id DESC
          LIMIT 1
        )
    `).run(
    key.machineId,
    key.host,
    key.repository,
    key.number,
    key.machineId,
    key.host,
    key.repository,
    key.number,
    key.machineId,
    key.host,
    key.repository,
    key.number,
  );
  return changes(db);
};

const retainCheckout = (
  db: SqliteDatabase,
  key: Pick<CheckoutStatusObservation, 'checkoutPath' | 'machineId'>,
): number => {
  db.query(`
      DELETE FROM checkout_status_observations
      WHERE machine_id = ? AND checkout_path = ?
        AND id NOT IN (
          SELECT id FROM checkout_status_observations
          WHERE machine_id = ? AND checkout_path = ?
          ORDER BY observed_at DESC, id DESC
          LIMIT ${WORK_FACT_RETENTION_PER_KEY}
        )
        AND id NOT IN (
          SELECT id FROM checkout_status_observations
          WHERE machine_id = ? AND checkout_path = ? AND outcome = 'observed'
          ORDER BY observed_at DESC, id DESC
          LIMIT 1
        )
    `).run(key.machineId, key.checkoutPath, key.machineId, key.checkoutPath, key.machineId, key.checkoutPath);
  return changes(db);
};

const retainJiraIssue = (db: SqliteDatabase, key: Pick<JiraIssueObservation, 'key' | 'machineId'>): number => {
  db.query(`
      DELETE FROM jira_issue_observations
      WHERE machine_id = ? AND issue_key = ?
        AND id NOT IN (
          SELECT id FROM jira_issue_observations
          WHERE machine_id = ? AND issue_key = ?
          ORDER BY observed_at DESC, id DESC
          LIMIT ${WORK_FACT_RETENTION_PER_KEY}
        )
        AND id NOT IN (
          SELECT id FROM jira_issue_observations
          WHERE machine_id = ? AND issue_key = ? AND outcome = 'observed'
          ORDER BY observed_at DESC, id DESC
          LIMIT 1
        )
    `).run(key.machineId, key.key, key.machineId, key.key, key.machineId, key.key);
  return changes(db);
};

export const importPullRequestObservations = (
  input: ImportPullRequestObservationsInput,
): Effect.Effect<WorkFactImportResult, UsageStoreError> => {
  const target = usageStoreWriteTargetOf(input);
  if (input.observations.length > MAX_WORK_FACT_BATCH) {
    return Effect.fail(
      usageStoreError(
        'importPullRequestObservations',
        target.dbPath,
        `Pull request observation batch exceeds ${MAX_WORK_FACT_BATCH} rows`,
        'invalid-input',
      ),
    );
  }
  return withUsageStoreWriteTarget(target, 'importPullRequestObservations', (db) =>
    Effect.try({
      // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
      try: () => {
        const result = { inserted: 0, pruned: 0, rejected: 0, unchanged: 0 };
        const touched = new Map<string, Pick<PullRequestObservation, 'host' | 'machineId' | 'number' | 'repository'>>();
        db.exec('BEGIN IMMEDIATE');
        try {
          const insert = db.query(`
              INSERT OR IGNORE INTO pull_request_observations (
                machine_id, host, repository, number, observed_at, outcome, outcome_message, account_label,
                state, draft, review_decision, merged_at, updated_at, title, url, head_ref, base_ref, checks_rollup,
                discovery_role, mergeable, merge_state_status, created_at, closed_at, unresolved_review_threads,
                cross_repository, history
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `);
          for (const candidate of input.observations) {
            const observation = parsePullRequestObservation(candidate);
            if (observation === null) {
              result.rejected += 1;
              continue;
            }
            insert.run(
              observation.machineId,
              observation.host,
              observation.repository,
              observation.number,
              observation.observedAt,
              observation.outcome,
              observation.outcomeMessage,
              observation.accountLabel,
              observation.state,
              booleanColumn(observation.draft),
              observation.reviewDecision,
              observation.mergedAt,
              observation.updatedAt,
              observation.title,
              observation.url,
              observation.headRef,
              observation.baseRef,
              observation.checksRollup,
              observation.discoveryRole ?? null,
              observation.mergeable ?? null,
              observation.mergeStateStatus ?? null,
              observation.createdAt ?? null,
              observation.closedAt ?? null,
              observation.unresolvedReviewThreads ?? null,
              observation.crossRepository === undefined ? null : Number(observation.crossRepository),
              observation.history == null ? null : JSON.stringify(observation.history),
            );
            if (changes(db) === 1) {
              result.inserted += 1;
            } else {
              result.unchanged += 1;
            }
            touched.set(
              JSON.stringify([observation.machineId, observation.host, observation.repository, observation.number]),
              observation,
            );
          }
          for (const key of touched.values()) {
            result.pruned += retainPullRequest(db, key);
          }
          db.exec('COMMIT');
        } catch (cause) {
          db.exec('ROLLBACK');
          throw cause;
        }
        return result;
      },
      catch: (cause) => usageStoreError('importPullRequestObservations', target.dbPath, cause, 'storage-failure'),
    }),
  );
};

export const importCheckoutStatusObservations = (
  input: ImportCheckoutStatusObservationsInput,
): Effect.Effect<WorkFactImportResult, UsageStoreError> => {
  if (input.observations.length > MAX_WORK_FACT_BATCH) {
    return Effect.fail(
      usageStoreError(
        'importCheckoutStatusObservations',
        input.dbPath,
        `Checkout status observation batch exceeds ${MAX_WORK_FACT_BATCH} rows`,
        'invalid-input',
      ),
    );
  }
  return withUsageStoreWriter(input.dbPath, (db) =>
    Effect.try({
      // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
      try: () => {
        const result = { inserted: 0, pruned: 0, rejected: 0, unchanged: 0 };
        const touched = new Map<
          string,
          Pick<CheckoutStatusObservation, 'checkoutPath' | 'machineId'> & { baselineId: number | null }
        >();
        db.exec('BEGIN IMMEDIATE');
        try {
          const insert = db.query(`
              INSERT OR IGNORE INTO checkout_status_observations (
                machine_id, checkout_path, observed_at, outcome, branch, head_sha, upstream, ahead, behind,
                staged_count, modified_count, untracked_count, last_commit_at, dirty
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `);
          for (const candidate of input.observations) {
            const observation = parseCheckoutStatusObservation(candidate);
            if (observation === null) {
              result.rejected += 1;
              continue;
            }
            const identity = JSON.stringify([observation.machineId, observation.checkoutPath]);
            if (!touched.has(identity)) {
              const baseline = db
                .query(`SELECT id FROM checkout_status_observations
                  WHERE machine_id = ? AND checkout_path = ? AND outcome = 'observed'
                  ORDER BY observed_at, id LIMIT 1`)
                .get(observation.machineId, observation.checkoutPath) as { id: number } | null;
              touched.set(identity, { ...observation, baselineId: baseline?.id ?? null });
            }
            insert.run(
              observation.machineId,
              observation.checkoutPath,
              observation.observedAt,
              observation.outcome,
              observation.branch,
              observation.headSha,
              observation.upstream,
              observation.ahead,
              observation.behind,
              observation.stagedCount,
              observation.modifiedCount,
              observation.untrackedCount,
              observation.lastCommitAt,
              booleanColumn(observation.dirty),
            );
            if (changes(db) === 1) {
              result.inserted += 1;
            } else {
              result.unchanged += 1;
            }
          }
          for (const key of touched.values()) {
            updateCheckoutCountChanges(db, key, key.baselineId);
            result.pruned += retainCheckout(db, key);
          }
          db.exec('COMMIT');
        } catch (cause) {
          db.exec('ROLLBACK');
          throw cause;
        }
        return result;
      },
      catch: (cause) => usageStoreError('importCheckoutStatusObservations', input.dbPath, cause, 'storage-failure'),
    }),
  );
};

export const importJiraIssueObservations = (
  input: ImportJiraIssueObservationsInput,
): Effect.Effect<WorkFactImportResult, UsageStoreError> => {
  if (input.observations.length > MAX_WORK_FACT_BATCH) {
    return Effect.fail(
      usageStoreError(
        'importJiraIssueObservations',
        input.dbPath,
        `Jira issue observation batch exceeds ${MAX_WORK_FACT_BATCH} rows`,
        'invalid-input',
      ),
    );
  }
  return withUsageStoreWriter(input.dbPath, (db) =>
    Effect.try({
      // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
      try: () => {
        const result = { inserted: 0, pruned: 0, rejected: 0, unchanged: 0 };
        const touched = new Map<string, Pick<JiraIssueObservation, 'key' | 'machineId'>>();
        db.exec('BEGIN IMMEDIATE');
        try {
          const insert = db.query(`
              INSERT OR IGNORE INTO jira_issue_observations (
                machine_id, issue_key, observed_at, outcome, outcome_message, status, status_category, summary,
                updated_at, assignee_label, sprint, parent_key, comment_count, comments_json, url, handed_off
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `);
          for (const candidate of input.observations) {
            const observation = parseJiraIssueObservation(candidate);
            if (observation === null) {
              result.rejected += 1;
              continue;
            }
            insert.run(
              observation.machineId,
              observation.key,
              observation.observedAt,
              observation.outcome,
              observation.outcomeMessage,
              observation.status,
              observation.statusCategory,
              observation.summary,
              observation.updatedAt,
              observation.assigneeLabel,
              observation.sprint,
              observation.parentKey,
              observation.commentCount,
              JSON.stringify(observation.comments),
              observation.url ?? null,
              observation.handedOff === true ? 1 : null,
            );
            if (changes(db) === 1) {
              result.inserted += 1;
            } else {
              result.unchanged += 1;
            }
            touched.set(JSON.stringify([observation.machineId, observation.key]), observation);
          }
          for (const key of touched.values()) {
            result.pruned += retainJiraIssue(db, key);
          }
          db.exec('COMMIT');
        } catch (cause) {
          db.exec('ROLLBACK');
          throw cause;
        }
        return result;
      },
      catch: (cause) => usageStoreError('importJiraIssueObservations', input.dbPath, cause, 'storage-failure'),
    }),
  );
};

export const recordWorkFactRun = (
  input: RecordWorkFactRunInput,
): Effect.Effect<{ changed: boolean }, UsageStoreError> => {
  const target = usageStoreWriteTargetOf(input);
  const ranAt = normalizeIsoTimestamp(input.ranAt);
  const outcomeCode = input.outcomeCode ?? null;
  if (
    !isWorkFactSourceId(input.sourceId) ||
    ranAt === null ||
    !validMachineId(input.machineId) ||
    input.machineId === undefined ||
    !(Number.isSafeInteger(input.observed) && input.observed >= 0) ||
    !(Number.isSafeInteger(input.failed) && input.failed >= 0) ||
    !(input.message === null || typeof input.message === 'string') ||
    !(outcomeCode === null || outcomeCode === 'unauthenticated')
  ) {
    return Effect.fail(
      usageStoreError('recordWorkFactRun', target.dbPath, 'Work fact run state is invalid', 'invalid-input'),
    );
  }
  const message = input.message === null ? null : input.message.slice(0, WORK_ATTENTION_BOUNDS.maxDetailText);
  return withUsageStoreWriteTarget(target, 'recordWorkFactRun', (db) =>
    Effect.try({
      try: () => {
        const existing = db
          .query('SELECT * FROM work_fact_run_state WHERE source_id = ?')
          .get(input.sourceId) as RunStateRecord | null;
        db.query(`
            INSERT INTO work_fact_run_state (source_id, machine_id, ran_at, observed, failed, disabled, message, outcome_code)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(source_id) DO UPDATE SET
              machine_id = excluded.machine_id,
              ran_at = excluded.ran_at,
              observed = excluded.observed,
              failed = excluded.failed,
              disabled = excluded.disabled,
              message = excluded.message,
              outcome_code = excluded.outcome_code
          `).run(
          input.sourceId,
          input.machineId,
          ranAt,
          input.observed,
          input.failed,
          input.disabled ? 1 : 0,
          message,
          outcomeCode,
        );
        const changed =
          existing === null ||
          existing.machine_id !== input.machineId ||
          existing.ran_at !== ranAt ||
          existing.observed !== input.observed ||
          existing.failed !== input.failed ||
          existing.disabled !== (input.disabled ? 1 : 0) ||
          existing.message !== message ||
          (existing.outcome_code ?? null) !== outcomeCode;
        return { changed };
      },
      catch: (cause) => usageStoreError('recordWorkFactRun', target.dbPath, cause, 'storage-failure'),
    }),
  );
};

export const queryLatestPullRequestObservations = (
  query: QueryLatestPullRequestObservationsInput | QueryPullRequestObservationBatchInput,
): Effect.Effect<LatestPullRequestObservations, UsageStoreError> => {
  const batch = 'batch' in query ? query.batch : undefined;
  const input: QueryLatestPullRequestObservationsInput = 'batch' in query ? { dbPath: query.dbPath } : query;
  const limit = batch === undefined ? validLimit(input.limit) : MAX_WORK_THREAD_FACT_KEYS;
  const links = input.links ?? [];
  if (
    limit === null ||
    (batch !== undefined &&
      (batch.length > MAX_WORK_THREAD_FACT_KEYS ||
        batch.some(
          (key) =>
            typeof key.machineId !== 'string' ||
            !validMachineId(key.machineId) ||
            typeof key.host !== 'string' ||
            key.host.length === 0 ||
            key.host.length > WORK_ATTENTION_BOUNDS.maxId ||
            typeof key.repository !== 'string' ||
            key.repository.length === 0 ||
            key.repository.length > WORK_ATTENTION_BOUNDS.maxId ||
            !Number.isSafeInteger(key.number) ||
            key.number <= 0,
        ))) ||
    !validMachineId(input.machineId) ||
    links.length > MAX_WORK_FACT_QUERY_LIMIT ||
    links.some(
      (link) =>
        typeof link.host !== 'string' ||
        typeof link.repository !== 'string' ||
        !Number.isSafeInteger(link.number) ||
        link.number <= 0,
    )
  ) {
    return Effect.fail(
      usageStoreError(
        'queryLatestPullRequestObservations',
        input.dbPath,
        'Pull request observation query is out of bounds',
        'invalid-input',
      ),
    );
  }
  if (batch?.length === 0) {
    return Effect.succeed({ items: [], skipped: 0, truncated: false });
  }
  const legacyLinkFilter =
    links.length === 0 ? '' : `AND (${links.map(() => '(host = ? AND repository = ? AND number = ?)').join(' OR ')})`;
  const linkFilter =
    batch === undefined
      ? legacyLinkFilter
      : `AND (machine_id, LOWER(host), LOWER(repository), number) IN (
          SELECT json_extract(value, '$.machineId'), LOWER(json_extract(value, '$.host')),
            LOWER(json_extract(value, '$.repository')), json_extract(value, '$.number') FROM json_each(?)
        )`;
  const linkParams =
    batch === undefined ? links.flatMap((link) => [link.host, link.repository, link.number]) : [JSON.stringify(batch)];
  return withUsageStoreReader(input.dbPath, (db) =>
    Effect.try({
      try: () => {
        const caseInsensitive = batch !== undefined;
        const identityColumns = caseInsensitive
          ? 'machine_id, LOWER(host), LOWER(repository), number'
          : 'machine_id, host, repository, number';
        const records = db
          .query(`
              WITH ranked AS (
                SELECT *,
                  ROW_NUMBER() OVER (
                    PARTITION BY ${identityColumns}
                    ORDER BY observed_at DESC, id DESC
                  ) AS rank_all,
                  ROW_NUMBER() OVER (
                    PARTITION BY ${identityColumns}, outcome = 'observed'
                    ORDER BY observed_at DESC, id DESC
                  ) AS rank_outcome,
                  MAX(observed_at) OVER (PARTITION BY ${identityColumns}) AS key_latest
                FROM pull_request_observations
                WHERE (? IS NULL OR machine_id = ?) ${linkFilter}
              )
              SELECT * FROM ranked
              WHERE rank_all = 1 OR (outcome = 'observed' AND rank_outcome = 1)
              ORDER BY key_latest DESC, ${identityColumns}, rank_all
              LIMIT ?
            `)
          .all(input.machineId ?? null, input.machineId ?? null, ...linkParams, 2 * (limit + 1)) as PullRequestRecord[];
        return groupLatest(
          records,
          (record) =>
            JSON.stringify([
              record.machine_id,
              caseInsensitive ? record.host.toLowerCase() : record.host,
              caseInsensitive ? record.repository.toLowerCase() : record.repository,
              record.number,
            ]),
          pullRequestObservationFromRecord,
          limit,
        );
      },
      catch: (cause) => usageStoreReadError('queryLatestPullRequestObservations', input.dbPath, cause),
    }),
  );
};

export const queryLatestCheckoutStatusObservations = (
  query: QueryLatestCheckoutStatusObservationsInput | QueryCheckoutStatusObservationBatchInput,
): Effect.Effect<LatestCheckoutStatusObservations, UsageStoreError> => {
  const batch = 'batch' in query ? query.batch : undefined;
  const input: QueryLatestCheckoutStatusObservationsInput = 'batch' in query ? { dbPath: query.dbPath } : query;
  const limit = batch === undefined ? validLimit(input.limit) : MAX_WORK_THREAD_CHECKOUT_KEYS;
  const paths = input.paths ?? [];
  if (
    limit === null ||
    !validMachineId(input.machineId) ||
    (batch !== undefined &&
      (batch.length > MAX_WORK_THREAD_CHECKOUT_KEYS ||
        batch.some(
          (key) =>
            typeof key.machineId !== 'string' ||
            !validMachineId(key.machineId) ||
            typeof key.checkoutPath !== 'string' ||
            key.checkoutPath.length === 0 ||
            key.checkoutPath.length > WORK_ATTENTION_BOUNDS.maxPath,
        ))) ||
    paths.length > MAX_WORK_FACT_QUERY_LIMIT ||
    paths.some((candidate) => typeof candidate !== 'string' || candidate.length === 0)
  ) {
    return Effect.fail(
      usageStoreError(
        'queryLatestCheckoutStatusObservations',
        input.dbPath,
        'Checkout status observation query is out of bounds',
        'invalid-input',
      ),
    );
  }
  if (batch?.length === 0) {
    return Effect.succeed({ items: [], skipped: 0, truncated: false });
  }
  const legacyPathFilter = paths.length === 0 ? '' : `AND checkout_path IN (${paths.map(() => '?').join(', ')})`;
  const pathFilter =
    batch === undefined
      ? legacyPathFilter
      : `AND (machine_id, checkout_path) IN (
          SELECT json_extract(value, '$.machineId'), json_extract(value, '$.checkoutPath') FROM json_each(?)
        )`;
  const pathParams = batch === undefined ? paths : [JSON.stringify(batch)];
  return withUsageStoreReader(input.dbPath, (db) =>
    Effect.try({
      try: () => {
        const records = db
          .query(`
              WITH ranked AS (
                SELECT *,
                  ROW_NUMBER() OVER (
                    PARTITION BY machine_id, checkout_path
                    ORDER BY observed_at DESC, id DESC
                  ) AS rank_all,
                  ROW_NUMBER() OVER (
                    PARTITION BY machine_id, checkout_path, outcome = 'observed'
                    ORDER BY observed_at DESC, id DESC
                  ) AS rank_outcome,
                  MAX(observed_at) OVER (PARTITION BY machine_id, checkout_path) AS key_latest
                FROM checkout_status_observations
                WHERE (? IS NULL OR machine_id = ?) ${pathFilter}
              )
              SELECT * FROM ranked
              WHERE rank_all = 1 OR (outcome = 'observed' AND rank_outcome = 1)
              ORDER BY key_latest DESC, machine_id, checkout_path, rank_all
              LIMIT ?
            `)
          .all(
            input.machineId ?? null,
            input.machineId ?? null,
            ...pathParams,
            2 * (limit + 1),
          ) as CheckoutStatusRecord[];
        const grouped = groupLatest(
          records,
          (record) => JSON.stringify([record.machine_id, record.checkout_path]),
          (record) =>
            record.counts_changed_at != null && normalizeIsoTimestamp(record.counts_changed_at) === null
              ? null
              : parseCheckoutStatusObservation(checkoutStatusValue(record)),
          limit,
        );
        const changedByIdentity = new Map(
          records
            .filter((record) => record.outcome === 'observed')
            .map((record) => [
              JSON.stringify([record.machine_id, record.checkout_path]),
              record.counts_changed_at == null ? null : normalizeIsoTimestamp(record.counts_changed_at),
            ]),
        );
        return {
          ...grouped,
          items: grouped.items.map((item) => ({
            ...item,
            countsChangedAt:
              item.latestObserved === null
                ? null
                : (changedByIdentity.get(JSON.stringify([item.latest.machineId, item.latest.checkoutPath])) ?? null),
          })),
        };
      },
      catch: (cause) => usageStoreReadError('queryLatestCheckoutStatusObservations', input.dbPath, cause),
    }),
  );
};

export const queryLatestJiraIssueObservations = (
  query: QueryLatestJiraIssueObservationsInput | QueryJiraIssueObservationBatchInput,
): Effect.Effect<LatestJiraIssueObservations, UsageStoreError> => {
  const batch = 'batch' in query ? query.batch : undefined;
  const input: QueryLatestJiraIssueObservationsInput = 'batch' in query ? { dbPath: query.dbPath } : query;
  const limit = batch === undefined ? validLimit(input.limit) : MAX_WORK_THREAD_FACT_KEYS;
  const keys = input.keys ?? [];
  if (
    limit === null ||
    !validMachineId(input.machineId) ||
    (batch !== undefined &&
      (batch.length > MAX_WORK_THREAD_FACT_KEYS ||
        batch.some(
          (key) =>
            typeof key.machineId !== 'string' ||
            !validMachineId(key.machineId) ||
            typeof key.key !== 'string' ||
            !JIRA_ISSUE_KEY_PATTERN.test(key.key),
        ))) ||
    keys.length > MAX_WORK_FACT_QUERY_LIMIT ||
    keys.some((key) => typeof key !== 'string' || !JIRA_ISSUE_KEY_PATTERN.test(key))
  ) {
    return Effect.fail(
      usageStoreError(
        'queryLatestJiraIssueObservations',
        input.dbPath,
        'Jira issue observation query is out of bounds',
        'invalid-input',
      ),
    );
  }
  if (batch?.length === 0) {
    return Effect.succeed({ items: [], skipped: 0, truncated: false });
  }
  const legacyKeyFilter = keys.length === 0 ? '' : `AND issue_key IN (${keys.map(() => '?').join(', ')})`;
  const keyFilter =
    batch === undefined
      ? legacyKeyFilter
      : `AND (machine_id, issue_key) IN (
          SELECT json_extract(value, '$.machineId'), json_extract(value, '$.key') FROM json_each(?)
        )`;
  const keyParams = batch === undefined ? keys : [JSON.stringify(batch)];
  return withUsageStoreReader(input.dbPath, (db) =>
    Effect.try({
      try: () => {
        const records = db
          .query(`
              WITH ranked AS (
                SELECT *,
                  ROW_NUMBER() OVER (
                    PARTITION BY machine_id, issue_key
                    ORDER BY observed_at DESC, id DESC
                  ) AS rank_all,
                  ROW_NUMBER() OVER (
                    PARTITION BY machine_id, issue_key, outcome = 'observed'
                    ORDER BY observed_at DESC, id DESC
                  ) AS rank_outcome,
                  MAX(observed_at) OVER (PARTITION BY machine_id, issue_key) AS key_latest
                FROM jira_issue_observations
                WHERE (? IS NULL OR machine_id = ?) ${keyFilter}
              )
              SELECT * FROM ranked
              WHERE rank_all = 1 OR (outcome = 'observed' AND rank_outcome = 1)
              ORDER BY key_latest DESC, machine_id, issue_key, rank_all
              LIMIT ?
            `)
          .all(input.machineId ?? null, input.machineId ?? null, ...keyParams, 2 * (limit + 1)) as JiraIssueRecord[];
        return groupLatest(
          records,
          (record) => JSON.stringify([record.machine_id, record.issue_key]),
          jiraIssueObservationFromRecord,
          limit,
        );
      },
      catch: (cause) => usageStoreReadError('queryLatestJiraIssueObservations', input.dbPath, cause),
    }),
  );
};

export const queryWorkFactRunStates = (
  input: QueryWorkFactRunStatesInput,
): Effect.Effect<WorkFactRunStates, UsageStoreError> =>
  withUsageStoreReader(input.dbPath, (db) =>
    Effect.try({
      try: () => {
        const records = db.query('SELECT * FROM work_fact_run_state ORDER BY source_id').all() as RunStateRecord[];
        const runs: WorkFactRunState[] = [];
        let skipped = 0;
        for (const record of records) {
          const ranAt: CanonicalInstant | null = normalizeIsoTimestamp(record.ran_at);
          const outcomeCode = record.outcome_code ?? null;
          if (
            !isWorkFactSourceId(record.source_id) ||
            ranAt === null ||
            typeof record.machine_id !== 'string' ||
            record.machine_id.length === 0 ||
            !(Number.isSafeInteger(record.observed) && record.observed >= 0) ||
            !(Number.isSafeInteger(record.failed) && record.failed >= 0) ||
            !(record.disabled === 0 || record.disabled === 1) ||
            !(record.message === null || typeof record.message === 'string') ||
            !(outcomeCode === null || outcomeCode === 'unauthenticated')
          ) {
            skipped += 1;
            continue;
          }
          runs.push({
            disabled: record.disabled === 1,
            failed: record.failed,
            machineId: record.machine_id,
            message: record.message,
            observed: record.observed,
            outcomeCode,
            ranAt,
            sourceId: record.source_id,
          });
        }
        return { runs, skipped };
      },
      catch: (cause) => usageStoreReadError('queryWorkFactRunStates', input.dbPath, cause),
    }),
  );
