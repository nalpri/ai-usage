import { describe, expect, test } from 'bun:test';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import {
  boundaryFailureMessage,
  boundaryIssues,
  contractSchema,
  decodeForeign,
  decodeOwned,
  EmptyObject,
  handParser,
  normalizedBy,
  storedGuard,
  utf8MaxBytes,
} from './schema-boundary';

const Pair = Schema.Struct({ count: Schema.Number, name: Schema.String });

const failureOf = <A>(result: Result.Result<A, readonly { path: string; message: string }[]>) => {
  if (Result.isSuccess(result)) {
    throw new Error('Expected a decoding failure.');
  }
  return result.failure;
};

describe('owned and foreign decoding', () => {
  test('an owned decode rejects an unknown key and names it', () => {
    const issues = failureOf(decodeOwned(Pair)({ count: 1, extra: true, name: 'a' }));
    expect(issues.map(({ path }) => path)).toEqual(['extra']);
  });

  test('an owned decode reports every bad field, not only the first', () => {
    const issues = failureOf(decodeOwned(Pair)({ count: 'one', name: 2 }));
    expect(issues.map(({ path }) => path).toSorted()).toEqual(['count', 'name']);
  });

  test('a foreign decode drops an unknown key', () => {
    const decoded = decodeForeign(Pair)({ count: 1, extra: true, name: 'a' });
    expect(Result.isSuccess(decoded) ? decoded.success : null).toEqual({ count: 1, name: 'a' });
  });

  test('nested issue paths are joined with dots and the root path is empty', () => {
    const Outer = Schema.Struct({ items: Schema.Array(Pair) });
    expect(failureOf(decodeOwned(Outer)({ items: [{ count: 1, name: 3 }] })).map(({ path }) => path)).toEqual([
      'items.0.name',
    ]);
    expect(failureOf(decodeOwned(Outer)(null)).map(({ path }) => path)).toEqual(['']);
  });

  test('no issue message carries the rejected input', () => {
    const secret = 'sk-live-0123456789abcdefSECRET';
    const Bounded = Schema.Struct({ token: Schema.String.check(utf8MaxBytes(8)), mode: Schema.Literals(['a', 'b']) });
    const issues = failureOf(decodeOwned(Bounded)({ [secret]: secret, mode: secret, token: secret }));
    expect(issues.length).toBeGreaterThanOrEqual(2);
    for (const issue of issues) {
      expect(issue.message).not.toContain(secret);
    }
  });
});

describe('boundaryFailureMessage', () => {
  test('names the label, then the first issue path and message, cut to 512 characters', () => {
    expect(
      boundaryFailureMessage('Thing is invalid', [
        { message: 'Missing key', path: 'a.b' },
        { message: 'ignored', path: 'c' },
      ]),
    ).toBe('Thing is invalid: a.b Missing key');
    expect(boundaryFailureMessage('Thing is invalid', [{ message: 'Expected string', path: '' }])).toBe(
      'Thing is invalid: (root) Expected string',
    );
    expect(boundaryFailureMessage('Thing is invalid', [])).toBe('Thing is invalid');
    const long = boundaryFailureMessage('Thing is invalid', [{ message: 'm', path: 'k'.repeat(1000) }]);
    expect(long).toHaveLength(512);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('EmptyObject', () => {
  test('accepts only the empty object', () => {
    expect(Result.isSuccess(decodeOwned(EmptyObject)({}))).toBe(true);
    for (const input of [{ a: 1 }, [], 'x', null, undefined]) {
      expect(Result.isFailure(decodeOwned(EmptyObject)(input))).toBe(true);
    }
  });
});

describe('contractSchema', () => {
  test('rejects an unknown key through the Standard Schema seam', () => {
    const schema = contractSchema(Schema.Struct({ name: Schema.String }));
    const result = schema['~standard'].validate({ extra: 1, name: 'a' });
    expect(result instanceof Promise).toBe(false);
    expect('issues' in result && result.issues !== undefined ? result.issues.map((issue) => issue.path) : []).toEqual([
      ['extra'],
    ]);
  });

  test('a later Standard Schema conversion cannot loosen the strict one', () => {
    const raw = Schema.Struct({ name: Schema.String });
    contractSchema(raw);
    const loosened = Schema.toStandardSchemaV1(raw, { parseOptions: { onExcessProperty: 'ignore' } });
    const result = loosened['~standard'].validate({ extra: 1, name: 'a' });
    expect(result instanceof Promise).toBe(false);
    expect('issues' in result && result.issues !== undefined).toBe(true);
  });
});

describe('storedGuard', () => {
  const guard = storedGuard(Pair);

  test('rejects an unknown key and accepts a valid value', () => {
    expect(guard({ count: 1, extra: true, name: 'a' })).toBe(false);
    expect(guard({ count: 1, name: 'a' })).toBe(true);
  });

  test('leaves the stored object as it was: not frozen, same keys in the same order', () => {
    const stored = { name: 'a', count: 1 };
    const before = JSON.stringify(stored);
    expect(guard(stored)).toBe(true);
    expect(Object.isFrozen(stored)).toBe(false);
    expect(JSON.stringify(stored)).toBe(before);
  });
});

describe('utf8MaxBytes', () => {
  test('bounds UTF-8 bytes, not UTF-16 length', () => {
    const Bounded = Schema.String.check(utf8MaxBytes(4));
    expect(Result.isSuccess(decodeOwned(Bounded)('éé'))).toBe(true);
    expect('ééé'.length).toBe(3);
    expect(Result.isFailure(decodeOwned(Bounded)('ééé'))).toBe(true);
  });
});

describe('normalizedBy', () => {
  const Stored = Schema.Struct({ at: Schema.String, note: Schema.optional(Schema.NullOr(Schema.String)) });
  const Normalized = normalizedBy(
    Stored,
    (value): { readonly note: string | null; readonly at: string } => ({ note: value.note ?? null, at: value.at }),
    'a normalized note',
  );

  test("decodes to the build's value, in the build's key order", () => {
    const decoded = decodeOwned(Normalized)({ at: 'now' });
    expect(Result.isSuccess(decoded) ? JSON.stringify(decoded.success) : null).toBe('{"note":null,"at":"now"}');
  });

  test('refuses what the stored schema refuses', () => {
    expect(failureOf(decodeOwned(Normalized)({ at: 1 })).map(({ path }) => path)).toEqual(['at']);
    expect(failureOf(decodeOwned(Normalized)({ at: 'now', extra: true })).map(({ path }) => path)).toEqual(['extra']);
  });

  test('is for decoding only: encoding is refused and the type side checks only for an object', () => {
    expect(Result.isFailure(Schema.encodeUnknownResult(Normalized)({ at: 'now', note: null }))).toBe(true);
    expect(Schema.is(Normalized)({ unrelated: true })).toBe(true);
    expect(Schema.is(Normalized)('now')).toBe(false);
  });
});

describe('handParser', () => {
  const parseEven = (input: unknown): number => {
    if (!(typeof input === 'number' && input % 2 === 0)) {
      throw new Error(`odd: ${String(input)}`);
    }
    return input * 10;
  };
  const Even = handParser(parseEven, 'Expected an even number');

  test("returns the parser's output", () => {
    const decoded = decodeOwned(Even)(4);
    expect(Result.isSuccess(decoded) ? decoded.success : null).toBe(40);
  });

  test('maps a throw to one issue with the bridge message, never the thrown text', () => {
    expect(failureOf(decodeOwned(Even)(3))).toEqual([{ message: 'Expected an even number', path: '' }]);
  });

  test('boundaryIssues formats a nested bridge failure with its path', () => {
    const decoded = Schema.decodeUnknownResult(Schema.Struct({ value: Even }))({ value: 3 });
    expect(Result.isFailure(decoded) ? boundaryIssues(decoded.failure.issue) : []).toEqual([
      { message: 'Expected an even number', path: 'value' },
    ]);
  });
});
