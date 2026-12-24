import { type Check, conforming, type Mismatch } from './check';

/** One operation of the API, as the generated modules describe it. */
export interface Operation<Answer, Refusal> {
  readonly answer: Check<Answer>;
  readonly path: string;
  /** What the server may say instead, by status. */
  readonly refusals: Readonly<Record<number, Check<{ readonly error: Refusal }>>>;
}

/** What went wrong on the way, when it was not the server that refused. */
export type CallFailure =
  | {
      /** The answer is not one the description allows, so none of it is given. The page may be older than the server. */
      readonly code: 'IncompatibleAnswer';
      readonly data: { readonly mismatch: Mismatch; readonly status: number };
      readonly message: string;
    }
  | { readonly code: 'Unreachable'; readonly data: null; readonly message: string };

export type Called<Answer, Refusal> =
  | {
      readonly error: CallFailure | Refusal;
      readonly ok: false;
      /** The HTTP status of the answer, when there was one. */
      readonly status: number | null;
    }
  | { readonly ok: true; readonly value: Answer };

export interface CallOptions {
  /** Said beside the request, for whoever reads the traffic. No operation depends on them. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Where the server is, when it is not the one of the page: `http://127.0.0.1:3000`. */
  readonly origin?: string;
  readonly signal?: AbortSignal;
}

const incompatible = (status: number, mismatch: Mismatch): Called<never, never> => ({
  error: {
    code: 'IncompatibleAnswer',
    data: { mismatch, status },
    message: `The server gave an answer this page does not understand (${mismatch.path || 'the whole'}: expected ${mismatch.expected}).`,
  },
  ok: false,
  status,
});

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    // No JSON text is undefined, and no check accepts it.
  }
};

/**
 * Asks for an operation. It gives a value only when the whole answer is what the description says. It rejects for one
 * reason, that the caller gave up through `signal`, and with the reason of that signal.
 */
export const call = async <Answer, Refusal>(
  operation: Operation<Answer, Refusal>,
  request: unknown,
  { headers, origin = '', signal }: CallOptions = {},
): Promise<Called<Answer, Refusal>> => {
  const body = JSON.stringify(request);
  let response: Response;
  try {
    response = await fetch(`${origin}${operation.path}`, {
      body,
      headers: { ...headers, 'content-type': 'application/json' },
      method: 'POST',
      redirect: 'error',
      signal: signal ?? null,
    });
  } catch {
    signal?.throwIfAborted();
    return {
      error: { code: 'Unreachable', data: null, message: 'The server cannot be reached.' },
      ok: false,
      status: null,
    };
  }
  const { status } = response;
  let value: unknown;
  try {
    value = parsed(await response.text());
  } catch {
    signal?.throwIfAborted();
    return incompatible(status, { expected: 'an answer that is whole', path: '' });
  }
  if (status === 200) {
    const given = conforming(operation.answer, value);
    return given.mismatch === null ? { ok: true, value: given.value } : incompatible(status, given.mismatch);
  }
  const refusal = operation.refusals[status];
  if (refusal === undefined) {
    return incompatible(status, { expected: 'another status', path: '' });
  }
  const given = conforming(refusal, value);
  return given.mismatch === null
    ? { error: given.value.error, ok: false, status }
    : incompatible(status, given.mismatch);
};
