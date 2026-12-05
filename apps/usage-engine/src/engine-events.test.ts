import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { makeAiUsageWideEventResource, WideEventSink, type WideEventSnapshot } from '@ai-usage/effect-runtime';
import { makeEngineWideEventSinkLayer } from '@ai-usage/effect-runtime/node';
import { createLocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import { createLiveUsageEngineRuntime, createTerminalSourceControlPort } from '@ai-usage/usage-engine-runtime/live';
import { type ScheduledSource, SourceRunError } from '@ai-usage/usage-engine-runtime/source-adapters';
import { Context, Duration, Effect, Layer } from 'effect';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

test('writes one private engine event per source run without operational secrets', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'plan052-engine-events-'));
  roots.push(root);
  const logDirectory = path.join(root, 'logs');
  const privateToken = 'private-bearer-token';
  const privatePath = '/private/operator/history/session.jsonl';
  const privateRowContent = 'private-session-row-content';
  const source: ScheduledSource = {
    cadence: Duration.hours(1),
    detect: Effect.succeed({ availability: 'detected', reason: { code: 'none' } }),
    id: 'claude.sessions',
    run: () =>
      Effect.fail(
        new SourceRunError({
          cause: new Error(`${privateToken} ${privatePath} ${privateRowContent}`),
          message: 'The source fixture failed.',
          sourceId: 'claude.sessions',
        }),
      ),
  };
  const port = createTerminalSourceControlPort({
    instanceId: '55555555-5555-4555-8555-555555555555',
    policyStore: {
      load: Effect.succeed({ 'claude.sessions': { enabled: false } }),
      setEnabled: () => Effect.void,
    },
    publication: { publish: Effect.succeed({ changed: false, revision: 'revision-1' }) },
    sources: new Map([['claude.sessions', source]]),
    wideEventSinkLayer: makeEngineWideEventSinkLayer({
      directory: logDirectory,
      resource: {
        ...makeAiUsageWideEventResource({
          instanceId: '55555555-5555-4555-8555-555555555555',
          nodeEnvironment: 'test',
          surface: 'engine',
        }),
        surface: 'engine',
      },
      silenceConsole: true,
    }),
  });

  await port.start();
  await expect(port.setSourceEnabled('claude.sessions', true)).rejects.toThrow('completed with failed');
  await port.dispose();

  const eventFiles = (await readdir(logDirectory)).filter((name) => name.endsWith('.ndjson'));
  const eventLines = (await Promise.all(eventFiles.map((name) => readFile(path.join(logDirectory, name), 'utf8'))))
    .flatMap((body) => body.split('\n'))
    .filter(Boolean);
  const events = eventLines.map((line) => JSON.parse(line) as WideEventSnapshot);
  const sourceEvents = events.filter((event) => event.boundary === 'source.run');
  const serialized = eventLines.join('\n');

  expect(sourceEvents).toHaveLength(1);
  expect(sourceEvents[0]).toMatchObject({
    annotations: { failureKind: 'source-run-error', sourceId: 'claude.sessions', trigger: 'manual' },
    error: { tag: 'Error' },
    outcome: 'failure',
    resource: { surface: 'engine' },
  });
  expect(sourceEvents[0]?.error).toEqual({ tag: 'Error' });
  expect(events.every((event) => event.resource.surface === 'engine')).toBe(true);
  expect(serialized).not.toContain(privateToken);
  expect(serialized).not.toContain(privatePath);
  expect(serialized).not.toContain(privateRowContent);
});

test('says once on the console that no log directory resolved, so wide events are not written', async () => {
  const lines: Array<{ readonly line: string; readonly severity: string }> = [];
  const layer = makeEngineWideEventSinkLayer({
    consoleWrite: (line, severity) => {
      lines.push({ line, severity });
    },
    directory: null,
    resource: {
      ...makeAiUsageWideEventResource({
        instanceId: '44444444-4444-4444-8444-444444444444',
        nodeEnvironment: 'test',
        surface: 'engine',
      }),
      surface: 'engine',
    },
    silenceConsole: true,
  });

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(layer);
        const sink = Context.get(context, WideEventSink);
        yield* sink.diagnostics();
      }),
    ),
  );

  expect(lines).toEqual([
    {
      line: '[wide-event:file] directory-unresolved No log directory could be resolved; wide events are not written to files. dropped=0 failed=0',
      severity: 'warn',
    },
  ]);
});

test('emits engine lifecycle and command boundaries from the production composition', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'plan052-engine-lifecycle-events-'));
  roots.push(root);
  const logDirectory = path.join(root, 'logs');
  const inboxDirectory = path.join(root, 'state', 'inbox');
  const temporaryRoot = path.join(root, 'legacy-temp');
  await Promise.all([
    mkdir(inboxDirectory, { mode: 0o700, recursive: true }),
    mkdir(temporaryRoot, { mode: 0o700, recursive: true }),
  ]);
  const instanceId = '77777777-7777-4777-8777-777777777777';
  const wideEventSinkLayer = makeEngineWideEventSinkLayer({
    directory: logDirectory,
    resource: {
      ...makeAiUsageWideEventResource({ instanceId, nodeEnvironment: 'test', surface: 'engine' }),
      surface: 'engine',
    },
    silenceConsole: true,
  });
  const runtime = createLiveUsageEngineRuntime({
    acquireWriterLease: () => Promise.resolve({ release: () => Promise.resolve() }),
    codexLiveAvailable: () => false,
    configCwd: root,
    dbPath: path.join(root, 'state', 'usage.sqlite'),
    inboxDirectory,
    instanceId,
    operatorCwd: root,
    // No external CLI is reachable from this composition test: fact sources stay undetected.
    sourceOptions: {
      acliAvailable: () => false,
      claudeLiveAvailable: () => false,
      executorObservation: { which: () => null },
      ghAvailable: () => false,
      gitAvailable: () => false,
      opencodeLiveAvailable: () => false,
    },
    storage: createLocalHistoryStorage(path.join(root, 'home')),
    temporaryRoot,
    wideEventSinkLayer,
  });

  await runtime.start();
  const admitted = await runtime.executeCommand({ command: 'publish' }, 'observed-command');
  expect(admitted.ok).toBe(true);
  await expect(runtime.waitForCommand('observed-command')).resolves.toMatchObject({ state: 'succeeded' });
  await runtime.dispose();

  const eventFiles = (await readdir(logDirectory)).filter((name) => name.endsWith('.ndjson'));
  const eventLines = (await Promise.all(eventFiles.map((name) => readFile(path.join(logDirectory, name), 'utf8'))))
    .flatMap((body) => body.split('\n'))
    .filter(Boolean);
  const events = eventLines.map((line) => JSON.parse(line) as WideEventSnapshot);
  const boundaries = new Set(events.map((event) => event.boundary));

  expect(boundaries).toEqual(
    expect.objectContaining(new Set(['engine.command', 'migration', 'publication', 'retention'])),
  );
  expect(events.find((event) => event.boundary === 'engine.command')).toMatchObject({
    annotations: { command: 'publish', commandId: 'observed-command' },
    outcome: 'success',
    resource: { surface: 'engine' },
  });
  expect(events.filter((event) => event.boundary === 'retention').length).toBeGreaterThanOrEqual(2);
  const publicationRetention = events.find(
    (event) => event.boundary === 'retention' && event.annotations.phase === 'publication',
  );
  expect(typeof publicationRetention?.annotations.deletedRevisions).toBe('number');
  expect(typeof publicationRetention?.annotations.deletedRows).toBe('number');
  const startupRetention = events.find(
    (event) => event.boundary === 'retention' && event.annotations.phase === 'startup',
  );
  for (const counter of [
    'quotaObservationsDeleted',
    'servedBytesDeleted',
    'servedRevisionsDeleted',
    'servedRowsDeleted',
    'skillObservationsDeleted',
  ]) {
    expect(typeof startupRetention?.annotations[counter]).toBe('number');
  }
  const startupPublication = events.find(
    (event) => event.boundary === 'publication' && event.annotations.phase === 'startup',
  );
  expect(startupPublication).toMatchObject({ annotations: { changed: true, renewed: false }, outcome: 'success' });
  expect(typeof startupPublication?.annotations.rowCount).toBe('number');
  expect(typeof startupPublication?.annotations.rowsBytes).toBe('number');
  expect(typeof startupPublication?.annotations.revision).toBe('string');
  expect(eventLines.join('\n')).not.toContain(root);
});
