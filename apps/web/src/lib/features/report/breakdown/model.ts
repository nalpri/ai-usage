import { processedTokensForAnalytics } from '@ai-usage/report-core/analytics';
import type { AnalyticsExportRow } from '@ai-usage/report-core/csv';
import type { FocusedBreakdownGroup } from '@ai-usage/report-core/focused-report-query';
import { PARTIALLY_MEASURED_LABEL } from '@ai-usage/report-core/provenance';
import type { BreakdownSort } from '../../../foundation/dashboard/dashboard-search';
import { fmtCompact, fmtCount, fmtMoney, fmtNum, fmtPct } from '../../../foundation/presentation/format';
import {
  type ApiValueMarkerFact,
  type ApiValuePresentation,
  aggregateApiValueMarkerFacts,
  aggregateApiValuePresentation,
  noMeasuredSession,
  sessionsWithoutTokenCountersLabel,
  USAGE_UNAVAILABLE_HINT,
} from '../../../foundation/presentation/report-value';
import {
  breakdownBarPresentation,
  breakdownModelLabel,
  breakdownPriceStateLabel,
  filterAndSortBreakdownGroups,
} from '../group-panel-presentation';
import type { ReportEmptyState } from '../report-empty-state';

export interface BreakdownRowView {
  readonly ariaLabel: string;
  readonly cacheLabel: string;
  readonly freshLabel: string;
  readonly freshTitle: string;
  readonly group: FocusedBreakdownGroup;
  readonly label: string;
  readonly priceState: 'measured' | 'partially measured' | 'unavailable' | 'zero';
  readonly pricingCoverage: string;
  readonly sessionSummary: string;
  /** What qualifies a non-exact value, for its provenance marker; empty when the value is exact. */
  readonly valueFacts: readonly ApiValueMarkerFact[];
  readonly valueLabel: string;
  readonly widthPercent: number | null;
}

export interface ModelAnalysisRowView {
  readonly group: FocusedBreakdownGroup;
  readonly label: string;
  readonly priceState: BreakdownRowView['priceState'];
  readonly pricingCoverageLabel: string;
  readonly pricingQualification: string | null;
  readonly processedTokens: number;
  readonly processedTokensLabel: string;
  readonly processedTokensQualification: string | null;
  readonly processedTokensTitle: string;
  readonly shareLabel: string;
  readonly value: ApiValuePresentation;
  readonly valuePerMillion: ApiValuePresentation;
  /** Visible note under the API value when its counters, not its rates, make it a lower bound. */
  readonly valueQualification: string | null;
}

const usageUnavailableOnly = (group: FocusedBreakdownGroup): boolean =>
  noMeasuredSession(group.unmeasuredSessions, group.sessions);

const PROCESSED_TOKENS_DEFINITION = 'Processed tokens: cache read + cache write + input + output.';

/** A group's API value is a lower bound only when its price measurement says so (ADR 0018). */
const partiallyMeasured = (group: FocusedBreakdownGroup): boolean =>
  group.priceMeasurement.state === 'partially measured';

const modelPriceState = (group: FocusedBreakdownGroup): BreakdownRowView['priceState'] => {
  if (usageUnavailableOnly(group)) {
    return 'unavailable';
  }
  // Sessions without token counters are named beside the value, not marked on it (ADR 0118).
  if (partiallyMeasured(group)) {
    return 'partially measured';
  }
  return group.costSum === 0 ? 'zero' : 'measured';
};

const processedTokensTitle = (group: FocusedBreakdownGroup): string => {
  if (usageUnavailableOnly(group)) {
    return USAGE_UNAVAILABLE_HINT;
  }
  if (group.unmeasuredSessions > 0) {
    return `${PROCESSED_TOKENS_DEFINITION} Known subtotal; ${USAGE_UNAVAILABLE_HINT}`;
  }
  return PROCESSED_TOKENS_DEFINITION;
};

export const projectBreakdownRow = (
  group: FocusedBreakdownGroup,
  label: string,
  maxKnownCost: number,
): BreakdownRowView => {
  const unavailable = usageUnavailableOnly(group);
  const presentation = breakdownBarPresentation({
    knownCost: group.costSum,
    maxKnownCost,
    partiallyMeasured: partiallyMeasured(group),
    usageUnavailable: unavailable,
  });
  const value = aggregateApiValuePresentation(group.priceMeasurement);
  const missingCounters = sessionsWithoutTokenCountersLabel(group.unmeasuredSessions, group.sessions);
  return {
    ariaLabel: `${breakdownPriceStateLabel(presentation.state)} API-value bar`,
    cacheLabel: unavailable ? '— cache' : `${fmtPct(group.cacheHitPct)} cache`,
    freshLabel: unavailable ? '— fresh' : `${fmtCompact(group.fresh)} fresh`,
    freshTitle: unavailable ? USAGE_UNAVAILABLE_HINT : `${fmtNum(group.fresh)} fresh tokens`,
    group,
    label,
    priceState: presentation.state,
    pricingCoverage: partiallyMeasured(group)
      ? ` · ${PARTIALLY_MEASURED_LABEL} (${fmtNum(group.priced)}/${fmtNum(group.sessions)} fully priced)`
      : '',
    sessionSummary: [
      fmtCount(group.sessions, 'session'),
      ...(group.ambiguous ? [`${fmtNum(group.ambiguous)} ambiguous`] : []),
      // The group's sessions without token counters (ADR 0118), with "—" when none of them is measured.
      ...(missingCounters === null ? [] : [missingCounters]),
    ].join(' · '),
    valueFacts: unavailable
      ? [{ description: USAGE_UNAVAILABLE_HINT, label: 'Usage unavailable', severity: 'warning' }]
      : aggregateApiValueMarkerFacts(group.priceMeasurement),
    valueLabel: unavailable ? '—' : value.label,
    widthPercent: presentation.widthPercent,
  };
};

export const breakdownRows = (
  groups: readonly FocusedBreakdownGroup[],
  query: string,
  sort: BreakdownSort,
  dimension: 'harnesses' | 'models' | 'providers',
): readonly BreakdownRowView[] => {
  const labelFor = (group: FocusedBreakdownGroup): string =>
    dimension === 'models' ? breakdownModelLabel(group.key) : group.key;
  const visible = filterAndSortBreakdownGroups(groups, query, sort, labelFor);
  const maxKnownCost = Math.max(0, ...visible.map((group) => group.costSum));
  return visible.map((group) => projectBreakdownRow(group, labelFor(group), maxKnownCost));
};

const modelValue = (group: FocusedBreakdownGroup): ApiValuePresentation => {
  if (usageUnavailableOnly(group)) {
    return { label: '—', status: 'unknown', title: USAGE_UNAVAILABLE_HINT };
  }
  // A "≥" marks unpriced tokens only; sessions without token counters are named in `valueQualification`.
  return aggregateApiValuePresentation(group.priceMeasurement);
};

const modelValuePerMillion = (group: FocusedBreakdownGroup, processedTokens: number): ApiValuePresentation => {
  const definition = 'Known API-equivalent value divided by processed tokens, multiplied by 1,000,000.';
  if (group.unmeasuredSessions > 0) {
    return { label: '—', status: 'unknown', title: USAGE_UNAVAILABLE_HINT };
  }
  if (processedTokens === 0) {
    return {
      label: '—',
      status: 'unknown',
      title: 'API value / 1M tokens is unavailable because this model has zero processed tokens.',
    };
  }
  const value = (group.costSum / processedTokens) * 1_000_000;
  if (partiallyMeasured(group)) {
    return {
      label: `≥ ${fmtMoney(value)}`,
      status: 'lower-bound',
      title: `${modelValue(group).title} ${definition}`,
    };
  }
  return {
    label: fmtMoney(value),
    status: 'exact',
    title: definition,
  };
};

const unavailableCounterQualification = (group: FocusedBreakdownGroup): string | null =>
  sessionsWithoutTokenCountersLabel(group.unmeasuredSessions, group.sessions);

const pricingCoveragePresentation = (
  group: FocusedBreakdownGroup,
): { readonly label: string; readonly qualification: string | null } => {
  if (usageUnavailableOnly(group)) {
    return { label: '—', qualification: USAGE_UNAVAILABLE_HINT };
  }
  if (group.sessions === 0) {
    return { label: '0 / 0 · —', qualification: 'Pricing coverage unavailable · no model sessions' };
  }
  // Rates known and counters present are two different facts. This column answers the first; the
  // missing-counter note lives under the values it actually bounds (API value, processed tokens).
  return {
    label: `${fmtNum(group.priced)} / ${fmtNum(group.sessions)} · ${fmtPct((group.priced / group.sessions) * 100)}`,
    qualification: partiallyMeasured(group)
      ? `${PARTIALLY_MEASURED_LABEL} · ${fmtNum(group.unpricedFreshTokens)} unpriced fresh tokens`
      : null,
  };
};

/**
 * The words under a model's value: a mixed group says which sessions lack token counters and that the value is a
 * lower bound; a group with no measured session, whose value is "—", says only the first.
 */
const modelValueQualification = (
  unavailable: boolean,
  countersMissing: boolean,
  counterQualification: string | null,
): string | null => {
  if (counterQualification === null) {
    return null;
  }
  if (unavailable) {
    return counterQualification;
  }
  return countersMissing ? `${counterQualification} · API value is a lower bound` : null;
};

export const modelAnalysisRows = (
  groups: readonly FocusedBreakdownGroup[],
  query: string,
  sort: BreakdownSort,
): readonly ModelAnalysisRowView[] => {
  const visible = filterAndSortBreakdownGroups(groups, query, sort, (group) => breakdownModelLabel(group.key));
  return visible.map((group) => {
    const processedTokens = processedTokensForAnalytics(group);
    const unavailable = usageUnavailableOnly(group);
    const pricingCoverage = pricingCoveragePresentation(group);
    const countersMissing = !unavailable && group.unmeasuredSessions > 0;
    const counterQualification = unavailableCounterQualification(group);
    return {
      group,
      label: breakdownModelLabel(group.key),
      priceState: modelPriceState(group),
      pricingCoverageLabel: pricingCoverage.label,
      pricingQualification: pricingCoverage.qualification,
      processedTokens,
      // A missing counter bounds the token total the same way it bounds the value: mark the number,
      // state the reason once, under the value.
      processedTokensLabel: unavailable ? '—' : `${countersMissing ? '≥ ' : ''}${fmtCompact(processedTokens)}`,
      processedTokensQualification: unavailable ? USAGE_UNAVAILABLE_HINT : null,
      processedTokensTitle: processedTokensTitle(group),
      shareLabel: unavailable ? '—' : fmtPct(group.costPercent),
      value: modelValue(group),
      valueQualification: modelValueQualification(unavailable, countersMissing, counterQualification),
      valuePerMillion: modelValuePerMillion(group, processedTokens),
    };
  });
};

/** A search miss stays a search miss; an unsearched empty list says why the report has no rows. */
export const modelAnalysisEmptyMessage = (query: string, emptyState: ReportEmptyState | null): string => {
  if (query.trim()) {
    return 'No breakdown rows match this search';
  }
  return emptyState?.title ?? 'No models';
};

export const analyticsExportRows = (
  rows: readonly Pick<BreakdownRowView, 'group' | 'label'>[],
): readonly AnalyticsExportRow[] => rows.map(({ group, label }) => ({ group, label }));

export { breakdownLabelMatchesSearch } from '../group-panel-presentation';

export interface ModelComparisonBar {
  readonly key: string;
  readonly label: string;
  /** True when the plotted measure is itself a lower bound; the bar is drawn hatched. */
  readonly lowerBound: boolean;
  readonly measureLabel: string;
  /** Position in the sorted list; drives the ranked model palette so colours stay stable per rank. */
  readonly rank: number;
  /** Share of the largest known measure, 0–100; null when the measure is unknown for this model. */
  readonly widthPercent: number | null;
}

// Sessions are counted even when their token counters are missing; only the token-derived measures
// become unknown for a counterless model (ADR 0016: qualify per metric, not per row).
const comparisonMeasure = (row: ModelAnalysisRowView, sort: BreakdownSort): number | null => {
  if (sort === 'sessions') {
    return row.group.sessions;
  }
  if (usageUnavailableOnly(row.group)) {
    return null;
  }
  if (sort === 'tokens') {
    return row.processedTokens;
  }
  return row.value.status === 'unknown' ? null : row.group.costSum;
};

const comparisonLowerBound = (row: ModelAnalysisRowView, sort: BreakdownSort): boolean => {
  if (sort === 'sessions') {
    return false;
  }
  if (sort === 'tokens') {
    return row.processedTokensLabel.startsWith('≥');
  }
  return row.value.status === 'lower-bound';
};

// A measured zero is a zero-length bar, not an unknown: null is reserved for values nobody knows.
const comparisonWidth = (measure: number | null, max: number): number | null => {
  if (measure === null) {
    return null;
  }
  return max === 0 ? 0 : (measure / max) * 100;
};

const comparisonMeasureLabel = (row: ModelAnalysisRowView, sort: BreakdownSort): string => {
  switch (sort) {
    case 'sessions':
      return `${fmtNum(row.group.sessions)} ${row.group.sessions === 1 ? 'session' : 'sessions'}`;
    case 'tokens':
      return row.processedTokensLabel;
    default:
      return row.value.label;
  }
};

/**
 * The visual half of the Models table: one bar per model for the measure the table is sorted by,
 * every model with its own colour, no rollup. Bars reuse the table rows, so the numbers are the
 * canonical ones (ADR 0018); a lower-bound measure hatches its bar instead of pretending precision,
 * and an unknown measure keeps its row with no bar at all.
 */
export const modelComparisonBars = (
  rows: readonly ModelAnalysisRowView[],
  sort: BreakdownSort,
): readonly ModelComparisonBar[] => {
  const measures = rows.map((row) => comparisonMeasure(row, sort));
  const max = Math.max(0, ...measures.map((measure) => measure ?? 0));
  return rows.map((row, index) => {
    const measure = measures[index] ?? null;
    return {
      key: row.group.key,
      label: row.label,
      lowerBound: comparisonLowerBound(row, sort),
      measureLabel: comparisonMeasureLabel(row, sort),
      rank: index,
      widthPercent: comparisonWidth(measure, max),
    };
  });
};
