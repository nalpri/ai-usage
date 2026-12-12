import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  makeAiUsageWideEventResource,
  makeCaptureWideEventSink,
  makeTestWideEventSinkLayer,
  noopWideEventSink,
  testWideEventResourceLayer,
  WideEventResourceService,
  WideEventSink,
} from '@ai-usage/effect-runtime';
import { formatLocalHistoryError, LocalHistoryError } from '@ai-usage/local-machine/errors';
import { createLocalHistoryStorage, LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import {
  aiUsageConfigPath,
  ensureMachineConfig,
  readAiUsageConfig,
  writeMachineConfig,
} from '@ai-usage/local-machine/machine-config';
import { createUsageMergeBundle, serializeUsageMergeBundle } from '@ai-usage/report-core/merge-bundle';
import { parseMergePreviewProof } from '@ai-usage/report-core/merge-proof';
import { projectSourceSelectorKey } from '@ai-usage/report-core/project-group';
import type { SkillObservation } from '@ai-usage/report-core/skill-observation';
import { createUsageSnapshot, serializeUsageSnapshot, type UsageMachine } from '@ai-usage/report-core/snapshot';
import {
  type CollectionSourceId,
  parseSourceControlSnapshot,
  type SourceControlView,
} from '@ai-usage/report-core/source-control';
import { claudeDesktopFixtureRegistry } from '@ai-usage/report-core/test-fixtures/claude-desktop-sessions';
import { actualCost, normalizeUsageRow } from '@ai-usage/report-core/usage-row';
import type { ClaudeDesktopSessionObservation } from '@ai-usage/report-core/work-attention';
import { parseClaudeDesktopSessionFile } from '@ai-usage/report-core/work-attention-native';
import {
  parseUsageEngineHandoffId,
  parseUsageEngineMergePreviewOutput,
  parseUsageEngineProjectSourceReference,
  parseUsageEnginePublicationRevision,
  type UsageEngineCommand,
} from '@ai-usage/usage-engine-control';
import type { UsageFileMergeService } from '@ai-usage/usage-merge';
import {
  importClaudeDesktopSessions,
  importLocalRows,
  importSkillObservations,
  initializeUsageStore,
  queryCurrentServedReportRevision,
  queryReportRows,
  querySkillObservations,
  updateUsageMachineLabel,
} from '@ai-usage/usage-store/testing';
import { Deferred, Duration, Effect, Layer, Stream } from 'effect';
import { readUsageEngineInput } from './input-file';
import {
  createDurableReportPublisher,
  createLiveUsageEngineMutationPort,
  createLiveUsageEngineRuntime,
  createTerminalSourceControlPort,
} from './live';
import {
  createInitialUsageEngineSourceControlView,
  createUsageEngineRuntime,
  UsageEngineFatalConsistencyError,
  type UsageEngineRuntimeDependencies,
  UsageEngineSoftSourceError,
  UsageEngineStartupError,
} from './runtime';
import { type ScheduledSource, SourceRunError } from './source-adapters';
import type { SourceControlService } from './source-control';
import { isolatedSourceOptions } from './source-test-fixtures';
import { createUsageEngineWriterGate } from './writer-gate';

// A bound on settling, not a performance target; a blocked operation never settles.
const SETTLE_BOUND_MS = 5000;

const roots: string[] = [];
const MACHINE_ID_HASH_PATTERN = /^[0-9a-f]{16}$/;
const machine: UsageMachine = { id: 'engine-machine', label: 'Engine Machine' };
const now = new Date('2026-07-30T10:00:00.000Z');

const sourceSnapshot = (
  instanceId: string,
  generation: number,
  requestedGeneration: number,
  acknowledgedRequestGeneration: number,
): SourceControlView => {
  const initial = createInitialUsageEngineSourceControlView(instanceId, now);
  return parseSourceControlSnapshot({
    ...initial,
    generation,
    publication: {
      ...initial.publication,
      acknowledgedRequestGeneration,
      pendingDemand: requestedGeneration > acknowledgedRequestGeneration,
      requestedGeneration,
    },
  });
};

const sourceControlFixture = (
  snapshots: readonly SourceControlView[],
  changes: Stream.Stream<SourceControlView>,
): SourceControlService => {
  let snapshotIndex = 0;
  return {
    changes,
    detectAll: Effect.succeed(new Map()),
    detectSource: () => Effect.succeed(null),
    getSnapshot: Effect.sync(() => snapshots[Math.min(snapshotIndex++, snapshots.length - 1)]!),
    publish: Effect.succeed({ changed: false }),
    runAllEnabled: Effect.succeed(new Map()),
    runSource: () => Effect.succeed({ kind: 'cancelled' }),
    setEnabled: () => Effect.succeed(null),
    stopAutonomousCollection: Effect.void,
  };
};

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

describe('live usage engine publication', () => {
  test('publishes and renews a durable compatible revision from one explicit store', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'plan052-engine-live-'));
    roots.push(root);
    const home = path.join(root, 'home');
    const dbPath = path.join(root, 'state', 'usage.sqlite');
    const storage = createLocalHistoryStorage(home);
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    await Effect.runPromise(importLocalRows({ dbPath, machine, rows: [] }));
    await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine, updatedAt: now }));
    let publicationTime = now;
    const publisher = createDurableReportPublisher({
      configCwd: root,
      dbPath,
      machine,
      now: () => publicationTime,
      storage,
    });

    const first = await publisher.publish();
    publicationTime = new Date('2026-07-30T10:01:00.000Z');
    const second = await publisher.publish();
    const current = await Effect.runPromise(
      queryCurrentServedReportRevision({ dbPath, now: publicationTime.getTime() }),
    );

    expect(first.changed).toBe(true);
    expect(second.publishedAt).toBe(first.publishedAt);
    expect(second).toEqual({
      changed: false,
      previousRowCount: 0,
      previousRowsBytes: first.rowsBytes,
      publishedAt: new Date(current.publishedAt).toISOString(),
      renewed: false,
      revision: first.revision,
      rowCount: 0,
      rowsBytes: first.rowsBytes,
    });
    expect(first).not.toHaveProperty('previousRowCount');
    expect(first).not.toHaveProperty('claudeDesktopTitlesSkipped');
    expect(current.revision).toBe(first.revision);
    expect(current.rowCount).toBe(0);
  });

  test('returns the Desktop rows the publication capture refused, so the publication event carries them', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'plan155-engine-desktop-refused-'));
    roots.push(root);
    const dbPath = path.join(root, 'state', 'usage.sqlite');
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    await Effect.runPromise(importLocalRows({ dbPath, machine, rows: [] }));
    await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine, updatedAt: now }));
    const registry = claudeDesktopFixtureRegistry({
      cliSessionIdWithTranscript: 'cli-fixture-transcript',
      epoch: now,
      repository: '/fixture/repository',
      variant: 'minimal',
    });
    const observations: ClaudeDesktopSessionObservation[] = [];
    for (const entry of registry.documents) {
      const parsed = parseClaudeDesktopSessionFile(entry.document, {
        accountDirectory: entry.account,
        fileModifiedAt: entry.modifiedAt.toISOString(),
        machineId: machine.id,
        observedAt: entry.modifiedAt.toISOString(),
        organizationDirectory: entry.organization,
        relativeFilePath: `.config/Claude/claude-code-sessions/${entry.account}/${entry.organization}/${entry.fileName}`,
      });
      if (parsed.kind === 'observation') {
        observations.push(parsed.observation);
      }
    }
    await Effect.runPromise(
      importClaudeDesktopSessions({
        collectedAt: now,
        completeness: {
          filesParsed: observations.length,
          filesSeen: registry.documents.length,
          rejected: 0,
          truncated: false,
          unsupported: registry.documents.length - observations.length,
        },
        dbPath,
        machineId: machine.id,
        observations,
      }),
    );
    const { Database } = await import('bun:sqlite');
    const writable = new Database(dbPath);
    try {
      writable
        .query('UPDATE claude_desktop_sessions SET prior_cli_session_ids_json = ? WHERE desktop_session_id = ?')
        .run('not json', observations[0]?.desktopSessionId ?? '');
    } finally {
      writable.close(true);
    }
    const publisher = createDurableReportPublisher({
      configCwd: root,
      dbPath,
      machine,
      now: () => now,
      storage: createLocalHistoryStorage(path.join(root, 'home')),
    });

    expect(await publisher.publish()).toMatchObject({ changed: true, claudeDesktopTitlesSkipped: 1 });
  });

  test('reports the publication phases with memory figures when AI_USAGE_PERF is enabled, and nothing otherwise', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'plan126-engine-perf-'));
    roots.push(root);
    const dbPath = path.join(root, 'state', 'usage.sqlite');
    const storage = createLocalHistoryStorage(path.join(root, 'home'));
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    await Effect.runPromise(importLocalRows({ dbPath, machine, rows: [] }));
    await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine, updatedAt: now }));
    let publicationTime = now;
    const publisher = createDurableReportPublisher({
      configCwd: root,
      dbPath,
      machine,
      now: () => publicationTime,
      storage,
    });
    const previousPerfFlag = process.env.AI_USAGE_PERF;
    const previousConsoleError = console.error;
    const lines: string[] = [];
    console.error = (...values: unknown[]) => {
      lines.push(values.map(String).join(' '));
    };
    try {
      // The first publication always assembles; the second one renews it without assembling.
      process.env.AI_USAGE_PERF = '1';
      const measured = await publisher.publish();
      const perfLines = lines.splice(0).filter((line) => line.startsWith('[perf] aiUsage.engine.publication.'));
      delete process.env.AI_USAGE_PERF;
      publicationTime = new Date('2026-07-30T10:01:00.000Z');
      const silent = await publisher.publish();

      expect(measured.changed).toBe(true);
      expect(silent).toMatchObject({ changed: false, revision: measured.revision });
      expect(lines.filter((line) => line.startsWith('[perf] '))).toEqual([]);
      expect(perfLines.map((line) => line.split(' ').slice(1, 3).join(' '))).toEqual([
        'aiUsage.engine.publication.assemble ok',
        'aiUsage.engine.publication.revision ok',
        'aiUsage.engine.publication.retainRevisions ok',
      ]);
      expect(perfLines[0]).toContain(' rows=0');
      expect(perfLines[1]).toContain(' changed=true');
      for (const line of perfLines) {
        for (const field of [
          'cpuMs=',
          'durationMs=',
          'heapUsedMbAfter=',
          'heapUsedMbBefore=',
          'rssMbAfter=',
          'rssMbBefore=',
        ]) {
          expect(line).toContain(` ${field}`);
        }
      }
    } finally {
      console.error = previousConsoleError;
      if (previousPerfFlag === undefined) {
        delete process.env.AI_USAGE_PERF;
      } else {
        process.env.AI_USAGE_PERF = previousPerfFlag;
      }
    }
  });

  test('keeps a committed revision successful when post-commit retention fails', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'plan052-engine-retention-'));
    roots.push(root);
    const dbPath = path.join(root, 'state', 'usage.sqlite');
    const storage = createLocalHistoryStorage(path.join(root, 'home'));
    const retentionFailures: unknown[] = [];
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    await Effect.runPromise(importLocalRows({ dbPath, machine, rows: [] }));
    await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine, updatedAt: now }));
    const publisher = createDurableReportPublisher({
      configCwd: root,
      dbPath,
      machine,
      now: () => now,
      reportRetentionFailure: (cause) => retentionFailures.push(cause),
      retainRevisions: () => Promise.reject(new Error('injected retention failure')),
      storage,
    });

    const publication = await publisher.publish();
    const current = await Effect.runPromise(queryCurrentServedReportRevision({ dbPath, now: now.getTime() }));

    expect(publication.revision).toBe(current.revision);
    expect(publication.publishedAt).toBe(new Date(current.publishedAt).toISOString());
    expect(retentionFailures).toHaveLength(1);
  });

  test('waits for a coalesced source run and its dependent publication to become terminal', async () => {
    const allowRun = await Effect.runPromise(Deferred.make<void>());
    let publicationCalls = 0;
    const source: ScheduledSource = {
      cadence: Duration.hours(1),
      detect: Effect.succeed({ availability: 'detected', reason: { code: 'none' } }),
      id: 'claude.sessions',
      run: () =>
        Deferred.await(allowRun).pipe(Effect.as({ changed: true, inputCount: 1, outputCount: 1, warnings: [] })),
    };
    const port = createTerminalSourceControlPort({
      instanceId: '11111111-1111-4111-8111-111111111111',
      policyStore: {
        load: Effect.succeed({}),
        setEnabled: () => Effect.void,
      },
      publication: {
        publish: Effect.sync(() => {
          publicationCalls++;
          return { changed: true, revision: `revision-${publicationCalls}` };
        }),
      },
      sources: new Map<CollectionSourceId, ScheduledSource>([['claude.sessions', source]]),
      wideEventSinkLayer: makeTestWideEventSinkLayer(noopWideEventSink),
    });

    await port.start();
    let completed = false;
    const command = port.runSource('claude.sessions').then(() => {
      completed = true;
    });
    await Bun.sleep(5);
    expect(completed).toBe(false);
    await Effect.runPromise(Deferred.succeed(allowRun, undefined));
    await command;

    expect(publicationCalls).toBe(1);
    await port.dispose();
  });

  test('advances immediately from a direct snapshot without waiting for a stream echo', async () => {
    const instanceId = '10101010-1010-4010-8010-101010101010';
    const initial = sourceSnapshot(instanceId, 1, 1, 0);
    const acknowledged = sourceSnapshot(instanceId, 2, 1, 1);
    const port = createTerminalSourceControlPort({
      instanceId,
      policyStore: { load: Effect.succeed({}), setEnabled: () => Effect.void },
      publication: { publish: Effect.succeed({ changed: false, revision: 'unused' }) },
      sourceControlService: sourceControlFixture([initial, acknowledged], Stream.never),
      sources: new Map(),
      startupDeadlineMs: 25,
      wideEventSinkLayer: makeTestWideEventSinkLayer(noopWideEventSink),
    });

    await expect(port.start()).resolves.toMatchObject({ generation: 2 });
    await port.dispose();
  });

  test('fails startup at its finite publication deadline', async () => {
    const instanceId = '20202020-2020-4020-8020-202020202020';
    const pending = sourceSnapshot(instanceId, 1, 1, 0);
    const port = createTerminalSourceControlPort({
      instanceId,
      policyStore: { load: Effect.succeed({}), setEnabled: () => Effect.void },
      publication: { publish: Effect.succeed({ changed: false, revision: 'unused' }) },
      sourceControlService: sourceControlFixture([pending], Stream.never),
      sources: new Map(),
      startupDeadlineMs: 10,
      wideEventSinkLayer: makeTestWideEventSinkLayer(noopWideEventSink),
    });

    await expect(port.start()).rejects.toThrow('timed out');
    await port.dispose();
  });

  test('applies the startup deadline while reading the initial snapshot', async () => {
    const instanceId = '21212121-2121-4121-8121-212121212121';
    const sourceControlService = sourceControlFixture([sourceSnapshot(instanceId, 1, 0, 0)], Stream.never);
    const port = createTerminalSourceControlPort({
      instanceId,
      policyStore: { load: Effect.succeed({}), setEnabled: () => Effect.void },
      publication: { publish: Effect.succeed({ changed: false, revision: 'unused' }) },
      sourceControlService: { ...sourceControlService, getSnapshot: Effect.never },
      sources: new Map(),
      startupDeadlineMs: 10,
      wideEventSinkLayer: makeTestWideEventSinkLayer(noopWideEventSink),
    });

    await expect(port.start()).rejects.toThrow('timed out');
    await port.dispose();
  });

  test('rejects pending startup when the source-control stream dies or completes', async () => {
    const cases = [Stream.die(new Error('private stream failure')), Stream.empty] as const;
    for (const [index, changes] of cases.entries()) {
      const instanceId = index === 0 ? '30303030-3030-4030-8030-303030303030' : '40404040-4040-4040-8040-404040404040';
      const pending = sourceSnapshot(instanceId, 1, 1, 0);
      const port = createTerminalSourceControlPort({
        instanceId,
        policyStore: { load: Effect.succeed({}), setEnabled: () => Effect.void },
        publication: { publish: Effect.succeed({ changed: false, revision: 'unused' }) },
        sourceControlService: sourceControlFixture([pending], changes),
        sources: new Map(),
        startupDeadlineMs: 100,
        wideEventSinkLayer: makeTestWideEventSinkLayer(noopWideEventSink),
      });

      await expect(port.start()).rejects.toThrow('event stream stopped unexpectedly');
      await port.dispose();
    }
  });

  test('surfaces an automatically undetected source as a soft collection outcome', async () => {
    const source: ScheduledSource = {
      cadence: Duration.hours(1),
      detect: Effect.succeed({ availability: 'not-detected', reason: { code: 'input-missing' } }),
      id: 'claude.sessions',
      run: () => Effect.succeed({ changed: false, inputCount: 0, outputCount: 0, warnings: [] }),
    };
    const port = createTerminalSourceControlPort({
      instanceId: '12121212-1212-4212-8212-121212121212',
      policyStore: { load: Effect.succeed({}), setEnabled: () => Effect.void },
      publication: { publish: Effect.succeed({ changed: false, revision: 'revision-1' }) },
      sources: new Map<CollectionSourceId, ScheduledSource>([['claude.sessions', source]]),
      wideEventSinkLayer: makeTestWideEventSinkLayer(noopWideEventSink),
    });

    await port.start();
    const error = await port.runSource('claude.sessions').catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(UsageEngineSoftSourceError);
    expect(error).toMatchObject({ reason: 'not-detected', sourceId: 'claude.sessions' });
    await port.dispose();
  });

  test('defers foreground detection and collects only an explicitly requested source', async () => {
    let requestedDetections = 0;
    let requestedRuns = 0;
    let unrelatedDetections = 0;
    let unrelatedRuns = 0;
    const requested: ScheduledSource = {
      cadence: Duration.hours(1),
      detect: Effect.sync(() => {
        requestedDetections++;
        return { availability: 'detected' as const, reason: { code: 'none' as const } };
      }),
      id: 'claude.sessions',
      run: () => {
        requestedRuns++;
        return Effect.succeed({ changed: false, inputCount: 0, outputCount: 0, warnings: [] });
      },
    };
    const unrelated: ScheduledSource = {
      cadence: Duration.hours(1),
      detect: Effect.sync(() => {
        unrelatedDetections++;
        return { availability: 'detected' as const, reason: { code: 'none' as const } };
      }),
      id: 'codex.sessions',
      run: () => {
        unrelatedRuns++;
        return Effect.succeed({ changed: false, inputCount: 0, outputCount: 0, warnings: [] });
      },
    };
    const port = createTerminalSourceControlPort({
      initialDetection: 'deferred',
      instanceId: '99999999-9999-4999-8999-999999999999',
      policyStore: { load: Effect.succeed({}), setEnabled: () => Effect.void },
      publication: { publish: Effect.succeed({ changed: false, revision: 'revision-1' }) },
      sources: new Map<CollectionSourceId, ScheduledSource>([
        ['claude.sessions', requested],
        ['codex.sessions', unrelated],
      ]),
      wideEventSinkLayer: makeTestWideEventSinkLayer(noopWideEventSink),
    });

    await port.start();
    expect([requestedDetections, requestedRuns, unrelatedDetections, unrelatedRuns]).toEqual([0, 0, 0, 0]);

    await port.runSource('claude.sessions');

    expect([requestedDetections, requestedRuns, unrelatedDetections, unrelatedRuns]).toEqual([1, 1, 0, 0]);
    await port.dispose();
  });

  test('does not admit a foreground source when abort wins during targeted detection', async () => {
    const detectionStarted = await Effect.runPromise(Deferred.make<void>());
    const allowDetection = await Effect.runPromise(Deferred.make<void>());
    let runCalls = 0;
    const source: ScheduledSource = {
      cadence: Duration.hours(1),
      detect: Deferred.succeed(detectionStarted, undefined).pipe(
        Effect.andThen(Deferred.await(allowDetection)),
        Effect.as({ availability: 'detected', reason: { code: 'none' } } as const),
      ),
      id: 'claude.sessions',
      run: () => {
        runCalls++;
        return Effect.succeed({ changed: false, inputCount: 0, outputCount: 0, warnings: [] });
      },
    };
    const port = createTerminalSourceControlPort({
      initialDetection: 'deferred',
      instanceId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      policyStore: { load: Effect.succeed({}), setEnabled: () => Effect.void },
      publication: { publish: Effect.succeed({ changed: false, revision: 'revision-1' }) },
      sources: new Map<CollectionSourceId, ScheduledSource>([['claude.sessions', source]]),
      wideEventSinkLayer: makeTestWideEventSinkLayer(noopWideEventSink),
    });
    const controller = new AbortController();

    await port.start();
    const command = port.runSource('claude.sessions', controller.signal);
    await Effect.runPromise(Deferred.await(detectionStarted));
    controller.abort();
    const outcome = await Promise.race([
      command.then(
        () => 'resolved' as const,
        () => 'rejected' as const,
      ),
      Bun.sleep(SETTLE_BOUND_MS).then(() => 'timed-out' as const),
    ]);
    if (outcome === 'timed-out') {
      await Effect.runPromise(Deferred.succeed(allowDetection, undefined));
      await command.catch(() => undefined);
    }

    expect(outcome).toBe('rejected');
    expect(runCalls).toBe(0);
    await port.dispose();
  });

  test('detects and collects enabled sources only when foreground run-all is requested', async () => {
    let detectionCalls = 0;
    let runCalls = 0;
    const source: ScheduledSource = {
      cadence: Duration.hours(1),
      detect: Effect.sync(() => {
        detectionCalls++;
        return { availability: 'detected' as const, reason: { code: 'none' as const } };
      }),
      id: 'claude.sessions',
      run: () => {
        runCalls++;
        return Effect.succeed({ changed: false, inputCount: 0, outputCount: 0, warnings: [] });
      },
    };
    const port = createTerminalSourceControlPort({
      initialDetection: 'deferred',
      instanceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      policyStore: { load: Effect.succeed({}), setEnabled: () => Effect.void },
      publication: { publish: Effect.succeed({ changed: false, revision: 'revision-1' }) },
      sources: new Map<CollectionSourceId, ScheduledSource>([['claude.sessions', source]]),
      wideEventSinkLayer: makeTestWideEventSinkLayer(noopWideEventSink),
    });

    await port.start();
    await port.publish();
    expect([detectionCalls, runCalls]).toEqual([0, 0]);

    await port.runAllEnabled();

    expect([detectionCalls, runCalls]).toEqual([1, 1]);
    await port.dispose();
  });

  test('keeps foreground run-all timer-free while another explicit source remains active', async () => {
    const blockingSourceStarted = await Effect.runPromise(Deferred.make<void>());
    const allowBlockingSource = await Effect.runPromise(Deferred.make<void>());
    let quickRuns = 0;
    let blockingRuns = 0;
    const quick: ScheduledSource = {
      cadence: Duration.millis(1),
      detect: Effect.succeed({ availability: 'detected', reason: { code: 'none' } }),
      id: 'claude.sessions',
      run: () => {
        quickRuns++;
        return Effect.succeed({ changed: false, inputCount: 0, outputCount: 0, warnings: [] });
      },
    };
    const blocking: ScheduledSource = {
      cadence: Duration.hours(1),
      detect: Effect.succeed({ availability: 'detected', reason: { code: 'none' } }),
      id: 'codex.sessions',
      run: () => {
        blockingRuns++;
        return Deferred.succeed(blockingSourceStarted, undefined).pipe(
          Effect.andThen(Deferred.await(allowBlockingSource)),
          Effect.as({ changed: false, inputCount: 0, outputCount: 0, warnings: [] }),
        );
      },
    };
    const port = createTerminalSourceControlPort({
      initialDetection: 'deferred',
      instanceId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      policyStore: { load: Effect.succeed({}), setEnabled: () => Effect.void },
      publication: { publish: Effect.succeed({ changed: false, revision: 'revision-1' }) },
      sources: new Map<CollectionSourceId, ScheduledSource>([
        ['claude.sessions', quick],
        ['codex.sessions', blocking],
      ]),
      wideEventSinkLayer: makeTestWideEventSinkLayer(noopWideEventSink),
    });

    await port.start();
    const command = port.runAllEnabled();
    await Effect.runPromise(Deferred.await(blockingSourceStarted));
    await Bun.sleep(10);
    await Effect.runPromise(Deferred.succeed(allowBlockingSource, undefined));
    await command;

    expect([quickRuns, blockingRuns]).toEqual([1, 1]);
    await port.dispose();
  });

  test('redetects only a foreground source before enabling and coalesces its publication', async () => {
    let requestedDetections = 0;
    let requestedRuns = 0;
    let unrelatedDetections = 0;
    let unrelatedRuns = 0;
    let publicationCalls = 0;
    const requested: ScheduledSource = {
      cadence: Duration.hours(1),
      detect: Effect.sync(() => {
        requestedDetections++;
        return { availability: 'detected' as const, reason: { code: 'none' as const } };
      }),
      id: 'claude.sessions',
      run: () => {
        requestedRuns++;
        return Effect.succeed({ changed: false, inputCount: 0, outputCount: 0, warnings: [] });
      },
    };
    const unrelated: ScheduledSource = {
      cadence: Duration.hours(1),
      detect: Effect.sync(() => {
        unrelatedDetections++;
        return { availability: 'detected' as const, reason: { code: 'none' as const } };
      }),
      id: 'codex.sessions',
      run: () => {
        unrelatedRuns++;
        return Effect.succeed({ changed: false, inputCount: 0, outputCount: 0, warnings: [] });
      },
    };
    const port = createTerminalSourceControlPort({
      initialDetection: 'deferred',
      instanceId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      policyStore: {
        load: Effect.succeed({ 'claude.sessions': { enabled: false } }),
        setEnabled: () => Effect.void,
      },
      publication: {
        publish: Effect.sync(() => {
          publicationCalls++;
          return { changed: false, revision: `revision-${publicationCalls}` };
        }),
      },
      sources: new Map<CollectionSourceId, ScheduledSource>([
        ['claude.sessions', requested],
        ['codex.sessions', unrelated],
      ]),
      wideEventSinkLayer: makeTestWideEventSinkLayer(noopWideEventSink),
    });

    await port.start();
    await port.setSourceEnabled('claude.sessions', true);

    expect([requestedDetections, requestedRuns, unrelatedDetections, unrelatedRuns]).toEqual([1, 1, 0, 0]);
    expect(publicationCalls).toBe(1);
    await port.dispose();
  });

  test('keeps an already-enabled foreground source idempotent without detection or collection', async () => {
    let detectionCalls = 0;
    let runCalls = 0;
    let publicationCalls = 0;
    const source: ScheduledSource = {
      cadence: Duration.hours(1),
      detect: Effect.sync(() => {
        detectionCalls++;
        return { availability: 'detected' as const, reason: { code: 'none' as const } };
      }),
      id: 'claude.sessions',
      run: () => {
        runCalls++;
        return Effect.succeed({ changed: false, inputCount: 0, outputCount: 0, warnings: [] });
      },
    };
    const port = createTerminalSourceControlPort({
      initialDetection: 'deferred',
      instanceId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      policyStore: { load: Effect.succeed({}), setEnabled: () => Effect.void },
      publication: {
        publish: Effect.sync(() => {
          publicationCalls++;
          return { changed: false, revision: `revision-${publicationCalls}` };
        }),
      },
      sources: new Map<CollectionSourceId, ScheduledSource>([['claude.sessions', source]]),
      wideEventSinkLayer: makeTestWideEventSinkLayer(noopWideEventSink),
    });

    await port.start();
    await port.setSourceEnabled('claude.sessions', true);

    expect([detectionCalls, runCalls, publicationCalls]).toEqual([0, 0, 1]);
    await port.dispose();
  });

  test('records publication demand before exposing a changed source as terminal', async () => {
    const allowRun = await Effect.runPromise(Deferred.make<void>());
    const eventSubmissionStarted = await Effect.runPromise(Deferred.make<void>());
    const allowEventSubmission = await Effect.runPromise(Deferred.make<void>());
    let publicationCalls = 0;
    const source: ScheduledSource = {
      cadence: Duration.hours(1),
      detect: Effect.succeed({ availability: 'detected', reason: { code: 'none' } }),
      id: 'claude.sessions',
      run: () =>
        Deferred.await(allowRun).pipe(Effect.as({ changed: true, inputCount: 1, outputCount: 1, warnings: [] })),
    };
    const port = createTerminalSourceControlPort({
      instanceId: '88888888-8888-4888-8888-888888888888',
      policyStore: { load: Effect.succeed({}), setEnabled: () => Effect.void },
      publication: {
        publish: Effect.sync(() => {
          publicationCalls++;
          return { changed: true, revision: `revision-${publicationCalls}` };
        }),
      },
      sources: new Map<CollectionSourceId, ScheduledSource>([['claude.sessions', source]]),
      wideEventSinkLayer: makeTestWideEventSinkLayer({
        diagnostics: noopWideEventSink.diagnostics,
        submit: () =>
          Deferred.succeed(eventSubmissionStarted, undefined).pipe(
            Effect.andThen(Deferred.await(allowEventSubmission)),
          ),
      }),
    });

    await port.start();
    let completed = false;
    const command = port.runSource('claude.sessions').then(() => {
      completed = true;
    });
    await Effect.runPromise(Deferred.succeed(allowRun, undefined));
    await Effect.runPromise(Deferred.await(eventSubmissionStarted));
    await Bun.sleep(0);
    const completedBeforeEvent = completed;
    const publicationsBeforeEvent = publicationCalls;
    await Effect.runPromise(Deferred.succeed(allowEventSubmission, undefined));
    await command;

    expect(completedBeforeEvent).toBe(false);
    expect(publicationsBeforeEvent).toBe(0);
    expect(publicationCalls).toBe(1);
    await port.dispose();
  });

  test('resolves a publish issued after a failed publication with the next successful attempt', async () => {
    let publicationCalls = 0;
    const port = createTerminalSourceControlPort({
      instanceId: '13131313-1313-4313-8313-131313131313',
      policyStore: { load: Effect.succeed({}), setEnabled: () => Effect.void },
      publication: {
        publish: Effect.suspend(() => {
          publicationCalls++;
          return publicationCalls === 1
            ? Effect.fail(new Error('fixture publication failure'))
            : Effect.succeed({ changed: true, revision: `revision-${publicationCalls}` });
        }),
      },
      sources: new Map(),
      wideEventSinkLayer: makeTestWideEventSinkLayer(noopWideEventSink),
    });

    await port.start();
    await expect(port.publish()).rejects.toThrow('The usage engine publication failed.');
    // The failed outcome is still the latest one when this request is recorded; it must not fail it.
    const published = await port.publish();

    expect(published.publication).toMatchObject({ lastOutcome: 'success', revision: 'revision-2' });
    expect(publicationCalls).toBe(2);
    await port.dispose();
  });

  test('rejects a waiting source command as an abort on its signal and on disposal', async () => {
    const started = Deferred.makeUnsafe<void>();
    const source: ScheduledSource = {
      cadence: Duration.hours(1),
      detect: Effect.succeed({ availability: 'detected', reason: { code: 'none' } }),
      id: 'claude.sessions',
      run: () => Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
    };
    const port = createTerminalSourceControlPort({
      initialDetection: 'deferred',
      instanceId: '14141414-1414-4414-8414-141414141414',
      policyStore: { load: Effect.succeed({}), setEnabled: () => Effect.void },
      publication: { publish: Effect.succeed({ changed: false, revision: 'revision-1' }) },
      sources: new Map<CollectionSourceId, ScheduledSource>([['claude.sessions', source]]),
      wideEventSinkLayer: makeTestWideEventSinkLayer(noopWideEventSink),
    });
    const controller = new AbortController();

    await port.start();
    const aborted = port.runSource('claude.sessions', controller.signal).catch((error: unknown) => error);
    await Effect.runPromise(Deferred.await(started));
    controller.abort();
    expect(await aborted).toMatchObject({ name: 'AbortError' });

    // The run is still active: this command joins it and only disposal ends its wait.
    const disposed = port.runSource('claude.sessions').catch((error: unknown) => error);
    await port.dispose();
    expect(await disposed).toMatchObject({ name: 'AbortError' });
  });

  test('does not finish disposal while an admitted publication promise is still in flight', async () => {
    const publicationStarted = await Effect.runPromise(Deferred.make<void>());
    const allowPublication = await Effect.runPromise(Deferred.make<void>());
    const port = createTerminalSourceControlPort({
      instanceId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      policyStore: { load: Effect.succeed({}), setEnabled: () => Effect.void },
      publication: {
        publish: Deferred.succeed(publicationStarted, undefined).pipe(
          Effect.andThen(Deferred.await(allowPublication)),
          Effect.as({ changed: false, revision: 'revision-1' }),
        ),
      },
      sources: new Map(),
      wideEventSinkLayer: makeTestWideEventSinkLayer(noopWideEventSink),
    });

    await port.start();
    const publication = port.publish();
    publication.catch(() => undefined);
    await Effect.runPromise(Deferred.await(publicationStarted));
    let disposed = false;
    const disposal = port.dispose().then(() => {
      disposed = true;
    });
    await Bun.sleep(10);
    const disposedBeforePublicationSettled = disposed;
    await Effect.runPromise(Deferred.succeed(allowPublication, undefined));
    await disposal;

    expect(disposedBeforePublicationSettled).toBe(false);
    expect(disposed).toBe(true);
  });

  test('coalesces a source policy change and its unchanged collection into one publication', async () => {
    let publicationCalls = 0;
    const source: ScheduledSource = {
      cadence: Duration.hours(1),
      detect: Effect.succeed({ availability: 'detected', reason: { code: 'none' } }),
      id: 'claude.sessions',
      run: () => Effect.succeed({ changed: false, inputCount: 0, outputCount: 0, warnings: [] }),
    };
    const port = createTerminalSourceControlPort({
      instanceId: '22222222-2222-4222-8222-222222222222',
      policyStore: {
        load: Effect.succeed({ 'claude.sessions': { enabled: false } }),
        setEnabled: () => Effect.void,
      },
      publication: {
        publish: Effect.sync(() => {
          publicationCalls++;
          return { changed: false, revision: `revision-${publicationCalls}` };
        }),
      },
      sources: new Map<CollectionSourceId, ScheduledSource>([['claude.sessions', source]]),
      wideEventSinkLayer: makeTestWideEventSinkLayer(noopWideEventSink),
    });

    await port.start();
    await port.setSourceEnabled('claude.sessions', true);

    expect(publicationCalls).toBe(1);
    await port.dispose();
  });

  test('replays the authoritative snapshot when a runtime subscribes after source-control startup', async () => {
    const source: ScheduledSource = {
      cadence: Duration.hours(1),
      detect: Effect.succeed({ availability: 'not-detected', reason: { code: 'input-missing' } }),
      id: 'claude.sessions',
      run: () => Effect.succeed({ changed: false, inputCount: 0, outputCount: 0, warnings: [] }),
    };
    const port = createTerminalSourceControlPort({
      instanceId: '66666666-6666-4666-8666-666666666666',
      policyStore: { load: Effect.succeed({}), setEnabled: () => Effect.void },
      publication: { publish: Effect.succeed({ changed: false, revision: 'revision-1' }) },
      sources: new Map<CollectionSourceId, ScheduledSource>([['claude.sessions', source]]),
      wideEventSinkLayer: makeTestWideEventSinkLayer(noopWideEventSink),
    });
    const started = await port.start();
    const controller = new AbortController();
    const iterator = port.changes(controller.signal)[Symbol.asyncIterator]();
    try {
      const replay = await Promise.race([
        iterator.next(),
        Bun.sleep(SETTLE_BOUND_MS).then(() => {
          throw new Error('Source-control snapshot replay timed out.');
        }),
      ]);
      expect(replay).toEqual({ done: false, value: started });
    } finally {
      controller.abort();
      await iterator.return?.();
      await port.dispose();
    }
  });

  test('redetects and runs only Cursor once without collecting unrelated sources', async () => {
    let cursorAvailable = false;
    let cursorRuns = 0;
    let unrelatedRuns = 0;
    let publicationCalls = 0;
    const cursor: ScheduledSource = {
      cadence: Duration.hours(1),
      detect: Effect.sync(() =>
        cursorAvailable
          ? { availability: 'detected' as const, reason: { code: 'none' as const } }
          : { availability: 'not-detected' as const, reason: { code: 'input-missing' as const } },
      ),
      id: 'cursor.sessions',
      run: () => {
        cursorRuns += 1;
        return Effect.succeed({ changed: true, inputCount: 1, outputCount: 1, warnings: [] });
      },
    };
    const unrelated: ScheduledSource = {
      cadence: Duration.hours(1),
      detect: Effect.succeed({ availability: 'detected', reason: { code: 'none' } }),
      id: 'claude.sessions',
      run: () => {
        unrelatedRuns += 1;
        return Effect.succeed({ changed: false, inputCount: 0, outputCount: 0, warnings: [] });
      },
    };
    const port = createTerminalSourceControlPort({
      instanceId: '77777777-7777-4777-8777-777777777777',
      policyStore: { load: Effect.succeed({}), setEnabled: () => Effect.void },
      publication: {
        publish: Effect.sync(() => {
          publicationCalls += 1;
          return { changed: true, revision: `revision-${publicationCalls}` };
        }),
      },
      sources: new Map<CollectionSourceId, ScheduledSource>([
        ['cursor.sessions', cursor],
        ['claude.sessions', unrelated],
      ]),
      wideEventSinkLayer: makeTestWideEventSinkLayer(noopWideEventSink),
    });

    await port.start();
    await port.runAllEnabled();
    const unrelatedBaseline = unrelatedRuns;
    cursorAvailable = true;
    await port.redetectAndRunSource('cursor.sessions');

    expect(cursorRuns).toBe(1);
    expect(unrelatedRuns).toBe(unrelatedBaseline);
    expect(publicationCalls).toBe(1);
    await port.dispose();
  });

  test('does not let a historical failed disabled source fail a later successful run-all command', async () => {
    const failingSource: ScheduledSource = {
      cadence: Duration.hours(1),
      detect: Effect.succeed({ availability: 'detected', reason: { code: 'none' } }),
      id: 'claude.sessions',
      run: () =>
        Effect.fail(
          new SourceRunError({
            cause: new Error('fixture failure'),
            message: 'fixture failure',
            sourceId: 'claude.sessions',
          }),
        ),
    };
    const successfulSource: ScheduledSource = {
      cadence: Duration.hours(1),
      detect: Effect.succeed({ availability: 'detected', reason: { code: 'none' } }),
      id: 'codex.sessions',
      run: () => Effect.succeed({ changed: false, inputCount: 0, outputCount: 0, warnings: [] }),
    };
    const port = createTerminalSourceControlPort({
      instanceId: '11111111-1111-4111-8111-111111111111',
      policyStore: {
        load: Effect.succeed({}),
        setEnabled: () => Effect.void,
      },
      publication: {
        publish: Effect.succeed({ changed: false, revision: 'revision-1' }),
      },
      sources: new Map<CollectionSourceId, ScheduledSource>([
        ['claude.sessions', failingSource],
        ['codex.sessions', successfulSource],
      ]),
      wideEventSinkLayer: makeTestWideEventSinkLayer(noopWideEventSink),
    });

    await port.start();
    await expect(port.runAllEnabled()).rejects.toThrow('source run failed');
    await port.setSourceEnabled('claude.sessions', false);
    await expect(port.runAllEnabled()).resolves.toBeUndefined();
    await port.dispose();
  });

  test('owns machine config changes and stale-confirmed merge persistence', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'plan052-engine-mutation-'));
    roots.push(root);
    const home = path.join(root, 'home');
    const dbPath = path.join(root, 'state', 'usage.sqlite');
    const inboxDirectory = path.join(root, 'state', 'inbox');
    await mkdir(inboxDirectory, { mode: 0o700, recursive: true });
    const storage = createLocalHistoryStorage(home);
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    await Effect.runPromise(writeMachineConfig(machine).pipe(Effect.provideService(LocalHistoryStorage, storage)));
    const mutableMachine = { ...machine };
    const port = createLiveUsageEngineMutationPort({
      configCwd: root,
      dbPath,
      inboxDirectory,
      machine: mutableMachine,
      now: () => now,
      operatorCwd: root,
      storage,
    });

    await port.setMachineLabel('Renamed Engine');
    const configured = await Effect.runPromise(
      ensureMachineConfig.pipe(Effect.provideService(LocalHistoryStorage, storage)),
    );
    expect(configured.label).toBe('Renamed Engine');
    expect(mutableMachine.label).toBe('Renamed Engine');

    const peerMachine = { id: 'peer-machine', label: 'Peer Machine' };
    const row = normalizeUsageRow({
      calls: 1,
      cost: actualCost(null),
      date: now,
      endDate: now,
      harness: 'Codex',
      model: 'gpt-5',
      name: 'Peer session',
      project: 'ai-usage',
      provider: 'OpenAI',
      tokens: { cr: 0, cw: 0, in: 10, out: 5 },
    });
    const mergePath = path.join(root, 'peer-merge.json');
    await writeFile(
      mergePath,
      serializeUsageMergeBundle(createUsageMergeBundle({ generatedAt: now, machine: peerMachine, rows: [row] })),
    );
    const preview = await port.previewMerge({
      command: 'preview-merge',
      input: { filePath: mergePath, kind: 'operator-file' },
    });
    await port.confirmMerge({
      command: 'confirm-merge',
      confirmationToken: preview.confirmationToken,
      documentDigest: preview.documentDigest,
      input: { filePath: mergePath, kind: 'operator-file' },
    });

    const stored = await Effect.runPromise(queryReportRows({ dbPath }));
    // Identity and warning excerpts are what make a superseded count readable, so the port must
    // forward them rather than reduce the bundle to counters.
    expect(preview).toMatchObject({
      bundle: { generatedAt: now.toISOString(), machineId: peerMachine.id, machineLabel: peerMachine.label },
      result: { inserted: 1 },
      rows: 1,
      warningItems: [],
    });
    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0]?.source.machineId).toBe(peerMachine.id);
  });

  test('traces each confirmed peer merge on its engine.command event without the label, the path or the root', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'plan131-engine-merge-trace-'));
    roots.push(root);
    const inboxDirectory = path.join(root, 'state', 'inbox');
    const temporaryRoot = path.join(root, 'temporary');
    await Promise.all([
      mkdir(inboxDirectory, { mode: 0o700, recursive: true }),
      mkdir(temporaryRoot, { mode: 0o700, recursive: true }),
    ]);
    const capture = makeCaptureWideEventSink();
    const instanceId = '88888888-8888-4888-8888-888888888888';
    const runtime = createLiveUsageEngineRuntime({
      sourceOptions: isolatedSourceOptions,
      acquireWriterLease: async () => ({ release: async () => undefined }),
      codexLiveAvailable: () => false,
      configCwd: root,
      dbPath: path.join(root, 'state', 'usage.sqlite'),
      initialSourceDetection: 'deferred',
      inboxDirectory,
      instanceId,
      now: () => now,
      operatorCwd: root,
      storage: createLocalHistoryStorage(path.join(root, 'home')),
      temporaryRoot,
      wideEventSinkLayer: Layer.merge(
        Layer.succeed(WideEventSink, capture),
        Layer.succeed(
          WideEventResourceService,
          makeAiUsageWideEventResource({ instanceId, nodeEnvironment: 'test', surface: 'engine' }),
        ),
      ),
    });
    const peerRow = (name: string) =>
      normalizeUsageRow({
        calls: 1,
        cost: actualCost(null),
        date: now,
        endDate: now,
        harness: 'Codex',
        model: 'gpt-5',
        name,
        project: 'ai-usage',
        provider: 'OpenAI',
        tokens: { cr: 0, cw: 0, in: 10, out: 5 },
      });
    const confirmPeerMerge = async (peer: UsageMachine, rows: readonly ReturnType<typeof peerRow>[], id: string) => {
      const mergePath = path.join(root, `${id}.json`);
      await writeFile(
        mergePath,
        serializeUsageMergeBundle(createUsageMergeBundle({ generatedAt: now, machine: peer, rows: [...rows] })),
      );
      const input = { filePath: mergePath, kind: 'operator-file' } as const;
      await runtime.executeCommand({ command: 'preview-merge', input }, `${id}-preview`);
      const preview = await runtime.waitForCommand(`${id}-preview`);
      if (preview.state !== 'succeeded' || preview.output.kind !== 'merge-preview') {
        throw new Error(`The merge preview did not succeed: ${JSON.stringify(preview)}`);
      }
      await runtime.executeCommand(
        {
          command: 'confirm-merge',
          confirmationToken: preview.output.confirmationToken,
          documentDigest: preview.output.documentDigest,
          input,
        },
        `${id}-confirm`,
      );
      await expect(runtime.waitForCommand(`${id}-confirm`)).resolves.toMatchObject({ state: 'succeeded' });
      return preview.output.documentDigest;
    };
    const uuidPeer = { id: '0b9f3a52-6c1d-4e8f-9a7b-2c3d4e5f6a7b', label: 'Private Peer Laptop' };
    const pathPeer = { id: '/home/operator/.ssh/id_ed25519', label: 'Private Path Peer' };

    await runtime.start();
    const uuidDigest = await confirmPeerMerge(uuidPeer, [peerRow('Peer session A'), peerRow('Peer session B')], 'uuid');
    const pathDigest = await confirmPeerMerge(pathPeer, [peerRow('Path peer session')], 'path');
    await runtime.dispose();

    const events = capture.events();
    const confirmations = events.filter(
      (event) => event.boundary === 'engine.command' && event.annotations.command === 'confirm-merge',
    );
    expect(confirmations).toHaveLength(2);
    expect(confirmations[0]).toMatchObject({
      annotations: {
        commandId: 'uuid-confirm',
        documentDigest: uuidDigest,
        mergeDeleted: 0,
        mergeFleetChanged: true,
        mergeInserted: 2,
        mergeReactivated: 0,
        mergeRows: 2,
        mergeSuperseded: 0,
        mergeUnchanged: 0,
        mergeUpdated: 0,
        mergeWarnings: 0,
        originMachineId: uuidPeer.id,
      },
      outcome: 'success',
    });
    expect(confirmations[1]?.annotations).toMatchObject({
      commandId: 'path-confirm',
      documentDigest: pathDigest,
      mergeInserted: 1,
      originMachineIdHash: expect.stringMatching(MACHINE_ID_HASH_PATTERN),
    });
    expect(confirmations[1]?.annotations).not.toHaveProperty('originMachineId');
    const serialized = JSON.stringify(events);
    for (const leaked of [uuidPeer.label, pathPeer.label, pathPeer.id, '.ssh', root]) {
      expect(serialized).not.toContain(leaked);
    }
  });

  test('removes an active preview handoff when abort wins after preview computation', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'plan052-engine-preview-abort-'));
    roots.push(root);
    const inboxDirectory = path.join(root, 'state', 'inbox');
    await mkdir(inboxDirectory, { mode: 0o700, recursive: true });
    const handoffId = parseUsageEngineHandoffId('active-preview-abort');
    const handoffPath = path.join(inboxDirectory, `${handoffId}.upload`);
    await writeFile(handoffPath, '{}', { mode: 0o600 });
    const previewStarted = await Effect.runPromise(Deferred.make<void>());
    const allowPreview = await Effect.runPromise(Deferred.make<void>());
    const mergeService: UsageFileMergeService = {
      confirmManualMergeBundle: () => Effect.die(new Error('Confirmation is not used by this fixture.')),
      previewManualMergeBundle: () =>
        Deferred.succeed(previewStarted, undefined).pipe(
          Effect.andThen(Deferred.await(allowPreview)),
          Effect.as({
            ...parseMergePreviewProof({
              confirmationToken: `v1.${'b'.repeat(64)}`,
              documentDigest: 'a'.repeat(64),
            }),
            bytes: 2,
            deleted: 0,
            fleetChanged: false,
            generatedAt: now.toISOString(),
            inserted: 0,
            machine: { id: 'preview-peer', label: 'Preview Peer' },
            omittedWarningCount: 0,
            reactivated: 0,
            rows: 0,
            superseded: 0,
            unchanged: 0,
            updated: 0,
            warningCount: 0,
            warningItems: [],
            warnings: 0,
          }),
        ),
    };
    const port = createLiveUsageEngineMutationPort({
      configCwd: root,
      dbPath: path.join(root, 'state', 'usage.sqlite'),
      inboxDirectory,
      machine,
      mergeService,
      operatorCwd: root,
      storage: createLocalHistoryStorage(path.join(root, 'home')),
    });
    const abort = new AbortController();
    const preview = port.previewMerge(
      { command: 'preview-merge', input: { handoffId, kind: 'inbox-handoff' } },
      abort.signal,
    );
    await Effect.runPromise(Deferred.await(previewStarted));

    abort.abort();
    await Effect.runPromise(Deferred.succeed(allowPreview, undefined));

    await expect(preview).rejects.toThrow('aborted');
    await expect(Bun.file(handoffPath).exists()).resolves.toBe(false);
  });

  test('carries the reactivated count of a merge preview to the control contract', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'plan159-engine-preview-reactivated-'));
    roots.push(root);
    const inboxDirectory = path.join(root, 'state', 'inbox');
    await mkdir(inboxDirectory, { mode: 0o700, recursive: true });
    const handoffId = parseUsageEngineHandoffId('reactivated-preview');
    await writeFile(path.join(inboxDirectory, `${handoffId}.upload`), '{}', { mode: 0o600 });
    const mergeService: UsageFileMergeService = {
      confirmManualMergeBundle: () => Effect.die(new Error('Confirmation is not used by this fixture.')),
      previewManualMergeBundle: () =>
        Effect.succeed({
          ...parseMergePreviewProof({
            confirmationToken: `v1.${'b'.repeat(64)}`,
            documentDigest: 'a'.repeat(64),
          }),
          bytes: 2,
          deleted: 0,
          fleetChanged: true,
          generatedAt: now.toISOString(),
          inserted: 0,
          machine: { id: 'preview-peer', label: 'Preview Peer' },
          omittedWarningCount: 0,
          reactivated: 1,
          rows: 1,
          superseded: 0,
          unchanged: 0,
          updated: 1,
          warningCount: 0,
          warningItems: [],
          warnings: 0,
        }),
    };
    const port = createLiveUsageEngineMutationPort({
      configCwd: root,
      dbPath: path.join(root, 'state', 'usage.sqlite'),
      inboxDirectory,
      machine,
      mergeService,
      operatorCwd: root,
      storage: createLocalHistoryStorage(path.join(root, 'home')),
    });

    const output = await port.previewMerge(
      { command: 'preview-merge', input: { handoffId, kind: 'inbox-handoff' } },
      new AbortController().signal,
    );

    expect(parseUsageEngineMergePreviewOutput(output).result).toMatchObject({ reactivated: 1, updated: 1 });
  });

  test('surfaces both machine config and database compensation failures', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'plan052-engine-machine-compensation-'));
    roots.push(root);
    const inboxDirectory = path.join(root, 'state', 'inbox');
    await mkdir(inboxDirectory, { mode: 0o700, recursive: true });
    const mutableMachine = { id: 'saga-machine', label: 'Old Label' };
    let updateCalls = 0;
    const port = createLiveUsageEngineMutationPort({
      configCwd: root,
      dbPath: path.join(root, 'state', 'usage.sqlite'),
      inboxDirectory,
      machine: mutableMachine,
      operatorCwd: root,
      storage: createLocalHistoryStorage(path.join(root, 'home')),
      updateMachineLabel: () => {
        updateCalls++;
        return updateCalls === 1
          ? Promise.resolve()
          : Promise.reject(new Error('injected database compensation failure'));
      },
      writeMachine: () => Promise.reject(new Error('injected config write failure')),
    });

    const failure = await port.setMachineLabel('New Label').catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UsageEngineFatalConsistencyError);
    expect((failure as AggregateError).errors.map(String)).toEqual([
      'Error: injected config write failure',
      'Error: injected database compensation failure',
    ]);
    expect(mutableMachine.label).toBe('Old Label');
  });

  test('cancels an autonomous source waiting behind a fatal mutation before it can write', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'plan052-engine-fatal-source-race-'));
    roots.push(root);
    const inboxDirectory = path.join(root, 'state', 'inbox');
    await mkdir(inboxDirectory, { mode: 0o700, recursive: true });
    const writerGate = createUsageEngineWriterGate();
    let releaseConfigWrite = (): void => undefined;
    let signalConfigWriteStarted = (): void => undefined;
    const configWriteBlocked = new Promise<void>((resolve) => {
      releaseConfigWrite = resolve;
    });
    const configWriteStarted = new Promise<void>((resolve) => {
      signalConfigWriteStarted = resolve;
    });
    let updateCalls = 0;
    const mutation = createLiveUsageEngineMutationPort({
      configCwd: root,
      dbPath: path.join(root, 'state', 'usage.sqlite'),
      inboxDirectory,
      machine: { id: 'fatal-race-machine', label: 'Old Label' },
      operatorCwd: root,
      storage: createLocalHistoryStorage(path.join(root, 'home')),
      updateMachineLabel: () => {
        updateCalls++;
        return updateCalls === 1
          ? Promise.resolve()
          : Promise.reject(new Error('injected database compensation failure'));
      },
      writeMachine: async () => {
        signalConfigWriteStarted();
        await configWriteBlocked;
        throw new Error('injected config write failure');
      },
      writerGate,
    });
    const fatalMutation = mutation.setMachineLabel('New Label');
    await configWriteStarted;
    let sourceRuns = 0;
    const source: ScheduledSource = {
      cadence: Duration.hours(1),
      detect: Effect.succeed({ availability: 'detected', reason: { code: 'none' } }),
      id: 'claude.sessions',
      run: () => {
        sourceRuns++;
        return Effect.succeed({ changed: true, inputCount: 1, outputCount: 1, warnings: [] });
      },
    };
    const sourcePort = createTerminalSourceControlPort({
      instanceId: '99999999-9999-4999-8999-999999999999',
      policyStore: { load: Effect.succeed({}), setEnabled: () => Effect.void },
      publication: { publish: Effect.succeed({ changed: true, revision: 'forbidden-revision' }) },
      sources: new Map<CollectionSourceId, ScheduledSource>([['claude.sessions', source]]),
      wideEventSinkLayer: makeTestWideEventSinkLayer(noopWideEventSink),
      writerGate,
    });
    const queued = await sourcePort.start();
    const changesAbort = new AbortController();
    const changes = sourcePort.changes(changesAbort.signal)[Symbol.asyncIterator]();

    expect(queued.sources.find(({ id }) => id === 'claude.sessions')?.lifecycle).toBe('queued');
    releaseConfigWrite();
    const failure = await fatalMutation.catch((error: unknown) => error);
    let terminal = queued;
    while (terminal.queueDepth !== 0) {
      const next = await Promise.race([
        changes.next(),
        Bun.sleep(500).then(() => {
          throw new Error('Timed out waiting for the poisoned source job to cancel.');
        }),
      ]);
      if (next.done) {
        throw new Error('Source-control changes ended before the poisoned job was cancelled.');
      }
      terminal = next.value;
    }

    expect(failure).toBeInstanceOf(UsageEngineFatalConsistencyError);
    expect(writerGate.isClosed()).toBe(true);
    expect(sourceRuns).toBe(0);
    expect(terminal.sources.find(({ id }) => id === 'claude.sessions')?.lifecycle).not.toBe('queued');
    changesAbort.abort();
    await changes.return?.();
    await sourcePort.dispose();
  });

  test('removes a Cursor handoff when cancellation wins before writer-gate admission', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'plan052-engine-cursor-gate-cancel-'));
    roots.push(root);
    const inboxDirectory = path.join(root, 'state', 'inbox');
    await mkdir(inboxDirectory, { mode: 0o700, recursive: true });
    const writerGate = createUsageEngineWriterGate();
    let releaseHolder = (): void => undefined;
    let signalHolderEntered = (): void => undefined;
    const holderRelease = new Promise<void>((resolve) => {
      releaseHolder = resolve;
    });
    const holderEntered = new Promise<void>((resolve) => {
      signalHolderEntered = resolve;
    });
    const holder = writerGate.run(async () => {
      signalHolderEntered();
      await holderRelease;
    });
    await holderEntered;
    const handoffId = parseUsageEngineHandoffId('cursor-gate-cancel');
    const handoffPath = path.join(inboxDirectory, `${handoffId}.upload`);
    await writeFile(handoffPath, 'Date,User,Kind,Model,Cost\n2026-07-30,user,chat,gpt-5,1\n', { mode: 0o600 });
    const port = createLiveUsageEngineMutationPort({
      configCwd: root,
      dbPath: path.join(root, 'state', 'usage.sqlite'),
      inboxDirectory,
      machine,
      operatorCwd: root,
      storage: createLocalHistoryStorage(path.join(root, 'home')),
      writerGate,
    });
    const abort = new AbortController();
    const importResult = port.importCursor(
      { command: 'import-cursor', input: { handoffId, kind: 'inbox-handoff' } },
      abort.signal,
    );

    abort.abort();
    await expect(importResult).rejects.toThrow();
    await expect(Bun.file(handoffPath).exists()).resolves.toBe(false);
    releaseHolder();
    await holder;
  });

  test('creates the quota helpers working directory owner-only in the engine state directory at start', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'plan136-engine-quota-helpers-'));
    roots.push(root);
    const dbPath = path.join(root, 'state', 'usage.sqlite');
    const inboxDirectory = path.join(root, 'state', 'inbox');
    const temporaryRoot = path.join(root, 'temporary');
    await Promise.all([
      mkdir(inboxDirectory, { mode: 0o700, recursive: true }),
      mkdir(temporaryRoot, { mode: 0o700, recursive: true }),
    ]);
    const storage = createLocalHistoryStorage(path.join(root, 'home'));
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    await Effect.runPromise(writeMachineConfig(machine).pipe(Effect.provideService(LocalHistoryStorage, storage)));
    const runtime = createLiveUsageEngineRuntime({
      sourceOptions: isolatedSourceOptions,
      acquireWriterLease: async () => ({ release: async () => undefined }),
      codexLiveAvailable: () => false,
      configCwd: root,
      dbPath,
      inboxDirectory,
      instanceId: '13613613-6136-4136-8136-136136136136',
      now: () => now,
      operatorCwd: root,
      storage,
      temporaryRoot,
      wideEventSinkLayer: makeTestWideEventSinkLayer(noopWideEventSink),
    });

    await runtime.start();
    const quotaHelpers = await lstat(path.join(root, 'state', 'quota-helpers'));
    await runtime.dispose();

    expect(quotaHelpers.isDirectory()).toBe(true);
    expect(quotaHelpers.mode % 0o1000).toBe(0o700);
  });

  test('reconciles stored local rows to authoritative machine config before initial publication', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'plan052-engine-machine-reconcile-'));
    roots.push(root);
    const dbPath = path.join(root, 'state', 'usage.sqlite');
    const inboxDirectory = path.join(root, 'state', 'inbox');
    const temporaryRoot = path.join(root, 'legacy-temp');
    await Promise.all([
      mkdir(inboxDirectory, { mode: 0o700, recursive: true }),
      mkdir(temporaryRoot, { mode: 0o700, recursive: true }),
    ]);
    const storage = createLocalHistoryStorage(path.join(root, 'home'));
    const oldMachine = { id: 'reconcile-machine', label: 'Old Label' };
    const configuredMachine = { ...oldMachine, label: 'Authoritative Label' };
    const row = normalizeUsageRow({
      calls: 1,
      cost: actualCost(null),
      date: now,
      endDate: now,
      harness: 'Codex',
      model: 'gpt-5',
      name: 'Reconcile session',
      project: 'ai-usage',
      provider: 'OpenAI',
      tokens: { cr: 0, cw: 0, in: 10, out: 5 },
    });
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    await Effect.runPromise(importLocalRows({ dbPath, machine: oldMachine, rows: [row] }));
    await Effect.runPromise(
      writeMachineConfig(configuredMachine).pipe(Effect.provideService(LocalHistoryStorage, storage)),
    );
    const runtime = createLiveUsageEngineRuntime({
      sourceOptions: isolatedSourceOptions,
      acquireWriterLease: async () => ({ release: async () => undefined }),
      codexLiveAvailable: () => false,
      configCwd: root,
      dbPath,
      inboxDirectory,
      instanceId: '88888888-8888-4888-8888-888888888888',
      now: () => now,
      operatorCwd: root,
      storage,
      temporaryRoot,
      wideEventSinkLayer: makeTestWideEventSinkLayer(noopWideEventSink),
    });

    await runtime.start();
    const stored = await Effect.runPromise(queryReportRows({ dbPath }));
    await runtime.dispose();

    expect(stored.rows[0]?.source.machineLabel).toBe(configuredMachine.label);
  });

  test('persists project mutations and publishes each resulting report revision', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'plan052-engine-project-mutations-'));
    roots.push(root);
    const dbPath = path.join(root, 'state', 'usage.sqlite');
    const inboxDirectory = path.join(root, 'state', 'inbox');
    const temporaryRoot = path.join(root, 'temporary');
    await Promise.all([
      mkdir(inboxDirectory, { mode: 0o700, recursive: true }),
      mkdir(temporaryRoot, { mode: 0o700, recursive: true }),
    ]);
    const storage = createLocalHistoryStorage(path.join(root, 'home'));
    const configuredMachine = { id: 'project-mutation-machine', label: 'Project Mutation Machine' };
    const row = {
      ...normalizeUsageRow({
        calls: 1,
        cost: actualCost(null),
        date: now,
        endDate: now,
        harness: 'Codex',
        model: 'gpt-5',
        name: 'Project mutation session',
        project: 'raw-project',
        provider: 'OpenAI',
        tokens: { cr: 0, cw: 0, in: 10, out: 5 },
      }),
      source: {
        harnessKey: 'codex',
        sourcePath: '/work/raw-project',
        sourceSessionId: 'project-mutation-session',
      },
    };
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    await Effect.runPromise(importLocalRows({ dbPath, machine: configuredMachine, rows: [row] }));
    await Effect.runPromise(
      writeMachineConfig(configuredMachine).pipe(Effect.provideService(LocalHistoryStorage, storage)),
    );
    const runtime = createLiveUsageEngineRuntime({
      sourceOptions: isolatedSourceOptions,
      acquireWriterLease: async () => ({ release: async () => undefined }),
      codexLiveAvailable: () => false,
      configCwd: root,
      dbPath,
      inboxDirectory,
      initialSourceDetection: 'deferred',
      instanceId: 'abababab-abab-4bab-8bab-abababababab',
      now: () => now,
      operatorCwd: root,
      storage,
      temporaryRoot,
      wideEventSinkLayer: makeTestWideEventSinkLayer(noopWideEventSink),
    });

    await runtime.start();
    const initial = await Effect.runPromise(queryCurrentServedReportRevision({ dbPath, now: now.getTime() }));
    await runtime.executeCommand(
      {
        command: 'replace-project-aliases',
        projectAliases: [{ match: ['/work/raw-project'], name: 'Aliased Project' }],
      },
      'project-aliases',
    );
    await expect(runtime.waitForCommand('project-aliases')).resolves.toMatchObject({
      command: 'replace-project-aliases',
      state: 'succeeded',
    });
    const afterAliases = await Effect.runPromise(queryCurrentServedReportRevision({ dbPath, now: now.getTime() }));
    const aliasConfig = await Effect.runPromise(
      readAiUsageConfig.pipe(Effect.provideService(LocalHistoryStorage, storage)),
    );
    expect(aliasConfig.projectAliases).toEqual([{ match: ['/work/raw-project'], name: 'Aliased Project' }]);
    expect(afterAliases.revision).not.toBe(initial.revision);

    const exactSelector = { machineId: configuredMachine.id, sourcePath: '/work/raw-project' };
    const sourceReference = parseUsageEngineProjectSourceReference(
      `project-source:${createHash('sha256').update(projectSourceSelectorKey(exactSelector)).digest('hex')}`,
    );
    await runtime.executeCommand(
      {
        command: 'replace-project-groups-by-reference',
        projectGroups: [
          {
            id: 'project-group',
            name: 'Project Group',
            sources: [sourceReference],
          },
        ],
        revision: parseUsageEnginePublicationRevision(afterAliases.revision),
      },
      'project-groups',
    );
    await expect(runtime.waitForCommand('project-groups')).resolves.toMatchObject({
      command: 'replace-project-groups-by-reference',
      state: 'succeeded',
    });
    const afterGroups = await Effect.runPromise(queryCurrentServedReportRevision({ dbPath, now: now.getTime() }));
    const groupConfig = await Effect.runPromise(
      readAiUsageConfig.pipe(Effect.provideService(LocalHistoryStorage, storage)),
    );
    await runtime.executeCommand(
      {
        campaignKey: 'project-mutation-machine:codex:project-mutation-session',
        command: 'set-campaign-label-override',
        label: 'Release train',
      },
      'campaign-label',
    );
    await expect(runtime.waitForCommand('campaign-label')).resolves.toMatchObject({
      command: 'set-campaign-label-override',
      state: 'succeeded',
    });
    const afterCampaignLabel = await Effect.runPromise(
      queryCurrentServedReportRevision({ dbPath, now: now.getTime() }),
    );
    const campaignConfig = await Effect.runPromise(
      readAiUsageConfig.pipe(Effect.provideService(LocalHistoryStorage, storage)),
    );
    await runtime.executeCommand(
      {
        campaignKey: 'project-mutation-machine:codex:project-mutation-session',
        command: 'set-campaign-label-override',
        label: null,
      },
      'campaign-label-reset',
    );
    await expect(runtime.waitForCommand('campaign-label-reset')).resolves.toMatchObject({ state: 'succeeded' });
    const resetCampaignConfig = await Effect.runPromise(
      readAiUsageConfig.pipe(Effect.provideService(LocalHistoryStorage, storage)),
    );
    await runtime.dispose();

    expect(groupConfig.projectGroups).toEqual([
      {
        id: 'project-group',
        name: 'Project Group',
        sources: [exactSelector],
      },
    ]);
    expect(afterGroups.revision).not.toBe(afterAliases.revision);
    expect(campaignConfig.campaignLabelOverrides).toEqual([
      {
        campaignKey: 'project-mutation-machine:codex:project-mutation-session',
        label: 'Release train',
      },
    ]);
    expect(afterCampaignLabel.revision).toBe(afterGroups.revision);
    expect(resetCampaignConfig.campaignLabelOverrides).toBeUndefined();
  });

  // A replacement by reference names the served revision its groups were read at. The engine accepts it
  // only while the config's project groups still equal that revision's, compared inside the locked
  // config update; otherwise it refuses with `project-groups-stale` and writes nothing (ADR 0116).
  describe('project group replacement by reference against the current groups', () => {
    const projectMachine = { id: 'project-groups-machine', label: 'Project Groups Machine' };
    const selectorFor = (sourcePath: string) => ({ machineId: projectMachine.id, sourcePath });
    const referenceFor = (sourcePath: string) =>
      parseUsageEngineProjectSourceReference(
        `project-source:${createHash('sha256')
          .update(projectSourceSelectorKey(selectorFor(sourcePath)))
          .digest('hex')}`,
      );
    const rowFor = (project: string) => ({
      ...normalizeUsageRow({
        calls: 1,
        cost: actualCost(null),
        date: now,
        endDate: now,
        harness: 'Codex',
        model: 'gpt-5',
        name: `${project} session`,
        project,
        provider: 'OpenAI',
        tokens: { cr: 0, cw: 0, in: 10, out: 5 },
      }),
      source: { harnessKey: 'codex', sourcePath: `/work/${project}`, sourceSessionId: `${project}-session` },
    });

    const startProjectGroupEngine = async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'project-groups-cas-'));
      roots.push(root);
      const dbPath = path.join(root, 'state', 'usage.sqlite');
      const inboxDirectory = path.join(root, 'state', 'inbox');
      const temporaryRoot = path.join(root, 'temporary');
      await Promise.all([
        mkdir(inboxDirectory, { mode: 0o700, recursive: true }),
        mkdir(temporaryRoot, { mode: 0o700, recursive: true }),
      ]);
      const storage = createLocalHistoryStorage(path.join(root, 'home'));
      let clock = now;
      await Effect.runPromise(initializeUsageStore({ dbPath }));
      await Effect.runPromise(
        importLocalRows({ dbPath, machine: projectMachine, rows: [rowFor('project-a'), rowFor('project-b')] }),
      );
      await Effect.runPromise(
        writeMachineConfig(projectMachine).pipe(Effect.provideService(LocalHistoryStorage, storage)),
      );
      const runtime = createLiveUsageEngineRuntime({
        sourceOptions: isolatedSourceOptions,
        acquireWriterLease: async () => ({ release: async () => undefined }),
        codexLiveAvailable: () => false,
        configCwd: root,
        dbPath,
        inboxDirectory,
        initialSourceDetection: 'deferred',
        instanceId: 'efefefef-efef-4fef-8fef-efefefefefef',
        now: () => clock,
        operatorCwd: root,
        storage,
        temporaryRoot,
        wideEventSinkLayer: makeTestWideEventSinkLayer(noopWideEventSink),
      });
      await runtime.start();
      let commands = 0;
      const configPath = aiUsageConfigPath(storage);
      return {
        advanceClock: (milliseconds: number): void => {
          clock = new Date(clock.getTime() + milliseconds);
        },
        configBytes: async (): Promise<string | null> =>
          (await Bun.file(configPath).exists()) ? await Bun.file(configPath).text() : null,
        configPath,
        configuredGroups: async () =>
          (await Effect.runPromise(readAiUsageConfig.pipe(Effect.provideService(LocalHistoryStorage, storage))))
            .projectGroups,
        currentRevision: async () =>
          (await Effect.runPromise(queryCurrentServedReportRevision({ dbPath, now: clock.getTime() }))).revision,
        dispose: async () => await runtime.dispose(),
        run: async (command: UsageEngineCommand) => {
          commands += 1;
          const commandId = `project-groups-${commands}`;
          await runtime.executeCommand(command, commandId);
          return await runtime.waitForCommand(commandId);
        },
      };
    };
    type ProjectGroupEngine = Awaited<ReturnType<typeof startProjectGroupEngine>>;

    const byReference = (
      revision: string,
      groups: readonly { readonly id: string; readonly name: string; readonly sources: readonly string[] }[],
    ): UsageEngineCommand => ({
      command: 'replace-project-groups-by-reference',
      projectGroups: groups.map((group) => ({
        id: group.id,
        name: group.name,
        sources: group.sources.map(referenceFor),
      })),
      revision: parseUsageEnginePublicationRevision(revision),
    });
    const byValue = (
      groups: readonly { readonly id: string; readonly name: string; readonly sources: readonly string[] }[],
    ): UsageEngineCommand => ({
      command: 'replace-project-groups',
      projectGroups: groups.map((group) => ({
        id: group.id,
        name: group.name,
        sources: group.sources.map(selectorFor),
      })),
    });
    const groupA = { id: 'group-a', name: 'Group A', sources: ['/work/project-a'] };
    const groupB = { id: 'group-b', name: 'Group B', sources: ['/work/project-b'] };
    const stale = { error: { code: 'project-groups-stale' }, state: 'failed' } as const;
    const succeeded = { state: 'succeeded' } as const;

    const withEngine = async (scenario: (engine: ProjectGroupEngine) => Promise<void>): Promise<void> => {
      const engine = await startProjectGroupEngine();
      try {
        await scenario(engine);
      } finally {
        await engine.dispose();
      }
    };

    test('accepts a replacement read from the groups the config still holds', async () => {
      await withEngine(async (engine) => {
        const read = await engine.currentRevision();
        expect(await engine.run(byReference(read, [groupA]))).toMatchObject(succeeded);
        expect(await engine.configuredGroups()).toEqual([
          { id: 'group-a', name: 'Group A', sources: [selectorFor('/work/project-a')] },
        ]);
      });
    });

    test('accepts a replacement read at an older revision when later publications left the groups unchanged', async () => {
      await withEngine(async (engine) => {
        const read = await engine.currentRevision();
        // A publication with no project group write: what a collection cycle does while a detail is open.
        expect(
          await engine.run({
            command: 'replace-project-aliases',
            projectAliases: [{ match: ['/work/project-b'], name: 'Aliased B' }],
          }),
        ).toMatchObject(succeeded);
        expect(await engine.currentRevision()).not.toBe(read);
        expect(await engine.run(byReference(read, [groupA]))).toMatchObject(succeeded);
        expect((await engine.configuredGroups())?.map((group) => group.id)).toEqual(['group-a']);
      });
    });

    test('refuses a replacement read at a superseded revision that has since expired, and writes nothing', async () => {
      await withEngine(async (engine) => {
        expect(await engine.run(byValue([groupA]))).toMatchObject(succeeded);
        const read = await engine.currentRevision();
        // A publication with no project group write supersedes the revision the view keeps.
        expect(
          await engine.run({
            command: 'replace-project-aliases',
            projectAliases: [{ match: ['/work/project-b'], name: 'Aliased B' }],
          }),
        ).toMatchObject(succeeded);
        expect(await engine.currentRevision()).not.toBe(read);
        // Past the served-revision TTL (five minutes): the groups that were read can no longer be checked.
        engine.advanceClock(6 * 60 * 1000);
        const before = await engine.configBytes();
        expect(await engine.run(byReference(read, [groupA, groupB]))).toMatchObject(stale);
        expect(await engine.configBytes()).toBe(before);
      });
    });

    test('refuses a replacement read at a revision the store does not hold, and writes nothing', async () => {
      await withEngine(async (engine) => {
        expect(await engine.run(byValue([groupA]))).toMatchObject(succeeded);
        const before = await engine.configBytes();
        expect(await engine.run(byReference('unknown-revision', [groupA, groupB]))).toMatchObject(stale);
        expect(await engine.configBytes()).toBe(before);
      });
    });

    test('refuses a second replacement read before an earlier one was accepted, and writes nothing', async () => {
      await withEngine(async (engine) => {
        const read = await engine.currentRevision();
        expect(await engine.run(byReference(read, [groupA]))).toMatchObject(succeeded);
        const before = await engine.configBytes();
        expect(await engine.run(byReference(read, [groupB]))).toMatchObject(stale);
        expect(await engine.configBytes()).toBe(before);
      });
    });

    test('refuses a replacement read before a replacement by value, and writes nothing', async () => {
      await withEngine(async (engine) => {
        const read = await engine.currentRevision();
        expect(await engine.run(byValue([groupB]))).toMatchObject(succeeded);
        const before = await engine.configBytes();
        expect(await engine.run(byReference(read, [groupA]))).toMatchObject(stale);
        expect(await engine.configBytes()).toBe(before);
      });
    });

    test('refuses a replacement read before the config was edited by hand, and writes nothing', async () => {
      await withEngine(async (engine) => {
        const read = await engine.currentRevision();
        await mkdir(path.dirname(engine.configPath), { mode: 0o700, recursive: true });
        await writeFile(
          engine.configPath,
          `${JSON.stringify({ projectGroups: [{ ...groupB, sources: groupB.sources.map(selectorFor) }] }, null, 2)}\n`,
          { mode: 0o600 },
        );
        const before = await engine.configBytes();
        // Nothing published the edit: the revision the editor read is still the current one.
        expect(await engine.currentRevision()).toBe(read);
        expect(await engine.run(byReference(read, [groupA]))).toMatchObject(stale);
        expect(await engine.configBytes()).toBe(before);
      });
    });

    test('refuses a replacement read before the same groups were written in another order', async () => {
      await withEngine(async (engine) => {
        expect(await engine.run(byValue([groupA, groupB]))).toMatchObject(succeeded);
        const read = await engine.currentRevision();
        expect(await engine.run(byValue([groupB, groupA]))).toMatchObject(succeeded);
        const before = await engine.configBytes();
        expect(await engine.run(byReference(read, [groupA]))).toMatchObject(stale);
        expect(await engine.configBytes()).toBe(before);
      });
    });

    test('refuses a source reference neither the current nor the read groups know with the same code', async () => {
      await withEngine(async (engine) => {
        const initial = await engine.currentRevision();
        expect(await engine.run(byValue([groupA]))).toMatchObject(succeeded);
        // Read at the revision that published group A, so the groups compared are equal: only the
        // reference is unknown.
        const read = await engine.currentRevision();
        expect(read).not.toBe(initial);
        const before = await engine.configBytes();
        expect(
          await engine.run({
            command: 'replace-project-groups-by-reference',
            projectGroups: [
              {
                id: 'unknown-group',
                name: 'Unknown Group',
                sources: [parseUsageEngineProjectSourceReference(`project-source:${'0'.repeat(64)}`)],
              },
            ],
            revision: parseUsageEnginePublicationRevision(read),
          }),
        ).toMatchObject(stale);
        expect(await engine.configBytes()).toBe(before);
      });
    });
  });

  test('cleans rejected handoffs and preserves stale typing when its cleanup also fails', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'plan052-engine-handoff-cleanup-'));
    roots.push(root);
    const home = path.join(root, 'home');
    const dbPath = path.join(root, 'state', 'usage.sqlite');
    const inboxDirectory = path.join(root, 'state', 'inbox');
    await mkdir(inboxDirectory, { mode: 0o700, recursive: true });
    const storage = createLocalHistoryStorage(home);
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    await Effect.runPromise(
      writeMachineConfig({ id: 'cleanup-machine', label: 'Cleanup Machine' }).pipe(
        Effect.provideService(LocalHistoryStorage, storage),
      ),
    );
    let failCleanup = false;
    const cleanupFailures: string[] = [];
    const port = createLiveUsageEngineMutationPort({
      configCwd: root,
      dbPath,
      inboxDirectory,
      machine: { id: 'cleanup-machine', label: 'Cleanup Machine' },
      now: () => now,
      operatorCwd: root,
      readInput: async (input, inputOptions) => {
        const opened = await readUsageEngineInput(input, inputOptions);
        return failCleanup
          ? { ...opened, remove: () => Promise.reject(new Error('injected stale cleanup failure')) }
          : opened;
      },
      reportCleanupFailure: (operation) => cleanupFailures.push(operation),
      storage,
    });

    const invalidPath = path.join(inboxDirectory, 'invalid-merge.upload');
    await writeFile(invalidPath, '{', { mode: 0o600 });
    await expect(
      port.previewMerge({
        command: 'preview-merge',
        input: { handoffId: parseUsageEngineHandoffId('invalid-merge'), kind: 'inbox-handoff' },
      }),
    ).rejects.toThrow();
    await expect(Bun.file(invalidPath).exists()).resolves.toBe(false);

    const peerMachine = { id: 'cleanup-peer', label: 'Cleanup Peer' };
    const previewPath = path.join(inboxDirectory, 'stale-preview.upload');
    const validBundle = serializeUsageMergeBundle(createUsageMergeBundle({ machine: peerMachine, rows: [] }));
    await writeFile(previewPath, validBundle, { mode: 0o600 });
    const preview = await port.previewMerge({
      command: 'preview-merge',
      input: { handoffId: parseUsageEngineHandoffId('stale-preview'), kind: 'inbox-handoff' },
    });
    await expect(Bun.file(previewPath).exists()).resolves.toBe(false);
    const confirmPath = path.join(inboxDirectory, 'stale-confirm.upload');
    await writeFile(confirmPath, `${validBundle}\n`, { mode: 0o600 });
    failCleanup = true;
    await expect(
      port.confirmMerge({
        command: 'confirm-merge',
        confirmationToken: preview.confirmationToken,
        documentDigest: preview.documentDigest,
        input: { handoffId: parseUsageEngineHandoffId('stale-confirm'), kind: 'inbox-handoff' },
      }),
    ).rejects.toMatchObject({ code: 'preview-stale', name: 'UsageEngineCommandError' });
    await expect(Bun.file(confirmPath).exists()).resolves.toBe(false);
    expect(cleanupFailures).toEqual(['confirm-merge']);
  });

  test('publishes after a committed merge even when handoff cleanup fails', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'plan052-engine-merge-cleanup-failure-'));
    roots.push(root);
    const dbPath = path.join(root, 'state', 'usage.sqlite');
    const inboxDirectory = path.join(root, 'state', 'inbox');
    await mkdir(inboxDirectory, { mode: 0o700, recursive: true });
    const storage = createLocalHistoryStorage(path.join(root, 'home'));
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const cleanupFailures: string[] = [];
    let injectCleanupFailure = false;
    const port = createLiveUsageEngineMutationPort({
      configCwd: root,
      dbPath,
      inboxDirectory,
      machine,
      now: () => now,
      operatorCwd: root,
      readInput: async (input, options) => {
        const opened = await readUsageEngineInput(input, options);
        return injectCleanupFailure
          ? { ...opened, remove: () => Promise.reject(new Error('injected cleanup failure')) }
          : opened;
      },
      reportCleanupFailure: (operation) => cleanupFailures.push(operation),
      storage,
    });
    const peerMachine = { id: 'cleanup-failure-peer', label: 'Cleanup Failure Peer' };
    const row = normalizeUsageRow({
      calls: 1,
      cost: actualCost(null),
      date: now,
      endDate: now,
      harness: 'Codex',
      model: 'gpt-5',
      name: 'Cleanup failure session',
      project: 'ai-usage',
      provider: 'OpenAI',
      tokens: { cr: 0, cw: 0, in: 10, out: 5 },
    });
    const bundleText = serializeUsageMergeBundle(createUsageMergeBundle({ machine: peerMachine, rows: [row] }));
    const previewPath = path.join(inboxDirectory, 'merge-cleanup-preview.upload');
    await writeFile(previewPath, bundleText, { mode: 0o600 });
    const previewInput = {
      handoffId: parseUsageEngineHandoffId('merge-cleanup-preview'),
      kind: 'inbox-handoff' as const,
    };
    const preview = await port.previewMerge({ command: 'preview-merge', input: previewInput });
    await expect(Bun.file(previewPath).exists()).resolves.toBe(false);
    const confirmPath = path.join(inboxDirectory, 'merge-cleanup-confirm.upload');
    await writeFile(confirmPath, bundleText, { mode: 0o600 });
    injectCleanupFailure = true;

    await port.confirmMerge({
      command: 'confirm-merge',
      confirmationToken: preview.confirmationToken,
      documentDigest: preview.documentDigest,
      input: { handoffId: parseUsageEngineHandoffId('merge-cleanup-confirm'), kind: 'inbox-handoff' },
    });

    expect((await Effect.runPromise(queryReportRows({ dbPath }))).rows).toHaveLength(1);
    expect(await Bun.file(confirmPath).exists()).toBe(true);
    expect(cleanupFailures).toEqual(['confirm-merge']);
  });

  test('emits one privacy-safe engine diagnostic when committed handoff cleanup fails', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'plan052-engine-cleanup-event-'));
    roots.push(root);
    const dbPath = path.join(root, 'state', 'usage.sqlite');
    const inboxDirectory = path.join(root, 'state', 'inbox');
    const temporaryRoot = path.join(root, 'temporary');
    await Promise.all([
      mkdir(inboxDirectory, { mode: 0o700, recursive: true }),
      mkdir(temporaryRoot, { mode: 0o700, recursive: true }),
    ]);
    const capture = makeCaptureWideEventSink();
    const privateFailure = `${root}/private-cleanup-target`;
    let failCleanup = false;
    const factCalls: (readonly string[])[] = [];
    const runtime = createLiveUsageEngineRuntime({
      sourceOptions: {
        ...isolatedSourceOptions,
        ghAvailable: () => true,
        workFactProcessRunner: (options) => {
          factCalls.push(options.args);
          const answers: Record<string, string> = { auth: 'fixture-token\n', search: '[]' };
          return Effect.succeed({ durationMs: 1, exitCode: 0, stdout: answers[options.args[0] ?? ''] ?? '' });
        },
      },
      acquireWriterLease: async () => ({ release: async () => undefined }),
      codexLiveAvailable: () => false,
      configCwd: root,
      dbPath,
      inboxDirectory,
      instanceId: '66666666-6666-4666-8666-666666666666',
      now: () => now,
      operatorCwd: root,
      readInput: async (input, inputOptions) => {
        const opened = await readUsageEngineInput(input, inputOptions);
        return failCleanup ? { ...opened, remove: () => Promise.reject(new Error(privateFailure)) } : opened;
      },
      storage: createLocalHistoryStorage(path.join(root, 'home')),
      temporaryRoot,
      wideEventSinkLayer: Layer.merge(
        Layer.succeed(WideEventSink, capture),
        Layer.succeed(
          WideEventResourceService,
          makeAiUsageWideEventResource({
            instanceId: '66666666-6666-4666-8666-666666666666',
            nodeEnvironment: 'test',
            surface: 'engine',
          }),
        ),
      ),
    });
    await runtime.start();
    const previewHandoffId = parseUsageEngineHandoffId('cleanup-event-preview');
    const bundleText = serializeUsageMergeBundle(
      createUsageMergeBundle({ machine: { id: 'cleanup-event-peer', label: 'Cleanup Event Peer' }, rows: [] }),
    );
    await writeFile(path.join(inboxDirectory, `${previewHandoffId}.upload`), bundleText, { mode: 0o600 });
    await runtime.executeCommand(
      { command: 'preview-merge', input: { handoffId: previewHandoffId, kind: 'inbox-handoff' } },
      'cleanup-event-preview',
    );
    const previewCompletion = await runtime.waitForCommand('cleanup-event-preview');
    if (!(previewCompletion.state === 'succeeded' && previewCompletion.command === 'preview-merge')) {
      throw new Error('Cleanup event fixture did not produce a merge preview.');
    }
    const confirmHandoffId = parseUsageEngineHandoffId('cleanup-event-confirm');
    await writeFile(path.join(inboxDirectory, `${confirmHandoffId}.upload`), bundleText, { mode: 0o600 });
    failCleanup = true;
    await runtime.executeCommand(
      {
        command: 'confirm-merge',
        confirmationToken: previewCompletion.output.confirmationToken,
        documentDigest: previewCompletion.output.documentDigest,
        input: { handoffId: confirmHandoffId, kind: 'inbox-handoff' },
      },
      'cleanup-event-confirm',
    );
    await expect(runtime.waitForCommand('cleanup-event-confirm')).resolves.toMatchObject({ state: 'succeeded' });
    await runtime.dispose();

    expect(factCalls.map((args) => args.slice(0, 2))).toEqual([
      ['auth', 'token'],
      ['search', 'prs'],
      ['search', 'prs'],
      ['search', 'prs'],
    ]);
    const cleanupEvents = capture.events().filter((event) => event.boundary === 'handoff.cleanup');
    expect(cleanupEvents).toHaveLength(1);
    expect(cleanupEvents[0]).toMatchObject({
      annotations: { operation: 'confirm-merge' },
      outcome: 'failure',
      resource: { surface: 'engine' },
    });
    expect(JSON.stringify(cleanupEvents)).not.toContain(privateFailure);
    expect(JSON.stringify(cleanupEvents)).not.toContain(root);
  });

  test('emits a privacy-safe failed retention boundary after a committed publication', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'plan052-engine-retention-event-'));
    roots.push(root);
    const inboxDirectory = path.join(root, 'state', 'inbox');
    const temporaryRoot = path.join(root, 'temporary');
    await Promise.all([
      mkdir(inboxDirectory, { mode: 0o700, recursive: true }),
      mkdir(temporaryRoot, { mode: 0o700, recursive: true }),
    ]);
    const capture = makeCaptureWideEventSink();
    const privateFailure = `${root}/private-retention-target`;
    const instanceId = '99999999-9999-4999-8999-999999999999';
    const runtime = createLiveUsageEngineRuntime({
      sourceOptions: isolatedSourceOptions,
      acquireWriterLease: async () => ({ release: async () => undefined }),
      codexLiveAvailable: () => false,
      configCwd: root,
      dbPath: path.join(root, 'state', 'usage.sqlite'),
      inboxDirectory,
      instanceId,
      now: () => now,
      operatorCwd: root,
      retainRevisions: () => Promise.reject(new Error(privateFailure)),
      storage: createLocalHistoryStorage(path.join(root, 'home')),
      temporaryRoot,
      wideEventSinkLayer: Layer.merge(
        Layer.succeed(WideEventSink, capture),
        Layer.succeed(
          WideEventResourceService,
          makeAiUsageWideEventResource({ instanceId, nodeEnvironment: 'test', surface: 'engine' }),
        ),
      ),
    });

    await runtime.start();
    await runtime.dispose();

    const failedRetentionEvents = capture
      .events()
      .filter((event) => event.boundary === 'retention' && event.outcome === 'failure');
    expect(failedRetentionEvents).toHaveLength(1);
    expect(failedRetentionEvents[0]).toMatchObject({
      annotations: { phase: 'publication' },
      error: { tag: 'Error' },
      resource: { surface: 'engine' },
    });
    expect(failedRetentionEvents[0]?.error).toEqual({ tag: 'Error' });
    expect(JSON.stringify(failedRetentionEvents)).not.toContain(privateFailure);
    expect(JSON.stringify(failedRetentionEvents)).not.toContain(root);
  });

  test('names config validation as the startup phase a malformed config.json fails, without its path', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'plan131-engine-malformed-config-'));
    roots.push(root);
    const home = path.join(root, 'home');
    const inboxDirectory = path.join(root, 'state', 'inbox');
    const temporaryRoot = path.join(root, 'legacy-temp');
    const configDirectory = path.join(home, '.config', 'ai-usage');
    await Promise.all([
      mkdir(inboxDirectory, { mode: 0o700, recursive: true }),
      mkdir(temporaryRoot, { mode: 0o700, recursive: true }),
      mkdir(configDirectory, { mode: 0o700, recursive: true }),
    ]);
    await writeFile(path.join(configDirectory, 'config.json'), '{"sourcePolicies": ', { mode: 0o600 });
    const capture = makeCaptureWideEventSink();
    const instanceId = '66666666-6666-4666-8666-666666666666';
    const runtime = createLiveUsageEngineRuntime({
      sourceOptions: isolatedSourceOptions,
      acquireWriterLease: async () => ({ release: async () => undefined }),
      codexLiveAvailable: () => false,
      configCwd: root,
      dbPath: path.join(root, 'state', 'usage.sqlite'),
      inboxDirectory,
      instanceId,
      now: () => now,
      operatorCwd: root,
      storage: createLocalHistoryStorage(home),
      temporaryRoot,
      wideEventSinkLayer: Layer.merge(
        Layer.succeed(WideEventSink, capture),
        Layer.succeed(
          WideEventResourceService,
          makeAiUsageWideEventResource({ instanceId, nodeEnvironment: 'test', surface: 'engine' }),
        ),
      ),
    });

    const failure = await runtime.start().catch((error: unknown) => error);
    await runtime.dispose().catch(() => undefined);

    // The machine was never set, so cleanup has no worker to stop: the start rejects with the startup
    // failure itself, whose cause is the typed config read failure.
    expect(failure).toBeInstanceOf(UsageEngineStartupError);
    expect(failure).toMatchObject({ phase: 'config-validation' });
    const cause = (failure as UsageEngineStartupError).cause;
    expect(cause).toBeInstanceOf(LocalHistoryError);
    expect(cause).toMatchObject({ operation: 'readAiUsageConfig' });
    expect((failure as Error).message).not.toContain(root);
    expect(formatLocalHistoryError(cause as LocalHistoryError)).not.toContain('sourcePolicies');
    const events = capture.events();
    expect(events.find((event) => event.boundary === 'migration')).toMatchObject({ outcome: 'success' });
    expect(JSON.stringify(events)).not.toContain(root);
  });

  test('does not reopen or migrate the store during cleanup after store initialization failed', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'plan159-engine-failed-store-initialization-'));
    roots.push(root);
    const home = path.join(root, 'home');
    const dbPath = path.join(root, 'state', 'usage.sqlite');
    const inboxDirectory = path.join(root, 'state', 'inbox');
    const temporaryRoot = path.join(root, 'legacy-temp');
    await Promise.all([
      mkdir(inboxDirectory, { mode: 0o700, recursive: true }),
      mkdir(temporaryRoot, { mode: 0o700, recursive: true }),
      mkdir(home, { mode: 0o700, recursive: true }),
    ]);
    // A store from a newer engine: every writer open refuses it, so a second open in cleanup would fail again.
    const { Database } = await import('bun:sqlite');
    const newerStore = new Database(dbPath, { create: true, readwrite: true });
    newerStore.exec('PRAGMA user_version = 999');
    newerStore.close();
    await chmod(dbPath, 0o600);
    const instanceId = '77777777-7777-4777-8777-777777777777';
    const runtime = createLiveUsageEngineRuntime({
      sourceOptions: isolatedSourceOptions,
      acquireWriterLease: async () => ({ release: async () => undefined }),
      codexLiveAvailable: () => false,
      configCwd: root,
      dbPath,
      inboxDirectory,
      instanceId,
      now: () => now,
      operatorCwd: root,
      storage: createLocalHistoryStorage(home),
      temporaryRoot,
      wideEventSinkLayer: Layer.merge(
        Layer.succeed(WideEventSink, makeCaptureWideEventSink()),
        Layer.succeed(
          WideEventResourceService,
          makeAiUsageWideEventResource({ instanceId, nodeEnvironment: 'test', surface: 'engine' }),
        ),
      ),
    });

    const failure = await runtime.start().catch((error: unknown) => error);
    await runtime.dispose().catch(() => undefined);

    // Cleanup skips the store quiesce, which would reopen the writer and run the migrations a second time.
    expect(failure).toBeInstanceOf(UsageEngineStartupError);
    expect(failure).toMatchObject({ phase: 'store-initialization' });
    const inspection = new Database(dbPath, { create: false, readonly: true });
    try {
      expect(inspection.query('PRAGMA user_version').get()).toEqual({ user_version: 999 });
    } finally {
      inspection.close();
    }
  });

  test('starts lock-first against isolated paths and reports the initial durable revision ready', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'plan052-engine-runtime-'));
    roots.push(root);
    const home = path.join(root, 'home');
    const dbPath = path.join(root, 'state', 'usage.sqlite');
    const inboxDirectory = path.join(root, 'state', 'inbox');
    const temporaryRoot = path.join(root, 'legacy-temp');
    await Promise.all([
      mkdir(inboxDirectory, { mode: 0o700, recursive: true }),
      mkdir(temporaryRoot, { mode: 0o700, recursive: true }),
    ]);
    const staleHandoffPath = path.join(inboxDirectory, 'startup-stale.upload');
    await writeFile(staleHandoffPath, 'stale', { mode: 0o600 });
    const staleTime = new Date(now.getTime() - 10 * 60 * 1000);
    await utimes(staleHandoffPath, staleTime, staleTime);
    const trace: string[] = [];
    const recovery: Array<{ deletedRoots: number; skippedSuspicious: number }> = [];
    let eventSinkAcquisitions = 0;
    let eventSinkReleases = 0;
    const wideEventSinkLayer = Layer.merge(
      Layer.effect(
        WideEventSink,
        Effect.acquireRelease(
          Effect.sync(() => {
            eventSinkAcquisitions++;
            return noopWideEventSink;
          }),
          () => Effect.sync(() => eventSinkReleases++),
        ),
      ),
      testWideEventResourceLayer,
    );
    const runtime = createLiveUsageEngineRuntime({
      sourceOptions: isolatedSourceOptions,
      acquireWriterLease: () => {
        trace.push('lock');
        return Promise.resolve({
          release: () => {
            trace.push('unlock');
            return Promise.resolve();
          },
        });
      },
      codexLiveAvailable: () => false,
      configCwd: root,
      dbPath,
      inboxDirectory,
      instanceId: '33333333-3333-4333-8333-333333333333',
      now: () => now,
      operatorCwd: root,
      reportRecovery: (result) => recovery.push(result),
      storage: createLocalHistoryStorage(home),
      temporaryRoot,
      wideEventSinkLayer,
    });

    await runtime.start();
    const status = await runtime.status();
    const current = await Effect.runPromise(queryCurrentServedReportRevision({ dbPath, now: now.getTime() }));

    expect(trace).toEqual(['lock']);
    expect(status).toMatchObject({
      currentPublication: { revision: current.revision },
      readiness: 'ready',
      storeSchemaVersion: expect.any(Number),
    });
    expect(recovery).toEqual([
      expect.objectContaining({
        deletedInboxBytes: 5,
        deletedInboxFiles: 1,
        deletedRoots: 0,
        skippedSuspicious: 0,
      }),
    ]);
    expect(eventSinkAcquisitions).toBe(1);
    await expect(Bun.file(staleHandoffPath).exists()).resolves.toBe(false);
    await runtime.dispose();
    expect(trace).toEqual(['lock', 'unlock']);
    expect(eventSinkReleases).toBe(1);
  });

  test('removes abandoned incomplete revisions before publishing the initial ready revision', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'plan052-engine-incomplete-revision-'));
    roots.push(root);
    const home = path.join(root, 'home');
    const dbPath = path.join(root, 'state', 'usage.sqlite');
    const inboxDirectory = path.join(root, 'state', 'inbox');
    const temporaryRoot = path.join(root, 'legacy-temp');
    await Promise.all([
      mkdir(inboxDirectory, { mode: 0o700, recursive: true }),
      mkdir(temporaryRoot, { mode: 0o700, recursive: true }),
    ]);
    const storage = createLocalHistoryStorage(home);
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    await Effect.runPromise(writeMachineConfig(machine).pipe(Effect.provideService(LocalHistoryStorage, storage)));
    const { Database } = await import('bun:sqlite');
    const database = new Database(dbPath, { create: false, readwrite: true });
    const abandonedPublishedAt = now.getTime() - 6 * 60 * 1000;
    database
      .query(`
        INSERT INTO served_report_revisions (
          revision, capture_fingerprint, private_capture_fingerprint, config_fingerprint,
          usage_store_generation, machine_fleet_generation, projection_schema_version,
          generated_at, published_at, expires_at, complete, row_count, segment_count,
          filter_key_count, rows_bytes, support_bytes, projection_bytes
        ) VALUES (?, ?, ?, ?, 0, 0, 14, ?, ?, ?, 0, 0, 0, 0, 0, 0, 0)
      `)
      .run(
        'abandoned-incomplete',
        'a'.repeat(64),
        'b'.repeat(64),
        'c'.repeat(64),
        new Date(abandonedPublishedAt).toISOString(),
        abandonedPublishedAt,
        now.getTime() + 60 * 60 * 1000,
      );
    database.close(true);

    const runtime = createLiveUsageEngineRuntime({
      sourceOptions: isolatedSourceOptions,
      acquireWriterLease: async () => ({ release: async () => undefined }),
      codexLiveAvailable: () => false,
      configCwd: root,
      dbPath,
      inboxDirectory,
      instanceId: '44444444-4444-4444-8444-444444444444',
      now: () => now,
      operatorCwd: root,
      storage,
      temporaryRoot,
      wideEventSinkLayer: makeTestWideEventSinkLayer(noopWideEventSink),
    });

    await runtime.start();
    const current = await Effect.runPromise(queryCurrentServedReportRevision({ dbPath, now: now.getTime() }));
    const inspection = new Database(dbPath, { create: false, readonly: true });
    const abandonedCount = inspection
      .query('SELECT COUNT(*) AS count FROM served_report_revisions WHERE revision = ?')
      .get('abandoned-incomplete') as { count: number };
    const currentComplete = inspection
      .query('SELECT complete FROM served_report_revisions WHERE revision = ?')
      .get(current.revision) as { complete: number };
    inspection.close(false);

    expect(abandonedCount.count).toBe(0);
    expect(currentComplete.complete).toBe(1);
    expect((await runtime.status()).currentPublication?.revision).toBe(
      parseUsageEnginePublicationRevision(current.revision),
    );
    await runtime.dispose();
  });

  test('prunes expired exposure without discarding invocation history during startup recovery', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'plan111-engine-skill-retention-'));
    roots.push(root);
    const home = path.join(root, 'home');
    const dbPath = path.join(root, 'state', 'usage.sqlite');
    const inboxDirectory = path.join(root, 'state', 'inbox');
    const temporaryRoot = path.join(root, 'legacy-temp');
    await Promise.all([
      mkdir(inboxDirectory, { mode: 0o700, recursive: true }),
      mkdir(temporaryRoot, { mode: 0o700, recursive: true }),
    ]);
    const storage = createLocalHistoryStorage(home);
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    await Effect.runPromise(writeMachineConfig(machine).pipe(Effect.provideService(LocalHistoryStorage, storage)));

    const observation = (
      observationKey: string,
      observedAt: string,
      tier: SkillObservation['tier'] = 'declared',
    ): SkillObservation => ({
      argsPresent: false,
      harnessKey: 'claude',
      observationKey,
      observedAt,
      projectPath: '/home/alex/Projects/report',
      resolvedPath: '/home/alex/.claude/skills/improve',
      sessionId: 'retention-session',
      skillName: 'improve',
      success: true,
      tier,
    });
    await Effect.runPromise(
      importSkillObservations({
        dbPath,
        machineId: machine.id,
        observations: [
          observation('historical-declared', '2020-01-01T00:00:00.000Z'),
          observation('historical-inferred', '2020-01-02T00:00:00.000Z', 'inferred'),
          observation('expired-exposure', '2020-01-03T00:00:00.000Z', 'exposed'),
          observation('current-exposure', '2026-07-29T10:00:00.000Z', 'exposed'),
        ],
      }),
    );

    const runtime = createLiveUsageEngineRuntime({
      sourceOptions: isolatedSourceOptions,
      acquireWriterLease: async () => ({ release: async () => undefined }),
      codexLiveAvailable: () => false,
      configCwd: root,
      dbPath,
      inboxDirectory,
      instanceId: '55555555-5555-4555-8555-555555555555',
      now: () => now,
      operatorCwd: root,
      storage,
      temporaryRoot,
      wideEventSinkLayer: makeTestWideEventSinkLayer(noopWideEventSink),
    });

    await runtime.start();
    const stored = await Effect.runPromise(querySkillObservations({ dbPath }));

    expect(stored.observations.map(({ observation: value }) => value.observationKey).sort()).toEqual([
      'current-exposure',
      'historical-declared',
      'historical-inferred',
    ]);
    await runtime.dispose();
  });
});

const idleSourceControlPort = (
  instanceId: string,
  calls: string[],
): UsageEngineRuntimeDependencies['sourceControl'] => {
  const snapshot = createInitialUsageEngineSourceControlView(instanceId, now);
  return {
    changes: (signal) => ({
      async *[Symbol.asyncIterator]() {
        await new Promise<void>((resolve) => {
          if (signal.aborted) {
            resolve();
            return;
          }
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
      },
    }),
    detectAll: async () => undefined,
    dispose: async () => undefined,
    publish: async () => snapshot,
    redetectAndRunSource: async () => snapshot,
    runAllEnabled: async () => undefined,
    runSource: async () => snapshot,
    setSourceEnabled: async () => undefined,
    start: async () => snapshot,
    stopAutonomousCollection: () => {
      calls.push('stop-autonomous-collection');
      return Promise.resolve();
    },
  };
};

// Effect 3 rejected `runPromise` with a `FiberFailure` wrapper, so typed mutation errors thrown under the
// writer gate reached the command coordinator wrapped and its typed branches never matched. These pin the
// Effect 4 behaviour, where the coordinator sees the typed error itself (ADR 0071).
describe('live mutation command outcomes through the writer gate', () => {
  test('completes typed mutation failures with their own codes instead of command-failed', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'effect4-engine-typed-command-failures-'));
    roots.push(root);
    const dbPath = path.join(root, 'state', 'usage.sqlite');
    const inboxDirectory = path.join(root, 'state', 'inbox');
    const temporaryRoot = path.join(root, 'temporary');
    await Promise.all([
      mkdir(inboxDirectory, { mode: 0o700, recursive: true }),
      mkdir(temporaryRoot, { mode: 0o700, recursive: true }),
    ]);
    const storage = createLocalHistoryStorage(path.join(root, 'home'));
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    await Effect.runPromise(writeMachineConfig(machine).pipe(Effect.provideService(LocalHistoryStorage, storage)));
    const runtime = createLiveUsageEngineRuntime({
      acquireWriterLease: async () => ({ release: async () => undefined }),
      codexLiveAvailable: () => false,
      configCwd: root,
      dbPath,
      inboxDirectory,
      initialSourceDetection: 'deferred',
      instanceId: 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd',
      now: () => now,
      operatorCwd: root,
      storage,
      temporaryRoot,
      wideEventSinkLayer: makeTestWideEventSinkLayer(noopWideEventSink),
    });
    await runtime.start();
    const served = await Effect.runPromise(queryCurrentServedReportRevision({ dbPath, now: now.getTime() }));
    const invalidJson = '{';
    const handoffId = parseUsageEngineHandoffId('invalid-json-confirm');
    const handoffPath = path.join(inboxDirectory, `${handoffId}.upload`);
    await writeFile(handoffPath, invalidJson, { mode: 0o600 });
    // A usage snapshot is valid JSON from the CLI `snapshot` workflow, not a merge bundle: the engine
    // must name the refusal instead of failing the command generically.
    const snapshotHandoffId = parseUsageEngineHandoffId('snapshot-preview');
    const snapshotHandoffPath = path.join(inboxDirectory, `${snapshotHandoffId}.upload`);
    await writeFile(
      snapshotHandoffPath,
      serializeUsageSnapshot(
        createUsageSnapshot({
          generatedAt: now,
          machine: { id: 'snapshot-peer', label: 'Snapshot Peer' },
          rows: [
            normalizeUsageRow({
              calls: 1,
              cost: actualCost(null),
              date: now,
              endDate: now,
              harness: 'Codex',
              model: 'gpt-5',
              name: 'Snapshot session',
              project: 'ai-usage',
              provider: 'OpenAI',
              tokens: { cr: 0, cw: 0, in: 10, out: 5 },
            }),
          ],
          source: { hostname: 'snapshot-peer', platform: 'linux' },
        }),
      ),
      { mode: 0o600 },
    );

    await runtime.executeCommand(
      { command: 'preview-merge', input: { handoffId: snapshotHandoffId, kind: 'inbox-handoff' } },
      'snapshot-preview',
    );
    await runtime.executeCommand(
      {
        ...parseMergePreviewProof({
          confirmationToken: `v1.${'b'.repeat(64)}`,
          documentDigest: createHash('sha256').update(invalidJson).digest('hex'),
        }),
        command: 'confirm-merge',
        input: { handoffId, kind: 'inbox-handoff' },
      },
      'invalid-json-confirm',
    );
    await runtime.executeCommand(
      {
        command: 'replace-project-groups-by-reference',
        projectGroups: [
          {
            id: 'stale-group',
            name: 'Stale Group',
            sources: [parseUsageEngineProjectSourceReference(`project-source:${'0'.repeat(64)}`)],
          },
        ],
        revision: parseUsageEnginePublicationRevision(served.revision),
      },
      'stale-project-selection',
    );
    const snapshotCompletion = await runtime.waitForCommand('snapshot-preview');
    const invalidJsonCompletion = await runtime.waitForCommand('invalid-json-confirm');
    const staleSelectionCompletion = await runtime.waitForCommand('stale-project-selection');
    const status = await runtime.status();
    await runtime.dispose();

    expect(snapshotCompletion).toMatchObject({ error: { code: 'merge-invalid-input' }, state: 'failed' });
    expect(invalidJsonCompletion).toMatchObject({ error: { code: 'merge-invalid-json' }, state: 'failed' });
    expect(staleSelectionCompletion).toMatchObject({ error: { code: 'project-groups-stale' }, state: 'failed' });
    expect(status).toMatchObject({ degradedReason: null, readiness: 'ready' });
    await expect(Bun.file(snapshotHandoffPath).exists()).resolves.toBe(false);
    await expect(Bun.file(handoffPath).exists()).resolves.toBe(false);
  });

  test('degrades terminally when a live machine-label compensation fails under the writer gate', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'effect4-engine-fatal-consistency-'));
    roots.push(root);
    const inboxDirectory = path.join(root, 'state', 'inbox');
    await mkdir(inboxDirectory, { mode: 0o700, recursive: true });
    const storage = createLocalHistoryStorage(path.join(root, 'home'));
    const mutableMachine = { id: 'fatal-consistency-machine', label: 'Old Label' };
    await Effect.runPromise(
      writeMachineConfig(mutableMachine).pipe(Effect.provideService(LocalHistoryStorage, storage)),
    );
    const writerGate = createUsageEngineWriterGate();
    let releaseConfigWrite = (): void => undefined;
    let signalConfigWriteStarted = (): void => undefined;
    const configWriteBlocked = new Promise<void>((resolve) => {
      releaseConfigWrite = resolve;
    });
    const configWriteStarted = new Promise<void>((resolve) => {
      signalConfigWriteStarted = resolve;
    });
    let updateCalls = 0;
    const mutation = createLiveUsageEngineMutationPort({
      configCwd: root,
      dbPath: path.join(root, 'state', 'usage.sqlite'),
      inboxDirectory,
      machine: mutableMachine,
      now: () => now,
      operatorCwd: root,
      storage,
      updateMachineLabel: () => {
        updateCalls++;
        return updateCalls === 1
          ? Promise.resolve()
          : Promise.reject(new Error('injected database compensation failure'));
      },
      writeMachine: async () => {
        signalConfigWriteStarted();
        await configWriteBlocked;
        throw new Error('injected config write failure');
      },
      writerGate,
    });
    const instanceId = 'efefefef-efef-4fef-8fef-efefefefefef';
    const sourceCalls: string[] = [];
    const runtime = createUsageEngineRuntime({
      acquireWriterLease: async () => ({ release: async () => undefined }),
      initializeStore: async () => 1,
      initialSourceControl: createInitialUsageEngineSourceControlView(instanceId, now),
      instanceId,
      mutation,
      now: () => now,
      publishInitialRevision: async () => ({
        publishedAt: now.toISOString(),
        revision: parseUsageEnginePublicationRevision('fatal-consistency-initial'),
      }),
      quiesceStore: async () => undefined,
      recover: async () => undefined,
      sourceControl: idleSourceControlPort(instanceId, sourceCalls),
      validateConfig: async () => undefined,
    });
    await runtime.start();

    await runtime.executeCommand({ command: 'set-machine-label', label: 'New Label' }, 'fatal-label');
    await configWriteStarted;
    await runtime.executeCommand(
      { command: 'replace-project-aliases', projectAliases: [{ match: ['/work/queued'], name: 'Queued' }] },
      'queued-aliases',
    );
    releaseConfigWrite();
    const fatalCompletion = await runtime.waitForCommand('fatal-label');
    const queuedCompletion = await runtime.waitForCommand('queued-aliases');
    const status = await runtime.status();
    const afterFatal = await runtime.executeCommand({ command: 'publish' }, 'after-fatal');
    const config = await Effect.runPromise(readAiUsageConfig.pipe(Effect.provideService(LocalHistoryStorage, storage)));
    await runtime.disposeRetainingWriterLease();

    expect(fatalCompletion).toMatchObject({ error: { code: 'command-failed' }, state: 'failed' });
    expect(status).toMatchObject({
      degradedReason: { code: 'mutation-consistency-unknown' },
      readiness: 'degraded',
    });
    expect(queuedCompletion).toMatchObject({ error: { code: 'engine-busy' }, state: 'failed' });
    expect(afterFatal).toMatchObject({ error: { code: 'engine-busy' }, ok: false });
    expect(writerGate.isClosed()).toBe(true);
    expect(sourceCalls).toContain('stop-autonomous-collection');
    expect(config.projectAliases).toBeUndefined();
    expect(mutableMachine.label).toBe('Old Label');
  });
});
