/**
 * Shared harness of the parser characterization tables (plan 148, packet C2). A case runs one parser on
 * one input; its outcome is recorded once, on the hand-written parsers, and must stay the same after
 * their conversion to Effect Schema:
 *
 * - `accepted <digest>`: the sha256 of a serialization of the returned value that keeps key order,
 *   `undefined`-valued keys, array holes, `-0`, `NaN` and the infinities apart (plain `JSON.stringify`
 *   would merge them);
 * - `refused <class>: <message>`: the thrown class and its exact message.
 *
 * The mutation helpers derive many inputs from one valid input: every value replaced by each value of a
 * fixed list, every key removed, an unknown key and an own `__proto__` key added to every object, holes
 * and duplicates added to every array, and pairs of faults at different depths (which message wins).
 */
import { createHash } from 'node:crypto';

export type CharacterizationCase = readonly [name: string, run: () => unknown];

type Path = readonly (number | string)[];

const describeNumber = (value: number): string => {
  if (Object.is(value, -0)) {
    return '-0';
  }
  return String(value);
};

/** A serialization that keeps apart what `JSON.stringify` merges (key order is kept as is). */
export const characterizationText = (value: unknown): string => {
  if (value === undefined) {
    return 'undefined';
  }
  if (value === null || typeof value === 'boolean') {
    return String(value);
  }
  if (typeof value === 'number') {
    return describeNumber(value);
  }
  if (typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'bigint' || typeof value === 'symbol' || typeof value === 'function') {
    return `<${typeof value}>`;
  }
  if (Array.isArray(value)) {
    const items: string[] = [];
    for (let index = 0; index < value.length; index += 1) {
      items.push(Object.hasOwn(value, index) ? characterizationText(value[index]) : '<hole>');
    }
    return `[${items.join(',')}]`;
  }
  const entries = Object.keys(value).map(
    (key) => `${JSON.stringify(key)}:${characterizationText((value as Record<string, unknown>)[key])}`,
  );
  return `{${entries.join(',')}}`;
};

const digest = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 24);

/** The recorded outcome of one run: the digest of its value, or its thrown class and exact message. */
export const outcomeOf = (run: () => unknown): string => {
  try {
    return `accepted ${digest(characterizationText(run()))}`;
  } catch (error) {
    if (error instanceof Error) {
      return `refused ${error.constructor.name}: ${error.message}`;
    }
    return `refused non-error: ${String(error)}`;
  }
};

/** Never let a repeated name hide a case in either the inputs or the recorded answers. */
const byCaseName = (entries: readonly (readonly [string, string])[]): Readonly<Record<string, string>> => {
  const outcomes: Record<string, string> = Object.create(null);
  for (const [name, outcome] of entries) {
    if (Object.hasOwn(outcomes, name)) {
      throw new Error(`Two characterization cases share a name: ${name}`);
    }
    outcomes[name] = outcome;
  }
  return outcomes;
};

export const outcomesOf = (cases: readonly CharacterizationCase[]) =>
  byCaseName(cases.map(([name, run]) => [name, outcomeOf(run)]));

/** Expand the frozen answers for a full comparison by name, including missing and unexpected cases. */
export const recordedOutcomes = (groups: Readonly<Record<string, readonly string[]>>) =>
  byCaseName(Object.entries(groups).flatMap(([outcome, names]) => names.map((name) => [name, outcome] as const)));

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A deep copy that keeps holes, `undefined`-valued keys and key order. */
export const deepCopy = <T>(value: T): T => {
  if (Array.isArray(value)) {
    const copy: unknown[] = new Array(value.length);
    for (let index = 0; index < value.length; index += 1) {
      if (Object.hasOwn(value, index)) {
        copy[index] = deepCopy(value[index]);
      }
    }
    return copy as T;
  }
  if (isPlainObject(value)) {
    const copy: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      Object.defineProperty(copy, key, {
        configurable: true,
        enumerable: true,
        value: deepCopy(value[key]),
        writable: true,
      });
    }
    return copy as T;
  }
  return value;
};

const pathText = (path: Path): string => (path.length === 0 ? '(root)' : path.join('.'));

const parentAt = (root: unknown, path: Path): unknown => {
  let node = root;
  for (const segment of path.slice(0, -1)) {
    node = (node as Record<string | number, unknown>)[segment];
  }
  return node;
};

/** A copy of `root` where `edit` changed the node at `path` (the root itself when `path` is empty). */
export const editAt = (root: unknown, path: Path, edit: (node: unknown) => unknown): unknown => {
  const copy = deepCopy(root);
  if (path.length === 0) {
    return edit(copy);
  }
  const parent = parentAt(copy, path) as Record<string | number, unknown>;
  const key = path.at(-1) as string | number;
  const next = edit(parent[key]);
  Object.defineProperty(parent, key, { configurable: true, enumerable: true, value: next, writable: true });
  return copy;
};

/** A copy of `root` without the key (or array index) at `path`. */
export const removeAt = (root: unknown, path: Path): unknown => {
  const copy = deepCopy(root);
  const parent = parentAt(copy, path) as Record<string | number, unknown>;
  delete parent[path.at(-1) as string | number];
  return copy;
};

/** Every path of `root`; inside arrays only the first and last elements are walked. */
export const pathsOf = (root: unknown, maxDepth = Number.POSITIVE_INFINITY): Path[] => {
  const paths: Path[] = [];
  const walk = (node: unknown, path: Path): void => {
    paths.push(path);
    if (path.length >= maxDepth) {
      return;
    }
    if (Array.isArray(node)) {
      const indexes = node.length === 0 ? [] : [...new Set([0, node.length - 1])];
      for (const index of indexes) {
        walk(node[index], [...path, index]);
      }
      return;
    }
    if (isPlainObject(node)) {
      for (const key of Object.keys(node)) {
        walk(node[key], [...path, key]);
      }
    }
  };
  walk(root, []);
  return paths;
};

const nodeAt = (root: unknown, path: Path): unknown => {
  let node = root;
  for (const segment of path) {
    node = (node as Record<string | number, unknown>)[segment];
  }
  return node;
};

/** Replacement values every node is tried with; each is skipped where it equals the node. */
export const replacementValues: readonly (readonly [string, unknown])[] = [
  ['null', null],
  ['undefined', undefined],
  ['true', true],
  ['0', 0],
  ['-0', -0],
  ['-1', -1],
  ['1.5', 1.5],
  ['NaN', Number.NaN],
  ['Infinity', Number.POSITIVE_INFINITY],
  ['MAX_SAFE_INTEGER + 1', Number.MAX_SAFE_INTEGER + 1],
  ['the empty string', ''],
  ['"x"', 'x'],
  ['" padded "', ' padded '],
  ['an empty array', []],
  ['an empty object', {}],
];

/** A shorter list for large results: one value of each kind a field could wrongly hold. */
export const resultReplacementValues: readonly (readonly [string, unknown])[] = [
  ['null', null],
  ['undefined', undefined],
  ['-1', -1],
  ['1.5', 1.5],
  ['"x"', 'x'],
  ['an empty object', {}],
];

const sameValue = (left: unknown, right: unknown): boolean =>
  characterizationText(left) === characterizationText(right);

const withOwnKey = (node: unknown, key: string, value: unknown): unknown => {
  const copy = deepCopy(node) as Record<string, unknown>;
  Object.defineProperty(copy, key, { configurable: true, enumerable: true, value, writable: true });
  return copy;
};

/** A copy of `node` with a hole before its first element. */
export const withLeadingHole = (node: readonly unknown[]): unknown[] => {
  const copy: unknown[] = new Array(node.length + 1);
  for (let index = 0; index < node.length; index += 1) {
    if (Object.hasOwn(node, index)) {
      copy[index + 1] = deepCopy(node[index]);
    }
  }
  return copy;
};

/**
 * Single-fault inputs around one valid input: each path replaced by each replacement value, each key
 * removed, an unknown key and an own `__proto__` key (as `JSON.parse` creates it) added to each object,
 * and a leading hole, a duplicated first element and an emptied copy for each array.
 */
export const singleFaults = (
  label: string,
  root: unknown,
  options: {
    readonly maxDepth?: number;
    readonly skip?: (path: Path) => boolean;
    readonly values?: readonly (readonly [string, unknown])[];
  } = {},
): (readonly [string, unknown])[] => {
  const faults: (readonly [string, unknown])[] = [];
  for (const path of pathsOf(root, options.maxDepth)) {
    if (options.skip?.(path)) {
      continue;
    }
    const node = nodeAt(root, path);
    const where = `${label}: ${pathText(path)}`;
    for (const [name, value] of options.values ?? replacementValues) {
      if (!sameValue(node, value)) {
        faults.push([`${where} = ${name}`, editAt(root, path, () => deepCopy(value))]);
      }
    }
    if (path.length > 0 && isPlainObject(parentAt(root, path))) {
      faults.push([`${where} removed`, removeAt(root, path)]);
    }
    if (isPlainObject(node)) {
      faults.push([`${where} + unknown key`, editAt(root, path, (copy) => withOwnKey(copy, 'unexpected', 1))]);
      faults.push([`${where} + own __proto__ key`, editAt(root, path, (copy) => withOwnKey(copy, '__proto__', {}))]);
    }
    if (Array.isArray(node)) {
      faults.push([`${where} with a leading hole`, editAt(root, path, (copy) => withLeadingHole(copy as unknown[]))]);
      if (node.length > 0) {
        faults.push([
          `${where} with its first element repeated`,
          editAt(root, path, (copy) => [...(copy as unknown[]), deepCopy((copy as unknown[])[0])]),
        ]);
      }
    }
  }
  return faults;
};

/**
 * Two-fault inputs: every pair of paths (up to `maxDepth`) both set to `null` and, separately, one
 * set to `null` while the other gets an unknown key, so the table pins which message wins.
 */
export const pairedFaults = (
  label: string,
  root: unknown,
  options: { readonly limit?: number; readonly maxDepth?: number } = {},
): (readonly [string, unknown])[] => {
  const paths = pathsOf(root, options.maxDepth ?? 2).filter((path) => path.length > 0);
  const faults: (readonly [string, unknown])[] = [];
  const limit = options.limit ?? 400;
  for (let first = 0; first < paths.length; first += 1) {
    for (let second = first + 1; second < paths.length; second += 1) {
      const left = paths[first] as Path;
      const right = paths[second] as Path;
      if (pathText(right).startsWith(`${pathText(left)}.`)) {
        continue;
      }
      const bothNull = editAt(
        editAt(root, left, () => null),
        right,
        () => null,
      );
      faults.push([`${label}: ${pathText(left)} = null and ${pathText(right)} = null`, bothNull]);
      const rightNode = nodeAt(root, right);
      if (isPlainObject(rightNode)) {
        const mixed = editAt(
          editAt(root, left, () => null),
          right,
          (copy) => withOwnKey(copy, 'unexpected', 1),
        );
        faults.push([`${label}: ${pathText(left)} = null and ${pathText(right)} + unknown key`, mixed]);
      }
      if (faults.length >= limit) {
        return faults;
      }
    }
  }
  return faults;
};

/** Runs `parse` on every input, under `parser: input name` case names. */
export const casesFor = (
  parser: string,
  parse: (input: unknown) => unknown,
  inputs: readonly (readonly [string, unknown])[],
): CharacterizationCase[] => inputs.map(([name, input]) => [`${parser} | ${name}`, () => parse(input)] as const);
