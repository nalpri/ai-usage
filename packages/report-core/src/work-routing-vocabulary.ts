import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import { isCanonicalInstant } from './canonical-instant';
import { decodeOwned } from './schema-boundary';
import type { ExecutorHarness } from './work-executors';

/**
 * The routing qualification as it crosses a process boundary (ADR 0057): the account fingerprint
 * shape, the identity states, the bounded decision and its strict parser, in a module whose only
 * imports are the import-free canonical instant check and the schema boundary (Effect Schema only).
 * The usage-engine control contract parses the `qualify-review-routing` completion and sits in the
 * browser's first-load closure; reading the parser from here keeps the routing policy and the
 * executor parser out of that closure (the way `work-attempts-vocabulary.ts` does for attempts).
 * `work-routing.ts` and `work-executors.ts` re-export what they share with it; this file must import
 * nothing else at run time.
 */

/** `accountFingerprint`: lowercase hexadecimal characters of the truncated SHA-256 (ADR 0057). */
export const ACCOUNT_FINGERPRINT_LENGTH = 16;

const ACCOUNT_FINGERPRINT_PATTERN = new RegExp(`^[0-9a-f]{${ACCOUNT_FINGERPRINT_LENGTH}}$`, 'u');

/** Exactly the collector's format: lowercase hexadecimal of the documented length. */
export const isExecutorAccountFingerprint = (value: unknown): value is string =>
  typeof value === 'string' && ACCOUNT_FINGERPRINT_PATTERN.test(value);

/**
 * How the account the CLI is signed in to relates to the declaration (ADR 0057):
 *
 * - `confirmed`: the pinned fingerprint equals the one observed now.
 * - `contradicted`: the CLI is signed in to another account than the pinned one; the route is
 *   invalidated until the operator signs back in or re-declares.
 * - `unpinned`: the CLI reports an identity and the declaration pins none, so nothing ties the
 *   signed-in account to this route; requalification is the pin.
 * - `unobserved`: a fingerprint is pinned but no current observation reports one.
 * - `not-observable`: neither side carries one (Codex exposes none outside its credential file; an
 *   older CLI may print none); the quota binding rests on the single declaration (ADR 0052).
 */
export type CandidateIdentityState = 'confirmed' | 'contradicted' | 'not-observable' | 'unobserved' | 'unpinned';

export const CANDIDATE_IDENTITY_STATES = [
  'confirmed',
  'contradicted',
  'not-observable',
  'unobserved',
  'unpinned',
] as const satisfies readonly CandidateIdentityState[];

export type RecommendationKind = 'real' | 'conditional' | 'none';

export interface ReviewRecommendation {
  readonly candidateId: string | null;
  readonly kind: RecommendationKind;
  /** For `conditional`: the one named observation whose absence or staleness blocks the candidate. */
  readonly missing: string | null;
}

/** Longest id (candidate, account scope) the routing accepts. */
const MAX_ID_LENGTH = 512;

export const ROUTING_QUALIFICATION_BOUNDS = {
  /** Serialized UTF-8 budget of one qualification, under the control plane's completion bound. */
  maxBytes: 48 * 1024,
  maxCandidates: 8,
  /** Entries kept per list (reasons, exclusions, missing data, actions). */
  maxEntries: 12,
  maxId: MAX_ID_LENGTH,
  /** Characters kept per text entry; a longer one ends with an ellipsis, never silently cut. */
  maxText: 480,
} as const;

/** The identity of a candidate as transported: the pin and the observation, without provenance. */
export interface RoutingQualificationIdentity {
  /** `routing.executors[].accountFingerprint`; always a declaration, never shown as observed. */
  readonly declared: string | null;
  /** The latest observed fingerprint; `null` when none was reported. */
  readonly observed: string | null;
  readonly observedAt: string | null;
  readonly state: CandidateIdentityState;
}

export interface RoutingQualificationCandidate {
  readonly accountScope: string | null;
  /** The qualification actions of the candidate: what to declare, observe or refresh. */
  readonly actions: readonly string[];
  readonly candidateId: string;
  readonly eligible: boolean;
  readonly exclusionReasons: readonly string[];
  readonly harness: ExecutorHarness;
  /** Per-field provenance is kept: `declared` is the pin, `observed` the engine's observation. */
  readonly identity: RoutingQualificationIdentity | null;
  readonly missingData: readonly string[];
  readonly model: string | null;
}

/** The engine's own executor observation for this qualification. */
export interface RoutingQualificationExecutors {
  /** The `executors.capabilities` outcome of the run this qualification requested. */
  readonly outcome:
    | 'disabled'
    | 'failed'
    | 'not-detected'
    | 'success'
    | 'timed-out'
    | 'warning'
    | 'skipped'
    | 'not-run';
  /** Whether that run finished after the qualification started; only then are its observations fresh. */
  readonly refreshed: boolean;
}

export interface RoutingQualification {
  readonly candidates: readonly RoutingQualificationCandidate[];
  readonly chosenCandidateId: string | null;
  readonly executors: RoutingQualificationExecutors;
  /** Candidates left out to respect the size bound; counted, never dropped in silence. */
  readonly omittedCandidates: number;
  /** The reference time every provenance was judged against. */
  readonly qualifiedAt: string;
  readonly reasons: readonly string[];
  readonly recommendation: ReviewRecommendation;
}

const QUALIFICATION_EXECUTOR_OUTCOMES = [
  'disabled',
  'failed',
  'not-detected',
  'not-run',
  'skipped',
  'success',
  'timed-out',
  'warning',
] as const satisfies readonly RoutingQualificationExecutors['outcome'][];
const RECOMMENDATION_KINDS = ['conditional', 'none', 'real'] as const satisfies readonly RecommendationKind[];

/** A routing id: non-blank and within `ROUTING_QUALIFICATION_BOUNDS.maxId`. */
export const isRoutingId = (value: string | null): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_ID_LENGTH;

/** The serialized UTF-8 size the `maxBytes` bound is judged on. */
export const serializedQualificationBytes = (value: unknown): number =>
  new TextEncoder().encode(JSON.stringify(value)).byteLength;

const isBoundedQualificationText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= ROUTING_QUALIFICATION_BOUNDS.maxText;

/** Within the serialized byte bound; a value `JSON.stringify` cannot write is not. */
const isWithinQualificationBytes = (value: unknown): boolean => {
  try {
    return serializedQualificationBytes(value) <= ROUTING_QUALIFICATION_BOUNDS.maxBytes;
  } catch {
    return false;
  }
};

const QualificationText = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(ROUTING_QUALIFICATION_BOUNDS.maxText),
);
const QualificationId = Schema.String.check(Schema.makeFilter((value: string) => isRoutingId(value)));
const Fingerprint = Schema.String.check(Schema.makeFilter((value: string) => isExecutorAccountFingerprint(value)));
const Instant = Schema.String.check(Schema.makeFilter((value: string) => isCanonicalInstant(value)));
/**
 * A list of qualification texts, read as `Array.prototype.every` reads it: a hole is skipped, where
 * `Schema.Array` would read it as `undefined` and refuse it. The decoded list is the given array.
 */
const QualificationList = Schema.declare(
  (value: unknown): value is readonly string[] =>
    Array.isArray(value) &&
    value.length <= ROUTING_QUALIFICATION_BOUNDS.maxEntries &&
    value.every(isBoundedQualificationText),
  { expected: `at most ${ROUTING_QUALIFICATION_BOUNDS.maxEntries} non-empty qualification texts` },
);

const RoutingQualificationIdentitySchema = Schema.Struct({
  declared: Schema.NullOr(Fingerprint),
  observed: Schema.NullOr(Fingerprint),
  observedAt: Schema.NullOr(Instant),
  state: Schema.Literals(CANDIDATE_IDENTITY_STATES),
});

const RoutingQualificationCandidateSchema = Schema.Struct({
  accountScope: Schema.NullOr(QualificationId),
  actions: QualificationList,
  candidateId: QualificationId,
  eligible: Schema.Boolean,
  exclusionReasons: QualificationList,
  harness: Schema.Literals(['claude-code', 'codex']),
  identity: Schema.NullOr(RoutingQualificationIdentitySchema),
  missingData: QualificationList,
  model: Schema.NullOr(QualificationText),
});

const RoutingQualificationStruct = Schema.Struct({
  candidates: Schema.Array(RoutingQualificationCandidateSchema).check(
    Schema.isMaxLength(ROUTING_QUALIFICATION_BOUNDS.maxCandidates),
  ),
  chosenCandidateId: Schema.NullOr(QualificationId),
  executors: Schema.Struct({ outcome: Schema.Literals(QUALIFICATION_EXECUTOR_OUTCOMES), refreshed: Schema.Boolean }),
  omittedCandidates: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  qualifiedAt: Instant,
  reasons: QualificationList,
  recommendation: Schema.Struct({
    candidateId: Schema.NullOr(QualificationId),
    kind: Schema.Literals(RECOMMENDATION_KINDS),
    missing: Schema.NullOr(QualificationText),
  }),
});

/** The qualification as it crosses a process boundary: the byte bound first, then the strict structure. */
const RoutingQualificationSchema = Schema.declare(
  (value: unknown): value is (typeof RoutingQualificationStruct)['Encoded'] => isWithinQualificationBytes(value),
  { expected: `a qualification of at most ${ROUTING_QUALIFICATION_BOUNDS.maxBytes} serialized UTF-8 bytes` },
).pipe(Schema.decodeTo(RoutingQualificationStruct));

const decodeRoutingQualification = decodeOwned(RoutingQualificationSchema);

/** Strict re-validation of a qualification crossing a process boundary; `null` when it does not conform. */
export const parseRoutingQualification = (value: unknown): RoutingQualification | null => {
  const decoded = decodeRoutingQualification(value);
  return Result.isSuccess(decoded) ? decoded.success : null;
};
