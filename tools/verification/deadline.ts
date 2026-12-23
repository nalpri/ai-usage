/** What `work` resolves to, or `expired` once `timeoutMs` passed. The work itself is not stopped. */
export const withDeadline = async <Value, Expired>(
  work: Promise<Value>,
  timeoutMs: number,
  expired: Expired,
): Promise<Expired | Value> => {
  const { promise, resolve } = Promise.withResolvers<Expired>();
  const timer = setTimeout(() => resolve(expired), timeoutMs);
  try {
    return await Promise.race([work, promise]);
  } finally {
    // A timer left behind would keep the process alive for nothing.
    clearTimeout(timer);
  }
};
