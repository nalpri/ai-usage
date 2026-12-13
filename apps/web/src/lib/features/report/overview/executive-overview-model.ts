import type {
  FocusedExecutiveGroup,
  FocusedExecutiveOverview,
  FocusedReportSummary,
} from '@ai-usage/report-core/focused-report-query';
import type { ApiPriceMeasurement } from '@ai-usage/report-core/provenance';
import {
  comparePeriodMetric,
  type MetricPeriodComparison,
  type PeriodRecordedHistory,
  processedTokensReading,
  resolvePeriodBaseline,
  totalApiValueReading,
} from '../../../foundation/dashboard/dashboard-model';
import type { DateBounds, DateRangeMode } from '../../../foundation/date-range';
import { fmtCompact, fmtMoney, fmtNum, fmtPct } from '../../../foundation/presentation/format';
import {
  type ApiValuePresentation,
  aggregateApiPriceProvenance,
  aggregateApiValuePresentation,
  noMeasuredSession,
  sessionsWithoutTokenCountersLabel,
} from '../../../foundation/presentation/report-value';
import { type ReportEmptyState, reportEmptyStateFor } from '../report-empty-state';
import {
  type PeriodComparisonCounters,
  type PeriodComparisonMetricCopy,
  type PeriodComparisonPresentation,
  presentPeriodComparison,
} from './period-comparison-presentation';

export const EXECUTIVE_INSIGHT_MINIMUM_CHANGE_PERCENT = 20;
export const EXECUTIVE_INSIGHT_MINIMUM_CONCENTRATION_PERCENT = 40;

export interface ExecutiveInsightItem {
  readonly costApprox: number;
  readonly costKnown: boolean;
  readonly kind: 'campaign' | 'session';
}

/** The selected period as both summaries were queried, with the history that decides what was recorded. */
export interface ExecutiveComparisonPeriod {
  readonly bounds: DateBounds;
  readonly generatedAt: Date;
  /** The deciding history (`periodRecordedHistory`); null when nothing is recorded. */
  readonly recordedHistory: PeriodRecordedHistory | null;
}

export interface ExecutiveOverviewModelInput {
  readonly comparisonPeriod: ExecutiveComparisonPeriod;
  readonly executive: FocusedExecutiveOverview;
  readonly periodInProgress: boolean;
  readonly previousSummary: FocusedReportSummary | null;
  readonly rangeMode: DateRangeMode;
  readonly summary: FocusedReportSummary;
  readonly topItems: readonly ExecutiveInsightItem[];
  readonly totalSessionCount: number;
}

export interface ExecutivePrimaryPresentation {
  readonly comparison: PeriodComparisonPresentation;
  /** "N of M sessions without token counters" beside the value (ADR 0118), or null when none is missing. */
  readonly missingCounters: string | null;
  readonly provenance: ReturnType<typeof aggregateApiPriceProvenance>;
  /** The line under the value: how it is estimated, then the period it covers. */
  readonly qualification: string;
  readonly value: ApiValuePresentation;
}

export type ExecutiveSupportMetricKey = 'cache-volume' | 'output-tokens' | 'pricing-coverage' | 'processed-tokens';

export interface ExecutiveSupportMetric {
  /**
   * Set only where a change against the previous period informs a decision. Processed tokens are
   * the volume of work independent of pricing; cache and output volumes are parts of that total and
   * pricing coverage describes the data, so none of them repeats the comparison.
   */
  readonly comparison?: PeriodComparisonPresentation;
  readonly detail: string;
  readonly key: ExecutiveSupportMetricKey;
  readonly label: string;
  readonly qualification: string | null;
  readonly value: string;
}

export interface ExecutiveGroupPresentation {
  readonly group: FocusedExecutiveGroup;
  /** "N of M sessions without token counters" under a harness row (ADR 0118); always null for a model row. */
  readonly missingCounters: string | null;
  readonly processedTokensLabel: string;
  readonly sessionsLabel: string;
  readonly shareLabel: string;
  readonly sharePercent: number | null;
  readonly value: ApiValuePresentation;
  readonly valuePerMillion: ApiValuePresentation;
}

export interface ExecutivePeriodInsight {
  readonly sentences: readonly [string, string];
  readonly text: string;
}

export interface ExecutiveOverviewModel {
  readonly emptyState: ReportEmptyState | null;
  readonly harnesses: readonly ExecutiveGroupPresentation[];
  readonly insight: ExecutivePeriodInsight | null;
  readonly models: readonly ExecutiveGroupPresentation[];
  readonly primary: ExecutivePrimaryPresentation;
  readonly supportMetrics: readonly ExecutiveSupportMetric[];
}

const API_VALUE_COMPARISON_COPY: PeriodComparisonMetricCopy = {
  format: fmtMoney,
  noun: 'API-equivalent value',
  partly: 'priced',
};
const PROCESSED_TOKENS_COMPARISON_COPY: PeriodComparisonMetricCopy = {
  format: fmtCompact,
  noun: 'processed tokens',
  partly: 'counted',
};

const periodScopeFor = (rangeMode: DateRangeMode): string => {
  if (rangeMode === 'all') {
    return 'across all recorded dates';
  }
  if (rangeMode === 'today') {
    return 'today';
  }
  if (rangeMode === '7d') {
    return 'in the last 7 days';
  }
  if (rangeMode === '30d') {
    return 'in the last 30 days';
  }
  if (rangeMode === '90d') {
    return 'in the last 90 days';
  }
  return 'in the selected custom period';
};

const pricingQualification = (measurement: ApiPriceMeasurement): string | null =>
  aggregateApiPriceProvenance(measurement)?.description ?? null;

const pricingCoverage = (summary: FocusedReportSummary): ExecutiveSupportMetric => {
  const sessions = summary.sessionCount - summary.unmeasuredSessions;
  const missing = sessionsWithoutTokenCountersLabel(summary.unmeasuredSessions, summary.sessionCount);
  const priced =
    summary.pricedMeasuredSessions ?? (summary.unmeasuredSessions === 0 ? summary.pricedSessions : undefined);
  const metric = {
    key: 'pricing-coverage',
    label: 'Pricing coverage',
    qualification: [pricingQualification(summary.priceMeasurement), missing].filter(Boolean).join(' · ') || null,
  } as const;
  if (sessions === 0 || priced === undefined) {
    return { ...metric, value: '—', detail: sessions === 0 ? 'No measured sessions' : 'Pricing coverage unavailable' };
  }
  return {
    ...metric,
    detail: `${fmtPct((priced / sessions) * 100)} fully priced${missing ? ' among measured sessions' : ''}`,
    value: `${fmtNum(priced)} / ${fmtNum(sessions)}`,
  };
};

const buildSupportMetrics = (
  summary: FocusedReportSummary,
  processedTokensComparison: MetricPeriodComparison,
): readonly ExecutiveSupportMetric[] => {
  const processedTokens = processedTokensReading(summary).value;
  const cacheVolume = summary.cacheRead + summary.cacheWrite;
  return [
    {
      comparison: presentPeriodComparison(processedTokensComparison, PROCESSED_TOKENS_COMPARISON_COPY),
      detail: `${fmtNum(processedTokens)} processed tokens`,
      key: 'processed-tokens',
      label: 'Processed tokens',
      qualification: null,
      value: fmtCompact(processedTokens),
    },
    {
      detail: `${fmtNum(summary.cacheRead)} read · ${fmtNum(summary.cacheWrite)} write`,
      key: 'cache-volume',
      label: 'Cache volume',
      qualification: null,
      value: fmtCompact(cacheVolume),
    },
    {
      detail: `${fmtNum(summary.tokOut)} output tokens`,
      key: 'output-tokens',
      label: 'Output tokens',
      qualification: null,
      value: fmtCompact(summary.tokOut),
    },
    pricingCoverage(summary),
  ];
};

const valuePerMillionPresentation = (group: FocusedExecutiveGroup): ApiValuePresentation => {
  const definition = 'Known API-equivalent value divided by processed tokens, multiplied by 1,000,000.';
  if (group.processedTokens === 0) {
    return {
      label: '—',
      status: 'unknown',
      title: 'API value per 1M processed tokens is unavailable because this group has zero processed tokens.',
    };
  }
  const value = (group.priceMeasurement.knownCost / group.processedTokens) * 1_000_000;
  if (group.priceMeasurement.state === 'partially measured') {
    return {
      label: `≥ ${fmtMoney(value)}`,
      status: 'lower-bound',
      title: `${pricingQualification(group.priceMeasurement) ?? 'Known API-value subtotal.'} ${definition}`,
    };
  }
  return { label: fmtMoney(value), status: 'exact', title: definition };
};

const groupPresentation = (group: FocusedExecutiveGroup, measuredTotal: number): ExecutiveGroupPresentation => {
  const sharePercent = measuredTotal > 0 ? (group.total / measuredTotal) * 100 : null;
  return {
    group,
    missingCounters: null,
    processedTokensLabel: fmtCompact(group.processedTokens),
    sessionsLabel: `${fmtNum(group.sessions)} ${group.sessions === 1 ? 'session' : 'sessions'}`,
    shareLabel: sharePercent === null ? '—' : fmtPct(sharePercent),
    sharePercent,
    value: aggregateApiValuePresentation(group.priceMeasurement),
    valuePerMillion: valuePerMillionPresentation(group),
  };
};

/**
 * A harness row names its sessions without token counters (ADR 0118); one with no measured session reads "—", never
 * a zero it does not know, with that sentence as its title. Top models keep the plain group presentation.
 */
const harnessPresentation = (group: FocusedExecutiveGroup, measuredTotal: number): ExecutiveGroupPresentation => {
  const presentation = groupPresentation(group, measuredTotal);
  const missingCounters = sessionsWithoutTokenCountersLabel(group.unmeasuredSessions, group.sessions);
  if (missingCounters === null) {
    return presentation;
  }
  if (!noMeasuredSession(group.unmeasuredSessions, group.sessions)) {
    return { ...presentation, missingCounters };
  }
  return { ...presentation, missingCounters, value: { label: '—', status: 'unknown', title: missingCounters } };
};

const leadingItemsNoun = (items: readonly [ExecutiveInsightItem, ExecutiveInsightItem]): string => {
  if (items[0].kind !== items[1].kind) {
    return 'items';
  }
  return items[0].kind === 'campaign' ? 'campaigns' : 'sessions';
};

const periodInsight = (
  { outcome: apiValueComparison, relation }: PeriodComparisonPresentation,
  topItems: readonly ExecutiveInsightItem[],
): ExecutivePeriodInsight | null => {
  // The insight restates the headline percentage, so it exists only where the headline has one.
  if (apiValueComparison.kind !== 'change' || relation === null || apiValueComparison.current <= 0) {
    return null;
  }
  const pricedItems = topItems.filter(({ costKnown }) => costKnown);
  const first = pricedItems[0];
  const second = pricedItems[1];
  if (!(first && second)) {
    return null;
  }
  const changePercent = apiValueComparison.percent;
  const concentrationPercent = ((first.costApprox + second.costApprox) / apiValueComparison.current) * 100;
  if (
    Math.abs(changePercent) < EXECUTIVE_INSIGHT_MINIMUM_CHANGE_PERCENT ||
    concentrationPercent < EXECUTIVE_INSIGHT_MINIMUM_CONCENTRATION_PERCENT
  ) {
    return null;
  }
  const items = [first, second] as const;
  const sentences = [
    `API-equivalent value is ${relation}${apiValueComparison.provisional ? ' (this period is still in progress)' : ''}.`,
    `The two leading ${leadingItemsNoun(items)} represent ${fmtPct(concentrationPercent)} of this period's measured value.`,
  ] as const;
  return { sentences, text: sentences.join(' ') };
};

const missingCountersOf = (summary: FocusedReportSummary): string | null =>
  sessionsWithoutTokenCountersLabel(summary.unmeasuredSessions, summary.sessionCount);

const summaryHasNoMeasuredSession = (summary: FocusedReportSummary): boolean =>
  noMeasuredSession(summary.unmeasuredSessions, summary.sessionCount);

const apiValueCounters = (
  summary: FocusedReportSummary,
  previousSummary: FocusedReportSummary | null,
): PeriodComparisonCounters => ({
  currentNoMeasuredSession: summaryHasNoMeasuredSession(summary),
  previousNoMeasuredSession: previousSummary !== null && summaryHasNoMeasuredSession(previousSummary),
  previousNote: previousSummary === null ? null : missingCountersOf(previousSummary),
});

/**
 * The headline value. A period none of whose sessions has token counters reads "—" beside its mention, never a
 * zero it does not know, and without the price marker: it has no tokens to price (ADR 0118).
 */
const primaryValue = (
  summary: FocusedReportSummary,
  missingCounters: string | null,
): Pick<ExecutivePrimaryPresentation, 'provenance' | 'value'> =>
  summaryHasNoMeasuredSession(summary) && missingCounters !== null
    ? { provenance: null, value: { label: '—', status: 'unknown', title: missingCounters } }
    : {
        provenance: aggregateApiPriceProvenance(summary.priceMeasurement),
        value: aggregateApiValuePresentation(summary.priceMeasurement),
      };

/**
 * The qualification line: the partial-price description when some tokens have no price, no estimate wording when
 * no session is measured (the value reads "—"), the standard estimate otherwise; then the period sentence.
 */
const primaryQualification = (
  summary: FocusedReportSummary,
  provenance: ExecutivePrimaryPresentation['provenance'],
  periodScope: string,
): string => {
  const periodSentence = `This estimate covers work ${periodScope}.`;
  if (provenance) {
    return `${provenance.description} ${periodSentence}`;
  }
  return summaryHasNoMeasuredSession(summary) ? periodSentence : `Standard API-price estimate. ${periodSentence}`;
};

export const buildExecutiveOverviewModel = ({
  comparisonPeriod,
  executive,
  periodInProgress,
  previousSummary,
  rangeMode,
  summary,
  topItems,
  totalSessionCount,
}: ExecutiveOverviewModelInput): ExecutiveOverviewModel => {
  // One baseline for every metric: the Overview result's previous summary is the same aggregation
  // over the previous window under the same filters.
  const baseline = resolvePeriodBaseline({ ...comparisonPeriod, previousSummary });
  const apiValueComparison = presentPeriodComparison(
    comparePeriodMetric(baseline, summary, totalApiValueReading, periodInProgress),
    API_VALUE_COMPARISON_COPY,
    apiValueCounters(summary, previousSummary),
  );
  const missingCounters = missingCountersOf(summary);
  const periodScope = periodScopeFor(rangeMode);
  const primaryPresentation = primaryValue(summary, missingCounters);
  return {
    emptyState: reportEmptyStateFor({ matchingSessionCount: summary.sessionCount, totalSessionCount }),
    harnesses: executive.harnesses.map((group) => harnessPresentation(group, summary.totalCost)),
    insight: periodInsight(apiValueComparison, topItems),
    models: executive.models.map((group) => groupPresentation(group, summary.totalCost)),
    primary: {
      comparison: apiValueComparison,
      missingCounters,
      qualification: primaryQualification(summary, primaryPresentation.provenance, periodScope),
      ...primaryPresentation,
    },
    supportMetrics: buildSupportMetrics(
      summary,
      comparePeriodMetric(baseline, summary, processedTokensReading, periodInProgress),
    ),
  };
};
