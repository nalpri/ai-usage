import { describe, expect, test } from 'bun:test';
import {
  checkProviderState,
  checkQuotaWindow,
  checkRefused403,
  checkResetAnnouncements,
  type ProviderState,
  type QuotaWindow,
} from '../generated/schemas';
import {
  array,
  type Check,
  choice,
  flagged,
  integer,
  later,
  literal,
  type Mismatch,
  none,
  nullable,
  number,
  object,
  table,
  text,
} from './check';

interface Given {
  readonly ok: true;
  readonly value: string;
}
interface Refused {
  readonly ok: false;
  readonly reason: string;
}
type Result = Given | Refused;

const checkGiven: Check<Given> = object<Given>({ ok: literal(true), value: text() });
const checkRefused: Check<Refused> = object<Refused>({ ok: literal(false), reason: text() });
const checkResult: Check<Result> = flagged('ok', { false: checkRefused, true: checkGiven });

const window = {
  blocked: false,
  group: null,
  id: 'primary',
  label: 'Five hours',
  limitSeconds: 18_000,
  remainingPercent: 58,
  resetsAt: '2026-07-15T13:00:00+02:00',
  scope: 'global',
  usedPercent: 42,
} satisfies QuotaWindow;

/** What the check of a window says of one whose JSON text has these members instead. */
const windowWith = (members: string): Mismatch | null =>
  checkQuotaWindow(JSON.parse(`${JSON.stringify(window).slice(0, -1)},${members}}`));

describe('a check', () => {
  test('accepts what the description allows', () => {
    expect(checkQuotaWindow(window)).toBeNull();
    expect(windowWith('"usedPercent":null,"resetsAt":null,"limitSeconds":0.5')).toBeNull();
  });

  test.each([
    ['a value that no variant has', '"scope":"planet"', '.scope', 'one of global, model, provider, unknown'],
    ['a text for a number', '"usedPercent":"42"', '.usedPercent', 'a number from 0 up to 100'],
    ['a number past its bound', '"usedPercent":100.5', '.usedPercent', 'a number from 0 up to 100'],
    ['a number at a bound it may not have', '"limitSeconds":0', '.limitSeconds', 'a number above 0'],
    ['a blank text', '"label":" "', '.label', 'a text that matches /\\S/u'],
    ['null where a value is due', '"id":null', '.id', 'a text'],
    ['a day that no month has', '"resetsAt":"2026-02-30T10:00:00Z"', '.resetsAt', 'a text in the format date-time'],
    [
      'an offset that no zone has',
      '"resetsAt":"2026-02-03T10:00:00+24:00"',
      '.resetsAt',
      'a text in the format date-time',
    ],
    ['a member it does not know', '"unit":"percent"', '.unit', 'no such member'],
  ])('refuses %s', (_, members, path, expected) => {
    expect(windowWith(members)).toEqual({ expected, path });
  });

  test('refuses an object that lacks a member, a list and null', () => {
    const { blocked: _, ...rest } = window;
    expect(checkQuotaWindow(rest)).toEqual({ expected: 'a member that is required', path: '.blocked' });
    expect(checkQuotaWindow([window])).toEqual({ expected: 'an object', path: '' });
    expect(checkQuotaWindow(null)).toEqual({ expected: 'an object', path: '' });
  });

  test('reads the last of two members, and a number in any spelling', () => {
    expect(windowWith('"usedPercent":"no","usedPercent":3e1')).toBeNull();
    const check = array(integer({ maximum: 30, minimum: 0 }));
    expect(check(JSON.parse('[1.0, 3e1, 0]'))).toBeNull();
    expect(check(JSON.parse('[1.5]'))).toEqual({ expected: 'a whole number from 0 up to 30', path: '[0]' });
  });

  test('reads an object whose names are data', () => {
    const check = table(integer({ minimum: 0 }));
    expect(check({})).toBeNull();
    expect(check(JSON.parse('{"a b":1,"__proto__":2}'))).toBeNull();
    expect(check(JSON.parse('{"one":1,"__proto__":"2"}'))).toEqual({
      expected: 'a whole number from 0',
      path: '["__proto__"]',
    });
    expect(check([1])).toEqual({ expected: 'an object', path: '' });
  });

  test('refuses a count that JavaScript does not hold exactly, and an infinite number', () => {
    expect(integer()(JSON.parse('9007199254740991'))).toBeNull();
    expect(integer()(JSON.parse('9007199254740993'))).not.toBeNull();
    expect(number()(JSON.parse('1e999'))).not.toBeNull();
  });

  test('says where in a list the value is', () => {
    const announcement = { announcedAt: '2026-07-15T09:32:00.000Z', id: 'one', kind: 'banked', url: null };
    const announcements = { checkedAt: '2026-07-15T12:00:00.000Z', events: [announcement], stale: false };
    expect(checkResetAnnouncements(announcements)).toBeNull();
    const second = { ...announcement, announcedAt: '2026-07-15T09:32:00Z' };
    expect(checkResetAnnouncements({ ...announcements, events: [announcement, second] })?.path).toBe(
      '.events[1].announcedAt',
    );
    expect(checkResetAnnouncements({ ...announcements, events: new Array(257).fill(announcement) })).toEqual({
      expected: 'a list of at most 256 items',
      path: '.events',
    });
  });

  test('counts the characters of a text, not its code units', () => {
    const check = text({ maximumLength: 2, minimumLength: 2 });
    expect(check('\u{1f600}\u{1f600}')).toBeNull();
    expect(check('\u{1f600}')).toEqual({ expected: 'a text of at least 2 characters', path: '' });
    expect(check('abc')).toEqual({ expected: 'a text of at most 2 characters', path: '' });
  });

  test('tells the variants of a refusal apart by their code', () => {
    const refusal = (code: string, data: unknown) => ({ error: { code, data, message: 'No.' } });
    expect(checkRefused403(refusal('UntrustedHost', null))).toBeNull();
    expect(checkRefused403(refusal('UntrustedHost', {}))).toEqual({ expected: 'null', path: '.error.data' });
    expect(checkRefused403(refusal('Teapot', null))?.path).toBe('.error.code');
  });
});

describe('a check of a union that a boolean tells apart', () => {
  test('checks the variant of the boolean', () => {
    expect(checkResult({ ok: true, value: 'one' })).toBeNull();
    expect(checkResult({ ok: false, reason: 'none' })).toBeNull();
    expect(checkResult({ ok: true, reason: 'none' })).toEqual({
      expected: 'a member that is required',
      path: '.value',
    });
    expect(checkResult({ ok: false, reason: 3 })).toEqual({ expected: 'a text', path: '.reason' });
  });

  test.each([
    ['the text of a boolean', { ok: 'true', value: 'one' }, '.ok', 'one of false, true'],
    ['a number', { ok: 1, value: 'one' }, '.ok', 'one of false, true'],
    ['no tag', { value: 'one' }, '.ok', 'one of false, true'],
    ['a list', [true], '', 'an object'],
    ['null', null, '', 'an object'],
  ])('refuses %s', (_, value, path, expected) => {
    expect(checkResult(value)).toEqual({ expected, path });
  });

  test('knows the one variant there is', () => {
    const check: Check<Given> = flagged('ok', { true: checkGiven });
    expect(check({ ok: true, value: 'one' })).toBeNull();
    expect(check({ ok: false, reason: 'none' })).toEqual({ expected: 'one of true', path: '.ok' });
  });
});

describe('a check of a choice without a tag', () => {
  const checkEach: Check<boolean | number | readonly number[] | Result | string | null> = choice({
    array: array(integer({ maximum: 9 }), { minimumItems: 1 }),
    boolean: literal(true, false),
    null: none,
    number: integer({ maximum: 9, minimum: 0 }),
    object: checkResult,
    text: text({ minimumLength: 2 }),
  });

  test.each([[[1, 2]], [true], [null], [4], [{ ok: true, value: 'one' }], ['two']])('accepts %j', (value) => {
    expect(checkEach(value)).toBeNull();
  });

  test.each([
    [[1, 'two'], '[1]', 'a whole number up to 9'],
    [[], '', 'a list of at least 1 items'],
    [10, '', 'a whole number from 0 up to 9'],
    [{ ok: true, value: 1 }, '.value', 'a text'],
    ['a', '', 'a text of at least 2 characters'],
  ])('refuses %j as the choice of its type does', (value, path, expected) => {
    expect(checkEach(value)).toEqual({ expected, path });
  });

  test('says each choice when the value is of another type', () => {
    const names: Check<string | readonly string[]> = choice({ array: array(text()), text: text() });
    expect(names({ one: 1 })).toEqual({ expected: 'a list or a text', path: '' });
    expect(names(null)).toEqual({ expected: 'a list or a text', path: '' });
    expect(names(undefined)).not.toBeNull();
    expect(nullable(names)(null)).toBeNull();
    const whole = object<{ readonly names?: string | readonly string[] }>(
      { names: choice({ array: array(text()), text: text() }) },
      ['names'],
    );
    expect(whole({})).toBeNull();
    expect(whole({ names: 3 })).toEqual({ expected: 'a list or a text', path: '.names' });
    expect(whole({ names: ['one', 3] })).toEqual({ expected: 'a text', path: '.names[1]' });
  });
});

describe('a check of a list', () => {
  test('counts its items', () => {
    const check = array(text(), { maximumItems: 2, minimumItems: 1 });
    expect(check([])).toEqual({ expected: 'a list of at least 1 items', path: '' });
    expect(check(['one'])).toBeNull();
    expect(check(['one', 'two'])).toBeNull();
    expect(check(['one', 'two', 'three'])).toEqual({ expected: 'a list of at most 2 items', path: '' });
    expect(array(text())([])).toBeNull();
  });
});

describe('a check of a type inside itself', () => {
  interface Node {
    readonly children: readonly Node[];
    readonly name: string;
  }
  const checkNode: Check<Node> = object<Node>({ children: array(later(() => checkNode)), name: text() });

  test('goes down to the last one', () => {
    const leaf = { children: [], name: 'leaf' };
    expect(checkNode({ children: [leaf, { children: [leaf], name: 'inner' }], name: 'root' })).toBeNull();
    expect(checkNode({ children: [leaf, { children: [{ ...leaf, name: 1 }], name: 'inner' }], name: 'root' })).toEqual({
      expected: 'a text',
      path: '.children[1].children[0].name',
    });
  });
});

describe('the types', () => {
  test('narrow a union by its boolean', () => {
    const said = (result: Result): string => {
      if (result.ok) {
        return result.value;
      }
      return result.reason;
    };
    expect([said({ ok: true, value: 'one' }), said({ ok: false, reason: 'none' })]).toEqual(['one', 'none']);
  });

  test('refuse a check that stands for another variant or choice, and one that is left out', () => {
    // @ts-expect-error the two are swapped
    const swapped: Check<Result> = flagged('ok', { false: checkGiven, true: checkRefused });
    // @ts-expect-error the variant of false is left out
    const lacking: Check<Result> = flagged('ok', { true: checkGiven });
    // @ts-expect-error the choice of a text checks a number
    const wrong: Check<number | string> = choice({ number: number(), text: number() });
    // @ts-expect-error the choice of a number is left out
    const short: Check<number | string> = choice({ text: text() });
    for (const check of [swapped, lacking, wrong, short]) {
      expect(check(undefined)).not.toBeNull();
    }
  });

  test('refuse a value that no variant has, and a text for a number', () => {
    // @ts-expect-error the state is not one of a provider
    const state: ProviderState = 'asleep';
    expect(checkProviderState(state)).not.toBeNull();
    // @ts-expect-error the share is a number or null
    const wrong: QuotaWindow = { ...window, usedPercent: '42' };
    expect(checkQuotaWindow(wrong)).not.toBeNull();
  });

  test('refuse a switch that leaves a variant out', () => {
    const labelOf = (scope: QuotaWindow['scope']): string => {
      switch (scope) {
        case 'global':
        case 'model':
        case 'provider':
          return scope;
        default:
          // @ts-expect-error `unknown` is left
          return scope satisfies never;
      }
    };
    expect(labelOf('unknown')).toBe('unknown');
  });
});
