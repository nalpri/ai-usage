import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import { fnv1a64 } from './fnv1a64';
import { boundaryFailureMessage, decodeOwned } from './schema-boundary';
import { isServedRevision, parseServedRevision } from './served-revision';

export interface SessionDetailRequest {
  revision: string;
  rowId: string;
}

export class SessionDetailValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SessionDetailValidationError';
  }
}

const MAX_ROW_ID_LENGTH = 512;

/** The session detail request (unknown keys refused). Exported for the web contract's input schema. */
export const SessionDetailRequestSchema = Schema.Struct({
  revision: Schema.declare((value: unknown): value is string => isServedRevision(value), {
    expected: 'a canonical opaque identifier',
  }),
  rowId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(MAX_ROW_ID_LENGTH)),
});

const decodeSessionDetailRequest = decodeOwned(SessionDetailRequestSchema);

/**
 * Throws the message of a refused request: the first fault in the order the request has always been read
 * (object, keys, revision, row id). It only picks the message; the schema has already refused the value.
 */
const refuseSessionDetailRequest = (value: unknown, fallback: string): never => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new SessionDetailValidationError('Session detail request must be an object');
  }
  const allowed = new Set(['revision', 'rowId']);
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    throw new SessionDetailValidationError('Session detail request contains unknown fields');
  }
  parseServedRevision(Reflect.get(value, 'revision'), 'Session detail request.revision');
  const rowId: unknown = Reflect.get(value, 'rowId');
  if (typeof rowId !== 'string' || rowId.length === 0 || rowId.length > MAX_ROW_ID_LENGTH) {
    throw new SessionDetailValidationError('Session detail request.rowId must be a non-empty bounded string');
  }
  throw new SessionDetailValidationError(fallback);
};

/** Request identity stays available without loading native-detail response validation. */
export const parseSessionDetailRequest = (value: unknown): SessionDetailRequest => {
  const decoded = decodeSessionDetailRequest(value);
  if (Result.isFailure(decoded)) {
    return refuseSessionDetailRequest(value, boundaryFailureMessage('Session detail request', decoded.failure));
  }
  return { revision: decoded.success.revision, rowId: decoded.success.rowId };
};

export const sessionDetailRequestFingerprint = (input: SessionDetailRequest): string => {
  const request = parseSessionDetailRequest(input);
  return `session-detail-v2:${fnv1a64(request.rowId)}`;
};
