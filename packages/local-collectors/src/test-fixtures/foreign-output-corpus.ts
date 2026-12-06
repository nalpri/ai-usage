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
