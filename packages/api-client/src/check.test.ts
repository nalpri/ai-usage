import { describe, expect, test } from 'bun:test';
import {
  checkProviderState,
  checkQuotaWindow,
  checkRefused403,
  checkResetAnnouncements,
  type ProviderState,
  type QuotaWindow,
} from '../generated/schemas';
import { array, integer, type Mismatch, number, text } from './check';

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

describe('the types', () => {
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
