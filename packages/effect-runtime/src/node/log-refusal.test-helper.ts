/**
 * Two refused values that differ in every character and in length. Both are relative paths and
 * neither belongs to any log vocabulary, so every log setting refuses both.
 */
export const DISTINCT_REFUSED_VALUES = ['lower/case', 'UPPER_CASE_VALUE'] as const;

const STACK_FRAME = /^\s+at /;

const constructorChain = (error: Error): string => {
  const names: string[] = [];
  let prototype: unknown = Object.getPrototypeOf(error);
  while (prototype !== null && prototype !== Error.prototype && typeof prototype === 'object') {
    const owner: unknown = Reflect.get(prototype, 'constructor');
    names.push(typeof owner === 'function' ? owner.name : String(owner));
    prototype = Object.getPrototypeOf(prototype);
  }
  return names.join(' < ');
};

const containerLabel = (value: object): string => {
  if (value instanceof Error) {
    return `${constructorChain(value)}|${value.name}`;
  }
  return Array.isArray(value) ? '[]' : '{}';
};

const keyText = (key: string | symbol): string => (typeof key === 'symbol' ? `[${String(key)}]` : key);

/**
 * Every own property, string and symbol keys, enumerable or not, recursively through plain
 * objects, arrays and errors (`cause` included), apart from an error's `stack`.
 */
const describeValue = (value: unknown, seen: Set<object>): string => {
  if (typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value !== 'object' || value === null) {
    return typeof value === 'function' ? `[function ${value.name}]` : `${typeof value}:${String(value)}`;
  }
  if (seen.has(value)) {
    return '[cycle]';
  }
  seen.add(value);
  const prototype: unknown = Object.getPrototypeOf(value);
  const traversed =
    value instanceof Error || Array.isArray(value) || prototype === Object.prototype || prototype === null;
  if (!traversed) {
    return `[object ${Bun.inspect(value)}]`;
  }
  const entries = Reflect.ownKeys(value)
    .filter((key) => !(value instanceof Error && key === 'stack'))
    .map((key) => `${keyText(key)}=${describeValue(Reflect.get(value, key), seen)}`);
  return `${containerLabel(value)}{${entries.join(',')}}`;
};

/**
 * Where two refusals, built for two different refused values, differ: their text, what Bun
 * prints for them (stack frames removed), their JSON, every own property, their constructors up to
 * `Error.prototype`, and the first line of their stack. A refusal that never carries its value gives
 * `[]` for values that share no character, whatever channel or encoding a copy would take.
 */
export const differencesBetweenRefusals = (first: unknown, second: unknown): readonly string[] => {
  if (!(first instanceof Error && second instanceof Error)) {
    return ['not an Error'];
  }
  const channels = (error: Error): ReadonlyArray<readonly [string, string]> => [
    ['String(error)', String(error)],
    [
      'Bun.inspect without stack frames',
      Bun.inspect(error)
        .split('\n')
        .filter((line) => !STACK_FRAME.test(line))
        .join('\n'),
    ],
    ['JSON.stringify', JSON.stringify(error) ?? ''],
    ['own properties', describeValue(error, new Set())],
    ['constructors', constructorChain(error)],
    ['first stack line', (error.stack ?? '').split('\n', 1)[0] ?? ''],
  ];
  const secondChannels = channels(second);
  return channels(first)
    .filter(([, text], index) => text !== secondChannels[index]?.[1])
    .map(([channel]) => channel);
};
