/** A failure is the request's own abort when the request signal fired or the error is a DOM `AbortError`. */
export const isRequestAbort = (error: unknown, signal: AbortSignal | undefined): boolean =>
  signal?.aborted === true || (error instanceof DOMException && error.name === 'AbortError');
