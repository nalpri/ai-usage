import { Database } from 'bun:sqlite';
import { REVIEW_ATTEMPT_BOUNDS, type ReviewAttemptState } from '@ai-usage/report-core/work-attempts';
import { queryReviewAttempts } from '@ai-usage/usage-store/reader';
import { Effect, Result } from 'effect';
import { describeFailure, sha256 } from './compare-stored-guards-shared';

/**
 * The stored review attempts as the store's own read returns them (`queryReviewAttempts`), read whole: one read
 * per (machine, target, state) partition, the finest the read filters, so a list bound truncates nothing unless one
 * partition holds more rows than the bound (`truncatedReads` counts those reads). A read that fails (a JSON column
 * that no longer decodes fails it as `corrupt`) is counted by its tag and reason, with the rows of its partition.
 */
export interface ReviewAttemptsCount {
  /** Rows the reads returned as attempts. */
  readonly attempts: number;
  /** sha256 of the returned attempts as JSON, partition after partition, in the order each read returns them. */
  readonly attemptsSha256: string;
  readonly partitions: number;
  /** Failed reads by `<tag>, <reason>`. */
  readonly readFailures: Readonly<Record<string, number>>;
  readonly rows: number;
  /** Rows of the partitions whose read failed. */
  readonly rowsInFailedReads: number;
  /** Rows no read reached (`rows` less the returned, skipped and failed ones); 0 unless a read was truncated. */
  readonly rowsNotReached: number;
  /** Rows the reads counted as no longer valid. */
  readonly skipped: number;
  readonly truncatedReads: number;
  /** Skipped rows listed for their reservation's release (`UnreadableReviewAttempt`). */
  readonly unreadable: number;
  /** sha256 of the listed tuples as JSON, in the same order as the attempts. */
  readonly unreadableSha256: string;
}

interface ReviewAttemptPartition {
  readonly harness: string;
  readonly machineId: string;
  readonly rows: number;
  readonly sourceSessionId: string;
  readonly state: string;
}

const reviewAttemptPartitions = (dbPath: string): readonly ReviewAttemptPartition[] => {
  const db = new Database(dbPath, { readonly: true, strict: true });
  try {
    db.run('PRAGMA query_only = ON');
    return db
      .query<ReviewAttemptPartition, []>(
        `SELECT machine_id AS machineId, target_harness AS harness, source_session_id AS sourceSessionId, state,
                COUNT(*) AS rows
           FROM review_attempts
          GROUP BY machine_id, target_harness, source_session_id, state
          ORDER BY machine_id, target_harness, source_session_id, state`,
      )
      .all();
  } finally {
    db.close();
  }
};

export const countReviewAttempts = async (dbPath: string): Promise<ReviewAttemptsCount> => {
  const partitions = reviewAttemptPartitions(dbPath);
  const attempts: unknown[] = [];
  const unreadable: unknown[] = [];
  const readFailures: Record<string, number> = {};
  let skipped = 0;
  let truncatedReads = 0;
  let rowsInFailedReads = 0;
  for (const partition of partitions) {
    const read = await Effect.runPromise(
      Effect.result(
        queryReviewAttempts({
          dbPath,
          limit: REVIEW_ATTEMPT_BOUNDS.maxListLimit,
          machineId: partition.machineId,
          states: [partition.state as ReviewAttemptState],
          target: { harness: partition.harness, sourceSessionId: partition.sourceSessionId },
        }),
      ),
    );
    if (Result.isFailure(read)) {
      const reason = describeFailure(read.failure);
      readFailures[reason] = (readFailures[reason] ?? 0) + 1;
      rowsInFailedReads += partition.rows;
      continue;
    }
    attempts.push(...read.success.attempts);
    unreadable.push(...read.success.unreadable);
    skipped += read.success.skipped;
    truncatedReads += read.success.truncated ? 1 : 0;
  }
  const rows = partitions.reduce((total, partition) => total + partition.rows, 0);
  return {
    attempts: attempts.length,
    attemptsSha256: sha256(JSON.stringify(attempts)),
    partitions: partitions.length,
    readFailures: Object.fromEntries(Object.entries(readFailures).sort(([left], [right]) => left.localeCompare(right))),
    rows,
    rowsInFailedReads,
    rowsNotReached: rows - attempts.length - skipped - rowsInFailedReads,
    skipped,
    truncatedReads,
    unreadable: unreadable.length,
    unreadableSha256: sha256(JSON.stringify(unreadable)),
  };
};
