import { type FocusedRevisionRequest, MAX_SUPPORT_ITEMS } from './focused-report-model';
import { focusedRevisionFingerprint } from './focused-report-requests';
import {
  assertAnalyticsGroup,
  assertFocusedDateDomain,
  assertReportFilters,
  assertResultEnvelope,
  requireFiniteNumber,
  requireIsoTimestamp,
  requireNonNegativeSafeInteger,
  requireString,
} from './focused-report-result-diagnostics';
import {
  assertAllowedKeys,
  assertExactKeys,
  containsReportRows,
  freshnessMatchesGeneration,
  requireRecord,
} from './focused-report-validation';
import { parseProviderStatusDataset } from './provider-status';
import { parseUsageReportPayload } from './report-data';
import { type BoundaryIssue, boundaryFailureMessage } from './schema-boundary';
import { isUsageReportWarnings } from './serialized-usage-validation';
import { parseSessionPresentationRow } from './session-query';
import { isReportTimeZone } from './time-zone';

const ANALYTICS_SUMMARY_KEYS = [
  'averageDurationMs',
  'byHarness',
  'byModel',
  'byProvider',
  'costPer100Lines',
  'durationMs',
  'durationRows',
  'lineCount',
  'linesA',
  'linesD',
  'meanCost',
  'medianCost',
  'pricedCount',
  'recentSessions',
  'sessionCount',
  'tools',
  'totalCost',
  'turns',
  'unpricedCount',
] as const;

const assertAnalyticsSummary = (value: unknown, label: string): void => {
  const summary = requireRecord(value, label);
  assertExactKeys(summary, ANALYTICS_SUMMARY_KEYS, label);
  for (const key of ['averageDurationMs', 'costPer100Lines'] as const) {
    if (summary[key] !== null) {
      requireFiniteNumber(summary[key], `${label}.${key}`);
    }
  }
  for (const key of [
    'durationMs',
    'lineCount',
    'linesA',
    'linesD',
    'meanCost',
    'medianCost',
    'tools',
    'totalCost',
    'turns',
  ] as const) {
    requireFiniteNumber(summary[key], `${label}.${key}`);
  }
  for (const key of ['durationRows', 'pricedCount', 'recentSessions', 'sessionCount', 'unpricedCount'] as const) {
    requireNonNegativeSafeInteger(summary[key], `${label}.${key}`);
  }
  for (const key of ['byHarness', 'byModel', 'byProvider'] as const) {
    if (!Array.isArray(summary[key])) {
      throw new Error(`${label}.${key} must be an array`);
    }
    for (const [index, group] of summary[key].entries()) {
      assertAnalyticsGroup(group, `${label}.${key}[${index}]`);
    }
  }
};

const assertFocusedMachineFreshness = (value: unknown): void => {
  const freshness = requireRecord(value, 'support machine freshness');
  requireIsoTimestamp(freshness.observedAt, 'support machine freshness.observedAt');
  requireNonNegativeSafeInteger(freshness.omittedMachines, 'support machine freshness.omittedMachines');
  requireNonNegativeSafeInteger(freshness.skippedRows, 'support machine freshness.skippedRows');
  if (freshness.kind === 'unavailable') {
    assertExactKeys(
      freshness,
      ['kind', 'observedAt', 'omittedMachines', 'reason', 'skippedRows'],
      'support machine freshness',
    );
    if (!(freshness.reason === 'bootstrap-budget' || freshness.reason === 'not-captured')) {
      throw new Error('support machine freshness.reason is invalid');
    }
    return;
  }
  if (freshness.kind !== 'available') {
    throw new Error('support machine freshness.kind is invalid');
  }
  assertExactKeys(
    freshness,
    ['kind', 'machines', 'observedAt', 'omittedMachines', 'skippedRows'],
    'support machine freshness',
  );
  if (!Array.isArray(freshness.machines) || freshness.machines.length > MAX_SUPPORT_ITEMS) {
    throw new Error('support machine freshness.machines must be a bounded array');
  }
  const machineIds = new Set<string>();
  for (const [index, rawMachine] of freshness.machines.entries()) {
    const machine = requireRecord(rawMachine, `support machine freshness.machines[${index}]`);
    assertExactKeys(machine, ['id', 'label', 'lastSeenAt'], `support machine freshness.machines[${index}]`);
    const id = requireString(machine.id, `support machine freshness.machines[${index}].id`);
    const label = requireString(machine.label, `support machine freshness.machines[${index}].label`);
    requireIsoTimestamp(machine.lastSeenAt, `support machine freshness.machines[${index}].lastSeenAt`);
    if (id.length === 0 || label.length === 0 || machineIds.has(id)) {
      throw new Error('support machine freshness IDs and labels must be non-empty and IDs must be unique');
    }
    machineIds.add(id);
  }
};

const assertBootstrapSupport = (value: unknown): void => {
  const support = requireRecord(value, 'bootstrap support');
  assertAllowedKeys(
    support,
    ['analytics', 'filters', 'generatedAt', 'omittedRows', 'timeZone'],
    ['datasets', 'warnings'],
    'bootstrap support',
  );
  assertAnalyticsSummary(support.analytics, 'bootstrap support.analytics');
  assertReportFilters(support.filters, 'bootstrap support.filters');
  requireIsoTimestamp(support.generatedAt, 'bootstrap support.generatedAt');
  requireNonNegativeSafeInteger(support.omittedRows, 'bootstrap support.omittedRows');
  if (!isReportTimeZone(support.timeZone)) {
    throw new Error('bootstrap support.timeZone is invalid');
  }
  if (support.datasets !== undefined) {
    const datasets = requireRecord(support.datasets, 'bootstrap support.datasets');
    assertAllowedKeys(datasets, [], ['providerStatus'], 'bootstrap support.datasets');
    if (datasets.providerStatus !== undefined && parseProviderStatusDataset(datasets.providerStatus) === null) {
      throw new Error('bootstrap support.datasets.providerStatus is invalid');
    }
  }
  if (support.warnings !== undefined && !isUsageReportWarnings(support.warnings)) {
    throw new Error('bootstrap support.warnings is invalid');
  }
};

const assertSupportTruncation = (value: unknown): void => {
  const truncation = requireRecord(value, 'support truncation');
  const keys = [
    'filterProjectOmitted',
    'filterSinceOmitted',
    'harnessOptionsOmitted',
    'machineOptionsOmitted',
    'providerRowsOmitted',
    'providerStatusesOmitted',
    'warningsOmitted',
  ] as const;
  assertExactKeys(truncation, keys, 'support truncation');
  for (const key of keys) {
    requireNonNegativeSafeInteger(truncation[key], `support truncation.${key}`);
  }
};

export const refuseFocusedReportSupport = (value: unknown, issues: readonly BoundaryIssue[]): never => {
  const support = requireRecord(value, 'focused report support');
  if (containsReportRows(support)) {
    throw new Error('Focused report support must not contain report rows');
  }
  const { machineFreshness, ...usageReportSupport } = support;
  parseUsageReportPayload({ ...usageReportSupport, rows: [], tableRows: [] });
  if (machineFreshness !== undefined) {
    assertFocusedMachineFreshness(machineFreshness);
  }
  if (support.facets !== undefined) {
    requireRecord(support.facets, 'support facets');
  }
  throw new Error(boundaryFailureMessage('focused report support', issues));
};

export const refuseFocusedSupportResult = (
  value: unknown,
  request: FocusedRevisionRequest,
  issues: readonly BoundaryIssue[],
): never => {
  const record = assertResultEnvelope(
    value,
    [
      'dateDomain',
      'filterOptions',
      'machineFreshness',
      'providerRows',
      'requestFingerprint',
      'revision',
      'support',
      'truncation',
    ],
    request.revision,
    focusedRevisionFingerprint('support', request),
  );
  assertFocusedDateDomain(record.dateDomain, 'support dateDomain');
  assertFocusedMachineFreshness(record.machineFreshness);
  const options = requireRecord(record.filterOptions, 'support filter options');
  assertExactKeys(options, ['harness', 'machine', 'truncated'], 'support filter options');
  if (
    !Array.isArray(options.harness) ||
    options.harness.length > MAX_SUPPORT_ITEMS ||
    !Array.isArray(options.machine) ||
    options.machine.length > MAX_SUPPORT_ITEMS ||
    options.harness.some((entry) => typeof entry !== 'string') ||
    typeof options.truncated !== 'boolean'
  ) {
    throw new Error('Support filter options are invalid');
  }
  const machineValues = new Set<string>();
  for (const [index, entry] of options.machine.entries()) {
    const option = requireRecord(entry, `support filter options.machine[${index}]`);
    assertExactKeys(option, ['label', 'value'], `support filter options.machine[${index}]`);
    const label = requireString(option.label, `support filter options.machine[${index}].label`);
    const optionValue = requireString(option.value, `support filter options.machine[${index}].value`);
    if (label === '' || optionValue === '' || machineValues.has(optionValue)) {
      throw new Error('Support machine filter options must have unique non-empty values and labels');
    }
    machineValues.add(optionValue);
  }
  if (!Array.isArray(record.providerRows) || record.providerRows.length > MAX_SUPPORT_ITEMS) {
    throw new Error('Support provider rows are invalid');
  }
  record.providerRows.map((row, index) => parseSessionPresentationRow(row, `support providerRows[${index}]`));
  assertBootstrapSupport(record.support);
  const parsedMachineFreshness = requireRecord(record.machineFreshness, 'support machine freshness');
  const parsedBootstrapSupport = requireRecord(record.support, 'bootstrap support');
  if (!freshnessMatchesGeneration(parsedMachineFreshness.observedAt, parsedBootstrapSupport.generatedAt)) {
    throw new Error('Support machine freshness must use the bootstrap generation timestamp');
  }
  assertSupportTruncation(record.truncation);
  throw new Error(boundaryFailureMessage('focused report result', issues));
};
