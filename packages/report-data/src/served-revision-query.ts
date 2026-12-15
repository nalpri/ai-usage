import {
  prepareServedRevisionData,
  type QueryServedRevisionDataInput,
  type ServedRevisionQueryResult,
  type UsageStoreError,
} from '@ai-usage/usage-store/reader';
import { Effect, Result } from 'effect';
import { checkServedRevisionResult, ServedRevisionQueryError } from './served-revision-result';

export type {
  QueryServedRevisionDataInput,
  ServedRevisionQueryKind,
  ServedRevisionQueryResult,
} from '@ai-usage/usage-store/reader';
export { ServedRevisionQueryError, type ServedRevisionQueryErrorReason } from './served-revision-result';

const invalidRequest = (cause: unknown): ServedRevisionQueryError =>
  new ServedRevisionQueryError({
    cause,
    message: `Served revision query request is invalid: ${cause instanceof Error ? cause.message : String(cause)}`,
    reason: 'invalid-request',
  });

export const queryServedRevisionData = (
  input: QueryServedRevisionDataInput,
): Effect.Effect<ServedRevisionQueryResult, ServedRevisionQueryError | UsageStoreError> => {
  const prepared = prepareServedRevisionData(input);
  if (Result.isFailure(prepared)) {
    const failure = prepared.failure;
    if (failure.reason === 'revision-mismatch') {
      return Effect.fail(new ServedRevisionQueryError(failure));
    }
    return Effect.fail(invalidRequest(failure.cause));
  }

  // An admitted read can itself fail with invalid-input. Only preparation failures
  // belong to the request error vocabulary above.
  const { kind, read } = prepared.success;
  return read.pipe(Effect.flatMap((result) => checkServedRevisionResult(kind, result)));
};
