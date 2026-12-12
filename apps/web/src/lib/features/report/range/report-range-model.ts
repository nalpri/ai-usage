import type { FocusedDateDomain } from '@ai-usage/report-core/focused-report-query';
import type { DashboardDateRangeSearch } from '../../../foundation/dashboard/dashboard-search';
import {
  DAY_MS,
  dateBoundsForRange,
  dateFromIndex,
  dateIndexFrom,
  endOfDay,
  parseLocalDate,
  rollingDaysAgo,
  startOfDay,
  toDateInputValue,
} from '../../../foundation/date-range';
import type { MigrationGranularity } from '../../../foundation/overview-model';
import type { TimeRangeSelectionIndexes } from '../../../foundation/time-range-control-state';

export const reportRangeEditKey = (range: DashboardDateRangeSearch): string =>
  JSON.stringify([range.mode, range.from ?? null, range.to ?? null]);

export interface ReportRangeProjection {
  readonly dayCount: number;
  readonly displayFrom: string;
  readonly displayTo: string;
  readonly domainFirst: Date;
  readonly domainLast: Date;
  readonly maxIndex: number;
  readonly selectionIndexes: TimeRangeSelectionIndexes;
  readonly summary: string;
}

/**
 * The range a brush selection stands on, as projected onto the brush scale. It names the range
 * only: the chart options are a separate key, so a change of options never reads as a new range.
 */
export const reportBrushRangeKey = (range: DashboardDateRangeSearch, projection: ReportRangeProjection): string =>
  JSON.stringify([
    reportRangeEditKey(range),
    projection.domainFirst.getTime(),
    projection.maxIndex,
    ...projection.selectionIndexes,
  ]);

/** What a range brush holds when the address changes. */
export interface ReportBrushHolding {
  /** True while a pointer drag or a keyboard series is under way on this brush. */
  readonly gesture: boolean;
  /** Options key of the address this brush last synchronized with. */
  readonly optionsKey: string;
  /**
   * Ranges this brush stands or stood on, committed by it or adopted from the other brush of the
   * page, whose navigation was sent and has not reached the address yet (`reportBrushPendingAfter`);
   * oldest first.
   */
  readonly pendingRangeKeys: readonly string[];
  /** Range key of the address this brush last synchronized with. */
  readonly rangeKey: string;
  /**
   * True once a navigation this brush did not send (a history traversal, a link built on another
   * address) aborted what it had on its way, until the brush shows the address or sends a range.
   * What the brush holds then no longer tells what the address shows.
   */
  readonly superseded: boolean;
}

/** What the address says now. */
export interface ReportBrushAddress {
  readonly optionsKey: string;
  readonly rangeKey: string;
}

export type ReportBrushAddressDecision =
  /** The address names what this brush already synchronized. */
  | { readonly type: 'none' }
  /** A gesture is under way: decide again once it ends, never cancel it. */
  | { readonly type: 'wait' }
  /**
   * The address reached a range this brush holds. The selection stays; the ranges before it are
   * superseded and the ones after it are still on their way. With none left, the selection is the
   * address range itself. Any new options are taken as well.
   */
  | { readonly pendingRangeKeys: readonly string[]; readonly type: 'acknowledge' }
  /** Only the options changed: take them and keep the selection, its projection and the edit run. */
  | { readonly type: 'apply-options' }
  /** The address names a range this brush neither holds nor adopted: show it. */
  | { readonly type: 'replace' };

/**
 * The one rule both range brushes of the report page follow when the address changes.
 *
 * | Address against what the brush holds                      | Idle               | Gesture |
 * |-----------------------------------------------------------|--------------------|---------|
 * | superseded (traversal, aborting link), whatever the address | replace           | wait    |
 * | range and options unchanged                               | none               | none    |
 * | options changed only (Auto recomputed the interval, ...)  | apply-options      | wait    |
 * | range is one of the pending ranges, whatever the options  | acknowledge (rest) | wait    |
 * | range neither synchronized nor pending (Back, a link, ...) | replace            | wait    |
 *
 * A later navigation aborts an earlier one that has not landed, so the address reaching a pending
 * range supersedes every range committed or adopted before it: the last match is the one. A landing
 * that names none of the pending ranges aborted them all, even when the address names what the brush
 * synchronized: `decideReportBrushLanding` answers it.
 */
export const decideReportBrushAddress = (
  held: ReportBrushHolding,
  address: ReportBrushAddress,
): ReportBrushAddressDecision => {
  if (held.superseded) {
    return held.gesture ? { type: 'wait' } : { type: 'replace' };
  }
  if (address.rangeKey === held.rangeKey && address.optionsKey === held.optionsKey) {
    return { type: 'none' };
  }
  if (held.gesture) {
    return { type: 'wait' };
  }
  const landed = held.pendingRangeKeys.lastIndexOf(address.rangeKey);
  if (landed >= 0) {
    return { pendingRangeKeys: held.pendingRangeKeys.slice(landed + 1), type: 'acknowledge' };
  }
  if (address.rangeKey === held.rangeKey) {
    return { type: 'apply-options' };
  }
  return { type: 'replace' };
};

export type ReportBrushLandingDecision =
  /** Nothing was aborted, or the address decision answers the landing. */
  | { readonly type: 'none' }
  /**
   * A gesture is under way and goes on over the address: nothing is waited for any more, the edit
   * run starts from the address range (a gesture that ends on any other range is sent), and the
   * brush is superseded (a gesture that ends without sending leaves it drawing the address).
   */
  | { readonly type: 'drop-pending' }
  /** Every pending range was aborted: nothing is waited for and the brush shows the address. */
  | { readonly type: 'replace' };

/**
 * What a range brush does when a navigation lands, whatever the address says. The navigation that
 * lands is the last one started, so it aborted every navigation sent before it that had not landed.
 * A landing on a range none of the pending entries names (a link, a sort or a filter built from the
 * address while a brush range was on its way, which may change neither the range nor the options)
 * leaves nothing on its way. A landing on a pending range is the address decision's to acknowledge.
 * A history traversal empties the pending list when it starts; landing during a gesture, it is
 * answered like such a link. Idle, the address decision already showed the address.
 */
export const decideReportBrushLanding = (
  held: ReportBrushHolding,
  address: ReportBrushAddress,
): ReportBrushLandingDecision => {
  if (held.superseded && held.gesture) {
    return { type: 'drop-pending' };
  }
  if (held.pendingRangeKeys.length === 0 || held.pendingRangeKeys.includes(address.rangeKey)) {
    return { type: 'none' };
  }
  return held.gesture ? { type: 'drop-pending' } : { type: 'replace' };
};

/**
 * The ranges a brush waits for once it commits or adopts `next` while the address names `address`.
 * A pending entry stands for a navigation that was sent, as the navigation layer reports it
 * (`sent`): a range it did not send is not on its way, so it is not listed, and when the ranges
 * before it land nothing is left pending and the brush draws the range the address names. A range
 * that was sent but names the address range (a commit back to it while another range is on its way)
 * aborts every navigation before it, and its landing changes no range key: nothing is left to wait for.
 */
export const reportBrushPendingAfter = (
  pendingRangeKeys: readonly string[],
  next: { readonly range: DashboardDateRangeSearch; readonly rangeKey: string; readonly sent: boolean },
  address: DashboardDateRangeSearch,
): readonly string[] => {
  if (!next.sent) {
    return pendingRangeKeys;
  }
  return reportRangeEditKey(next.range) === reportRangeEditKey(address) ? [] : [...pendingRangeKeys, next.rangeKey];
};

const inputDateFormatter = new Intl.DateTimeFormat('en', { day: '2-digit', month: 'short', year: 'numeric' });
const summaryDayFormatter = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short' });
const summaryEndFormatter = new Intl.DateTimeFormat('en', { day: '2-digit', month: 'short', year: 'numeric' });
const brushMonthFormatter = new Intl.DateTimeFormat('en', { month: 'short' });
const brushDayFormatter = new Intl.DateTimeFormat('en', { day: 'numeric' });
const brushFirstDayFormatter = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short' });

const CANONICAL_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const validDomainDate = (value: string | undefined, fallback: Date): Date => {
  if (!value) {
    return fallback;
  }
  const localDate = parseLocalDate(value);
  if (localDate) {
    return localDate;
  }
  if (CANONICAL_DATE_PATTERN.test(value)) {
    return fallback;
  }
  const parsedTimestamp = new Date(value);
  return Number.isFinite(parsedTimestamp.getTime()) ? parsedTimestamp : fallback;
};

export const rangeBounds = (
  range: DashboardDateRangeSearch,
  generatedAt: Date,
): { readonly from: Date | null; readonly to: Date | null } => {
  const bounds = dateBoundsForRange(range.mode, generatedAt, range.from ?? '', range.to ?? '');
  return {
    from: bounds.from ? startOfDay(bounds.from) : null,
    to: bounds.to ? endOfDay(bounds.to) : null,
  };
};

const UNSTATED = new Date(Number.NaN);

/** An open-start period in the period control's words: "All time", or "Until <last day>". */
const openStartSummary = (to: Date | null): string =>
  to === null ? 'All time' : `Until ${summaryEndFormatter.format(startOfDay(to))}`;

export const reportRangeProjection = (
  range: DashboardDateRangeSearch,
  generatedAt: Date,
  domain: FocusedDateDomain | null,
): ReportRangeProjection => {
  const fallbackLast = startOfDay(generatedAt);
  const fallbackFirst = rollingDaysAgo(fallbackLast, 30);
  const bounds = rangeBounds(range, generatedAt);
  const fallbackSelectedFrom = startOfDay(bounds.from ?? validDomainDate(domain?.first, fallbackFirst));
  const fallbackSelectedTo = startOfDay(
    bounds.to ?? (range.mode === 'all' ? validDomainDate(domain?.last, fallbackLast) : fallbackLast),
  );
  const selectedFrom =
    bounds.from === null && fallbackSelectedFrom.getTime() > fallbackSelectedTo.getTime()
      ? fallbackSelectedTo
      : fallbackSelectedFrom;
  const selectedTo =
    bounds.to === null && fallbackSelectedTo.getTime() < selectedFrom.getTime() ? selectedFrom : fallbackSelectedTo;
  const dataFirst = startOfDay(validDomainDate(domain?.first, selectedFrom));
  const dataLast = startOfDay(validDomainDate(domain?.last, selectedTo));
  const domainFirst = new Date(Math.min(dataFirst.getTime(), selectedFrom.getTime()));
  const domainLast = new Date(Math.max(dataLast.getTime(), selectedTo.getTime()));
  const maxIndex = Math.max(0, dateIndexFrom(domainLast, domainFirst));
  const from = selectedFrom;
  const to = selectedTo;
  const fromIndex = Math.max(0, Math.min(maxIndex, dateIndexFrom(from, domainFirst)));
  const toIndex = Math.max(fromIndex, Math.min(maxIndex, dateIndexFrom(to, domainFirst)));
  const days = Math.round((to.getTime() - from.getTime()) / DAY_MS) + 1;
  // An open start with no recorded date has no start to state: the fallback window above only
  // places the brush, so the summary names the open period instead of inventing its first day.
  const startUnstated = bounds.from === null && validDomainDate(domain?.first, UNSTATED) === UNSTATED;
  return {
    dayCount: days,
    displayFrom: inputDateFormatter.format(from),
    displayTo: inputDateFormatter.format(to),
    domainFirst,
    domainLast,
    maxIndex,
    selectionIndexes: [fromIndex, toIndex],
    summary: startUnstated
      ? openStartSummary(bounds.to)
      : `${summaryDayFormatter.format(from)} → ${summaryEndFormatter.format(to)} · ${days} ${days === 1 ? 'day' : 'days'}`,
  };
};

/**
 * A direct link or a reload has no previous brush to restore. Expand around the
 * selected calendar dates, even for a day far in the past or a report with no hits.
 */
export const widerReportRange = (range: DashboardDateRangeSearch, generatedAt: Date): DashboardDateRangeSearch => {
  if (range.mode === 'today') {
    return { mode: '7d' };
  }
  if (range.mode === '7d') {
    return { mode: '30d' };
  }
  if (range.mode === '30d') {
    return { mode: '90d' };
  }
  const { from, to } = rangeBounds(range, generatedAt);
  if (!(from && to)) {
    return { mode: 'all' };
  }
  const first = startOfDay(from);
  const days = dateIndexFrom(to, first) + 1;
  const size = [7, 30, 90].find((length) => length > days);
  if (!size || days < 1) {
    return { mode: 'all' };
  }
  const left = dateFromIndex(first, -Math.floor((size - days) / 2));
  const last = Math.max(startOfDay(generatedAt).getTime(), startOfDay(to).getTime());
  const end = new Date(Math.min(dateFromIndex(left, size - 1).getTime(), last));
  return { mode: 'custom', from: toDateInputValue(dateFromIndex(end, 1 - size)), to: toDateInputValue(end) };
};

export type CustomRangeValidation =
  | {
      readonly invalidField: 'from' | 'range' | 'to';
      readonly message: string;
      readonly status: 'invalid';
    }
  | { readonly range: DashboardDateRangeSearch; readonly status: 'valid' };

export const validateCustomRangeInputs = (fromInput: string, toInput: string): CustomRangeValidation => {
  const from = parseLocalDate(fromInput);
  const to = parseLocalDate(toInput, true);
  if (!from) {
    return { invalidField: 'from', message: 'Enter a valid From date (YYYY-MM-DD).', status: 'invalid' };
  }
  if (!to) {
    return { invalidField: 'to', message: 'Enter a valid To date (YYYY-MM-DD).', status: 'invalid' };
  }
  if (from.getTime() > to.getTime()) {
    return {
      invalidField: 'range',
      message: 'From date must be on or before To date.',
      status: 'invalid',
    };
  }
  return {
    range: { from: toDateInputValue(from), mode: 'custom', to: toDateInputValue(to) },
    status: 'valid',
  };
};

export const customRangeFromIndexes = (
  projection: ReportRangeProjection,
  indexes: TimeRangeSelectionIndexes,
): DashboardDateRangeSearch => {
  const from = dateFromIndex(projection.domainFirst, indexes[0]);
  const to = dateFromIndex(projection.domainFirst, indexes[1]);
  return {
    from: toDateInputValue(startOfDay(from)),
    mode: 'custom',
    to: toDateInputValue(endOfDay(to)),
  };
};

export const inputValueForRange = (date: Date): string => toDateInputValue(date);

export type ReportRangePointerFinishType = 'pointerCancel' | 'pointerCaptureLost' | 'pointerEnd';

export const reportRangePointerFinishType = (eventType: string): ReportRangePointerFinishType => {
  if (eventType === 'pointercancel') {
    return 'pointerCancel';
  }
  if (eventType === 'lostpointercapture') {
    return 'pointerCaptureLost';
  }
  return 'pointerEnd';
};

export interface BrushAxisTick {
  readonly index: number;
  readonly label: string;
  readonly pct: number;
}

export const brushAxisTicks = (domainFirst: Date, maxIndex: number, maxLabels = 8): BrushAxisTick[] => {
  if (maxIndex <= 0) {
    return [];
  }
  const ticks: BrushAxisTick[] = [];
  if (maxIndex < 14) {
    for (let index = 0; index <= maxIndex; index += 1) {
      const date = dateFromIndex(domainFirst, index);
      ticks.push({
        index,
        label:
          index === 0 || date.getDate() === 1 ? brushFirstDayFormatter.format(date) : brushDayFormatter.format(date),
        pct: (index / maxIndex) * 100,
      });
    }
  } else {
    let previousMonth = domainFirst.getMonth();
    for (let index = 1; index <= maxIndex; index += 1) {
      const date = dateFromIndex(domainFirst, index);
      const month = date.getMonth();
      if (month === previousMonth) {
        continue;
      }
      previousMonth = month;
      const monthLabel = brushMonthFormatter.format(date);
      ticks.push({
        index,
        label: month === 0 ? `${monthLabel} ’${String(date.getFullYear()).slice(-2)}` : monthLabel,
        pct: (index / maxIndex) * 100,
      });
    }
  }
  const step = Math.max(1, Math.ceil(ticks.length / Math.max(1, maxLabels)));
  return ticks.filter(
    (tick, index) => index % step === 0 || (maxIndex < 14 && tick.index > 0 && tick.label.includes(' ')),
  );
};

export type TimelineGranularityPreference = MigrationGranularity | 'auto';

/** Up to this many selected days the chart keeps one bar per day (the 90d preset is 91). */
export const AUTO_INTERVAL_DAY_LIMIT_DAYS = 120;

/** Up to this many selected days the chart uses weeks; beyond it, months. */
export const AUTO_INTERVAL_WEEK_LIMIT_DAYS = 730;

export const resolveTimelineGranularity = (
  preference: TimelineGranularityPreference,
  selectedDayCount: number,
): MigrationGranularity => {
  if (preference !== 'auto') {
    return preference;
  }
  if (selectedDayCount <= AUTO_INTERVAL_DAY_LIMIT_DAYS) {
    return 'day';
  }
  return selectedDayCount <= AUTO_INTERVAL_WEEK_LIMIT_DAYS ? 'week' : 'month';
};
