import { describe, expect, test } from 'bun:test';
import { contractSchema, decodeOwned } from '@ai-usage/report-core/schema-boundary';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import {
  EmptyInput,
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
    // Replacing an array slot with an accessor preserves the key count.
    const sparse = Object.defineProperty(new Array(1), 'keys', {
      enumerable: true,
      get: () => {
        reads += 1;
        return () => [];
      },
    });
    const symbolKeyed = { [Symbol('secret')]: 'private' };

    expect(accepts(JsonWireValue, accessor)).toBe(false);
    expect(accepts(JsonWireValue, arrayAccessor)).toBe(false);
    expect(accepts(JsonWireValue, symbolKeyed)).toBe(false);
    expect(isJsonWireValue(arrayAccessor)).toBe(false);
    expect(isJsonWireValue(sparse)).toBe(false);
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

/** `depth` objects nested inside one another, `leaf` at the bottom. */
const nested = (depth: number, leaf: unknown): unknown => {
  let value = leaf;
  for (let level = 0; level < depth; level += 1) {
    value = { child: value };
  }
  return value;
};

/** A child the check refuses, one per refusal rule. */
const refusedChildren = (): readonly [string, unknown][] => [
  ['a function', () => 'private'],
  ['a Date', new Date('2026-08-02T00:00:00.000Z')],
  ['a non-finite number', Number.POSITIVE_INFINITY],
  ['a symbol key', { [Symbol('secret')]: 'private' }],
  ['a non-enumerable key', Object.defineProperty({}, 'hidden', { enumerable: false, value: 'private' })],
  ['an accessor', Object.defineProperty({}, 'secret', { enumerable: true, get: () => 'private' })],
];

describe('the JSON wire walk', () => {
  test('refuses every cycle and accepts every shared reference that is not one', () => {
    const selfCycle: Record<string, unknown> = {};
    selfCycle.self = selfCycle;
    const arrayCycle: unknown[] = [];
    arrayCycle.push({ back: arrayCycle });
    const twoLevelsUp: Record<string, unknown> = {};
    twoLevelsUp.middle = { inner: { up: twoLevelsUp } };
    const sharedObject = { id: 'shared', nested: [1, 2] };
    const sharedArray = [{ id: 'a' }, { id: 'b' }];
    const sharedInCycle: Record<string, unknown> = { first: sharedObject };
    sharedInCycle.second = { again: sharedObject, back: sharedInCycle };

    const table: readonly [string, unknown, boolean][] = [
      ['a self-cycle', selfCycle, false],
      ['a cycle through an array', arrayCycle, false],
      ['a cycle two levels up', twoLevelsUp, false],
      ['a cycle after a shared sibling', sharedInCycle, false],
      ['the same object under two siblings', { left: sharedObject, right: sharedObject }, true],
      ['the same array under two siblings', { left: sharedArray, right: [sharedArray, sharedArray] }, true],
      ['the same object twice in one array', [sharedObject, sharedObject, { deeper: sharedObject }], true],
      ['an object shared at two depths', { near: sharedObject, far: nested(5, sharedObject) }, true],
    ];

    for (const [label, value, accepted] of table) {
      expect([label, isJsonWireValue(value)]).toEqual([label, accepted]);
      expect([label, accepts(JsonWireValue, value)]).toEqual([label, accepted]);
    }
  });

  test('a refused child deep inside a sibling refuses that value only: its siblings pass the next check', () => {
    for (const [label, refused] of refusedChildren()) {
      const shared = { id: 'shared', items: [{ id: 'a' }] };
      const poisoned = { first: { shared, deep: nested(3, [shared, refused]) }, later: shared };
      expect([label, isJsonWireValue(poisoned)]).toEqual([label, false]);
      expect([label, isJsonWireValue({ first: shared, later: [shared, nested(3, shared)] })]).toEqual([label, true]);
      expect([label, isJsonWireValue(shared)]).toEqual([label, true]);
    }
  });

  test('a check started while another is walking sees only its own ancestors', () => {
    const middle: Record<string, unknown> = {};
    const outer = { middle };
    let innerAnswer: boolean | undefined;
    // A plain record whose prototype read, during the outer walk, checks one of its own ancestors: that
    // ancestor is no cycle of the inner walk, which starts from it.
    middle.leaf = new Proxy(
      {},
      {
        getPrototypeOf: () => {
          if (innerAnswer === undefined) {
            innerAnswer = false;
            innerAnswer = isJsonWireValue(middle);
          }
          return Object.prototype;
        },
      },
    );

    expect(isJsonWireValue(outer)).toBe(true);
    expect(innerAnswer).toBe(true);
  });

  test('refuses an unreadable object without leaking inspection failures through the schema', () => {
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    const unreadable = new Proxy(
      {},
      {
        ownKeys: () => {
          throw new Error('Private inspection details');
        },
      },
    );
    for (const value of [revoked.proxy, { nested: unreadable }]) {
      expect(isJsonWireValue(value)).toBe(false);
      expect(accepts(JsonWireValue, value)).toBe(false);
    }
  });

  test('refuses a value that exceeds the runtime call stack without throwing', () => {
    const value = nested(100_000, true);
    expect(isJsonWireValue(value)).toBe(false);
    expect(accepts(JsonWireValue, value)).toBe(false);
  });

  test('accepts a value nested 2,000 deep', () => {
    expect(isJsonWireValue(nested(2000, [null, 'leaf']))).toBe(true);
    expect(accepts(JsonWireValue, nested(2000, [null, 'leaf']))).toBe(true);
  });

  test('holds memory proportional to the nesting depth, not to its square', () => {
    const depth = 4000;
    let peakHeap = Number.NaN;
    // A plain record whose prototype read runs at the deepest level of the walk, while every
    // enclosing level is still on the stack: the heap measured there is what the walk retains.
    const deepestLevel = new Proxy(
      {},
      {
        getPrototypeOf: () => {
          Bun.gc(true);
          peakHeap = process.memoryUsage().heapUsed;
          return Object.prototype;
        },
      },
    );
    const value = nested(depth, deepestLevel);
    Bun.gc(true);
    const heapBefore = process.memoryUsage().heapUsed;

    expect(isJsonWireValue(value)).toBe(true);

    const retainedMegabytes = (peakHeap - heapBefore) / (1024 * 1024);
    expect(retainedMegabytes).toBeLessThan(4);
  });
});
