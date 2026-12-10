import type { ReportActivityRange } from '@ai-usage/report-core/report-activity-range';
import { queryCurrentServedReportActivityRange, type UsageStoreError } from '@ai-usage/usage-store/reader';
import type { Effect } from 'effect';

export interface QueryCurrentReportActivityRangeInput {
  readonly dbPath: string;
  /** The read time that decides whether a revision is still served; the window itself follows `generatedAt`. */
  readonly now?: number;
}

/**
 * The application shell's activity range: sessions per local day of the current served revision over
 * the thirty days ending on the local day of its `generatedAt`, dense. It counts with the Overview's
 * own day aggregate (ADR 0018) inside one read-only snapshot of the current revision. A missing store,
 * a store without a publication and an incompatible store stay typed `UsageStoreError`s; the read
 * never answers an empty range in their place.
 */
export const queryCurrentReportActivityRange = (
  input: QueryCurrentReportActivityRangeInput,
): Effect.Effect<ReportActivityRange, UsageStoreError> =>
  queryCurrentServedReportActivityRange({
    dbPath: input.dbPath,
    ...(input.now === undefined ? {} : { now: input.now }),
  });
