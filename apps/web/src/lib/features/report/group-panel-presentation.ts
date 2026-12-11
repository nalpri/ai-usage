import type { AnalyticsGroup } from '@ai-usage/report-core/analytics';
import type { ApiPriceMeasurementState } from '@ai-usage/report-core/provenance';
import type { BreakdownSort } from '../../foundation/dashboard/dashboard-search';

export type BreakdownPriceState = ApiPriceMeasurementState | 'unavailable';

export interface BreakdownBarPresentation {
  state: BreakdownPriceState;
  widthPercent: number | null;
}

interface BreakdownPriceInput {
  knownCost: number;
  /** The group's price measurement is partial: some session has tokens on a model without a price. */
  partiallyMeasured: boolean;
  usageUnavailable: boolean;
}

interface BreakdownBarInput extends BreakdownPriceInput {
  maxKnownCost: number;
}

type BreakdownGroupLabel<G extends AnalyticsGroup = AnalyticsGroup> = (group: G) => string;

const defaultBreakdownGroupLabel: BreakdownGroupLabel = (group) => group.key;
type BreakdownGroupComparator = (left: AnalyticsGroup, right: AnalyticsGroup) => number;

const breakdownSortComparators: Record<BreakdownSort, BreakdownGroupComparator> = {
  sessions: (left, right) => right.sessions - left.sessions || right.fresh - left.fresh,
  tokens: (left, right) => right.fresh - left.fresh || right.costSum - left.costSum,
  value: (left, right) => right.costSum - left.costSum || right.fresh - left.fresh,
};

export const sortBreakdownGroups = <G extends AnalyticsGroup>(
  groups: readonly G[],
  sort: BreakdownSort,
  labelFor: BreakdownGroupLabel<G> = defaultBreakdownGroupLabel,
): G[] =>
  [...groups].sort(
    (left, right) => breakdownSortComparators[sort](left, right) || labelFor(left).localeCompare(labelFor(right)),
  );
const normalizeBreakdownSearchText = (value: string): string => value.normalize('NFKC').trim().toLocaleLowerCase();

export const hasBreakdownSearchQuery = (query: string): boolean => normalizeBreakdownSearchText(query).length > 0;

export const breakdownLabelMatchesSearch = (label: string, query: string): boolean => {
  const normalizedQuery = normalizeBreakdownSearchText(query);
  return normalizedQuery.length === 0 || normalizeBreakdownSearchText(label).includes(normalizedQuery);
};

export const filterAndSortBreakdownGroups = <G extends AnalyticsGroup>(
  groups: readonly G[],
  query: string,
  sort: BreakdownSort,
  labelFor: BreakdownGroupLabel<G> = defaultBreakdownGroupLabel,
): G[] => {
  const normalizedQuery = normalizeBreakdownSearchText(query);
  const matchingGroups =
    normalizedQuery.length === 0
      ? groups
      : groups.filter((group) => breakdownLabelMatchesSearch(labelFor(group), query));
  return sortBreakdownGroups(matchingGroups, sort, labelFor);
};
const MAX_PERCENT = 100;

export const breakdownPriceState = ({
  knownCost,
  partiallyMeasured,
  usageUnavailable,
}: BreakdownPriceInput): BreakdownPriceState => {
  if (usageUnavailable) {
    return 'unavailable';
  }
  if (partiallyMeasured) {
    return 'partially measured';
  }
  return knownCost === 0 ? 'zero' : 'measured';
};

export const breakdownBarPresentation = ({
  knownCost,
  maxKnownCost,
  partiallyMeasured,
  usageUnavailable,
}: BreakdownBarInput): BreakdownBarPresentation => {
  const state = breakdownPriceState({ knownCost, partiallyMeasured, usageUnavailable });
  if (state === 'unavailable') {
    return { state, widthPercent: null };
  }
  const widthPercent =
    maxKnownCost > 0 ? Math.min(MAX_PERCENT, Math.max(0, (knownCost / maxKnownCost) * MAX_PERCENT)) : 0;
  return { state, widthPercent };
};

export const breakdownPriceStateLabel = (state: BreakdownPriceState): string => {
  if (state === 'unavailable') {
    return 'Unavailable';
  }
  if (state === 'partially measured') {
    return 'Partially measured';
  }

  return state === 'zero' ? 'Zero' : 'Measured';
};

export const breakdownModelLabel = (modelKey: string): string => {
  const normalized = modelKey.trim().toLowerCase();
  if (normalized === '<synthetic>') {
    return 'Unattributed model';
  }
  if (normalized === 'codex') {
    return 'Unspecified Codex model';
  }
  return modelKey;
};
