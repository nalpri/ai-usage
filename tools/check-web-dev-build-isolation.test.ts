import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  assertDirectoryIdentitiesPreserved,
  captureBoundedStream,
  createWebBuildIsolationEnvironment,
  formatIsolationFailure,
  isIsolationReportResponse,
  measureOperationDuration,
  snapshotDirectoryIdentities,
} from './check-web-dev-build-isolation';

const fixtures: string[] = [];

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((fixture) => rm(fixture, { force: true, recursive: true })));
});

const createFixture = async (): Promise<string> => {
  const fixture = await mkdtemp(path.join(tmpdir(), 'plan052-web-build-isolation-unit-'));
  fixtures.push(fixture);
  return fixture;
};

/** Pin a stack so the formatted failure does not depend on where the test constructs its errors. */
const withStack = <Failure extends Error>(failure: Failure, stack: string): Failure => {
  failure.stack = stack;
  return failure;
};

describe('web dev/build isolation helpers', () => {
  test('accepts only a successful server-rendered report waiting for its browser fixture', () => {
    const report = '<main data-route-shell="report"><section data-report-pending></section></main>';
    expect(isIsolationReportResponse(200, report)).toBe(true);
    expect(isIsolationReportResponse(503, report)).toBe(false);
    expect(isIsolationReportResponse(200, '<main data-route-shell="report"></main>')).toBe(false);
    expect(isIsolationReportResponse(200, '<section data-report-pending></section>')).toBe(false);
    expect(isIsolationReportResponse(200, report.replace('pending', 'unavailable'))).toBe(false);
    expect(isIsolationReportResponse(200, report.replace('pending', 'overview'))).toBe(false);
  });

  test('measures only the awaited readiness operation and returns its value', async () => {
    const clockSamples = [120, 475];
    let operationCalls = 0;
    const measurement = await measureOperationDuration(
      () => {
        operationCalls += 1;
        return Promise.resolve('ready');
      },
      () => clockSamples.shift() ?? Number.NaN,
    );

    expect(measurement).toEqual({ durationMs: 355, value: 'ready' });
    expect(operationCalls).toBe(1);
    expect(clockSamples).toEqual([]);
  });

  test('retains build-time log messages after startup exceeds the capture budget', async () => {
    let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        streamController = controller;
      },
    });
    const captured = captureBoundedStream(stream);
    streamController?.enqueue(new Uint8Array(140 * 1024).fill(65));
    await Bun.sleep(0);
    const buildStartedAt = captured.position();
    streamController?.enqueue(new TextEncoder().encode('hmr update after capped startup logs\n'));
    streamController?.close();
    await captured.done;

    expect(captured.textSince(buildStartedAt)).toContain('hmr update after capped startup logs');
  });

  test('rejects and cancels a stream at its hard total-output budget', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        controller.enqueue(new Uint8Array(5));
      },
    });
    const captured = captureBoundedStream(stream, { maximumRetainedBytes: 4, maximumTotalBytes: 4 });

    await expect(captured.done).rejects.toThrow('4-byte budget');
  });

  test('requires every recorded dev output inode while allowing new output', async () => {
    const fixture = await createFixture();
    const retainedFile = path.join(fixture, 'generated', 'server.js');
    const replacedFile = path.join(fixture, 'vite', 'cache.bin');
    await Promise.all([mkdir(path.dirname(retainedFile), { recursive: true }), mkdir(path.dirname(replacedFile))]);
    await Promise.all([writeFile(retainedFile, 'server\n'), writeFile(replacedFile, 'cache\n')]);
    const before = await snapshotDirectoryIdentities(fixture);

    await writeFile(path.join(fixture, 'added.txt'), 'allowed\n');
    expect(await assertDirectoryIdentitiesPreserved(fixture, before)).toEqual({ checkedFiles: 2 });

    await rename(replacedFile, `${replacedFile}.old`);
    await writeFile(replacedFile, 'replacement\n');
    await expect(assertDirectoryIdentitiesPreserved(fixture, before)).rejects.toThrow('vite/cache.bin');
  });

  test('constructs an isolated child environment without unrelated inherited values', async () => {
    const fixture = await createFixture();
    const environment = createWebBuildIsolationEnvironment({
      inheritedEnvironment: {
        AWS_SECRET_ACCESS_KEY: 'must-not-pass-through',
        PATH: '/synthetic/bin',
        PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: '/synthetic/chrome',
      },
      repositoryDirectory: '/synthetic/repository',
      runtimeRoot: fixture,
      useE2eAdapters: true,
    });

    expect(environment).toMatchObject({
      AI_USAGE_LOG_DIR: path.join(fixture, 'logs'),
      AI_USAGE_ROOT_DIR: '/synthetic/repository',
      AI_USAGE_SVELTEKIT_PHASE: 'dev',
      HOME: path.join(fixture, 'home'),
      PATH: '/synthetic/bin',
      PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: '/synthetic/chrome',
      TMPDIR: path.join(fixture, 'tmp'),
      VITE_AI_USAGE_DEMO: '0',
      VITE_AI_USAGE_E2E: '1',
      XDG_CACHE_HOME: path.join(fixture, 'cache'),
      XDG_CONFIG_HOME: path.join(fixture, 'config'),
      XDG_DATA_HOME: path.join(fixture, 'data'),
    });
    expect(environment.AWS_SECRET_ACCESS_KEY).toBeUndefined();
  });

  test('prints every aggregated error and nested cause beneath the failure that carries it', () => {
    const refused = withStack(new Error('connect ECONNREFUSED'), 'Error: connect ECONNREFUSED\n    at connect');
    const readiness = withStack(
      new Error('The dev server never became ready.', { cause: refused }),
      'Error: The dev server never became ready.\n    at waitForReady',
    );
    const cleanup = withStack(
      new AggregateError(['process group 42 survived SIGKILL'], 'Cleanup failed.'),
      'AggregateError: Cleanup failed.\n    at cleanup',
    );
    const failure = withStack(
      new AggregateError([readiness, cleanup], 'The dev/build isolation check failed.'),
      'AggregateError: The dev/build isolation check failed.\n    at runWebDevBuildIsolationCheck',
    );

    expect(formatIsolationFailure(failure)).toBe(
      [
        'AggregateError: The dev/build isolation check failed.',
        '    at runWebDevBuildIsolationCheck',
        '  errors[0]: Error: The dev server never became ready.',
        '      at waitForReady',
        '    cause: Error: connect ECONNREFUSED',
        '        at connect',
        '  errors[1]: AggregateError: Cleanup failed.',
        '      at cleanup',
        '    errors[0]: process group 42 survived SIGKILL',
      ].join('\n'),
    );
    expect(formatIsolationFailure('interrupted')).toBe('interrupted');
  });

  test('stops at a nested failure that refers back to one being printed', () => {
    const failure = withStack(new Error('loop'), 'Error: loop');
    failure.cause = withStack(new AggregateError([failure], 'wrapper'), 'AggregateError: wrapper');

    expect(formatIsolationFailure(failure)).toBe(
      ['Error: loop', '  cause: AggregateError: wrapper', '    errors[0]: [circular reference]'].join('\n'),
    );
  });
});
