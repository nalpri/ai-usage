import type { FocusedBreakdownRequest } from './focused-report-model';
import { focusedBreakdownFingerprint } from './focused-report-requests';
import {
  ANALYTICS_GROUP_KEYS,
  assertAnalyticsGroup,
  assertApiPriceMeasurement,
  assertResultEnvelope,
  assertUnmeasuredWithinSessions,
  requireFiniteNumber,
  requireNonNegativeSafeInteger,
  requireString,
} from './focused-report-result-diagnostics';
import {
  assertAllowedKeys,
  assertExactKeys,
  lineCoverageMatches,
  partialPriceMatches,
  requireRecord,
} from './focused-report-validation';
import { parseTokenFlow } from './observatory';
import { parseProjectGroupConfigs } from './project-group';
import { type BoundaryIssue, boundaryFailureMessage } from './schema-boundary';
import { isUsageReportWarnings } from './serialized-usage-validation';

/** A partial measurement needs a session (or model segment) counted unpriced: it has tokens without a price. */
const assertPartialBesideUnpriced = (measurement: unknown, unpriced: boolean, label: string): void => {
  if (!partialPriceMatches(requireRecord(measurement, label).state, unpriced)) {
    throw new Error(`${label} is partially measured without an unpriced session`);
  }
};

const assertBreakdownGroup = (value: unknown, label: string): void => {
  const group = requireRecord(value, label);
  assertExactKeys(group, [...ANALYTICS_GROUP_KEYS, 'priceMeasurement', 'unmeasuredSessions'], label);
  const { priceMeasurement, unmeasuredSessions, ...analytics } = group;
  assertAnalyticsGroup(analytics, label);
  assertUnmeasuredWithinSessions(unmeasuredSessions, analytics.sessions as number, label);
  assertApiPriceMeasurement(priceMeasurement, `${label}.priceMeasurement`, analytics.costSum as number);
  assertPartialBesideUnpriced(priceMeasurement, (analytics.unpriced as number) > 0, `${label}.priceMeasurement`);
};

const PROJECT_GROUP_KEYS = [
  'cache',
  'cost',
  'fresh',
  'key',
  'label',
  'lineMeasurement',
  'linesAdded',
  'linesDeleted',
  'priced',
  'priceMeasurement',
  'sessions',
  'tools',
  'turns',
  'unmeasuredSessions',
] as const;

const assertFocusedProjectGroup = (value: unknown, label: string): void => {
  const group = requireRecord(value, label);
  assertExactKeys(group, PROJECT_GROUP_KEYS, label);
  requireString(group.key, `${label}.key`);
  requireString(group.label, `${label}.label`);
  for (const key of PROJECT_GROUP_KEYS) {
    if (
      key !== 'key' &&
      key !== 'label' &&
      key !== 'lineMeasurement' &&
      key !== 'priceMeasurement' &&
      key !== 'unmeasuredSessions'
    ) {
      requireFiniteNumber(group[key], `${label}.${key}`);
    }
  }
  for (const key of ['priced', 'sessions'] as const) {
    requireNonNegativeSafeInteger(group[key], `${label}.${key}`);
  }
  assertUnmeasuredWithinSessions(group.unmeasuredSessions, group.sessions as number, label);
  assertApiPriceMeasurement(group.priceMeasurement, `${label}.priceMeasurement`, group.cost as number);
  assertPartialBesideUnpriced(
    group.priceMeasurement,
    (group.priced as number) < (group.sessions as number),
    `${label}.priceMeasurement`,
  );
  const lineMeasurement = requireRecord(group.lineMeasurement, `${label}.lineMeasurement`);
  assertExactKeys(lineMeasurement, ['measuredSessions', 'totalSessions'], `${label}.lineMeasurement`);
  const measuredSessions = requireNonNegativeSafeInteger(
    lineMeasurement.measuredSessions,
    `${label}.lineMeasurement.measuredSessions`,
  );
  const totalSessions = requireNonNegativeSafeInteger(
    lineMeasurement.totalSessions,
    `${label}.lineMeasurement.totalSessions`,
  );
  if (!lineCoverageMatches(measuredSessions, totalSessions, group.sessions)) {
    throw new Error(`${label}.lineMeasurement is inconsistent with sessions`);
  }
};

const assertBreakdownGroups = (value: unknown): void => {
  const groups = requireRecord(value, 'breakdown groups');
  assertExactKeys(groups, ['harnesses', 'harnessProviders', 'models', 'projects', 'providers'], 'breakdown groups');
  for (const key of ['harnesses', 'harnessProviders', 'models', 'providers'] as const) {
    if (!Array.isArray(groups[key])) {
      throw new Error(`breakdown groups.${key} must be an array`);
    }
    for (const [index, group] of groups[key].entries()) {
      assertBreakdownGroup(group, `breakdown groups.${key}[${index}]`);
    }
  }
  if (!Array.isArray(groups.projects)) {
    throw new Error('breakdown groups.projects must be an array');
  }
  for (const [index, group] of groups.projects.entries()) {
    assertFocusedProjectGroup(group, `breakdown groups.projects[${index}]`);
  }
};

const assertProjectGroupConfigs = (value: unknown): void => {
  if (!Array.isArray(value)) {
    throw new Error('breakdown context.projectGroupConfigs must be an array');
  }
  for (const rawConfig of value) {
    const config = requireRecord(rawConfig, 'breakdown project group config');
    assertExactKeys(config, ['id', 'name', 'sources'], 'breakdown project group config');
    if (!Array.isArray(config.sources)) {
      throw new Error('breakdown project group config sources must be an array');
    }
    for (const rawSource of config.sources) {
      const source = requireRecord(rawSource, 'breakdown project group selector');
      assertAllowedKeys(
        source,
        [],
        ['gitRemote', 'machineId', 'project', 'sourcePath'],
        'breakdown project group selector',
      );
    }
  }
  parseProjectGroupConfigs(value);
};

const assertReportProjectSource = (value: unknown, label: string): void => {
  const source = requireRecord(value, label);
  assertExactKeys(
    source,
    ['gitRemote', 'id', 'machineId', 'machineLabel', 'project', 'sessions', 'sourcePath', 'tokens'],
    label,
  );
  for (const key of ['gitRemote', 'id', 'machineId', 'machineLabel', 'project', 'sourcePath'] as const) {
    requireString(source[key], `${label}.${key}`);
  }
  requireNonNegativeSafeInteger(source.sessions, `${label}.sessions`);
  requireFiniteNumber(source.tokens, `${label}.tokens`);
};

const assertReportProjectGroup = (value: unknown, label: string): void => {
  const group = requireRecord(value, label);
  assertExactKeys(
    group,
    [
      'cache',
      'cost',
      'fresh',
      'grouped',
      'id',
      'linesAdded',
      'linesDeleted',
      'name',
      'priced',
      'sessions',
      'sources',
      'tokens',
      'tools',
      'turns',
    ],
    label,
  );
  if (typeof group.grouped !== 'boolean') {
    throw new Error(`${label}.grouped must be a boolean`);
  }
  requireString(group.id, `${label}.id`);
  requireString(group.name, `${label}.name`);
  for (const key of ['cache', 'cost', 'fresh', 'linesAdded', 'linesDeleted', 'tokens', 'tools', 'turns'] as const) {
    requireFiniteNumber(group[key], `${label}.${key}`);
  }
  requireNonNegativeSafeInteger(group.priced, `${label}.priced`);
  requireNonNegativeSafeInteger(group.sessions, `${label}.sessions`);
  if (!Array.isArray(group.sources)) {
    throw new Error(`${label}.sources must be an array`);
  }
  for (const [index, source] of group.sources.entries()) {
    assertReportProjectSource(source, `${label}.sources[${index}]`);
  }
};

const assertBreakdownContext = (value: unknown): void => {
  const context = requireRecord(value, 'breakdown context');
  assertAllowedKeys(
    context,
    [],
    ['cursorCommitAttribution', 'projectGroupConfigs', 'projectGroups', 'warnings'],
    'breakdown context',
  );
  // Older immutable projections include retired attribution; readers intentionally ignore it.
  if (context.projectGroupConfigs !== undefined) {
    assertProjectGroupConfigs(context.projectGroupConfigs);
  }
  if (context.projectGroups !== undefined) {
    if (!Array.isArray(context.projectGroups)) {
      throw new Error('breakdown context.projectGroups must be an array');
    }
    for (const [index, group] of context.projectGroups.entries()) {
      assertReportProjectGroup(group, `breakdown context.projectGroups[${index}]`);
    }
  }
  if (context.warnings !== undefined && !isUsageReportWarnings(context.warnings)) {
    throw new Error('breakdown context.warnings is invalid');
  }
};

export const refuseFocusedBreakdownResult = (
  value: unknown,
  request: FocusedBreakdownRequest,
  issues: readonly BoundaryIssue[],
): never => {
  const record = assertResultEnvelope(
    value,
    [
      'context',
      'groups',
      'requestFingerprint',
      'revision',
      ...(request.includeObservatory ? ['tokenFlow'] : []),
      ...(request.partition ? ['partitions'] : []),
    ],
    request.query.revision,
    focusedBreakdownFingerprint(request),
  );
  if (request.includeObservatory) {
    parseTokenFlow(record.tokenFlow);
  }
  assertBreakdownGroups(record.groups);
  assertBreakdownContext(record.context);
  throw new Error(boundaryFailureMessage('focused report result', issues));
};
