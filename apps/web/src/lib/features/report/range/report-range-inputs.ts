import type { DashboardDateRangeSearch } from '../../../foundation/dashboard/dashboard-search';
import type { TimeRangeControlEvent } from '../../../foundation/time-range-control-state';
import { reportRangePointerFinishType } from './report-range-model';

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

/** Both brushes translate DOM input identically. Each owns its selection, navigation and timer. */
export const createReportRangeHandlers = ({
  applyTransition,
  blockedByOtherPointer,
  scheduleSettle,
}: {
  applyTransition: (event: TimeRangeControlEvent) => boolean;
  blockedByOtherPointer: () => boolean;
  scheduleSettle: () => void;
}) => {
  const captureHandledPointer = (event: PointerEvent, handled: boolean): void => {
    if (!handled) {
      return;
    }
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    event.preventDefault();
  };

  const beginHandle = (event: PointerEvent, handle: 'start' | 'end'): void => {
    const target = event.currentTarget as HTMLElement;
    const trackWidth = target.parentElement?.getBoundingClientRect().width ?? 0;
    captureHandledPointer(
      event,
      applyTransition({
        button: event.button,
        clientX: event.clientX,
        handle,
        interaction: 'selection-handle',
        pointerId: event.pointerId,
        trackWidth,
        type: 'pointerStart',
      }),
    );
  };

  const beginPan = (event: PointerEvent): void => {
    const target = event.currentTarget as HTMLElement;
    const trackWidth = target.parentElement?.getBoundingClientRect().width ?? 0;
    captureHandledPointer(
      event,
      applyTransition({
        button: event.button,
        clientX: event.clientX,
        interaction: 'selection-pan',
        pointerId: event.pointerId,
        trackWidth,
        type: 'pointerStart',
      }),
    );
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (applyTransition({ clientX: event.clientX, pointerId: event.pointerId, type: 'pointerMove' })) {
      event.preventDefault();
    }
  };

  const finishPointer = (event: PointerEvent): void => {
    const finishType = reportRangePointerFinishType(event.type);
    if (!applyTransition({ pointerId: event.pointerId, type: finishType })) {
      return;
    }
    const target = event.currentTarget as HTMLElement;
    if (finishType !== 'pointerCaptureLost' && target.hasPointerCapture(event.pointerId)) {
      target.releasePointerCapture(event.pointerId);
    }
    event.preventDefault();
  };

  const onHandleKeydown = (event: KeyboardEvent, edge: 'end' | 'start'): void => {
    // One input at a time across the page: a pointer drag on the other brush owns the range.
    if (
      blockedByOtherPointer() ||
      !applyTransition({
        axis: 'selection',
        handle: edge,
        key: event.key,
        shiftKey: event.shiftKey,
        type: 'keyboardMove',
      })
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    scheduleSettle();
  };
  return { beginHandle, beginPan, finishPointer, onHandleKeydown, onPointerMove };
};
