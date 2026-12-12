import type { ReportActivityRange, ReportActivitySelection } from '@ai-usage/report-core/report-activity-range';
import { queryCurrentServedReportActivityRange, type UsageStoreError } from '@ai-usage/usage-store/reader';
import type { Effect } from 'effect';

export interface QueryCurrentReportActivityRangeInput {
  readonly dbPath: string;
  /** The read time that decides whether a revision is still served; the window itself follows `generatedAt`. */
  readonly now?: number;
  /** The app-wide selection: its period is resolved against the revision's `generatedAt`. */
  readonly selection: ReportActivitySelection;
}

/**
 * The application shell's activity range: sessions per local day and hour of the current served
 * revision for one selection (period, harness, machine, origin), as sparse bounded cells. It counts the
 * rows of the Overview's day aggregate on its clock (ADR 0018), with the periods of ADR 0019 and the
 * filters of the focused report queries, inside one read-only snapshot of the current revision. A missing store,
 * a store without a publication and an incompatible store stay typed `UsageStoreError`s; the read
 * never answers an empty range in their place.
 */
export const queryCurrentReportActivityRange = (
  input: QueryCurrentReportActivityRangeInput,
): Effect.Effect<ReportActivityRange, UsageStoreError> =>
  queryCurrentServedReportActivityRange({
    dbPath: input.dbPath,
    ...(input.now === undefined ? {} : { now: input.now }),
    selection: input.selection,
  });
