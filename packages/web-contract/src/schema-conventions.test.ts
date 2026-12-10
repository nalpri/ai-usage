import { describe, expect, test } from 'bun:test';
import { contractSchema, decodeOwned } from '@ai-usage/report-core/schema-boundary';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import {
  EmptyInput,
  handParserContract,
  isJsonWireValue,
  JsonWireValue,
  jsonWire,
  jsonWithinBytes,
  NonNegativeSafeInteger,
  ownedParser,
  PublicMessage,
  PublicReason,
} from './schema-conventions';
import { standardValidate } from './test-fixtures/standard-schema';

const accepts = (schema: Schema.ConstraintDecoder<unknown>, value: unknown): boolean =>
  Result.isSuccess(decodeOwned(schema)(value));

describe('contract schema conventions', () => {
  test('accepts exact finite JSON values without changing their serialization', () => {
    const value = {
      active: true,
      count: 3,
      nested: [
        { id: 'a', value: null },
        { id: 'b', value: 1.5 },
      ],
    } as const;

    const decoded = decodeOwned(JsonWireValue)(value);

    expect(Result.isSuccess(decoded)).toBe(true);
    if (Result.isSuccess(decoded)) {
      expect(JSON.stringify(decoded.success)).toBe(JSON.stringify(value));
    }
    expect(isJsonWireValue(value)).toBe(true);
  });

  test('rejects non-JSON numbers, values, cycles, sparse arrays, files, and runtime objects', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const sparse: unknown[] = [];
    sparse.length = 2;
    const cases: readonly unknown[] = [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      undefined,
      1n,
      cyclic,
      sparse,
      new Date('2026-08-02T00:00:00.000Z'),
      new Blob(['private bytes']),
      new Response('private response'),
      new ReadableStream(),
      new Uint8Array([1, 2, 3]),
    ];

    for (const value of cases) {
      expect(accepts(JsonWireValue, value)).toBe(false);
      expect(isJsonWireValue(value)).toBe(false);
    }
  });

  test('rejects accessors and symbol-keyed data instead of invoking or dropping them', () => {
    let reads = 0;
    const accessor = Object.defineProperty({}, 'secret', {
      enumerable: true,
      get: () => {
        reads += 1;
        return 'private';
      },
    });
    const arrayAccessor: unknown[] = [];
    Object.defineProperty(arrayAccessor, 0, {
      enumerable: true,
      get: () => {
        reads += 1;
        return 'private';
      },
    });
    const symbolKeyed = { [Symbol('secret')]: 'private' };

    expect(accepts(JsonWireValue, accessor)).toBe(false);
    expect(accepts(JsonWireValue, arrayAccessor)).toBe(false);
    expect(accepts(JsonWireValue, symbolKeyed)).toBe(false);
    expect(isJsonWireValue(arrayAccessor)).toBe(false);
    expect(reads).toBe(0);
  });

  test('keeps empty inputs closed and public text bounded', () => {
    expect(standardValidate(EmptyInput, {}).ok).toBe(true);
    expect(standardValidate(EmptyInput, { ignored: true }).ok).toBe(false);
    expect(accepts(PublicMessage, 'A stable public message.')).toBe(true);
    expect(accepts(PublicMessage, '')).toBe(false);
    expect(accepts(PublicMessage, 'x'.repeat(513))).toBe(false);
    expect(accepts(PublicReason, 'revision-expired')).toBe(true);
    expect(accepts(PublicReason, '/private/path')).toBe(false);
  });

  test('reports a refusal through the Standard Schema seam with the path of each fault', () => {
    expect(standardValidate(EmptyInput, {})).toEqual({ ok: true, value: {} });
    expect(standardValidate(EmptyInput, { ignored: true })).toEqual({ ok: false, paths: ['ignored'] });
    expect(standardValidate(contractSchema(PublicMessage), '')).toEqual({ ok: false, paths: [''] });
  });
});

describe('the Effect Schema contract conventions', () => {
  test('JsonWireValue accepts exactly what the custom check accepts, without reading accessors', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const sparse: unknown[] = [];
    sparse.length = 2;
    let reads = 0;
    const accessor = Object.defineProperty({}, 'secret', {
      enumerable: true,
      get: () => {
        reads += 1;
        return 'private';
      },
    });
    const cases: readonly unknown[] = [
      { active: true, count: 3, nested: [{ id: 'a', value: null }] },
      [1, 'two', false, null],
      'text',
      0,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      undefined,
      1n,
      cyclic,
      sparse,
      accessor,
      { [Symbol('secret')]: 'private' },
      new Date('2026-08-02T00:00:00.000Z'),
      new Blob(['private bytes']),
      new Uint8Array([1, 2, 3]),
    ];

    for (const value of cases) {
      expect(accepts(JsonWireValue, value)).toBe(isJsonWireValue(value));
    }
    expect(reads).toBe(0);
    const value = { nested: [{ id: 'a', value: 1.5 }] };
    const decoded = decodeOwned(JsonWireValue)(value);
    expect(Result.isSuccess(decoded) && JSON.stringify(decoded.success)).toBe(JSON.stringify(value));
  });

  test('EmptyInput accepts the empty object and nothing else', () => {
    expect(accepts(EmptyInput, {})).toBe(true);
    for (const value of [{ ignored: true }, [], 'x', null, undefined]) {
      expect(accepts(EmptyInput, value)).toBe(false);
    }
  });

  test('PublicMessage and PublicReason keep their character bounds and pattern', () => {
    const messages: readonly (readonly [unknown, boolean])[] = [
      ['A stable public message.', true],
      ['', false],
      ['x'.repeat(512), true],
      ['x'.repeat(513), false],
      ['é'.repeat(512), true],
      [1, false],
    ];
    for (const [value, accepted] of messages) {
      expect(accepts(PublicMessage, value)).toBe(accepted);
    }

    const reasons: readonly (readonly [unknown, boolean])[] = [
      ['revision-expired', true],
      ['', false],
      ['a'.repeat(128), true],
      ['a'.repeat(129), false],
      ['/private/path', false],
      ['Upper', false],
      ['1-leading', false],
      ['a-1', true],
    ];
    for (const [value, accepted] of reasons) {
      expect(accepts(PublicReason, value)).toBe(accepted);
    }
  });

  test('a refusal names the faulty path and never the refused value', () => {
    const decoded = decodeOwned(Schema.Struct({ reason: PublicReason }))({ reason: '/home/operator/secret' });
    expect(Result.isFailure(decoded)).toBe(true);
    if (Result.isFailure(decoded)) {
      expect(decoded.failure.map((issue) => issue.path)).toEqual(['reason']);
      expect(JSON.stringify(decoded.failure)).not.toContain('/home/operator/secret');
    }
  });
});

describe('shared contract schema helpers', () => {
  test('jsonWire refuses a non-JSON value before the inner schema reads a property', () => {
    let reads = 0;
    const accessor = Object.defineProperty({}, 'label', {
      enumerable: true,
      get: () => {
        reads += 1;
        return 'private';
      },
    });
    const schema = jsonWire(Schema.Struct({ label: Schema.String }));
    expect(accepts(schema, { label: 'a' })).toBe(true);
    expect(accepts(schema, accessor)).toBe(false);
    expect(accepts(schema, { label: 'a', extra: 1 })).toBe(false);
    expect(reads).toBe(0);
  });

  test('NonNegativeSafeInteger accepts a non-negative safe integer and nothing else', () => {
    for (const value of [0, 1, Number.MAX_SAFE_INTEGER]) {
      expect(accepts(NonNegativeSafeInteger, value)).toBe(true);
    }
    for (const value of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, '1', null]) {
      expect(accepts(NonNegativeSafeInteger, value)).toBe(false);
    }
  });

  test('jsonWithinBytes counts the UTF-8 bytes of the serialized value', () => {
    const schema = Schema.String.check(jsonWithinBytes(6, 'Too large.'));
    expect(accepts(schema, 'éé')).toBe(true); // "éé" with quotes: 6 bytes
    expect(accepts(schema, 'ééé')).toBe(false);
  });

  test('handParserContract returns the parser output and maps a throw to one root issue', () => {
    const schema = handParserContract((input: unknown) => {
      if (input !== 'ok') {
        throw new Error('private detail /home/operator');
      }
      return { parsed: true };
    }, 'Expected ok.');
    expect(standardValidate(schema, 'ok')).toEqual({ ok: true, value: { parsed: true } });
    expect(standardValidate(schema, 'no')).toEqual({ ok: false, paths: [''] });
  });

  test('ownedParser throws an Error naming the label and the first faulty path, never the value', () => {
    const parse = ownedParser(Schema.Struct({ reason: PublicReason }), 'Synthetic response');
    expect(parse({ reason: 'stable-token' })).toEqual({ reason: 'stable-token' });
    let thrown: unknown;
    try {
      parse({ reason: '/home/operator/secret' });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message.startsWith('Synthetic response: reason ')).toBe(true);
    expect((thrown as Error).message).not.toContain('/home/operator/secret');
  });
});
