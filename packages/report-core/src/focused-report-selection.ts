import {
  type FocusedBreakdownRequest,
  type FocusedBreakdownResult,
  type FocusedTimelineDimension,
  focusedTimelineDimensions,
  MAX_SELECTION_GROUPS,
  type SelectionGroup,
} from './focused-report-model';
import { focusedBreakdownFingerprint } from './focused-report-requests';
import { type SessionPresentationRow, sessionCampaignIdentityForRow, sessionModelKeys } from './session-query';

export const selectionBreakdown = (
  request: FocusedBreakdownRequest,
  partitions: readonly SelectionGroup[],
): FocusedBreakdownResult => ({
  context: {},
  groups: { harnesses: [], harnessProviders: [], models: [], projects: [], providers: [] },
  partitions,
  requestFingerprint: focusedBreakdownFingerprint(request),
  revision: request.query.revision,
});

interface SelectionValue {
  key: string | null;
  label: string;
}
const selectionValues = (
  row: SessionPresentationRow,
  dimension: FocusedTimelineDimension,
  models: readonly string[],
): SelectionValue[] => {
  const one = (key?: string | null, label?: string) => [{ key: key || null, label: label || key || 'Not recorded' }];
  switch (dimension) {
    case 'campaign':
      return one(sessionCampaignIdentityForRow(row).campaignKey, row.sessionLabel);
    case 'harness':
      return one(row.harness);
    case 'machine':
      return one(row.source?.machineId, row.source?.machineLabel);
    case 'model':
      return sessionModelKeys(row)
        .filter((key) => !models.length || models.includes(key))
        .map((key) => ({ key, label: key }));
    case 'origin':
      return one(row.origin);
    case 'project':
      return one(row.projectKey, row.projectLabel);
    case 'provider':
      return one(row.providerDisplay);
    default:
      throw new Error('Unrecognized selection dimension');
  }
};

export const projectSelectionGroups = (
  rows: readonly SessionPresentationRow[],
  dimensions: readonly FocusedTimelineDimension[],
  text = '',
  models: readonly string[] = [],
): SelectionGroup[] => {
  const parent = dimensions[0];
  return (dimensions.length ? dimensions : focusedTimelineDimensions).flatMap((dimension) => {
    const groups = new Map<string, SelectionGroup>();
    for (const row of rows) {
      const ancestors = parent && dimension !== parent ? selectionValues(row, parent, models) : [undefined];
      for (const ancestor of ancestors) {
        for (const item of selectionValues(row, dimension, models)) {
          const id = JSON.stringify([ancestor?.key, item.key]);
          const prior = groups.get(id);
          groups.set(id, {
            dimension,
            ...item,
            ...(ancestor ? { parent: ancestor.key } : {}),
            sessions: (prior?.sessions ?? 0) + 1,
          });
        }
      }
    }
    return [...groups.values()]
      .filter(
        (item) =>
          dimension === 'origin' ||
          [dimension, item.label, item.key].join(' ').toLowerCase().includes(text.toLowerCase()),
      )
      .sort((a, b) => b.sessions - a.sessions || a.label.localeCompare(b.label))
      .slice(0, MAX_SELECTION_GROUPS + 1);
  });
};
