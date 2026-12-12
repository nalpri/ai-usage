import type { DashboardDateRangeSearch } from '../../../foundation/dashboard/dashboard-search';

/**
 * One range brush of the page, as the other brushes see it.
 *
 * The report page shows two brushes over one report range (the period brush and the Activity
 * brush). Each keeps its own copy of the range until the address changes, and a committed range
 * reaches the address only once its navigation lands. A keyboard series settled by a press on the
 * other brush would otherwise leave that brush starting its gesture from the range before the
 * series, and its commit would undo the series.
 */
export interface ReportRangeInput {
  /** Hands a range this brush just committed and sent to every other brush, before its navigation lands. */
  readonly announce: (range: DashboardDateRangeSearch) => void;
  /** True while another brush's pointer drag owns the range: this brush takes no keyboard edit then. */
  readonly blockedByOtherPointer: () => boolean;
  /** Records whether this brush's pointer drag owns the range. */
  readonly holdPointer: (held: boolean) => void;
  readonly unregister: () => void;
}

export interface ReportRangeInputs {
  /** Registers one brush; `adopt` receives each range another brush commits. */
  readonly register: (adopt: (range: DashboardDateRangeSearch) => void) => ReportRangeInput;
}

export const createReportRangeInputs = (): ReportRangeInputs => {
  const adopters = new Map<symbol, (range: DashboardDateRangeSearch) => void>();
  let pointerOwner: symbol | null = null;
  return {
    register: (adopt) => {
      const id = Symbol('report range brush');
      adopters.set(id, adopt);
      return {
        announce: (range) => {
          for (const [other, otherAdopt] of adopters) {
            if (other !== id) {
              otherAdopt(range);
            }
          }
        },
        blockedByOtherPointer: () => pointerOwner !== null && pointerOwner !== id,
        holdPointer: (held) => {
          if (held) {
            pointerOwner = id;
          } else if (pointerOwner === id) {
            pointerOwner = null;
          }
        },
        unregister: () => {
          adopters.delete(id);
          if (pointerOwner === id) {
            pointerOwner = null;
          }
        },
      };
    },
  };
};

/** The brushes of the one report page in this browser tab; brushes register from an effect only. */
export const reportRangeInputs = createReportRangeInputs();
