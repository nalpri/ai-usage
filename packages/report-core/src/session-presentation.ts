import { rtkSavingsPct } from './csv';
import { fnv1a64 } from './fnv1a64';
import { modelGroupKey } from './model-identity';
import { normalizeProjectIdentity } from './project-group';
import type { ApiPriceMeasurement } from './provenance';
import type { SerializedRow } from './report-data';
import type { SessionOrigin } from './types';
import { usageRowModelContributions } from './usage-row';

const OPENCODE_PROVIDER_SUFFIX = /\s*\(OC\)\s*$/;

export const sessionSortFields = [
  'date',
  'session',
  'harness',
  'machine',
  'provider',
  'project',
  'model',
  'tokIn',
  'tokOut',
  'cache',
  'tokCw',
  'fresh',
  'total',
  'rtkSaved',
  'cost',
  'actual',
  'quota',
  'duration',
  'calls',
  'turns',
  'tools',
  'lines',
  'subagent',
  'partial',
  'ambiguous',
] as const;

export type SessionSortField = (typeof sessionSortFields)[number];

export const sessionTextSortFields = [
  'session',
  'harness',
  'machine',
  'provider',
  'project',
  'model',
] as const satisfies readonly SessionSortField[];
export type SessionTextSortField = (typeof sessionTextSortFields)[number];

const sessionSortFieldSet = new Set<string>(sessionSortFields);

export const isSessionSortField = (value: unknown): value is SessionSortField =>
  typeof value === 'string' && sessionSortFieldSet.has(value);

export type SessionPresentationRow = SerializedRow & {
  activeTime: number | null;
  /** Campaign members that reported no actual cost; present only when `costActual` is a known subtotal. */
  campaignActualUnknownCount?: number;
  campaignClassifierCount?: number;
  campaignClassifierFreshTokens?: number;
  campaignKey?: string;
  /** Campaign members that reported no subscription value; present only when `costQuota` is a known subtotal. */
  campaignQuotaUnknownCount?: number;
  campaignTotalCount?: number;
  campaignVisibleCount?: number;
  children?: SessionPresentationRow[];
  modelLabel: string;
  modelKey: string;
  origin?: SessionOrigin;
  priceMeasurement?: ApiPriceMeasurement;
  projectLabel: string;
  projectKey: string;
  providerDisplay: string;
  rowId: string;
  searchText: string;
  sortDate: number;
  sortHarness: string;
  sortMachine: string;
  sortModel: string;
  sortProject: string;
  sortProvider: string;
  sortSession: string;
};

export const sessionOriginLabels = {
  classifier: 'Automated review',
  human: 'Human',
  subagent: 'Delegated',
} as const satisfies Record<SessionOrigin, string>;

export const sessionOriginLabel = (origin: SessionOrigin): string => sessionOriginLabels[origin];

export const compareSessionIdentityValues = (left: string, right: string): number => {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
};

export const compareSessionTextValues = (left: string, right: string): number => left.localeCompare(right);

const activeTimeForRow = (row: SerializedRow): number | null => {
  const value = row.activeDate ?? row.date;
  if (!value) {
    return null;
  }
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
};

export const sessionRowIdentity = (row: SerializedRow): string =>
  `session-row-v1:${fnv1a64(
    JSON.stringify([
      row.source?.machineId ?? '',
      row.source?.sourceSessionId ?? '',
      row.projectSourceId ?? '',
      row.source?.sourcePath ?? '',
      row.source?.artifactPath ?? '',
      row.activeDate ?? row.date ?? '',
      row.harness,
      row.provider,
      row.model,
      row.models ?? [],
      row.project,
      row.sessionLabel,
    ]),
  )}`;

const sessionModelLabel = (row: SerializedRow): string => (row.models?.length ? row.models.join(' → ') : row.model);

export const sessionModelKeys = (row: SerializedRow): string[] => [
  ...new Set([
    ...usageRowModelContributions(row).map(({ key }) => key),
    ...(row.models?.length ? row.models : [row.model]).map((model) => modelGroupKey(model)),
  ]),
];

const providerPresentationLabel = (provider: string): string =>
  provider.replace(OPENCODE_PROVIDER_SUFFIX, ' · via OpenCode');

export const enrichSessionPresentationRow = (row: SerializedRow): SessionPresentationRow => {
  const activeTime = activeTimeForRow(row);
  const modelLabel = sessionModelLabel(row);
  const modelKey = modelGroupKey(row.model);
  const projectLabel = row.project || '(unknown)';
  const projectKey =
    row.projectGroupId ??
    row.projectSourceId ??
    (normalizeProjectIdentity(row.rawProject ?? projectLabel) || '(unknown)');
  const providerDisplay = providerPresentationLabel(row.provider);
  const machineLabel = row.source?.machineLabel ?? '';
  return {
    ...row,
    activeTime,
    modelLabel,
    modelKey,
    projectLabel,
    projectKey,
    providerDisplay,
    rowId: sessionRowIdentity(row),
    searchText:
      `${row.sessionLabel} ${row.project} ${row.rawProject ?? ''} ${projectLabel} ${modelLabel} ${row.provider} ${providerDisplay} ${row.harness} ${machineLabel}`.toLowerCase(),
    sortDate: activeTime ?? 0,
    sortHarness: row.harness.toLowerCase(),
    sortMachine: machineLabel.toLowerCase(),
    sortModel: modelKey.toLowerCase(),
    sortProject: projectLabel.toLowerCase(),
    sortProvider: providerDisplay.toLowerCase(),
    sortSession: row.sessionLabel.toLowerCase(),
  };
};

export const sortValueForSessionColumn = (row: SessionPresentationRow, columnId: SessionSortField): number | string => {
  switch (columnId) {
    case 'date':
      return row.sortDate;
    case 'session':
      return row.sortSession;
    case 'harness':
      return row.sortHarness;
    case 'machine':
      return row.sortMachine;
    case 'provider':
      return row.sortProvider;
    case 'project':
      return row.sortProject;
    case 'model':
      return row.sortModel;
    case 'tokIn':
      return row.tokIn;
    case 'tokOut':
      return row.tokOut;
    case 'cache':
      return row.tokCr;
    case 'tokCw':
      return row.tokCw;
    case 'fresh':
      return row.freshTokens;
    case 'total':
      return row.tokenTotal;
    case 'rtkSaved':
      return rtkSavingsPct(row) ?? 0;
    case 'cost':
      return row.costKnown || row.costApprox > 0 ? row.costApprox : Number.NEGATIVE_INFINITY;
    case 'actual':
      return row.costActual ?? Number.NEGATIVE_INFINITY;
    case 'quota':
      return row.costQuota ?? 0;
    case 'duration':
      return row.durationMs ?? 0;
    case 'calls':
      return row.calls;
    case 'turns':
      return row.turns;
    case 'tools':
      return row.tools;
    case 'lines':
      return row.lineDelta ?? 0;
    case 'subagent':
      return row.subagent ? 1 : 0;
    case 'partial':
      return row.partial ? 1 : 0;
    case 'ambiguous':
      return row.ambiguous ? 1 : 0;
    default:
      throw new Error(`Unknown session sort field: ${columnId}`);
  }
};

const compareSortValues = (left: number | string, right: number | string): number => {
  if (typeof left === 'string' || typeof right === 'string') {
    return compareSessionTextValues(String(left), String(right));
  }
  if (left === right) {
    return 0;
  }
  return left > right ? 1 : -1;
};

/** A tied column order always falls back to ascending identity, even for a descending sort. */
export const compareBySessionColumns =
  <T>(valueFor: (item: T, id: SessionSortField) => number | string, identity: (item: T) => string) =>
  (sorting: readonly { desc: boolean; id: string }[]) =>
  (left: T, right: T): number => {
    for (const sort of sorting) {
      if (!isSessionSortField(sort.id)) {
        continue;
      }
      const comparison = compareSortValues(valueFor(left, sort.id), valueFor(right, sort.id));
      if (comparison !== 0) {
        return sort.desc ? -comparison : comparison;
      }
    }
    return compareSessionIdentityValues(identity(left), identity(right));
  };

export const compareSessionPresentationRows = compareBySessionColumns(sortValueForSessionColumn, (row) => row.rowId);

export const buildSortedSessionPresentationRows = (
  rows: SessionPresentationRow[],
  sorting: readonly { desc: boolean; id: string }[],
): SessionPresentationRow[] => [...rows].sort(compareSessionPresentationRows(sorting));
