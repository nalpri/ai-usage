import { describe, expect, test } from 'bun:test';
import { UsageStoreError } from './errors';
import {
  anyJsonValue,
  decodeNullableStoredJson,
  decodeStoredJson,
  refusedWhenCorrupt,
  storedJsonOrFail,
} from './stored-json';

const COLUMN = 'example_table.payload_json';
const listOfNumbers = (value: unknown): number[] | null =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'number') ? value : null;

describe('decodeStoredJson', () => {
  test('decodes a valid column through its parse step', () => {
    expect(decodeStoredJson(COLUMN, '[1,2]', listOfNumbers)).toEqual({ ok: true, value: [1, 2] });
  });

  test('reports text that is not JSON as unparseable, naming the column', () => {
    expect(decodeStoredJson(COLUMN, '{', listOfNumbers)).toEqual({
      column: COLUMN,
      failure: 'unparseable',
      ok: false,
    });
  });

  test('reports a value the parse step refuses as invalid', () => {
    expect(decodeStoredJson(COLUMN, '{"a":1}', listOfNumbers)).toEqual({
      column: COLUMN,
      failure: 'invalid',
      ok: false,
    });
  });

  test('reports a value that is not text as invalid', () => {
    for (const text of [null, undefined, 1, new Uint8Array([123])]) {
      expect(decodeStoredJson(COLUMN, text, anyJsonValue)).toEqual({ column: COLUMN, failure: 'invalid', ok: false });
    }
  });

  test('reads JSON null text as invalid, because writers store SQL NULL for absence', () => {
    expect(decodeStoredJson(COLUMN, 'null', anyJsonValue)).toEqual({ column: COLUMN, failure: 'invalid', ok: false });
    expect(decodeStoredJson(COLUMN, '{"a":1}', anyJsonValue)).toEqual({ ok: true, value: { a: 1 } });
  });
});

describe('storedJsonOrFail', () => {
  test('returns the decoded value', () => {
    expect(storedJsonOrFail(decodeStoredJson(COLUMN, '[3]', listOfNumbers), 'readExample')).toEqual([3]);
  });

  test('throws a corrupt UsageStoreError naming the column and never the stored text', () => {
    const secret = '{"prompt":"private words"';
    let thrown: unknown;
    try {
      storedJsonOrFail(decodeStoredJson(COLUMN, secret, listOfNumbers), 'readExample');
    } catch (caught) {
      thrown = caught;
    }
    expect(thrown).toBeInstanceOf(UsageStoreError);
    const error = thrown as UsageStoreError;
    expect(error.reason).toBe('corrupt');
    expect(error.operation).toBe('readExample');
    expect(error.message).toContain(COLUMN);
    expect(error.message).toContain('unparseable');
    expect(error.message).not.toContain('private words');
  });
});

describe('decodeNullableStoredJson', () => {
  test('reads SQL NULL as a present null', () => {
    expect(decodeNullableStoredJson(COLUMN, null, listOfNumbers)).toEqual({ ok: true, value: null });
  });

  test('reads corrupt text as a failed decode, never as null', () => {
    expect(decodeNullableStoredJson(COLUMN, '{', listOfNumbers)).toEqual({
      column: COLUMN,
      failure: 'unparseable',
      ok: false,
    });
  });

  test('decodes present text through the parse step', () => {
    expect(decodeNullableStoredJson(COLUMN, '[4]', listOfNumbers)).toEqual({ ok: true, value: [4] });
  });
});

describe('refusedWhenCorrupt', () => {
  const readsColumn = (text: string): number[] | null =>
    storedJsonOrFail(decodeStoredJson(COLUMN, text, listOfNumbers), 'readExample');

  test('returns the record a fail-read decoder reads', () => {
    expect(refusedWhenCorrupt(() => readsColumn('[5]'))).toEqual([5]);
  });

  test('reads a corrupt column as the refused record', () => {
    expect(refusedWhenCorrupt(() => readsColumn('{'))).toBeNull();
  });

  test('lets every other failure through', () => {
    const busy = new UsageStoreError({ message: 'locked', operation: 'readExample', reason: 'busy' });
    expect(() =>
      refusedWhenCorrupt(() => {
        throw busy;
      }),
    ).toThrow(busy);
  });
});
