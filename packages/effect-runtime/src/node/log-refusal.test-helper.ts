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

interface DescribeContext {
  /** Function-valued properties met on the way: their closures cannot be compared. */
  readonly functions: string[];
  readonly seen: Set<object>;
}

const readOrThrown = (value: object, key: string | symbol): unknown => {
  try {
    return Reflect.get(value, key);
  } catch (error) {
    return error;
  }
};

/** What each getter defined along an error's prototype chain, up to `Error.prototype`, returns. */
const prototypeGetterEntries = (error: Error, context: DescribeContext): string[] => {
  const entries: string[] = [];
  let prototype: unknown = Object.getPrototypeOf(error);
  while (prototype !== null && prototype !== Error.prototype && typeof prototype === 'object') {
    for (const key of Reflect.ownKeys(prototype)) {
      if (Object.getOwnPropertyDescriptor(prototype, key)?.get !== undefined) {
        entries.push(`get ${keyText(key)}=${describeValue(readOrThrown(error, key), context)}`);
      }
    }
    prototype = Object.getPrototypeOf(prototype);
  }
  return entries;
};

/**
 * Every own property, string and symbol keys, enumerable or not, recursively through plain
 * objects, arrays and errors (`cause` included), apart from an error's `stack`; for an error,
 * also what the getters of its prototype chain return.
 */
const describeValue = (value: unknown, context: DescribeContext): string => {
  if (typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'function') {
    context.functions.push(value.name);
    return `[function ${value.name}]`;
  }
  if (typeof value !== 'object' || value === null) {
    return `${typeof value}:${String(value)}`;
  }
  if (context.seen.has(value)) {
    return '[cycle]';
  }
  context.seen.add(value);
  const prototype: unknown = Object.getPrototypeOf(value);
  const traversed =
    value instanceof Error || Array.isArray(value) || prototype === Object.prototype || prototype === null;
  if (!traversed) {
    return `[object ${Bun.inspect(value)}]`;
  }
  const entries = Reflect.ownKeys(value)
    .filter((key) => !(value instanceof Error && key === 'stack'))
    .map((key) => `${keyText(key)}=${describeValue(readOrThrown(value, key), context)}`);
  if (value instanceof Error) {
    entries.push(...prototypeGetterEntries(value, context));
  }
  return `${containerLabel(value)}{${entries.join(',')}}`;
};

/**
 * Where two refusals, built for two different refused values, differ: their text, what Bun
 * prints for them (stack frames removed), their JSON, every own property and prototype getter,
 * their constructors up to `Error.prototype`, and the first line of their stack. A function-valued
 * property counts as a difference: its closure may hold the value and cannot be compared. A refusal
 * that never carries its value gives `[]` for values that share no character, whatever channel or
 * encoding a copy would take among these.
 */
export const differencesBetweenRefusals = (first: unknown, second: unknown): readonly string[] => {
  if (!(first instanceof Error && second instanceof Error)) {
    return ['not an Error'];
  }
  const functions: string[] = [];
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
    ['own properties', describeValue(error, { functions, seen: new Set() })],
    ['constructors', constructorChain(error)],
    ['first stack line', (error.stack ?? '').split('\n', 1)[0] ?? ''],
  ];
  const secondChannels = channels(second);
  const differing = channels(first)
    .filter(([, text], index) => text !== secondChannels[index]?.[1])
    .map(([channel]) => channel);
  return functions.length === 0 ? differing : [...differing, 'function-valued property'];
};
