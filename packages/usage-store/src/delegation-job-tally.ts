import { DELEGATION_CONFIG_BOUNDS } from '@ai-usage/report-core/delegation-policy';
import {
  DELEGATION_CATALOGED_HARNESSES,
  DELEGATION_EXECUTOR_HARNESSES,
  type DelegationExecutorHarness,
} from '@ai-usage/report-core/delegation-vocabulary';
import { Effect } from 'effect';
import { withUsageStoreReader } from './connections';
import { assertDelegationTables } from './delegation-store';
import { type UsageStoreError, usageStoreError, usageStoreReadError } from './errors';
import type { SqliteDatabase } from './sqlite-database';

/**
 * Counts over every recorded delegation job, computed in SQL through the query-only reader (ADR
 * 0009): what the settings page shows as "Models observed in runs" and the observed side of each
 * declared model. Counts only: no rate, no ranking, no order by a count. A list read of the newest
 * jobs is not a tally; these reads see every row, whatever the list bound.
 */

export const DELEGATION_TALLY_BOUNDS = {
  /** Groups one model tally returns; the rest are counted in `omitted`. */
  maxGroups: 200,
  /** Catalog entries one catalog tally accepts (the delegation config's model bound). */
  maxCatalogEntries: DELEGATION_CONFIG_BOUNDS.maxModels,
  /** Harnesses one catalog entry may list. */
  maxEntryHarnesses: DELEGATION_CATALOGED_HARNESSES.length,
} as const;

export interface DelegationModelTallyRow {
  readonly harness: DelegationExecutorHarness;
  readonly jobs: number;
  readonly lastSeenAt: string;
  readonly modelRequested: string;
  /** `null` when the harness did not report the model it ran. */
  readonly modelResolved: string | null;
}

export interface DelegationModelTally {
  /** Groups beyond `maxGroups`, never silently dropped. */
  readonly omitted: number;
  /** Ordered by harness, model requested, then model resolved with `null` last; never by a count. */
  readonly rows: readonly DelegationModelTallyRow[];
  /** Groups whose stored harness is outside the executor vocabulary: counted, not shown. */
  readonly skipped: number;
}

export interface DelegationCatalogTallyEntry {
  readonly alias: string | null;
  readonly harnesses: readonly string[];
  readonly nativeId: string;
}

export interface DelegationCatalogObservation {
  readonly jobs: number;
  /** `requested_at` of the newest matching job (ties broken by job id, as the job list orders). */
  readonly lastSeenAt: string;
  /** What the harness reported running on that newest job. */
  readonly modelResolved: string;
}

/**
 * Runs every statement of one tally in one read transaction, so a job the engine commits between two of
 * them cannot make one answer mix two database states (a count from one, the rows from the next).
 */
const inOneSnapshot = <Value>(db: SqliteDatabase, read: () => Value): Value => {
  db.exec('BEGIN');
  try {
    const value = read();
    db.exec('COMMIT');
    return value;
  } catch (cause) {
    db.exec('ROLLBACK');
    throw cause;
  }
};

const isExecutorHarness = (value: string): value is DelegationExecutorHarness =>
  (DELEGATION_EXECUTOR_HARNESSES as readonly string[]).includes(value);

interface ModelGroupRecord {
  readonly executor_harness: string;
  readonly jobs: number;
  readonly last_seen_at: string;
  readonly model_requested: string;
  readonly model_resolved: string | null;
}

const GROUPED_MODELS = `
  FROM delegation_jobs
  WHERE executor_harness IS NOT NULL AND model_requested IS NOT NULL
  GROUP BY executor_harness, model_requested, model_resolved
`;

/** Jobs per (harness, model requested, model resolved) over every recorded job. */
export const queryDelegationModelTally = (input: {
  readonly dbPath: string;
}): Effect.Effect<DelegationModelTally, UsageStoreError> =>
  withUsageStoreReader(input.dbPath, (db) =>
    Effect.try({
      try: () =>
        inOneSnapshot(db, () => {
          assertDelegationTables(db, (message) =>
            usageStoreError('queryDelegationModelTally', input.dbPath, message, 'schema-too-old'),
          );
          const total = (
            db.query(`SELECT COUNT(*) AS groups FROM (SELECT 1 ${GROUPED_MODELS})`).get() as {
              groups: number;
            }
          ).groups;
          const records = db
            .query(`
              SELECT executor_harness, model_requested, model_resolved,
                     COUNT(*) AS jobs, MAX(requested_at) AS last_seen_at
              ${GROUPED_MODELS}
              ORDER BY executor_harness, model_requested, model_resolved IS NULL, model_resolved
              LIMIT ?
            `)
            .all(DELEGATION_TALLY_BOUNDS.maxGroups) as ModelGroupRecord[];
          const rows: DelegationModelTallyRow[] = [];
          let skipped = 0;
          for (const record of records) {
            if (isExecutorHarness(record.executor_harness)) {
              rows.push({
                harness: record.executor_harness,
                jobs: record.jobs,
                lastSeenAt: record.last_seen_at,
                modelRequested: record.model_requested,
                modelResolved: record.model_resolved,
              });
            } else {
              skipped++;
            }
          }
          return { omitted: total - records.length, rows, skipped };
        }),
      catch: (cause) => usageStoreReadError('queryDelegationModelTally', input.dbPath, cause),
    }),
  );

const validCatalogEntries = (entries: readonly DelegationCatalogTallyEntry[]): boolean =>
  entries.length <= DELEGATION_TALLY_BOUNDS.maxCatalogEntries &&
  entries.every((entry) => entry.harnesses.length <= DELEGATION_TALLY_BOUNDS.maxEntryHarnesses);

/**
 * Per catalog entry, in order: every job with a resolved model whose requested model is the entry's
 * native id or alias and whose harness the entry lists, counted, with the newest one's instant and
 * resolved model; `null` when no job matches. Independent of the group bound of the model tally.
 */
export const queryDelegationCatalogTally = (input: {
  readonly dbPath: string;
  readonly entries: readonly DelegationCatalogTallyEntry[];
}): Effect.Effect<readonly (DelegationCatalogObservation | null)[], UsageStoreError> => {
  if (!validCatalogEntries(input.entries)) {
    return Effect.fail(
      usageStoreError(
        'queryDelegationCatalogTally',
        input.dbPath,
        `A catalog tally takes at most ${DELEGATION_TALLY_BOUNDS.maxCatalogEntries} entries of at most ${DELEGATION_TALLY_BOUNDS.maxEntryHarnesses} harnesses`,
        'invalid-input',
      ),
    );
  }
  return withUsageStoreReader(input.dbPath, (db) =>
    Effect.try({
      try: () =>
        inOneSnapshot(db, () => {
          assertDelegationTables(db, (message) =>
            usageStoreError('queryDelegationCatalogTally', input.dbPath, message, 'schema-too-old'),
          );
          return input.entries.map((entry): DelegationCatalogObservation | null => {
            if (entry.harnesses.length === 0) {
              return null;
            }
            const models = entry.alias === null ? [entry.nativeId] : [entry.nativeId, entry.alias];
            const where = `
            WHERE model_resolved IS NOT NULL
              AND executor_harness IN (${entry.harnesses.map(() => '?').join(', ')})
              AND model_requested IN (${models.map(() => '?').join(', ')})
          `;
            const params = [...entry.harnesses, ...models];
            const { jobs } = db.query(`SELECT COUNT(*) AS jobs FROM delegation_jobs ${where}`).get(...params) as {
              jobs: number;
            };
            if (jobs === 0) {
              return null;
            }
            const latest = db
              .query(`
                SELECT requested_at, model_resolved FROM delegation_jobs ${where}
                ORDER BY requested_at DESC, job_id DESC
                LIMIT 1
              `)
              .get(...params) as { model_resolved: string; requested_at: string };
            return { jobs, lastSeenAt: latest.requested_at, modelResolved: latest.model_resolved };
          });
        }),
      catch: (cause) => usageStoreReadError('queryDelegationCatalogTally', input.dbPath, cause),
    }),
  );
};
