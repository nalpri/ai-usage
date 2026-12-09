import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { LogEnvironmentError } from '@ai-usage/effect-runtime/node';
import { PerfFlagError } from '@ai-usage/report-core/perf-flag';
import { init } from './hooks.server.ts';

const STARTUP_VARIABLES = ['AI_USAGE_PERF', 'LOG_LEVEL', 'LOG_FORMAT', 'AI_USAGE_LOG_DIR'] as const;
type StartupVariable = (typeof STARTUP_VARIABLES)[number];

const setVariable = (variable: StartupVariable, value: string | undefined): void => {
  if (value === undefined) {
    delete process.env[variable];
  } else {
    process.env[variable] = value;
  }
};

describe('server init hook', () => {
  let previous: Partial<Record<StartupVariable, string | undefined>> = {};

  beforeEach(() => {
    previous = {};
    for (const variable of STARTUP_VARIABLES) {
      previous[variable] = process.env[variable];
      delete process.env[variable];
    }
  });

  afterEach(() => {
    for (const variable of STARTUP_VARIABLES) {
      setVariable(variable, previous[variable]);
    }
  });

  test('refuses to start with the typed flag error when AI_USAGE_PERF holds an unrecognised value', async () => {
    process.env.AI_USAGE_PERF = 'yes';

    await expect(Promise.resolve().then(init)).rejects.toThrow(PerfFlagError);
  });

  test('starts when AI_USAGE_PERF is unset or holds an accepted value', async () => {
    for (const value of [undefined, '', '0', 'false', '1', 'true']) {
      setVariable('AI_USAGE_PERF', value);
      await expect(Promise.resolve().then(init)).resolves.toBeUndefined();
    }
  });

  test.each([
    ['LOG_LEVEL', 'verbose-sentinel-value'],
    ['LOG_FORMAT', 'pretty-sentinel-value'],
    ['AI_USAGE_LOG_DIR', 'relative-sentinel-value/logs'],
  ] as const)('refuses to start with the typed log error when %s holds a refused value', async (variable, value) => {
    process.env[variable] = value;

    const failure: unknown = await Promise.resolve()
      .then(init)
      .then(
        () => undefined,
        (error: unknown) => error,
      );

    expect(failure).toBeInstanceOf(LogEnvironmentError);
    expect(failure).toMatchObject({ variable });
    expect(String((failure as Error).message)).toContain(variable);
    expect(JSON.stringify(failure)).not.toContain('sentinel');
    expect(String((failure as Error).message)).not.toContain('sentinel');
  });

  test('starts when the log settings are unset or hold accepted values', async () => {
    await expect(Promise.resolve().then(init)).resolves.toBeUndefined();

    process.env.LOG_LEVEL = 'warn';
    process.env.LOG_FORMAT = 'pretty';
    process.env.AI_USAGE_LOG_DIR = '/absolute/log/directory';
    await expect(Promise.resolve().then(init)).resolves.toBeUndefined();
  });
});
