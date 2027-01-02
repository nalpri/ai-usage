import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import { isCanonicalInstant } from './canonical-instant';
import { type HarnessKey, harnessKeys } from './harness-metadata';
import { boundaryFailureMessage, decodeOwned } from './schema-boundary';
import { type SessionLaunchEdge, sessionLaunchEdgeEvidences, sessionLaunchEdgeKinds } from './session-lineage';

/** Parent sessions per read. A campaign page has 100 members and its root. */
export const MAX_SESSION_LAUNCH_QUERY_PARENTS = 128;
/** Launches per answer; an answer that stops here says so with `incomplete`. */
export const MAX_SESSION_LAUNCH_QUERY_EDGES = 8192;

const MAX_IDENTIFIER_LENGTH = 512;

/** One dated launch or message, without the native call id: a reader joins on sessions, never on calls. */
export type SessionLaunch = Omit<SessionLaunchEdge, 'launchKey'>;

export interface SessionLaunchesRequest {
  readonly harnessKey: HarnessKey;
  readonly machineId: string;
  readonly parentSourceSessionIds: readonly string[];
}

export interface SessionLaunchesResult {
  /** Stored launches exist that this answer leaves out: a bound was reached or a row no longer validates. */
  readonly incomplete: boolean;
  readonly launches: readonly SessionLaunch[];
  /**
   * One entry per requested parent whose launches were ever captured. A parent without one reads "launches
   * not captured", never "launched nothing" (ADR 0017). `complete` is false when the capture may have missed some.
   */
  readonly parents: readonly { readonly complete: boolean; readonly sourceSessionId: string }[];
}

export class SessionLaunchQueryValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SessionLaunchQueryValidationError';
  }
}

const Identifier = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(MAX_IDENTIFIER_LENGTH));

export const SessionLaunchesRequestSchema = Schema.Struct({
  harnessKey: Schema.Literals(harnessKeys),
  machineId: Identifier,
  parentSourceSessionIds: Schema.Array(Identifier).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MAX_SESSION_LAUNCH_QUERY_PARENTS),
  ),
});

export const SessionLaunchesResultSchema = Schema.Struct({
  incomplete: Schema.Boolean,
  launches: Schema.Array(
    Schema.Struct({
      childSourceSessionId: Schema.NullOr(Identifier),
      evidence: Schema.Literals(sessionLaunchEdgeEvidences),
      kind: Schema.Literals(sessionLaunchEdgeKinds),
      occurredAt: Schema.String.check(Schema.makeFilter(isCanonicalInstant, { expected: 'a canonical instant' })),
      parentSourceSessionId: Identifier,
    }),
  ).check(Schema.isMaxLength(MAX_SESSION_LAUNCH_QUERY_EDGES)),
  parents: Schema.Array(Schema.Struct({ complete: Schema.Boolean, sourceSessionId: Identifier })).check(
    Schema.isMaxLength(MAX_SESSION_LAUNCH_QUERY_PARENTS),
  ),
});

const decodeRequest = decodeOwned(SessionLaunchesRequestSchema);
const decodeResult = decodeOwned(SessionLaunchesResultSchema);

export const parseSessionLaunchesRequest = (value: unknown): SessionLaunchesRequest => {
  const decoded = decodeRequest(value);
  if (Result.isFailure(decoded)) {
    throw new SessionLaunchQueryValidationError(boundaryFailureMessage('Session launches request', decoded.failure));
  }
  return decoded.success;
};

export const parseSessionLaunchesResult = (value: unknown): SessionLaunchesResult => {
  const decoded = decodeResult(value);
  if (Result.isFailure(decoded)) {
    throw new SessionLaunchQueryValidationError(boundaryFailureMessage('Session launches', decoded.failure));
  }
  return decoded.success;
};
