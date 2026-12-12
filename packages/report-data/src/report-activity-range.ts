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
 * The shell reads sparse session counts for the selected period and focused filters.
 * A single read-only snapshot of the current or inspected revision supplies both the
 * period (ADR 0019) and the local day and hour counts (ADR 0018). Unavailable stores
 * and revisions surface as typed `UsageStoreError` failures.
 */
export const queryCurrentReportActivityRange = (
  input: QueryCurrentReportActivityRangeInput,
): Effect.Effect<ReportActivityRange, UsageStoreError> =>
  queryCurrentServedReportActivityRange({
    dbPath: input.dbPath,
    ...(input.now === undefined ? {} : { now: input.now }),
    selection: input.selection,
  });
