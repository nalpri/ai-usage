import { describe, expect, test } from 'bun:test';
import {
  emptyInputSchema,
  isJsonWireValue,
  jsonWireValueSchema,
  publicMessageSchema,
  publicReasonSchema,
} from './schema-conventions';
import { standardValidate } from './test-fixtures/standard-schema';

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

    const result = standardValidate(jsonWireValueSchema, value);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(JSON.stringify(result.value)).toBe(JSON.stringify(value));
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
      expect(standardValidate(jsonWireValueSchema, value).ok).toBe(false);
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

    expect(standardValidate(jsonWireValueSchema, accessor).ok).toBe(false);
    expect(standardValidate(jsonWireValueSchema, arrayAccessor).ok).toBe(false);
    expect(standardValidate(jsonWireValueSchema, symbolKeyed).ok).toBe(false);
    expect(isJsonWireValue(arrayAccessor)).toBe(false);
    expect(reads).toBe(0);
  });

  test('keeps empty inputs closed and public text bounded', () => {
    expect(standardValidate(emptyInputSchema, {}).ok).toBe(true);
    expect(standardValidate(emptyInputSchema, { ignored: true }).ok).toBe(false);
    expect(standardValidate(publicMessageSchema, 'A stable public message.').ok).toBe(true);
    expect(standardValidate(publicMessageSchema, '').ok).toBe(false);
    expect(standardValidate(publicMessageSchema, 'x'.repeat(513)).ok).toBe(false);
    expect(standardValidate(publicReasonSchema, 'revision-expired').ok).toBe(true);
    expect(standardValidate(publicReasonSchema, '/private/path').ok).toBe(false);
  });

  test('reports a refusal through the Standard Schema seam with the path of each fault', () => {
    expect(standardValidate(emptyInputSchema, {})).toEqual({ ok: true, value: {} });
    expect(standardValidate(emptyInputSchema, { ignored: true })).toEqual({ ok: false, paths: ['ignored'] });
    expect(standardValidate(publicMessageSchema, '')).toEqual({ ok: false, paths: [''] });
  });
});
