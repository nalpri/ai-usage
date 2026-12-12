import * as Schema from 'effect/Schema';
import type { CanonicalInstant } from './canonical-instant';
import { normalizeIsoTimestamp } from './provider-status';
import { storedGuard } from './schema-boundary';

/** Local auxiliary facts only: never part of usage rows, snapshots or replication. */
export const CODEX_WORK_BOUNDS = { maxRequests: 16, maxQuestions: 3, maxText: 512, maxId: 256 } as const;

export interface CodexWorkQuestion {
  /** Only a nonempty native answer for this question id and this request call id establishes this. */
  readonly answeredAt: CanonicalInstant | null;
  /** Absent for the native asynchronous tool: a display index is not a response identity. */
  readonly id: string | null;
  readonly text: string;
  readonly textTruncated: boolean;
}

export interface CodexWorkRequest {
  /** A tool acknowledgement says the request was accepted, never that the person answered. */
  readonly acknowledgedAt: CanonicalInstant | null;
  readonly askedAt: CanonicalInstant;
  readonly callId: string;
  readonly questions: readonly CodexWorkQuestion[];
  /** Explicit tool failure before acknowledgement: invocation alone did not present a question. */
  readonly rejectedAt: CanonicalInstant | null;
  readonly tool: 'request_user_input' | 'request_user_input_async';
}

export interface CodexWorkObservation {
  readonly forkedFromId: string | null;
  readonly format: 'codex-work-v1';
  readonly lastEventAt: CanonicalInstant;
  readonly latestUserMessageAt: CanonicalInstant | null;
  readonly omittedRequests: number;
  readonly originator: string | null;
  readonly rejectedRecords: number;
  readonly requests: readonly CodexWorkRequest[];
  readonly source: string | null;
  readonly sourceSessionId: string;
  readonly threadSource: string | null;
}

export interface StoredCodexWorkObservation extends CodexWorkObservation {
  readonly machineId: string;
  readonly observedAt: CanonicalInstant;
}

const CONTROL_CHARACTERS = /\p{Cc}/u;
const isText = (value: string, max: number): boolean =>
  value.trim().length > 0 && value.length <= max && !CONTROL_CHARACTERS.test(value);

// The stored-fact schemas of a Codex work observation (plan 148 packet E2, decision 6). Each one is a yes/no guard
// (`storedGuard`: unknown keys refused) that accepts exactly what the hand guard it replaced accepted, pinned by
// `collection-facts-characterization.test.ts`; the parser then builds its result from the original values, with
// the instant normalization it always applied. Instants are compared in their normalized spelling, as before.

const text = (max: number) =>
  Schema.String.check(
    Schema.makeFilter((value: string) => isText(value, max), {
      expected: `a non-blank string of at most ${max} characters without a control character`,
    }),
  );
const Id = text(CODEX_WORK_BOUNDS.maxId);
const Count = Schema.Number.check(
  Schema.makeFilter((value: number) => Number.isSafeInteger(value) && value >= 0, {
    expected: 'a non-negative safe integer',
  }),
);
const Instant = Schema.String.check(
  Schema.makeFilter((value: string) => normalizeIsoTimestamp(value) !== null, { expected: 'a readable instant' }),
);
/** The normalized spelling of an instant the schema already accepted (a refusal there is a defect, not data). */
const instant = (value: string): CanonicalInstant => {
  const normalized = normalizeIsoTimestamp(value);
  if (normalized === null) {
    throw new TypeError('A Codex work instant the schema accepted does not read');
  }
  return normalized;
};
const optionalInstant = (value: string | null): CanonicalInstant | null => (value === null ? null : instant(value));

const CodexWorkQuestionSchema = Schema.Struct({
  id: Schema.NullOr(Id),
  text: text(CODEX_WORK_BOUNDS.maxText),
  textTruncated: Schema.Boolean,
  answeredAt: Schema.NullOr(Instant),
}).check(
  Schema.makeFilter((question) => question.answeredAt === null || question.id !== null, {
    expected: 'an answer only to a question with an id',
  }),
);
type StoredCodexWorkQuestion = typeof CodexWorkQuestionSchema.Type;
const isStoredCodexWorkQuestion = storedGuard(CodexWorkQuestionSchema);

/**
 * A question list as the hand guard read it: holes are skipped (an asynchronous request keeps its other
 * questions), an `undefined` entry is refused. `Schema.Array` would refuse every hole.
 */
const CodexWorkQuestionList = Schema.declare(
  (value: unknown): value is readonly (StoredCodexWorkQuestion | undefined)[] =>
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= CODEX_WORK_BOUNDS.maxQuestions &&
    value.every(isStoredCodexWorkQuestion),
  { expected: `one to ${CODEX_WORK_BOUNDS.maxQuestions} questions` },
);

const presentQuestions = (questions: readonly (StoredCodexWorkQuestion | undefined)[]): StoredCodexWorkQuestion[] =>
  questions.filter((question): question is StoredCodexWorkQuestion => question !== undefined);

const CodexWorkRequestFields = Schema.Struct({
  callId: Id,
  tool: Schema.Literals(['request_user_input', 'request_user_input_async']),
  askedAt: Instant,
  acknowledgedAt: Schema.NullOr(Instant),
  rejectedAt: Schema.NullOr(Instant),
  questions: CodexWorkQuestionList,
});
type StoredCodexWorkRequest = typeof CodexWorkRequestFields.Type;

/**
 * Acknowledged and rejected no earlier than asked, never both; answered no earlier than asked and never on a
 * rejected request; distinct question ids, one per question for the synchronous tool and none for the
 * asynchronous one (a hole counts as a question without an id).
 */
const isConsistentCodexWorkRequest = (request: StoredCodexWorkRequest): boolean => {
  const askedAt = instant(request.askedAt);
  const acknowledgedAt = optionalInstant(request.acknowledgedAt);
  const rejectedAt = optionalInstant(request.rejectedAt);
  const questions = presentQuestions(request.questions);
  const ids = questions.flatMap((question) => (question.id === null ? [] : [question.id]));
  return (
    (acknowledgedAt === null || acknowledgedAt >= askedAt) &&
    (rejectedAt === null || (rejectedAt >= askedAt && acknowledgedAt === null)) &&
    questions.every((question) => question.answeredAt === null || instant(question.answeredAt) >= askedAt) &&
    new Set(ids).size === ids.length &&
    (request.tool !== 'request_user_input' || ids.length === request.questions.length) &&
    (request.tool !== 'request_user_input_async' || ids.length === 0) &&
    (rejectedAt === null || questions.every((question) => question.answeredAt === null))
  );
};

const CodexWorkRequestSchema = CodexWorkRequestFields.check(
  Schema.makeFilter(isConsistentCodexWorkRequest, { expected: 'a consistent Codex request' }),
);

const CodexWorkObservationFields = Schema.Struct({
  format: Schema.Literal('codex-work-v1'),
  sourceSessionId: Id,
  originator: Schema.NullOr(Id),
  source: Schema.NullOr(Id),
  threadSource: Schema.NullOr(Id),
  forkedFromId: Schema.NullOr(Id),
  lastEventAt: Instant,
  latestUserMessageAt: Schema.NullOr(Instant),
  requests: Schema.Array(CodexWorkRequestSchema).check(Schema.isMaxLength(CODEX_WORK_BOUNDS.maxRequests)),
  omittedRequests: Count,
  rejectedRecords: Count,
});
type StoredCodexWorkObservationValue = typeof CodexWorkObservationFields.Type;

/** Every instant no later than the last event, and distinct request call ids. */
const isConsistentCodexWorkObservation = (observation: StoredCodexWorkObservationValue): boolean => {
  const lastEventAt = instant(observation.lastEventAt);
  const notAfterLastEvent = (value: string | null): boolean => value === null || instant(value) <= lastEventAt;
  return (
    notAfterLastEvent(observation.latestUserMessageAt) &&
    observation.requests.every(
      (request) =>
        notAfterLastEvent(request.askedAt) &&
        notAfterLastEvent(request.acknowledgedAt) &&
        notAfterLastEvent(request.rejectedAt) &&
        presentQuestions(request.questions).every((question) => notAfterLastEvent(question.answeredAt)),
    ) &&
    new Set(observation.requests.map((request) => request.callId)).size === observation.requests.length
  );
};

const CodexWorkObservationSchema = CodexWorkObservationFields.check(
  Schema.makeFilter(isConsistentCodexWorkObservation, { expected: 'a consistent Codex work observation' }),
);

const isStoredCodexWorkObservation = storedGuard(CodexWorkObservationSchema);

const codexWorkRequestFrom = (request: StoredCodexWorkRequest): CodexWorkRequest => ({
  callId: request.callId,
  tool: request.tool,
  askedAt: instant(request.askedAt),
  acknowledgedAt: optionalInstant(request.acknowledgedAt),
  rejectedAt: optionalInstant(request.rejectedAt),
  questions: presentQuestions(request.questions).map((question) => ({
    id: question.id,
    text: question.text,
    textTruncated: question.textTruncated,
    answeredAt: optionalInstant(question.answeredAt),
  })),
});

/** Strict on import and cache/store reads; malformed facts never become an empty success. */
export const parseCodexWorkObservation = (value: unknown): CodexWorkObservation | null =>
  isStoredCodexWorkObservation(value)
    ? {
        format: 'codex-work-v1',
        sourceSessionId: value.sourceSessionId,
        originator: value.originator,
        source: value.source,
        threadSource: value.threadSource,
        forkedFromId: value.forkedFromId,
        lastEventAt: instant(value.lastEventAt),
        latestUserMessageAt: optionalInstant(value.latestUserMessageAt),
        requests: value.requests.map(codexWorkRequestFrom),
        omittedRequests: value.omittedRequests,
        rejectedRecords: value.rejectedRecords,
      }
    : null;
