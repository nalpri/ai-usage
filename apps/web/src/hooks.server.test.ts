import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { PerfFlagError } from '@ai-usage/report-core/perf-flag';
import { init } from './hooks.server.ts';

describe('server init hook', () => {
  let previousPerf: string | undefined;

  beforeEach(() => {
    previousPerf = process.env.AI_USAGE_PERF;
  });

  afterEach(() => {
    if (previousPerf === undefined) {
      delete process.env.AI_USAGE_PERF;
    } else {
      process.env.AI_USAGE_PERF = previousPerf;
    }
  });

  test('refuses to start with the typed flag error when AI_USAGE_PERF holds an unrecognised value', async () => {
    process.env.AI_USAGE_PERF = 'yes';

    await expect(Promise.resolve().then(init)).rejects.toThrow(PerfFlagError);
  });

  test('starts when AI_USAGE_PERF is unset or holds an accepted value', async () => {
    for (const value of [undefined, '', '0', 'false', '1', 'true']) {
      if (value === undefined) {
        delete process.env.AI_USAGE_PERF;
      } else {
        process.env.AI_USAGE_PERF = value;
      }
      await expect(Promise.resolve().then(init)).resolves.toBeUndefined();
    }
  });
});
