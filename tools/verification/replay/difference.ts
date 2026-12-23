import type { JsonValue } from '../digest';

/** One place where two values differ. An absent value is not a null one. */
export interface Difference {
  readonly expected: JsonValue | undefined;
  readonly observed: JsonValue | undefined;
  /** JSON Pointer, as RFC 6901 writes it. */
  readonly path: string;
}

const isObject = (value: JsonValue | undefined): value is { readonly [key: string]: JsonValue } =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const segment = (key: number | string): string => `/${String(key).replaceAll('~', '~0').replaceAll('/', '~1')}`;

/** Every smallest differing part, in path order. Object keys are a set; an array is a sequence. */
export const differences = (
  expected: JsonValue | undefined,
  observed: JsonValue | undefined,
  path = '',
): Difference[] => {
  if (Array.isArray(expected) && Array.isArray(observed)) {
    const length = Math.max(expected.length, observed.length);
    return Array.from({ length }, (_, index) =>
      differences(expected[index], observed[index], `${path}${segment(index)}`),
    ).flat();
  }
  if (isObject(expected) && isObject(observed)) {
    const keys = [...new Set([...Object.keys(expected), ...Object.keys(observed)])].sort();
    return keys.flatMap((key) => differences(expected[key], observed[key], `${path}${segment(key)}`));
  }
  return Object.is(expected, observed) ? [] : [{ expected, observed, path }];
};
