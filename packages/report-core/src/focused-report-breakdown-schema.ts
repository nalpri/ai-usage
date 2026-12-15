import * as Schema from 'effect/Schema';
import { focusedTimelineDimensions, MAX_SELECTION_GROUPS, SelectionGroupSchema } from './focused-report-model';
import {
  accepts,
  analyticsGroupFields,
  FiniteNonNegativeSchema,
  finiteJson,
  JsonValueSchema,
  NonNegativeSafeIntegerSchema,
  PriceMeasurementSchema,
  pricedAt,
  UsageReportWarningsSchema,
  unmeasuredWithinSessions,
  unpricedFreshTokensBesideUnpriced,
} from './focused-report-result-schema';
import { lineCoverageMatches, partialPriceMatches } from './focused-report-validation';
import { parseTokenFlow, type TokenFlow } from './observatory';
import { parseProjectGroupConfigs } from './project-group';
import type { ApiPriceMeasurement } from './provenance';
import { decodeOwned } from './schema-boundary';

/** A partial measurement only beside a session (or model segment) counted unpriced. */
const partialBesideUnpriced = <T>(unpriced: (value: T) => boolean, measurement: (value: T) => ApiPriceMeasurement) =>
  Schema.makeFilter((value: T) => partialPriceMatches(measurement(value).state, unpriced(value)), {
    expected: 'a partial price measurement only beside an unpriced session',
  });

const BreakdownGroupSchema = Schema.Struct({
  ...analyticsGroupFields,
  priceMeasurement: PriceMeasurementSchema,
  unmeasuredSessions: NonNegativeSafeIntegerSchema,
}).check(
  unpricedFreshTokensBesideUnpriced,
  unmeasuredWithinSessions,
  pricedAt(
    (group) => group.costSum,
    (group) => group.priceMeasurement,
  ),
  partialBesideUnpriced(
    (group) => group.unpriced > 0,
    (group) => group.priceMeasurement,
  ),
);

const FocusedProjectGroupSchema = Schema.Struct({
  cache: FiniteNonNegativeSchema,
  cost: FiniteNonNegativeSchema,
  fresh: FiniteNonNegativeSchema,
  key: Schema.String,
  label: Schema.String,
  lineMeasurement: Schema.Struct({
    measuredSessions: NonNegativeSafeIntegerSchema,
    totalSessions: NonNegativeSafeIntegerSchema,
  }),
  linesAdded: FiniteNonNegativeSchema,
  linesDeleted: FiniteNonNegativeSchema,
  priced: NonNegativeSafeIntegerSchema,
  priceMeasurement: PriceMeasurementSchema,
  sessions: NonNegativeSafeIntegerSchema,
  tools: FiniteNonNegativeSchema,
  turns: FiniteNonNegativeSchema,
  unmeasuredSessions: NonNegativeSafeIntegerSchema,
}).check(
  unmeasuredWithinSessions,
  Schema.makeFilter(
    ({ lineMeasurement, sessions }) =>
      lineCoverageMatches(lineMeasurement.measuredSessions, lineMeasurement.totalSessions, sessions),
    { expected: 'a line measurement consistent with its sessions' },
  ),
  pricedAt(
    (group) => group.cost,
    (group) => group.priceMeasurement,
  ),
  partialBesideUnpriced(
    (group) => group.priced < group.sessions,
    (group) => group.priceMeasurement,
  ),
);

const BreakdownGroupsSchema = Schema.Struct({
  harnesses: Schema.Array(BreakdownGroupSchema),
  harnessProviders: Schema.Array(BreakdownGroupSchema),
  models: Schema.Array(BreakdownGroupSchema),
  projects: Schema.Array(FocusedProjectGroupSchema),
  providers: Schema.Array(BreakdownGroupSchema),
});

/** Project group configs: each selector key from the known set, the whole read by `parseProjectGroupConfigs`. */
const ProjectGroupConfigsSchema = Schema.Array(
  Schema.Struct({
    id: JsonValueSchema,
    name: JsonValueSchema,
    sources: Schema.Array(
      Schema.Struct({
        gitRemote: Schema.optionalKey(JsonValueSchema),
        machineId: Schema.optionalKey(JsonValueSchema),
        project: Schema.optionalKey(JsonValueSchema),
        sourcePath: Schema.optionalKey(JsonValueSchema),
      }),
    ),
  }),
).check(Schema.makeFilter(accepts(parseProjectGroupConfigs), { expected: 'valid project group configs' }));

const ReportProjectGroupSchema = Schema.Struct({
  cache: FiniteNonNegativeSchema,
  cost: FiniteNonNegativeSchema,
  fresh: FiniteNonNegativeSchema,
  grouped: Schema.Boolean,
  id: Schema.String,
  linesAdded: FiniteNonNegativeSchema,
  linesDeleted: FiniteNonNegativeSchema,
  name: Schema.String,
  priced: NonNegativeSafeIntegerSchema,
  sessions: NonNegativeSafeIntegerSchema,
  sources: Schema.Array(
    Schema.Struct({
      gitRemote: Schema.String,
      id: Schema.String,
      machineId: Schema.String,
      machineLabel: Schema.String,
      project: Schema.String,
      sessions: NonNegativeSafeIntegerSchema,
      sourcePath: Schema.String,
      tokens: FiniteNonNegativeSchema,
    }),
  ),
  tokens: FiniteNonNegativeSchema,
  tools: FiniteNonNegativeSchema,
  turns: FiniteNonNegativeSchema,
});

const FocusedBreakdownResultSchema = finiteJson(
  Schema.Struct({
    context: Schema.Struct({
      // Older immutable projections include retired attribution; readers intentionally ignore it.
      cursorCommitAttribution: Schema.optionalKey(JsonValueSchema),
      projectGroupConfigs: Schema.optionalKey(ProjectGroupConfigsSchema),
      projectGroups: Schema.optionalKey(Schema.Array(ReportProjectGroupSchema)),
      warnings: Schema.optionalKey(UsageReportWarningsSchema),
    }),
    partitions: Schema.optionalKey(
      Schema.Array(SelectionGroupSchema).check(
        Schema.isMaxLength((MAX_SELECTION_GROUPS + 1) * focusedTimelineDimensions.length),
      ),
    ),
    groups: BreakdownGroupsSchema,
    requestFingerprint: Schema.String,
    revision: Schema.String,
    tokenFlow: Schema.optionalKey(
      Schema.declare((value: unknown): value is TokenFlow => accepts(parseTokenFlow)(value), {
        expected: 'a token flow',
      }),
    ),
  }),
);

export const decodeFocusedBreakdownResult = decodeOwned(FocusedBreakdownResultSchema);
