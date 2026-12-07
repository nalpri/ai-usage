import { describe, expect, test } from 'bun:test';
import { PerfFlagError, perfEnabled } from './perf-flag';

const caughtFrom = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    return error;
  }
};

describe('perfEnabled', () => {
  test.each(['1', 'true'])('is on when AI_USAGE_PERF is %p', (value) => {
    expect(perfEnabled({ AI_USAGE_PERF: value })).toBe(true);
  });

  test.each(['', '0', 'false'])('is off when AI_USAGE_PERF is %p', (value) => {
    expect(perfEnabled({ AI_USAGE_PERF: value })).toBe(false);
  });

  test('is off when AI_USAGE_PERF is absent', () => {
    expect(perfEnabled({})).toBe(false);
    expect(perfEnabled({ AI_USAGE_PERF: undefined })).toBe(false);
  });

  test('ignores every other variable', () => {
    expect(perfEnabled({ AI_USAGE_PERF_EXTRA: '1', PERF: 'true' })).toBe(false);
  });

  test.each(['yes', 'TRUE', ' 1', '1 ', '2', 'on'])(
    'rejects AI_USAGE_PERF=%p with a typed error naming the variable',
    (value) => {
      const error = caughtFrom(() => perfEnabled({ AI_USAGE_PERF: value }));
      expect(error).toBeInstanceOf(PerfFlagError);
      if (!(error instanceof PerfFlagError)) {
        return;
      }
      expect(error.name).toBe('PerfFlagError');
      expect(error.variable).toBe('AI_USAGE_PERF');
      expect(error.message).toContain('AI_USAGE_PERF');
      expect(error.issues.length).toBeGreaterThan(0);
    },
  );

  test('never carries the rejected value in its message or issues', () => {
    const value = 'sk-not-a-real-token-4f2c9a';
    const error = caughtFrom(() => perfEnabled({ AI_USAGE_PERF: value }));
    expect(error).toBeInstanceOf(PerfFlagError);
    if (!(error instanceof PerfFlagError)) {
      return;
    }
    expect(JSON.stringify({ issues: error.issues, message: error.message, stack: error.stack })).not.toContain(value);
  });
});
