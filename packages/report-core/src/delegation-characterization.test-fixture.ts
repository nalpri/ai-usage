/**
 * Shared tools of the delegation characterization tables (plan 148 packet C3): a probe changes one place of a
 * valid base value, and an outcome is recorded as a short, exact text. The tables were recorded on the hand
 * parsers before their conversion to Effect Schema; the converted parsers must give every recorded outcome.
 */
import { usageContentHash } from './merge-bundle';

/** A probe result that removes the key instead of setting it. */
export const ABSENT: unique symbol = Symbol('absent');

export type ProbeValue = unknown;
/** A named change of the value found at one place: the new value, or `ABSENT` to remove the key. */
export type Probe = readonly [name: string, change: (current: unknown) => ProbeValue];

export type JsonPath = readonly (number | string)[];

const UNDEFINED_MARK = '\u0000undefined';
const NEGATIVE_ZERO_MARK = '\u0000-0';

/**
 * A digest of the exact value: key order, `undefined` members, array holes and `-0` all count. Twelve hex
 * characters of the sha256 are enough to tell two outputs of one table apart.
 */
export const valueDigest = (value: unknown): string => {
  const text = JSON.stringify(value, function replacer(this: unknown, _key: string, member: unknown) {
    if (member === undefined) {
      return UNDEFINED_MARK;
    }
    if (typeof member === 'number' && Object.is(member, -0)) {
      return NEGATIVE_ZERO_MARK;
    }
    if (Array.isArray(member)) {
      // A hole reads as `undefined` here, so it is marked like one; `Array.from` keeps the length.
      return Array.from(member, (entry, index) => (index in member ? entry : '\u0000hole'));
    }
    return member;
  });
  return usageContentHash(text ?? UNDEFINED_MARK).slice(0, 12);
};

const cloneJson = <Value>(value: Value): Value => JSON.parse(JSON.stringify(value)) as Value;

/** A copy of `base` (a JSON value) where the place at `path` gets the probe's value, or loses its key. */
export const probeAt = (base: unknown, path: JsonPath, change: Probe[1]): unknown => {
  if (path.length === 0) {
    return change(cloneJson(base));
  }
  const root = cloneJson(base) as Record<number | string, unknown>;
  let container = root;
  for (const segment of path.slice(0, -1)) {
    container = container[segment] as Record<number | string, unknown>;
  }
  const last = path.at(-1) as number | string;
  const next = change(container[last]);
  if (next === ABSENT) {
    delete container[last];
  } else {
    container[last] = next;
  }
  return root;
};

/** The changes every place is probed with: absence, `undefined`, each JSON type and the numbers JSON cannot write. */
export const COMMON_PROBES: readonly Probe[] = [
  ['absent', () => ABSENT],
  ['undefined', () => undefined],
  ['null', () => null],
  ['true', () => true],
  ['0', () => 0],
  ['-1', () => -1],
  ['1.5', () => 1.5],
  ['NaN', () => Number.NaN],
  ['Infinity', () => Number.POSITIVE_INFINITY],
  ['2^53', () => 2 ** 53],
  ['empty string', () => ''],
  ['blank string', () => ' \t '],
  ['text', () => 'text'],
  ['text with a bell', () => 'a\u0007b'],
  ['text with a line break', () => 'a\nb'],
  ['empty array', () => []],
  ['array of text', () => ['text']],
  ['empty object', () => ({})],
  ['object with a key', () => ({ key: 'text' })],
];

/** A list place: a hole, an `undefined` entry and a duplicated first entry. */
export const listProbes = (fallbackEntry: unknown): readonly Probe[] => [
  [
    'hole first',
    (current) => {
      const source = Array.isArray(current) && current.length > 0 ? current : [fallbackEntry, fallbackEntry];
      // Index 0 is never assigned, so it stays a hole.
      const entries: unknown[] = new Array(source.length);
      for (let index = 1; index < source.length; index += 1) {
        entries[index] = source[index];
      }
      return entries;
    },
  ],
  ['undefined entry', (current) => [...(Array.isArray(current) ? current : []), undefined]],
  [
    'first entry twice',
    (current) => {
      const entries = Array.isArray(current) && current.length > 0 ? current : [fallbackEntry];
      return [entries[0], ...entries];
    },
  ],
];

/** A list of `count` copies of `entry`, or of `entry(index)`. */
export const listOf = (count: number, entry: unknown): unknown[] =>
  Array.from({ length: count }, (_unused, index) =>
    typeof entry === 'function' ? (entry as (index: number) => unknown)(index) : entry,
  );

/** One case per probe and place, named `<place> <probe>`. */
export const probeCases = (
  base: unknown,
  places: readonly (readonly [path: JsonPath, extra?: readonly Probe[]])[],
): (readonly [name: string, input: unknown])[] =>
  places.flatMap(([path, extra = []]) =>
    [...COMMON_PROBES, ...extra].map(
      ([name, change]) =>
        [`${path.length === 0 ? '(root)' : path.join('.')} ${name}`, probeAt(base, path, change)] as const,
    ),
  );

const isPrefix = (prefix: JsonPath, path: JsonPath): boolean =>
  prefix.length <= path.length && prefix.every((segment, index) => path[index] === segment);

/** One fault: a named probe at one place. */
export type Fault = readonly [name: string, path: JsonPath, change: Probe[1]];

/**
 * Every pair of faults whose places do not contain each other, applied together, named `<first> + <second>`: the order in which
 * a parser reports several issues is part of what it answers.
 */
export const faultPairCases = (base: unknown, faults: readonly Fault[]): (readonly [name: string, input: unknown])[] =>
  faults.flatMap(([firstName, firstPath, firstChange], index) =>
    faults
      .slice(index + 1)
      .filter(([, secondPath]) => !(isPrefix(firstPath, secondPath) || isPrefix(secondPath, firstPath)))
      .map(
        ([secondName, secondPath, secondChange]) =>
          [
            `${firstName} + ${secondName}`,
            probeAt(probeAt(base, firstPath, firstChange), secondPath, secondChange),
          ] as const,
      ),
  );

/** Text probes for a bound of `maximum` UTF-16 units: at the bound, one over it, and a surrogate pair at the edge. */
export const textBoundProbes = (maximum: number, unit = 'x'): readonly Probe[] => [
  [`${maximum} characters`, () => unit.repeat(maximum)],
  [`${maximum + 1} characters`, () => unit.repeat(maximum + 1)],
  [`${maximum - 1} characters and a surrogate pair`, () => `${unit.repeat(maximum - 1)}\u{1F600}`],
  ['text with a C1 control', () => 'a\u0085b'],
  ['text with a DEL', () => 'a\u007Fb'],
  ['text with a tab', () => 'a\tb'],
  ['text with a carriage return', () => 'a\rb'],
  ['padded text', () => '  text  '],
];

/** List probes for a bound of `maximum` entries of `entry`. */
export const listBoundProbes = (maximum: number, entry: unknown): readonly Probe[] => [
  [`${maximum} entries`, () => listOf(maximum, entry)],
  [`${maximum + 1} entries`, () => listOf(maximum + 1, entry)],
  ...listProbes(entry),
];

const uniqueProbes = (probes: readonly Probe[]): readonly Probe[] =>
  probes.filter(([name], index) => probes.findIndex(([other]) => other === name) === index);

/** Integer probes around an inclusive range (a one-value range probes its value once). */
export const integerRangeProbes = (minimum: number, maximum: number): readonly Probe[] =>
  uniqueProbes([
    [`range ${minimum - 1}`, () => minimum - 1],
    [`range ${minimum}`, () => minimum],
    [`range ${maximum}`, () => maximum],
    [`range ${maximum + 1}`, () => maximum + 1],
    [`range ${minimum}.5`, () => minimum + 0.5],
    ['range -0', () => -0],
    ['range MAX_SAFE_INTEGER', () => Number.MAX_SAFE_INTEGER],
    ['range MAX_SAFE_INTEGER + 2', () => Number.MAX_SAFE_INTEGER + 2],
    ['range numeric text', () => String(minimum)],
  ]);

export interface OutcomeDifference {
  readonly actual: string | undefined;
  readonly name: string;
  readonly recorded: string | undefined;
}

/** Every case whose outcome differs from the recorded one, or that exists on one side only; empty when all hold. */
export const outcomeDifferences = (
  actual: Readonly<Record<string, string>>,
  recorded: Readonly<Record<string, string>>,
): OutcomeDifference[] => {
  const names = [...new Set([...Object.keys(recorded), ...Object.keys(actual)])];
  return names
    .filter((name) => actual[name] !== recorded[name])
    .map((name) => ({ actual: actual[name], name, recorded: recorded[name] }));
};

/** Records each case's outcome under its name; a duplicated name is a defect of the table. */
export const recordOutcomes = (
  cases: readonly (readonly [name: string, input: unknown])[],
  outcome: (input: unknown) => string,
): Record<string, string> => {
  const recorded: Record<string, string> = {};
  for (const [name, input] of cases) {
    if (Object.hasOwn(recorded, name)) {
      throw new Error(`duplicate characterization case: ${name}`);
    }
    recorded[name] = outcome(input);
  }
  return recorded;
};
