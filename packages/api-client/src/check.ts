/** Where a value is not what the description says, and what was expected there. It never holds the value itself. */
export interface Mismatch {
  readonly expected: string;
  /** From the value that was checked: `.points[3].usedPercent`. Empty for the value itself. */
  readonly path: string;
}

declare const checked: unique symbol;

/** Says how a value parsed from JSON differs from a `T`, or null when it is one. */
export interface Check<T> {
  (value: unknown): Mismatch | null;
  /** Only for the compiler: it keeps the check of one type from standing for another. */
  readonly [checked]?: T;
}

/** The value as the type its check answers for. */
export const conforming = <T>(
  check: Check<T>,
  value: unknown,
): { readonly mismatch: Mismatch } | { readonly mismatch: null; readonly value: T } => {
  const mismatch = check(value);
  return mismatch === null ? { mismatch, value: value as T } : { mismatch };
};

type OptionalMember<T> = { [Name in keyof T]-?: Partial<Pick<T, Name>> extends Pick<T, Name> ? Name : never }[keyof T];

interface NumberBounds {
  readonly above?: number;
  readonly maximum?: number;
  readonly minimum?: number;
}

interface TextBounds {
  readonly format?: 'date-time' | 'iso-instant';
  readonly maximumLength?: number;
  readonly minimumLength?: number;
  readonly pattern?: RegExp;
}

// The zone and the offset of RFC 3339. `Date.parse` accepts days that no month has, so the date is read apart.
const DATE_TIME = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u;

const within = (place: string, { expected, path }: Mismatch): Mismatch => ({ expected, path: `${place}${path}` });

/** Whether a text is the one that `Date.toISOString` gives for an instant. */
const isIsoInstant = (value: string): boolean => {
  const instant = new Date(value);
  return !Number.isNaN(instant.getTime()) && instant.toISOString() === value;
};

const isDateTime = (value: string): boolean => isIsoInstant(`${DATE_TIME.exec(value)?.[1]}.000Z`);

/** The characters of a text, as JSON Schema counts them: a pair of surrogates is one. */
const lengthOf = (value: string): number => [...value].length;

export const boolean: Check<boolean> = (value) =>
  typeof value === 'boolean' ? null : { expected: 'true or false', path: '' };

export const none: Check<null> = (value) => (value === null ? null : { expected: 'null', path: '' });

const numberCheck = (
  {
    above = Number.NEGATIVE_INFINITY,
    maximum = Number.POSITIVE_INFINITY,
    minimum = Number.NEGATIVE_INFINITY,
  }: NumberBounds,
  isOne: (value: unknown) => boolean,
  noun: string,
): Check<number> => {
  const stated = [
    Number.isFinite(minimum) ? `from ${minimum}` : '',
    Number.isFinite(above) ? `above ${above}` : '',
    Number.isFinite(maximum) ? `up to ${maximum}` : '',
  ].filter((bound) => bound !== '');
  const expected = [noun, ...stated].join(' ');
  return (value) =>
    typeof value === 'number' && isOne(value) && value >= minimum && value > above && value <= maximum
      ? null
      : { expected, path: '' };
};

export const number = (bounds: NumberBounds = {}): Check<number> => numberCheck(bounds, Number.isFinite, 'a number');

/** A whole number that JavaScript holds exactly. */
export const integer = (bounds: NumberBounds = {}): Check<number> =>
  numberCheck(bounds, Number.isSafeInteger, 'a whole number');

export const text =
  ({ format, maximumLength, minimumLength = 0, pattern }: TextBounds = {}): Check<string> =>
  (value) => {
    if (typeof value !== 'string') {
      return { expected: 'a text', path: '' };
    }
    // The length in code units is never below the one in characters.
    if (maximumLength !== undefined && value.length > maximumLength && lengthOf(value) > maximumLength) {
      return { expected: `a text of at most ${maximumLength} characters`, path: '' };
    }
    if (value.length < minimumLength * 2 && lengthOf(value) < minimumLength) {
      return { expected: `a text of at least ${minimumLength} characters`, path: '' };
    }
    if (pattern?.test(value) === false) {
      return { expected: `a text that matches ${pattern}`, path: '' };
    }
    if ((format === 'iso-instant' && !isIsoInstant(value)) || (format === 'date-time' && !isDateTime(value))) {
      return { expected: `a text in the format ${format}`, path: '' };
    }
    return null;
  };

export const literal =
  <const Value extends boolean | string>(...values: readonly Value[]): Check<Value> =>
  (value) =>
    values.some((one) => one === value) ? null : { expected: `one of ${values.join(', ')}`, path: '' };

export const nullable =
  <T>(check: Check<T>): Check<T | null> =>
  (value) =>
    value === null ? null : check(value);

export const array =
  <T>(check: Check<T>, maximumItems = Number.POSITIVE_INFINITY): Check<readonly T[]> =>
  (value) => {
    if (!Array.isArray(value)) {
      return { expected: 'a list', path: '' };
    }
    if (value.length > maximumItems) {
      return { expected: `a list of at most ${maximumItems} items`, path: '' };
    }
    for (const [index, item] of value.entries()) {
      const mismatch = check(item);
      if (mismatch !== null) {
        return within(`[${index}]`, mismatch);
      }
    }
    return null;
  };

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** An object with these members and no other. */
export const object = <T extends object>(
  members: { readonly [Name in keyof T]-?: Check<T[Name]> },
  optional: readonly OptionalMember<T>[] = [],
): Check<T> => {
  const checks = new Map<string, Check<unknown>>(Object.entries(members));
  const left = new Set<unknown>(optional);
  const required = [...checks.keys()].filter((name) => !left.has(name));
  return (value) => {
    if (!isObject(value)) {
      return { expected: 'an object', path: '' };
    }
    const missing = required.find((name) => !Object.hasOwn(value, name));
    if (missing !== undefined) {
      return { expected: 'a member that is required', path: `.${missing}` };
    }
    for (const [name, member] of Object.entries(value)) {
      const check = checks.get(name);
      const mismatch = check === undefined ? { expected: 'no such member', path: '' } : check(member);
      if (mismatch !== null) {
        return within(`.${name}`, mismatch);
      }
    }
    return null;
  };
};

/** One of several objects, told apart by the text in one member. */
export const tagged = <Tag extends string, T extends { readonly [Name in Tag]: string }>(
  tag: Tag,
  variants: { readonly [Value in T[Tag]]: Check<Extract<T, { readonly [Name in Tag]: Value }>> },
): Check<T> => {
  const checks = new Map<unknown, Check<unknown>>(Object.entries(variants));
  const expected = `one of ${[...checks.keys()].join(', ')}`;
  return (value) => {
    if (!isObject(value)) {
      return { expected: 'an object', path: '' };
    }
    const check = checks.get(value[tag]);
    return check === undefined ? { expected, path: `.${tag}` } : check(value);
  };
};
