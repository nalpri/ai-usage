import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { collectionSourceDefinitions } from '@ai-usage/report-core/source-control';
import {
  parseUsageEngineCommandCompletion,
  USAGE_ENGINE_PROTOCOL_VERSION,
  type UsageEngineStatus,
} from '@ai-usage/usage-engine-control';
import { type UsageEngineControlClient, UsageEngineControlError } from '@ai-usage/usage-engine-control/client';
import { usageEngineCommandCompletionCeilingMs } from '@ai-usage/usage-engine-control/completion';
import { usageEngineTargetIdFor } from '@ai-usage/usage-engine-control/node';
import { USAGE_ENGINE_STARTUP_DIAGNOSTIC_MAX_LENGTH } from '@ai-usage/usage-engine-control/startup-diagnostic';
import { USAGE_STORE_SCHEMA_VERSION } from '@ai-usage/usage-store/reader';
import {
  type CliUsageEngineExecution,
  createCliUsageEngine,
  createLiveCliUsageEngine,
  createStartupDiagnosticWatcher,
} from './usage-engine';
import type { CliUsagePaths } from './usage-paths';

const status = {
  currentPublication: { publishedAt: '2026-07-30T10:00:00.000Z', revision: 'revision-a' },
  instanceId: 'engine-a',
  readiness: 'ready',
  storeSchemaVersion: USAGE_STORE_SCHEMA_VERSION,
} as UsageEngineStatus;

const control = {
  getStatus: () => Promise.resolve(status),
} as UsageEngineControlClient;

const execution = (mode: CliUsageEngineExecution['mode']): CliUsageEngineExecution => ({
  completion: parseUsageEngineCommandCompletion({
    command: 'publish',
    commandId: 'command-a',
    completedAt: '2026-07-30T10:00:01.000Z',
    output: {
      kind: 'publication',
      publication: {
        publishedAt: '2026-07-30T10:00:00.000Z',
        revision: 'revision-a',
      },
    },
    state: 'succeeded',
  }),
  mode,
});

test('uses a valid daemon and never launches a second writer', async () => {
  let foregroundCalls = 0;
  const engine = createCliUsageEngine({
    executeDaemon: () => Promise.resolve(execution('daemon')),
    launchForeground: () => {
      foregroundCalls += 1;
      return Promise.resolve(execution('foreground'));
    },
    resolveDaemon: () => Promise.resolve({ control, kind: 'available' }),
  });

  expect((await engine.execute({ command: 'publish' })).mode).toBe('daemon');
  expect(foregroundCalls).toBe(0);
});

test('uses foreground only when no daemon is initially available', async () => {
  const engine = createCliUsageEngine({
    executeDaemon: () => Promise.reject(new Error('daemon should not execute')),
    launchForeground: () => Promise.resolve(execution('foreground')),
    resolveDaemon: () => Promise.resolve({ kind: 'absent' }),
  });

  expect((await engine.execute({ command: 'publish' })).mode).toBe('foreground');
});

test('fails a mismatched live daemon without a foreground fallback', async () => {
  let foregroundCalls = 0;
  const mismatched = {
    ...control,
    getStatus: () => Promise.reject(new UsageEngineControlError('protocol-mismatch', 'status', 'synthetic mismatch')),
  } as UsageEngineControlClient;
  const engine = createCliUsageEngine({
    executeDaemon: () => Promise.reject(new Error('daemon should not execute')),
    launchForeground: () => {
      foregroundCalls += 1;
      return Promise.resolve(execution('foreground'));
    },
    resolveDaemon: () => Promise.resolve({ control: mismatched, kind: 'available' }),
  });

  await expect(engine.execute({ command: 'publish' })).rejects.toMatchObject({ code: 'protocol-mismatch' });
  expect(foregroundCalls).toBe(0);
});

test('recovers a stale valid rendezvous through the foreground writer lock', async () => {
  const stale = {
    ...control,
    getStatus: () => Promise.reject(new UsageEngineControlError('transport-failed', 'status', 'stale endpoint')),
  } as UsageEngineControlClient;
  const engine = createCliUsageEngine({
    executeDaemon: () => Promise.reject(new Error('daemon should not execute')),
    launchForeground: () => Promise.resolve(execution('foreground')),
    resolveDaemon: () => Promise.resolve({ control: stale, kind: 'available' }),
  });

  expect((await engine.execute({ command: 'publish' })).mode).toBe('foreground');
});

const createForegroundFixture = async (): Promise<{
  readonly paths: CliUsagePaths;
  readonly root: string;
}> => {
  const root = await mkdtemp(path.join(tmpdir(), 'plan052-cli-foreground-'));
  const homeDirectory = path.join(root, 'home');
  const stateDirectory = path.join(root, 'state');
  const temporaryRoot = path.join(root, 'tmp');
  await Promise.all([
    mkdir(homeDirectory, { mode: 0o700, recursive: true }),
    mkdir(temporaryRoot, { mode: 0o700, recursive: true }),
  ]);
  return {
    paths: {
      configCwd: root,
      databasePath: path.join(root, 'store', 'usage.sqlite'),
      homeDirectory,
      operatorCwd: root,
      stateDirectory,
      temporaryRoot,
    },
    root,
  };
};

const foregroundStatus = {
  currentPublication: { publishedAt: '2026-07-30T10:00:00.000Z', revision: 'revision-a' },
  degradedReason: null,
  generatedAt: '2026-07-30T10:00:01.000Z',
  generation: 0,
  instanceId: '11111111-1111-4111-8111-111111111111',
  protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
  readiness: 'ready',
  sourceControl: {
    generatedAt: '2026-07-30T10:00:01.000Z',
    generation: 0,
    instanceId: '11111111-1111-4111-8111-111111111111',
    publication: {
      acknowledgedRequestGeneration: 0,
      dirty: false,
      dirtyGeneration: 0,
      lastOutcome: 'success',
      lastPublishedAt: '2026-07-30T10:00:00.000Z',
      pendingDemand: false,
      publishedGeneration: 0,
      queued: false,
      requestedGeneration: 0,
      revision: 'revision-a',
      rtkCompletedGeneration: 0,
      rtkRequiredGeneration: 0,
      running: false,
    },
    queueDepth: 0,
    runningCount: 0,
    sources: collectionSourceDefinitions.map((definition) => ({
      availability: 'not-detected',
      cadenceMs: definition.cadenceMs,
      id: definition.id,
      label: definition.label,
      lastOutcome: 'not-run',
      lifecycle: 'dormant',
      policy: definition.defaultEnabled ? 'enabled' : 'disabled',
      reason: { code: definition.defaultEnabled ? 'input-missing' : 'policy-disabled' },
      warnings: [],
    })),
  },
  storeSchemaVersion: USAGE_STORE_SCHEMA_VERSION,
} as const;

test('fails closed when a rendezvous targets another database or config root', async () => {
  const fixture = await createForegroundFixture();
  try {
    await mkdir(fixture.paths.stateDirectory, { mode: 0o700 });
    await writeFile(
      path.join(fixture.paths.stateDirectory, 'rendezvous.json'),
      `${JSON.stringify({
        instanceId: '11111111-1111-4111-8111-111111111111',
        port: 41_052,
        protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
        targetId: usageEngineTargetIdFor(fixture.paths),
        token: 'fixture-token-with-at-least-thirty-two-bytes',
      })}\n`,
      { mode: 0o600 },
    );

    for (const paths of [
      { ...fixture.paths, databasePath: `${fixture.paths.databasePath}.other` },
      { ...fixture.paths, configCwd: path.join(fixture.root, 'other-config') },
    ]) {
      const engine = createLiveCliUsageEngine({
        engineEntrypoint: path.join(fixture.root, 'must-not-start.ts'),
        paths,
      });
      await expect(engine.execute({ command: 'publish' })).rejects.toMatchObject({
        code: 'protocol-mismatch',
        message: 'Usage engine target mismatch.',
      });
    }
    await expect(Bun.file(path.join(fixture.root, 'must-not-start.ts')).exists()).resolves.toBe(false);
  } finally {
    await rm(fixture.root, { force: true, recursive: true });
  }
});

test('bounds foreground cancellation and reaps a child that ignores graceful signals', async () => {
  const fixture = await createForegroundFixture();
  const entrypoint = path.join(fixture.root, 'non-cooperative-engine.ts');
  const pidPath = path.join(fixture.root, 'foreground.pid');
  await writeFile(
    entrypoint,
    `
process.on('SIGINT', () => undefined);
process.on('SIGTERM', () => undefined);
await Bun.write(${JSON.stringify(pidPath)}, String(process.pid));
setInterval(() => undefined, 1000);
`,
  );
  const controller = new AbortController();
  const engine = createLiveCliUsageEngine({
    engineEntrypoint: entrypoint,
    foregroundTerminationGraceMs: 10,
    paths: fixture.paths,
    writeDiagnostics: () => Promise.resolve(),
  });
  const publishExecution = engine.execute({ command: 'publish' }, { signal: controller.signal });
  let pid: number | undefined;
  try {
    for (let attempt = 0; attempt < 200; attempt++) {
      if (await Bun.file(pidPath).exists()) {
        pid = Number(await Bun.file(pidPath).text());
        break;
      }
      await Bun.sleep(5);
    }
    if (pid === undefined || !Number.isSafeInteger(pid)) {
      throw new Error('Foreground child did not publish its isolated PID fixture.');
    }
    const childPid = pid;

    controller.abort();
    const outcome = await Promise.race([
      publishExecution.then(
        () => ({ kind: 'resolved' as const }),
        (error: unknown) => ({ error, kind: 'rejected' as const }),
      ),
      Bun.sleep(500).then(() => ({ kind: 'timed-out' as const })),
    ]);
    if (outcome.kind === 'timed-out') {
      process.kill(childPid, 'SIGKILL');
      await publishExecution.catch(() => undefined);
    }
    expect(outcome).toMatchObject({ error: { code: 'aborted' }, kind: 'rejected' });

    let childAlive = true;
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        process.kill(childPid, 0);
      } catch {
        childAlive = false;
        break;
      }
      await Bun.sleep(5);
    }
    expect(childAlive).toBe(false);

    await writeFile(
      entrypoint,
      `
const request = JSON.parse(Bun.argv.at(-1) ?? '{}');
process.stdout.write(JSON.stringify({
  completion: {
    command: request.command.command,
    commandId: request.commandId,
    completedAt: '2026-07-30T10:00:02.000Z',
    output: {
      kind: 'publication',
      publication: { publishedAt: '2026-07-30T10:00:00.000Z', revision: 'revision-a' },
    },
    state: 'succeeded',
  },
  instanceId: ${JSON.stringify(foregroundStatus.instanceId)},
  kind: 'command-completed',
  protocolVersion: ${USAGE_ENGINE_PROTOCOL_VERSION},
  status: ${JSON.stringify(foregroundStatus)},
}));
`,
    );
    expect((await engine.execute({ command: 'publish' })).mode).toBe('foreground');
  } finally {
    if (pid !== undefined) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // The expected path already reaped the isolated fixture process.
      }
    }
    await rm(fixture.root, { force: true, recursive: true });
  }
});

test('times out and reaps a foreground command that never completes', async () => {
  const fixture = await createForegroundFixture();
  const entrypoint = path.join(fixture.root, 'stalled-engine.ts');
  const pidPath = path.join(fixture.root, 'stalled.pid');
  const signalsPath = path.join(fixture.root, 'stalled.signals');
  // The pid file is written only after both handlers are installed, so a deadline ended after it
  // exists always meets a child that ignores SIGTERM and has to be escalated to SIGKILL. Each handler
  // records its signal first, so the test sees that the graceful signal came before the kill.
  await writeFile(
    entrypoint,
    `
import { appendFileSync } from 'node:fs';
process.on('SIGINT', () => appendFileSync(${JSON.stringify(signalsPath)}, 'SIGINT\\n'));
process.on('SIGTERM', () => appendFileSync(${JSON.stringify(signalsPath)}, 'SIGTERM\\n'));
await Bun.write(${JSON.stringify(pidPath)}, String(process.pid));
setInterval(() => undefined, 1000);
`,
  );
  let endDeadline: () => void = () => undefined;
  const deadlinePassed = new Promise<void>((resolve) => {
    endDeadline = resolve;
  });
  const engine = createLiveCliUsageEngine({
    engineEntrypoint: entrypoint,
    foregroundDeadlineWait: () => deadlinePassed,
    // Long enough for the idle child to run its SIGTERM handler before the escalation; only a
    // regression that skips the graceful signal can leave the record empty.
    foregroundTerminationGraceMs: 500,
    paths: fixture.paths,
    writeDiagnostics: () => Promise.resolve(),
  });
  let childPid: number | undefined;
  try {
    // Observed from the start, so an early settlement is an assertion failure, not an unhandled rejection.
    let outcomeSettled = false;
    const outcome = engine.execute({ command: 'publish' }).then(
      () => {
        outcomeSettled = true;
        return { kind: 'resolved' as const };
      },
      (error: unknown) => {
        outcomeSettled = true;
        return { error, kind: 'rejected' as const };
      },
    );
    for (let attempt = 0; attempt < 400 && !outcomeSettled && childPid === undefined; attempt++) {
      const written = (await Bun.file(pidPath).exists()) ? Number(await Bun.file(pidPath).text()) : Number.NaN;
      if (Number.isSafeInteger(written) && written > 0) {
        childPid = written;
      } else {
        await Bun.sleep(5);
      }
    }
    expect(outcomeSettled).toBe(false);
    expect(childPid).toBeInteger();
    const pid = childPid as number;

    endDeadline();
    const settled = await Promise.race([outcome, Bun.sleep(2500).then(() => ({ kind: 'unsettled' as const }))]);
    expect(settled).toMatchObject({ error: { code: 'timeout' }, kind: 'rejected' });
    // The engine reports the timeout only after it has reaped the child: no polling here.
    expect(() => process.kill(pid, 0)).toThrow();
    // The deadline sent the graceful SIGTERM first; the child ignored it and was escalated to SIGKILL.
    expect(await Bun.file(signalsPath).exists()).toBe(true);
    expect(await Bun.file(signalsPath).text()).toBe('SIGTERM\n');
  } finally {
    // Ends the deadline on every exit path, so the engine reaps a child whose pid was never read.
    endDeadline();
    if (childPid !== undefined) {
      try {
        process.kill(childPid, 'SIGKILL');
      } catch {
        // The deadline path already reaped the isolated fixture process.
      }
    }
    await rm(fixture.root, { force: true, recursive: true });
  }
});

test('times out a foreground command on the default deadline timer', async () => {
  const fixture = await createForegroundFixture();
  const entrypoint = path.join(fixture.root, 'idle-engine.ts');
  // No signal handler: whenever the deadline lands, the default SIGTERM action ends this child.
  await writeFile(entrypoint, 'setInterval(() => undefined, 1000);\n');
  try {
    const engine = createLiveCliUsageEngine({
      engineEntrypoint: entrypoint,
      foregroundDeadlineMs: 20,
      paths: fixture.paths,
      writeDiagnostics: () => Promise.resolve(),
    });

    await expect(engine.execute({ command: 'publish' })).rejects.toMatchObject({ code: 'timeout' });
  } finally {
    await rm(fixture.root, { force: true, recursive: true });
  }
});

test('drains large foreground diagnostics before accepting the bounded control outcome', async () => {
  const fixture = await createForegroundFixture();
  const entrypoint = path.join(fixture.root, 'fake-engine.ts');
  const diagnosticBytes = 1024 * 1024 + 17;
  const script = `
const request = JSON.parse(Bun.argv.at(-1) ?? '{}');
await new Promise((resolve, reject) => {
  process.stderr.write('x'.repeat(${diagnosticBytes}), (error) => error ? reject(error) : resolve());
});
process.stdout.write(JSON.stringify({
  completion: {
    command: request.command.command,
    commandId: request.commandId,
    completedAt: '2026-07-30T10:00:02.000Z',
    output: {
      kind: 'publication',
      publication: {
        publishedAt: '2026-07-30T10:00:00.000Z',
        revision: 'revision-a',
      },
    },
    state: 'succeeded',
  },
  instanceId: ${JSON.stringify(foregroundStatus.instanceId)},
  kind: 'command-completed',
  protocolVersion: ${USAGE_ENGINE_PROTOCOL_VERSION},
  status: ${JSON.stringify(foregroundStatus)},
}));
`;
  await writeFile(entrypoint, script);
  let drainedBytes = 0;
  try {
    const engine = createLiveCliUsageEngine({
      engineEntrypoint: entrypoint,
      paths: fixture.paths,
      writeDiagnostics: (bytes) => {
        drainedBytes += bytes.byteLength;
        return Promise.resolve();
      },
    });

    expect((await engine.execute({ command: 'publish' })).mode).toBe('foreground');
    expect(drainedBytes).toBe(diagnosticBytes);
  } finally {
    await rm(fixture.root, { force: true, recursive: true });
  }
});

test('bounds an injected foreground deadline by the completion ceiling of each command', async () => {
  const fixture = await createForegroundFixture();
  const entrypoint = path.join(fixture.root, 'launched-engine.ts');
  const launchedPath = path.join(fixture.root, 'launched');
  await writeFile(entrypoint, `await Bun.write(${JSON.stringify(launchedPath)}, 'launched');\nprocess.exit(7);\n`);
  try {
    const collection = { command: 'run-source', sourceId: 'claude.sessions' } as const;
    const engine = createLiveCliUsageEngine({
      engineEntrypoint: entrypoint,
      foregroundDeadlineMs: usageEngineCommandCompletionCeilingMs(collection),
      paths: fixture.paths,
      writeDiagnostics: () => Promise.resolve(),
    });

    // Accepted for a collection: the engine is launched (and here fails as a crash does).
    await expect(engine.execute(collection)).rejects.toMatchObject({ code: 'engine-unavailable' });
    expect(await Bun.file(launchedPath).exists()).toBe(true);
    await rm(launchedPath);

    // Refused for any other command, before an engine is launched.
    await expect(engine.execute({ command: 'publish' })).rejects.toMatchObject({ code: 'command-rejected' });
    expect(await Bun.file(launchedPath).exists()).toBe(false);
    expect(() => createLiveCliUsageEngine({ foregroundDeadlineMs: 0, paths: fixture.paths })).toThrow(
      'foreground deadline',
    );
  } finally {
    await rm(fixture.root, { force: true, recursive: true });
  }
});

test('maps a foreground process crash without a control outcome to engine unavailable', async () => {
  const fixture = await createForegroundFixture();
  const entrypoint = path.join(fixture.root, 'failed-engine.ts');
  await writeFile(entrypoint, "process.stderr.write('synthetic engine failure\\n');\nprocess.exit(7);\n");
  let diagnostics = '';
  try {
    const engine = createLiveCliUsageEngine({
      engineEntrypoint: entrypoint,
      paths: fixture.paths,
      writeDiagnostics: (bytes) => {
        diagnostics += new TextDecoder().decode(bytes);
        return Promise.resolve();
      },
    });

    await expect(engine.execute({ command: 'publish' })).rejects.toMatchObject({ code: 'engine-unavailable' });
    expect(diagnostics).toBe('synthetic engine failure\n');
  } finally {
    await rm(fixture.root, { force: true, recursive: true });
  }
});

const UNCHANGED_FOREGROUND_FAILURE = 'Usage engine foreground process failed.';

/**
 * Runs a fake engine whose body writes `stderrWrites` (each awaited, so each is its own chunk), then
 * prints `stdout` and exits with `exitCode`; returns the foreground error and the diagnostics drained.
 */
const foregroundFailureOf = async (input: {
  readonly exitCode: number;
  readonly stderrWrites: readonly string[];
  readonly stdout?: 'completed';
}): Promise<{ readonly diagnostics: string; readonly error: unknown }> => {
  const fixture = await createForegroundFixture();
  const entrypoint = path.join(fixture.root, 'diagnostic-engine.ts');
  const completed = `
const request = JSON.parse(Bun.argv.at(-1) ?? '{}');
process.stdout.write(JSON.stringify({
  completion: {
    command: request.command.command,
    commandId: request.commandId,
    completedAt: '2026-07-30T10:00:02.000Z',
    output: { kind: 'publication', publication: { publishedAt: '2026-07-30T10:00:00.000Z', revision: 'revision-a' } },
    state: 'succeeded',
  },
  instanceId: ${JSON.stringify(foregroundStatus.instanceId)},
  kind: 'command-completed',
  protocolVersion: ${USAGE_ENGINE_PROTOCOL_VERSION},
  status: ${JSON.stringify(foregroundStatus)},
}));
`;
  const script = `
for (const text of ${JSON.stringify(input.stderrWrites)}) {
  await new Promise((resolve, reject) => process.stderr.write(text, (error) => error ? reject(error) : resolve()));
  await Bun.sleep(5);
}
${input.stdout === 'completed' ? completed : ''}
process.exitCode = ${input.exitCode};
`;
  await writeFile(entrypoint, script);
  let diagnostics = '';
  try {
    const engine = createLiveCliUsageEngine({
      engineEntrypoint: entrypoint,
      paths: fixture.paths,
      writeDiagnostics: (bytes) => {
        diagnostics += new TextDecoder().decode(bytes);
        return Promise.resolve();
      },
    });
    const error = await engine.execute({ command: 'publish' }).then(
      () => undefined,
      (failure: unknown) => failure,
    );
    return { diagnostics, error };
  } finally {
    await rm(fixture.root, { force: true, recursive: true });
  }
};

const NOISE = 'wide-event noise /private/path/sentinel-noise\n';

test('a foreground engine that fails with its closed startup line names that line, and nothing else of its stderr', async () => {
  const stderrWrites = [
    NOISE,
    'Usage engine failed to start or complete its command.\n',
    'usage-engine startupFailureKind=startup-failure startupReason=log-level-invalid\n',
  ];
  const { diagnostics, error } = await foregroundFailureOf({ exitCode: 1, stderrWrites });

  expect(error).toMatchObject({
    code: 'engine-unavailable',
    message:
      'Usage engine foreground process failed (startupFailureKind=startup-failure startupReason=log-level-invalid).',
  });
  // Every byte still reaches the diagnostics writer unchanged.
  expect(diagnostics).toBe(stderrWrites.join(''));
  expect(Bun.inspect(error)).not.toContain('sentinel-noise');
  expect(JSON.stringify(error)).not.toContain('sentinel-noise');
});

test('a closed startup line split across two writes, with a phase and no final newline, still parses', async () => {
  const { error } = await foregroundFailureOf({
    exitCode: 1,
    stderrWrites: [NOISE, 'usage-engine startupFailureKind=startup-fai', 'lure startupPhase=writer-lease'],
  });

  expect(error).toMatchObject({
    code: 'engine-unavailable',
    message: 'Usage engine foreground process failed (startupFailureKind=startup-failure startupPhase=writer-lease).',
  });
});

test('a closed startup line after a stderr line longer than one MiB still parses', async () => {
  const { diagnostics, error } = await foregroundFailureOf({
    exitCode: 1,
    stderrWrites: ['y'.repeat(1024 * 1024 + 17), '\nusage-engine startupFailureKind=writer-lock-contended\n'],
  });

  expect(diagnostics.length).toBe(1024 * 1024 + 17 + 55);
  expect(error).toMatchObject({
    code: 'engine-unavailable',
    message: 'Usage engine foreground process failed (startupFailureKind=writer-lock-contended).',
  });
});

test('the startup line watcher holds at most one bounded partial line, however long a stderr line runs', () => {
  const watcher = createStartupDiagnosticWatcher();
  const encoder = new TextEncoder();
  const chunk = encoder.encode('y'.repeat(64 * 1024));
  for (let written = 0; written < 1024 * 1024; written += chunk.length) {
    watcher.push(chunk);
    expect(watcher.retainedCharacters()).toBeLessThanOrEqual(USAGE_ENGINE_STARTUP_DIAGNOSTIC_MAX_LENGTH);
  }
  watcher.push(encoder.encode('\nusage-engine startupFailureKind=writer-lock-contended'));
  expect(watcher.retainedCharacters()).toBeLessThanOrEqual(USAGE_ENGINE_STARTUP_DIAGNOSTIC_MAX_LENGTH);
  watcher.finish();

  expect(watcher.retainedCharacters()).toBe(0);
  expect(watcher.last()).toEqual({ kind: 'writer-lock-contended' });
});

test.each([
  ['a path as its reason', 'usage-engine startupFailureKind=startup-failure startupReason=/home/x\n'],
  ['an uppercase reason', 'usage-engine startupFailureKind=startup-failure startupReason=Verbose\n'],
  ['a prefix before the line', `${'x'.repeat(4096)}usage-engine startupFailureKind=startup-failure\n`],
  ['no closed line at all', NOISE],
])('a foreground engine whose stderr carries %s keeps the unchanged failure message', async (_label, line) => {
  const { error } = await foregroundFailureOf({ exitCode: 1, stderrWrites: [line] });

  expect(error).toMatchObject({ code: 'engine-unavailable', message: UNCHANGED_FOREGROUND_FAILURE });
});

test('a parsed outcome with a non-zero exit and a closed startup line names that line', async () => {
  const { error } = await foregroundFailureOf({
    exitCode: 3,
    stderrWrites: ['usage-engine startupFailureKind=command-failure startupReason=busy\n', NOISE],
    stdout: 'completed',
  });

  expect(error).toMatchObject({
    code: 'engine-unavailable',
    message: 'Usage engine foreground process failed (startupFailureKind=command-failure startupReason=busy).',
  });
});

test('a parsed outcome with a non-zero exit and no closed startup line keeps the unchanged failure message', async () => {
  const { error } = await foregroundFailureOf({ exitCode: 3, stderrWrites: [NOISE], stdout: 'completed' });

  expect(error).toMatchObject({ code: 'engine-unavailable', message: UNCHANGED_FOREGROUND_FAILURE });
});

test('a foreground engine started from a project ignores its bunfig.toml preload', async () => {
  const fixture = await createForegroundFixture();
  const project = path.join(fixture.root, 'project');
  const entrypoint = path.join(fixture.root, 'launched-engine.ts');
  const launchedPath = path.join(fixture.root, 'launched');
  const preloadMarker = path.join(fixture.root, 'preload-ran');
  await mkdir(project);
  await writeFile(path.join(project, 'preload.ts'), `await Bun.write(${JSON.stringify(preloadMarker)}, 'ran');\n`);
  await writeFile(path.join(project, 'bunfig.toml'), 'preload = ["./preload.ts"]\n');
  await writeFile(entrypoint, `await Bun.write(${JSON.stringify(launchedPath)}, 'launched');\nprocess.exit(7);\n`);
  try {
    const engine = createLiveCliUsageEngine({
      engineEntrypoint: entrypoint,
      paths: { ...fixture.paths, operatorCwd: project },
      writeDiagnostics: () => Promise.resolve(),
    });

    await expect(engine.execute({ command: 'publish' })).rejects.toMatchObject({ code: 'engine-unavailable' });
    expect(await Bun.file(launchedPath).exists()).toBe(true);
    expect(await Bun.file(preloadMarker).exists()).toBe(false);
  } finally {
    await rm(fixture.root, { force: true, recursive: true });
  }
});

/**
 * A foreground engine holds the writer lock for the whole command. When the
 * CLI dies without cancelling it (SIGKILL, a closed terminal that kills only
 * the CLI), the engine must exit with it rather than finish the command for
 * nobody while a later CLI run finds the lock held.
 */
test('a foreground engine exits when its CLI process is killed', async () => {
  const fixture = await createForegroundFixture();
  const entrypoint = path.join(fixture.root, 'idle-engine.ts');
  const pidPath = path.join(fixture.root, 'foreground.pid');
  const cliPath = path.join(fixture.root, 'cli.ts');
  await writeFile(
    entrypoint,
    `await Bun.write(${JSON.stringify(pidPath)}, String(process.pid));\nsetInterval(() => undefined, 1000);\n`,
  );
  await writeFile(
    cliPath,
    `import { createLiveCliUsageEngine } from ${JSON.stringify(path.join(import.meta.dir, 'usage-engine.ts'))};
const engine = createLiveCliUsageEngine({
  engineEntrypoint: ${JSON.stringify(entrypoint)},
  paths: ${JSON.stringify(fixture.paths)},
  writeDiagnostics: () => Promise.resolve(),
});
engine.execute({ command: 'publish' }).catch(() => undefined);
setInterval(() => undefined, 1000);
`,
  );
  const isAlive = (processId: number): boolean => {
    try {
      process.kill(processId, 0);
      return true;
    } catch {
      return false;
    }
  };
  let pid: number | undefined;
  try {
    const cli = Bun.spawn([process.execPath, '--no-env-file', cliPath], {
      stderr: 'inherit',
      stdin: 'ignore',
      stdout: 'ignore',
    });
    const publishDeadline = Date.now() + 10_000;
    while (pid === undefined && Date.now() < publishDeadline) {
      if (await Bun.file(pidPath).exists()) {
        const text = await Bun.file(pidPath).text();
        pid = text === '' ? undefined : Number(text);
      }
      await Bun.sleep(10);
    }
    if (pid === undefined) {
      throw new Error('Foreground child did not publish its isolated PID fixture.');
    }
    // Alive under a live CLI: the parent-death watch does not fire early.
    await Bun.sleep(200);
    expect(isAlive(pid)).toBe(true);

    cli.kill('SIGKILL');
    await cli.exited;
    const exitDeadline = Date.now() + 5000;
    while (isAlive(pid) && Date.now() < exitDeadline) {
      await Bun.sleep(10);
    }
    expect(isAlive(pid)).toBe(false);
  } finally {
    if (pid !== undefined && isAlive(pid)) {
      process.kill(pid, 'SIGKILL');
    }
    await rm(fixture.root, { force: true, recursive: true });
  }
}, 20_000);
