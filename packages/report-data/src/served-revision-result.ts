import {
  MAX_BREAKDOWN_REFRESH_BYTES,
  MAX_OVERVIEW_REFRESH_BYTES,
  MAX_SERVED_BOOTSTRAP_BYTES,
  MAX_SESSION_QUERY_RESULT_BYTES,
} from '@ai-usage/report-core/report-budgets';
import type { ServedRevisionQueryKind } from '@ai-usage/usage-store/reader';
import { Data, Effect } from 'effect';

export type ServedRevisionQueryErrorReason = 'invalid-request' | 'result-too-large' | 'revision-mismatch';

export class ServedRevisionQueryError extends Data.TaggedError('ServedRevisionQueryError')<{
  readonly cause?: unknown;
  readonly message: string;
  readonly reason: ServedRevisionQueryErrorReason;
}> {}

const maximumResultBytes = (kind: ServedRevisionQueryKind): number => {
  if (kind === 'breakdown') {
    return MAX_BREAKDOWN_REFRESH_BYTES;
  }
  if (kind === 'overview') {
    return MAX_OVERVIEW_REFRESH_BYTES;
  }
  if (kind === 'support') {
    return MAX_SERVED_BOOTSTRAP_BYTES;
  }
  return MAX_SESSION_QUERY_RESULT_BYTES;
};

export const checkServedRevisionResult = <A>(
  kind: ServedRevisionQueryKind,
  result: A,
): Effect.Effect<A, ServedRevisionQueryError> => {
  const maximumBytes = maximumResultBytes(kind);
  if (Buffer.byteLength(JSON.stringify(result)) <= maximumBytes) {
    return Effect.succeed(result);
  }
  return Effect.fail(
    new ServedRevisionQueryError({
      message: `Served revision query result exceeds ${maximumBytes} bytes`,
      reason: 'result-too-large',
    }),
  );
};
