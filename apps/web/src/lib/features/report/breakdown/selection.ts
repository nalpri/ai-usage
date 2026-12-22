import {
  type FocusedTimelineDimension as Dimension,
  type FocusedBreakdownRequest,
  type FocusedBreakdownResult,
  focusedTimelineDimensionDefinitions,
  focusedTimelineDimensionLabel,
  MAX_SELECTION_GROUPS,
  type SelectionGroup,
} from '@ai-usage/report-core/focused-report-query';
import { fieldValues, isSessionOrigin, sessionOriginLabel } from '@ai-usage/report-core/session-query';
import { queryOptions } from '@tanstack/svelte-query';
import type { DashboardSearch } from '../../../foundation/dashboard/dashboard-search';
import { reportBreakdownKey } from '../../../query/options/report';
import { webQueryPolicies } from '../../../query/policies';
import type { ReportClient } from '../../../rpc/report-client';
import { requireFocusedBreakdown } from '../composition/report-destination';
import { scopesForSearch } from '../composition/report-search';

export type FilterChoice = Pick<SelectionGroup, 'dimension' | 'key' | 'label'> & { sessions?: number };

export interface SelectionSource {
  readonly awaitingRevision?: boolean;
  generatedAt: string;
  read: (request: FocusedBreakdownRequest, signal: AbortSignal) => Promise<FocusedBreakdownResult>;
  revision: string;
  timeZone: string;
}

export type FilterSource =
  | (SelectionSource & { choices?: never })
  | (Pick<SelectionSource, 'generatedAt' | 'timeZone' | 'awaitingRevision'> & { choices: readonly FilterChoice[] });

export const readSelection =
  (client: Pick<ReportClient, 'getFocusedReportBreakdown'>): SelectionSource['read'] =>
  async (request, signal) =>
    requireFocusedBreakdown(await client.getFocusedReportBreakdown(request, { signal }), request);

export const selectionQuery = (
  source: SelectionSource,
  search: DashboardSearch,
  partition: readonly Dimension[],
  enabled: boolean,
  partitionText = '',
) => {
  const request = {
    query: { ...scopesForSearch(search, source.generatedAt).focused, revision: source.revision },
    partition: [...partition],
    ...(partitionText ? { partitionText } : {}),
  };
  return queryOptions({
    ...webQueryPolicies.immutableRevision,
    queryKey: reportBreakdownKey(request),
    enabled: enabled && !source.awaitingRevision,
    queryFn: ({ signal }) => source.read(request, signal),
    select: (result: FocusedBreakdownResult) => result.partitions ?? [],
  });
};

export const valuesFor = (search: DashboardSearch, key: Dimension): readonly string[] => {
  if (key === 'machine' || key === 'origin' || key === 'harness') {
    return search[key];
  }
  return fieldValues(search.filters[key]);
};

export const withoutDimension = (search: DashboardSearch, dimension: Dimension): DashboardSearch => {
  if (dimension === 'machine' || dimension === 'origin' || dimension === 'harness') {
    return { ...search, [dimension]: [] };
  }
  const filters = { ...search.filters };
  delete filters[dimension];
  return { ...search, filters };
};

export const groupLabel = (g: FilterChoice) => {
  if (g.dimension === 'origin' && isSessionOrigin(g.key)) {
    return sessionOriginLabel(g.key);
  }
  return g.label;
};

export type Suggestion =
  | { kind: 'text'; value: string }
  | { kind: 'dimension'; dimension: Dimension }
  | { kind: 'value'; group: FilterChoice };

export const selectionSuggestions = (
  search: DashboardSearch,
  rows: readonly FilterChoice[],
  dimension: Dimension | undefined,
  text: string,
  local = false,
): Suggestion[] => {
  const q = text.trim().toLowerCase();
  if (!(q || dimension)) {
    return focusedTimelineDimensionDefinitions
      .filter((item) => !local || rows.some((row) => row.dimension === item.value))
      .map((item) => ({ kind: 'dimension', dimension: item.value }));
  }
  const results: Suggestion[] = [];
  if (!(dimension || local)) {
    results.push({ kind: 'text', value: text.trim() });
  }
  for (const group of rows) {
    if ((dimension && dimension !== group.dimension) || !group.key || group.key.length > 512) {
      continue;
    }
    const label = [focusedTimelineDimensionLabel(group.dimension), groupLabel(group), group.key]
      .join(' ')
      .toLowerCase();
    if (!label.includes(q) || valuesFor(search, group.dimension).includes(group.key)) {
      continue;
    }
    results.push({ kind: 'value', group });
  }
  const rank = (option: Suggestion) => {
    if (option.kind !== 'value') {
      return 0;
    }
    const { group } = option;
    if (groupLabel(group).toLowerCase() === q) {
      return 1;
    }
    if (group.dimension === 'campaign') {
      return 5;
    }
    if (groupLabel(group).toLowerCase().startsWith(q)) {
      return 2;
    }
    return 3;
  };
  const perDimension = new Map<Dimension, number>();
  return results
    .sort((a, b) => rank(a) - rank(b))
    .filter((option) => {
      if (option.kind !== 'value') {
        return true;
      }
      const key = option.group.dimension;
      const count = perDimension.get(key) ?? 0;
      perDimension.set(key, count + 1);
      return count < (dimension ? MAX_SELECTION_GROUPS : 3);
    });
};
