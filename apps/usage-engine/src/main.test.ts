import { expect, test } from 'bun:test';
import { LogEnvironmentError } from '@ai-usage/effect-runtime/node';
import { PerfFlagError } from '@ai-usage/report-core/perf-flag';
import { UsageEngineStartupError } from '@ai-usage/usage-engine-runtime';
import { SourceControlStartupError } from '@ai-usage/usage-engine-runtime/source-control';
import { UsageStoreError } from '@ai-usage/usage-store/reader';
import { UsageEngineWriterLockContendedError } from './engine-lock';
import {
  defineUsageEngineComposition,
  usageEngineFailureDiagnostic,
  usageEngineForcedShutdownDiagnostic,
  usageEngineStartupDiagnostic,
  usageEngineStartupFailureKind,
} from './main';
import { UsageEngineCommandError } from './process';

test('keeps runtime composition in the usage-engine app', () => {
  const factory = async () => ({}) as never;
  expect(defineUsageEngineComposition(factory)).toBe(factory);
});

test('production failure diagnostics remain bounded and path-free', () => {
  expect(usageEngineFailureDiagnostic).toBe('Usage engine failed to start or complete its command.');
  expect(usageEngineForcedShutdownDiagnostic).toBe('Usage engine forced shutdown before cleanup was confirmed.');
  expect(usageEngineFailureDiagnostic).not.toContain('/');
  expect(usageEngineForcedShutdownDiagnostic).not.toContain('/');
});

test('classifies startup failures through a closed path-free vocabulary', () => {
  const privateDiagnostic = '/home/operator/usage.sqlite is owned by live PID 4242';

  expect(usageEngineStartupFailureKind(new UsageEngineWriterLockContendedError(privateDiagnostic))).toBe(
    'writer-lock-contended',
  );
  expect(usageEngineStartupFailureKind(new Error(privateDiagnostic))).toBe('startup-failure');
});

test('names the startup phase and only a closed-vocabulary reason, through cleanup aggregation', () => {
  const privatePath = '/home/operator/.config/ai-usage/usage.sqlite';
  const schemaTooNew = new UsageEngineStartupError('store-initialization', {
    cause: new UsageStoreError({
      cause: new Error('schema 99'),
      message: `initializeUsageStore ${privatePath}: schema 99`,
      operation: 'initializeUsageStore',
      reason: 'schema-too-new',
    }),
  });
  const expected = { kind: 'startup-failure', phase: 'store-initialization', reason: 'schema-too-new' } as const;

  expect(usageEngineStartupDiagnostic(schemaTooNew)).toEqual(expected);
  expect(
    usageEngineStartupDiagnostic(new AggregateError([schemaTooNew, new Error(`cleanup ${privatePath}`)], 'x')),
  ).toEqual(expected);
  expect(
    usageEngineStartupDiagnostic(
      new UsageEngineStartupError('writer-lease', {
        cause: new UsageEngineWriterLockContendedError(`${privatePath} is owned by live PID 4242`),
      }),
    ),
  ).toEqual({ kind: 'writer-lock-contended', phase: 'writer-lease' });
  expect(
    usageEngineStartupDiagnostic(
      new UsageEngineStartupError('source-control-start', {
        cause: new SourceControlStartupError({ cause: new SyntaxError(privatePath), reason: 'policy-unreadable' }),
      }),
    ),
  ).toEqual({ kind: 'startup-failure', phase: 'source-control-start', reason: 'policy-unreadable' });
  const plain = usageEngineStartupDiagnostic(
    new UsageEngineStartupError('config-validation', { cause: new Error(privatePath) }),
  );
  expect(plain).toEqual({ kind: 'startup-failure', phase: 'config-validation' });
  expect(usageEngineStartupDiagnostic(new Error(privatePath))).toEqual({ kind: 'startup-failure' });
  expect(usageEngineStartupFailureKind(new AggregateError([schemaTooNew], 'x'))).toBe('startup-failure');

  for (const diagnostic of [
    usageEngineStartupDiagnostic(schemaTooNew),
    plain,
    usageEngineStartupDiagnostic(new Error(privatePath)),
  ]) {
    expect(JSON.stringify(diagnostic)).not.toContain('/');
  }
});

test('names a failure after runtime startup a command failure, with only a closed store reason', () => {
  const privatePath = '/home/operator/.config/ai-usage/usage.sqlite';
  const storeFailure = new UsageStoreError({
    cause: new Error('disk I/O error'),
    message: `quiesceUsageStoreForShutdown ${privatePath} disk I/O error`,
    operation: 'quiesceUsageStoreForShutdown',
    reason: 'storage-failure',
  });
  // The limited run's shape: the runtime's own cleanup aggregate, under the process's failure aggregate.
  const disposal = new AggregateError([storeFailure], `release ${privatePath}`);
  const nested = new UsageEngineCommandError(
    new AggregateError([new Error(privatePath), new AggregateError([disposal], 'cleanup')], 'x'),
  );
  const plain = new UsageEngineCommandError(new Error(privatePath));
  // A reason field that is not a usage store error is not a store reason.
  const lookalike = new UsageEngineCommandError(Object.assign(new Error(privatePath), { reason: 'storage-failure' }));
  const startupInside = new UsageEngineCommandError(
    new UsageEngineStartupError('store-initialization', { cause: storeFailure }),
  );

  expect(usageEngineStartupDiagnostic(new UsageEngineCommandError(disposal))).toEqual({
    kind: 'command-failure',
    reason: 'storage-failure',
  });
  expect(usageEngineStartupDiagnostic(nested)).toEqual({ kind: 'command-failure', reason: 'storage-failure' });
  expect(usageEngineStartupDiagnostic(plain)).toEqual({ kind: 'command-failure' });
  expect(usageEngineStartupDiagnostic(lookalike)).toEqual({ kind: 'command-failure' });
  expect(usageEngineStartupDiagnostic(startupInside)).toEqual({ kind: 'command-failure', reason: 'storage-failure' });
  expect(usageEngineStartupFailureKind(plain)).toBe('command-failure');
  for (const diagnostic of [nested, plain, lookalike].map(usageEngineStartupDiagnostic)) {
    expect(JSON.stringify(diagnostic)).not.toContain('/');
  }
});

test('names an unrecognised AI_USAGE_PERF value with its own closed reason', () => {
  const refused = new PerfFlagError([{ message: 'Expected "1"', path: '' }]);

  expect(usageEngineStartupDiagnostic(refused)).toEqual({ kind: 'startup-failure', reason: 'perf-flag-invalid' });
  expect(usageEngineStartupDiagnostic(new AggregateError([refused], 'x'))).toEqual({
    kind: 'startup-failure',
    reason: 'perf-flag-invalid',
  });
});

test('names each log setting outside its vocabulary with its own closed reason', () => {
  expect(usageEngineStartupDiagnostic(new LogEnvironmentError('LOG_LEVEL', 'x', []))).toEqual({
    kind: 'startup-failure',
    reason: 'log-level-invalid',
  });
  expect(usageEngineStartupDiagnostic(new LogEnvironmentError('LOG_FORMAT', 'x', []))).toEqual({
    kind: 'startup-failure',
    reason: 'log-format-invalid',
  });
  expect(
    usageEngineStartupDiagnostic(new Error('wrapper', { cause: new LogEnvironmentError('AI_USAGE_LOG_DIR', 'x', []) })),
  ).toEqual({
    kind: 'startup-failure',
    reason: 'log-dir-invalid',
  });
});

test('stops at a bounded, cycle-safe cause depth', () => {
  const cyclic = new Error('cyclic');
  Object.defineProperty(cyclic, 'cause', { value: cyclic });
  expect(usageEngineStartupDiagnostic(cyclic)).toEqual({ kind: 'startup-failure' });

  let nested: unknown = new UsageEngineStartupError('recovery', { cause: new Error('deep') });
  for (let depth = 0; depth < 5; depth++) {
    nested = new Error('wrapper', { cause: nested });
  }
  expect(usageEngineStartupDiagnostic(nested)).toEqual({ kind: 'startup-failure' });
});
