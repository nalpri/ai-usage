/**
 * Where a refusal carries the rejected value: its text, its stack, what Bun prints for it uncaught
 * (which includes `cause`), any own property (enumerable or not), or a `cause` at all. A refusal
 * that keeps the value out of every part of the error gives `[]`.
 */
export const valueTracesInRefusal = (error: unknown, value: string): readonly string[] => {
  if (!(error instanceof Error)) {
    return ['not an Error'];
  }
  const ownProperties = Object.fromEntries(
    Object.getOwnPropertyNames(error).map((key) => [key, Reflect.get(error, key)]),
  );
  const channels: ReadonlyArray<readonly [string, string]> = [
    ['String(error)', String(error)],
    ['stack', error.stack ?? ''],
    ['Bun.inspect', Bun.inspect(error)],
    ['JSON.stringify', JSON.stringify(error)],
    ['own properties', JSON.stringify(ownProperties)],
  ];
  return [
    ...(error.cause === undefined ? [] : ['cause']),
    ...channels.filter(([, text]) => text.includes(value)).map(([channel]) => channel),
  ];
};
