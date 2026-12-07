/**
 * The stored usage-row schemas (plan 148 packet E1, decision 6), checked with `storedGuard`: unknown keys
 * are refused and the caller keeps, and hashes, its original object. Kept out of
 * `serialized-usage-validation.ts`, which the report's first load reaches through `session-query`: these
 * schemas bring Effect Schema, and only the snapshot and merge-bundle readers need them.
 */
import * as Schema from 'effect/Schema';
import { isRecord } from './datasets';
import { storedGuard } from './schema-boundary';
import {
  hasValidSerializedUsageDerivedFields,
  isStrictIsoTimestamp,
  type SerializedUsageRowWithSource,
} from './serialized-usage-validation';
import { isSessionVcsContext } from './session-vcs';
import { originProvenanceKinds, sessionOrigins } from './types';
import { MAX_USAGE_MODEL_SEGMENTS } from './usage-row';

// They accept exactly what the hand checks of `serialized-usage-validation.ts` accept for a row that carries
// its source (`stored-usage-row-guards.test.ts`); the cross-field rules (derived totals, model identity, session
// label) stay in `hasValidSerializedUsageDerivedFields`, run on the original object.
const NonNegativeSafeInteger = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const NonNegativeFiniteNumber = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const NonEmptyString = Schema.String.check(Schema.isNonEmpty());
const StrictIsoTimestamp = Schema.String.check(
  Schema.makeFilter((value: string) => isStrictIsoTimestamp(value), { expected: 'a canonical ISO-8601 instant' }),
);
const OptionalNullableString = Schema.optional(Schema.NullOr(Schema.String));

const SerializedUsageRowSourceSchema = Schema.Struct({
  artifactPath: OptionalNullableString,
  delegatedSessions: Schema.optional(
    Schema.Array(Schema.Struct({ harness: Schema.Literal('codex'), sourceSessionId: Schema.String })),
  ),
  harnessKey: NonEmptyString,
  launchMode: Schema.optional(Schema.Literals(['exec', 'interactive'])),
  machineId: NonEmptyString,
  machineLabel: Schema.String,
  parentSourceSessionId: OptionalNullableString,
  rootSourceSessionId: OptionalNullableString,
  sourcePath: OptionalNullableString,
  sourceSessionId: Schema.NullOr(Schema.String),
  // Bridge until plan 148 phase C gives the session VCS context its own schema.
  vcs: Schema.optional(Schema.declare(isSessionVcsContext)),
});

const UsageModelSegmentSchema = Schema.Struct({
  costApprox: NonNegativeFiniteNumber,
  costKnown: Schema.Boolean,
  model: NonEmptyString,
  tokCr: NonNegativeSafeInteger,
  tokCw: NonNegativeSafeInteger,
  tokIn: NonNegativeSafeInteger,
  tokOut: NonNegativeSafeInteger,
});

/** The fields of a stored usage row with its source; the merge row adds its own (`merge-bundle.ts`). */
export const serializedUsageRowFields = {
  activeDate: Schema.NullOr(StrictIsoTimestamp),
  ambiguous: Schema.optional(Schema.Boolean),
  calls: NonNegativeSafeInteger,
  costActual: Schema.NullOr(NonNegativeFiniteNumber),
  costApprox: NonNegativeFiniteNumber,
  costKnown: Schema.Boolean,
  costQuota: Schema.optional(Schema.NullOr(NonNegativeFiniteNumber)),
  date: Schema.NullOr(StrictIsoTimestamp),
  durationMs: Schema.NullOr(NonNegativeFiniteNumber),
  endDate: Schema.NullOr(StrictIsoTimestamp),
  freshTokens: NonNegativeSafeInteger,
  harness: Schema.String,
  lineDelta: Schema.NullOr(NonNegativeSafeInteger),
  linesAdded: Schema.NullOr(NonNegativeSafeInteger),
  linesDeleted: Schema.NullOr(NonNegativeSafeInteger),
  model: NonEmptyString,
  modelSegments: Schema.optional(
    Schema.Array(UsageModelSegmentSchema).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_USAGE_MODEL_SEGMENTS)),
  ),
  models: Schema.optional(Schema.Array(Schema.String)),
  name: Schema.String,
  origin: Schema.optional(Schema.Literals(sessionOrigins)),
  originProvenance: Schema.optional(Schema.Literals(originProvenanceKinds)),
  partial: Schema.optional(Schema.Boolean),
  project: Schema.String,
  projectGroupId: Schema.optional(Schema.String),
  projectSourceId: Schema.optional(Schema.String),
  provider: Schema.String,
  rawProject: Schema.optional(Schema.String),
  rtkCommandCount: Schema.optional(NonNegativeSafeInteger),
  rtkInputTokens: Schema.optional(NonNegativeSafeInteger),
  rtkOutputTokens: Schema.optional(NonNegativeSafeInteger),
  rtkSavedTokens: Schema.optional(NonNegativeSafeInteger),
  sessionLabel: Schema.String,
  source: SerializedUsageRowSourceSchema,
  subagent: Schema.optional(Schema.Boolean),
  titleSource: Schema.optional(Schema.Literals(['ai', 'first-prompt', 'agent-role', 'id', 'desktop'])),
  tokCr: NonNegativeSafeInteger,
  tokCw: NonNegativeSafeInteger,
  tokIn: NonNegativeSafeInteger,
  tokOut: NonNegativeSafeInteger,
  tokenTotal: NonNegativeSafeInteger,
  tools: NonNegativeSafeInteger,
  turns: NonNegativeSafeInteger,
  usageUnavailable: Schema.optional(Schema.Boolean),
};

/** An origin provenance explains a missing origin, so a row never carries both. */
export const originProvenanceOnlyWithoutOrigin = Schema.makeFilter(
  (row: { readonly origin?: unknown; readonly originProvenance?: unknown }) =>
    row.originProvenance === undefined || row.origin === undefined,
  { expected: 'an origin provenance only on a row without an origin' },
);

/** A snapshot row: the stored usage row with its source and nothing else. */
export const UsageRowSchema = Schema.Struct(serializedUsageRowFields).check(originProvenanceOnlyWithoutOrigin);

const hasUsageRowShape = storedGuard(UsageRowSchema);

/** The snapshot-row guard: the row's shape, then its derived fields, both on the original object. */
export const isSerializedUsageRowWithSource = (
  value: unknown,
): value is Record<string, unknown> & SerializedUsageRowWithSource =>
  isRecord(value) && hasUsageRowShape(value) && hasValidSerializedUsageDerivedFields(value);
