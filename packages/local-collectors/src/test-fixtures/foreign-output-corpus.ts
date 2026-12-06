/**
 * Helpers of the foreign tool output corpora (plan 148, packet D4): single mutations of a
 * well-formed `gh` or `acli` JSON body, and an in-memory bounded runner that answers each CLI
 * invocation by its arguments. The corpora record what a collector reports for each mutation, so a
 * parser conversion can be checked case by case against the outcome recorded on the hand parser.
 */
import type { BoundedProcessRunner } from '@ai-usage/local-machine/bounded-process';
import { Effect, Exit } from 'effect';

type Mutation = { readonly kind: 'remove' } | { readonly kind: 'set'; readonly value: unknown };

/**
 * Replacement values of every key and array element: `null`, two strings, a number, a boolean, an
 * empty object, an empty array, and an object whose `toString` is not callable (it throws when a
 * parser converts it with `String`).
 */
const REPLACEMENTS: readonly (readonly [string, unknown])[] = [
  ['null', null],
  ['""', ''],
  ['"x"', 'x'],
  ['7', 7],
  ['true', true],
  ['{}', {}],
  ['[]', []],
  ['{toString:1}', { toString: 1 }],
];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const mutate = (value: unknown, path: readonly (string | number)[], mutation: Mutation): unknown => {
  if (path.length === 0) {
    return mutation.kind === 'set' ? mutation.value : undefined;
  }
  const [head, ...rest] = path;
  if (Array.isArray(value)) {
    return value.map((entry, index) => (index === head ? mutate(entry, rest, mutation) : entry));
  }
  const record = value as Record<string, unknown>;
  if (rest.length === 0 && mutation.kind === 'remove') {
    return Object.fromEntries(Object.entries(record).filter(([key]) => key !== head));
  }
  return { ...record, [head as string]: mutate(record[head as string], rest, mutation) };
};

const label = (path: readonly (string | number)[]): string => (path.length === 0 ? '(root)' : path.join('.'));

/**
 * Every single mutation of `base`: an unknown key added to each object (the root included), each
 * key removed, and each key and array element replaced by each replacement value.
 */
export const singleMutations = (base: unknown): readonly (readonly [string, unknown])[] => {
  const cases: (readonly [string, unknown])[] = [];
  const walk = (value: unknown, path: readonly (string | number)[]): void => {
    if (isObject(value)) {
      cases.push([`${label(path)} + unknown key`, mutate(base, [...path, 'unexpectedKey'], { kind: 'set', value: 1 })]);
      for (const key of Object.keys(value)) {
        const child = [...path, key];
        cases.push([`${label(child)} removed`, mutate(base, child, { kind: 'remove' })]);
        for (const [name, replacement] of REPLACEMENTS) {
          cases.push([`${label(child)} = ${name}`, mutate(base, child, { kind: 'set', value: replacement })]);
        }
        walk(value[key], child);
      }
    } else if (Array.isArray(value)) {
      for (const [index, entry] of value.entries()) {
        const child = [...path, index];
        for (const [name, replacement] of REPLACEMENTS) {
          cases.push([`${label(child)} = ${name}`, mutate(base, child, { kind: 'set', value: replacement })]);
        }
        walk(entry, child);
      }
    }
  };
  walk(base, []);
  return cases;
};

/**
 * A JSON array nested 5000 levels deep around a timestamp: a recursive string conversion of it
 * overflows the stack (at 1000 levels it still converts to the timestamp).
 */
const deeplyNestedArray = (): unknown => {
  let value: unknown = '2026-10-21T18:30:00Z';
  for (let level = 0; level < 5000; level += 1) {
    value = [value];
  }
  return value;
};

/**
 * JSON values that break a parser which coerces before it checks the type. Each object comes from
 * `JSON.parse`, so `__proto__` is an own key as in a tool's output, not the object's prototype.
 */
const HOSTILE_VALUES: readonly (readonly [string, unknown])[] = [
  ['{"toString":0}', JSON.parse('{"toString":0}')],
  ['{"valueOf":0,"toString":0}', JSON.parse('{"valueOf":0,"toString":0}')],
  ['{"length":{"toString":0}}', JSON.parse('{"length":{"toString":0}}')],
  ['null', null],
  ['array nested 5000 deep', deeplyNestedArray()],
  [
    'object keyed __proto__, constructor, hasOwnProperty, length',
    JSON.parse('{"__proto__":{"toString":0},"constructor":0,"hasOwnProperty":0,"length":{"toString":0}}'),
  ],
];

/** A number where the value is text, and the text of a number where it is a number. */
const swappedType = (value: unknown): readonly (readonly [string, unknown])[] => {
  if (typeof value === 'string') {
    return [['number instead of text', 7]];
  }
  return typeof value === 'number' ? [['text instead of a number', String(value)]] : [];
};

/**
 * Every position of `base` (the root, every container and every leaf), replaced in turn by each
 * hostile value and by the value of the other scalar type.
 */
export const hostileSubstitutions = (base: unknown): readonly (readonly [string, unknown])[] => {
  const cases: (readonly [string, unknown])[] = [];
  const walk = (value: unknown, path: readonly (string | number)[]): void => {
    for (const [name, replacement] of [...HOSTILE_VALUES, ...swappedType(value)]) {
      cases.push([`${label(path)} = ${name}`, mutate(base, path, { kind: 'set', value: replacement })]);
    }
    if (isObject(value)) {
      for (const key of Object.keys(value)) {
        walk(value[key], [...path, key]);
      }
    } else if (Array.isArray(value)) {
      for (const [index, entry] of value.entries()) {
        walk(entry, [...path, index]);
      }
    }
  };
  walk(base, []);
  return cases;
};

/**
 * Runs `failureOf` on every hostile substitution of `base`: it names what went wrong (a defect, a
 * throw) or returns null when the parser gave one of its typed outcomes.
 */
export const hostileSweep = async (
  base: unknown,
  failureOf: (body: unknown) => Promise<string | null>,
): Promise<{ readonly failures: readonly string[]; readonly substitutions: number }> => {
  const cases = hostileSubstitutions(base);
  const failures: string[] = [];
  for (const [name, body] of cases) {
    const failure = await failureOf(body);
    if (failure !== null) {
      failures.push(`${name}: ${failure}`);
    }
  }
  return { failures, substitutions: cases.length };
};

/** Bodies that are not a JSON document of the expected kind. */
export const MALFORMED_BODIES: readonly (readonly [string, string])[] = [
  ['empty output', ''],
  ['whitespace only', ' \n'],
  ['not JSON', 'not json'],
  ['truncated JSON', '{"a":'],
  ['JSON null', 'null'],
  ['JSON string', '"x"'],
  ['JSON number', '7'],
  ['JSON array', '[]'],
  ['JSON object', '{}'],
];

export interface CliResponse {
  readonly exitCode?: number;
  readonly stdout: string;
}

/** A runner that answers each invocation from `respond` (exit 1 without output when it returns nothing). */
export const answeringRunner =
  (respond: (args: readonly string[]) => CliResponse | undefined): BoundedProcessRunner =>
  (options) => {
    const response = respond(options.args) ?? { exitCode: 1, stdout: '' };
    return Effect.succeed({ durationMs: 0, exitCode: response.exitCode ?? 0, stdout: response.stdout });
  };

/** Runs a collector effect; a defect is reported as `died: <error name>` instead of failing the corpus. */
export const settle = async <A>(effect: Effect.Effect<A>): Promise<A | string> => {
  const exit = await Effect.runPromiseExit(effect);
  if (Exit.isSuccess(exit)) {
    return exit.value;
  }
  const [defect] = exit.cause.reasons.flatMap((reason) => (reason._tag === 'Die' ? [reason.defect] : []));
  return `died: ${defect instanceof Error ? defect.name : String(defect)}`;
};

/** The keys whose value differs from `baseline`, with the new value (`undefined` shown as absent). */
export const differences = (baseline: Record<string, unknown>, value: Record<string, unknown>): string => {
  const keys = [...new Set([...Object.keys(baseline), ...Object.keys(value)])].sort();
  const changed = keys.filter((key) => !Bun.deepEquals(baseline[key], value[key], true));
  if (changed.length === 0) {
    return 'same as baseline';
  }
  return changed.map((key) => `${key}=${shown(key, value[key])}`).join(' ');
};

/**
 * A value as one short token: long strings are shown by their length, so bounds stay readable.
 * Operator-facing messages (`outcomeMessage`) are always shown whole.
 */
const shown = (key: string, value: unknown): string => {
  if (value === undefined) {
    return 'absent';
  }
  if (typeof value === 'string' && value.length > 64 && key !== 'outcomeMessage') {
    return `<${String(value.length)} characters starting ${JSON.stringify(value.slice(0, 24))}>`;
  }
  return JSON.stringify(value);
};
