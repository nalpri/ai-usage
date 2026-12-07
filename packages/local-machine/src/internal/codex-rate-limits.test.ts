import { describe, expect, test } from 'bun:test';
import { decodeCodexRateLimitLine, decodeCodexRateLimitRecord } from './codex-history';

const TIMESTAMP = '2026-01-02T03:04:05.000Z';
const LIMITS = { primary: { used_percent: 12, window_minutes: 300 } };

const record = (payload: unknown, timestamp: unknown = TIMESTAMP) => ({ payload, timestamp, type: 'event_msg' });

describe('decodeCodexRateLimitRecord', () => {
  test('accepts every shape either Codex rate-limit reader accepted', () => {
    const expected = { observedAt: new Date(TIMESTAMP), rateLimits: LIMITS };
    // The quota backfill's shapes: a token count with its limits, at the top or under `info`.
    expect(decodeCodexRateLimitRecord(record({ rate_limits: LIMITS, type: 'token_count' }))).toEqual(expected);
    expect(decodeCodexRateLimitRecord(record({ info: { rate_limits: LIMITS }, type: 'token_count' }))).toEqual(
      expected,
    );
    // The latest-status reader's shapes: any payload type, and a numeric timestamp.
    expect(decodeCodexRateLimitRecord(record({ rate_limits: LIMITS, type: 'other_event' }))).toEqual(expected);
    expect(decodeCodexRateLimitRecord(record({ rate_limits: LIMITS }, Date.parse(TIMESTAMP)))).toEqual(expected);
  });

  test('takes the top-level limits over the ones under info, and info when the top level is not an object', () => {
    const info = { secondary: { used_percent: 1 } };
    expect(decodeCodexRateLimitRecord(record({ info: { rate_limits: info }, rate_limits: LIMITS }))?.rateLimits).toBe(
      LIMITS,
    );
    for (const topLevel of [null, 'limits', 3, [LIMITS]]) {
      expect(
        decodeCodexRateLimitRecord(record({ info: { rate_limits: info }, rate_limits: topLevel }))?.rateLimits,
      ).toBe(info);
    }
  });

  test('rejects a missing or unreadable timestamp, limits that are not an object, and a record without a payload', () => {
    expect(decodeCodexRateLimitRecord({ payload: { rate_limits: LIMITS } })).toBeNull();
    for (const timestamp of [null, 'not a date', Number.NaN, Number.POSITIVE_INFINITY, {}, 9e15]) {
      expect(decodeCodexRateLimitRecord(record({ rate_limits: LIMITS }, timestamp))).toBeNull();
    }
    for (const limits of [undefined, null, 'limits', 7, [LIMITS]]) {
      expect(decodeCodexRateLimitRecord(record({ info: { rate_limits: limits }, rate_limits: limits }))).toBeNull();
    }
    for (const value of [null, undefined, 'line', 4, [], { timestamp: TIMESTAMP }, record('payload'), record([])]) {
      expect(decodeCodexRateLimitRecord(value)).toBeNull();
    }
  });
});

describe('decodeCodexRateLimitLine', () => {
  test('decodes a raw line the way the record decoder does, and malformed or unrelated lines as nothing', () => {
    const line = JSON.stringify(record({ rate_limits: LIMITS, type: 'token_count' }));
    expect(decodeCodexRateLimitLine(line)).toEqual({ observedAt: new Date(TIMESTAMP), rateLimits: LIMITS });
    expect(decodeCodexRateLimitLine(`${line.slice(0, -1)}`)).toBeNull();
    expect(decodeCodexRateLimitLine(JSON.stringify(record({ type: 'token_count' })))).toBeNull();
    expect(decodeCodexRateLimitLine('')).toBeNull();
  });

  test('never refuses a line the record decoder accepts, whichever key character the line escapes', () => {
    const key = 'rate_limits';
    const jsonEscape = (char: string, upperCase: boolean) => {
      const hex = char.charCodeAt(0).toString(16).padStart(4, '0');
      return `${String.fromCharCode(92)}u${upperCase ? hex.toUpperCase() : hex}`;
    };
    const records = [
      record({ rate_limits: LIMITS, type: 'token_count' }),
      record({ info: { rate_limits: LIMITS }, type: 'token_count' }),
    ];
    for (const value of records) {
      const line = JSON.stringify(value);
      for (const [index, char] of [...key].entries()) {
        for (const upperCase of [false, true]) {
          const escaped = `${key.slice(0, index)}${jsonEscape(char, upperCase)}${key.slice(index + 1)}`;
          const spelled = line.replace(`"${key}"`, `"${escaped}"`);
          expect(spelled).not.toContain(key);
          expect(decodeCodexRateLimitLine(spelled)).toEqual(decodeCodexRateLimitRecord(JSON.parse(spelled)));
          expect(decodeCodexRateLimitLine(spelled)).not.toBeNull();
        }
      }
    }
  });
});
