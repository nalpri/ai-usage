import { describe, expect, spyOn, test } from 'bun:test';
import fs, {
  chmodSync,
  closeSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';
import { formatLocalHistoryError, LocalHistoryError } from '@ai-usage/local-machine/errors';
import { createLocalHistoryStorage, LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import './machine-config.campaign-label.test';
import {
  aiUsageConfigPath,
  ensureMachineConfig,
  machineConfigPath,
  readAiUsageConfig,
  readMachineConfigIfPresent,
  readMergedAiUsageConfigFrom,
  readRepoAiUsageConfig,
  repoAiUsageConfigPath,
  updateAiUsageConfig,
  writeAiUsageConfig,
} from '@ai-usage/local-machine/machine-config';
import type { AiUsageConfig } from '@ai-usage/report-core/project-alias';
import { type CollectionSourceId, updateSourcePolicyOverrides } from '@ai-usage/report-core/source-control';
import { Cause, Effect, Exit, Option } from 'effect';
import { setConfigLockReclaimHookForTesting } from './internal/config-lock-reclaim-hook';
import { writeJsonAtomically } from './machine-config';

const setSourcePolicyOverride = (sourceId: CollectionSourceId, enabled: boolean | undefined) =>
  updateAiUsageConfig((config) => {
    const sourcePolicies = updateSourcePolicyOverrides(config.sourcePolicies, sourceId, enabled);
    if (sourcePolicies === undefined) {
      const { sourcePolicies: _, ...rest } = config;
      return rest;
    }
    return { ...config, sourcePolicies };
  });

describe('machine config', () => {
  test('creates one machine identity across concurrent first-start processes', async () => {
    const home = await mkdtemp('ai-usage-machine-identity-process-');
    try {
      const workerPath = path.join(import.meta.dir, 'testing', 'machine-identity-subprocess.ts');
      const barrierPath = path.join(home, 'go');
      const workerIndexes = Array.from({ length: 8 }, (_, index) => index);
      const workers = workerIndexes.map((index) =>
        Bun.spawn(
          [
            process.execPath,
            workerPath,
            home,
            path.join(home, `ready-${index}`),
            barrierPath,
            path.join(home, `result-${index}.json`),
          ],
          { stderr: 'pipe', stdout: 'pipe' },
        ),
      );
      while ((await Array.fromAsync(new Bun.Glob('ready-*').scan({ cwd: home }))).length < workers.length) {
        await Bun.sleep(5);
      }
      await writeFile(barrierPath, 'go', 'utf8');
      expect(await Promise.all(workers.map((worker) => worker.exited))).toEqual(workerIndexes.map(() => 0));
      const machines = await Promise.all(
        workerIndexes.map(async (index) => JSON.parse(await Bun.file(path.join(home, `result-${index}.json`)).text())),
      );
      expect(new Set(machines.map((machine) => machine.id)).size).toBe(1);
      const stored = JSON.parse(await Bun.file(machineConfigPath(createLocalHistoryStorage(home))).text());
      expect(stored).toEqual(machines[0]);
      if (process.platform !== 'win32') {
        expect(lstatSync(machineConfigPath(createLocalHistoryStorage(home))).mode % 0o1000).toBe(0o600);
        expect(lstatSync(path.dirname(machineConfigPath(createLocalHistoryStorage(home)))).mode % 0o1000).toBe(0o700);
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 20_000);

  test('preserves concurrent config updates', async () => {
    const home = await mkdtemp('ai-usage-machine-config-');
    try {
      const storage = createLocalHistoryStorage(home);
      let releaseFirstUpdate: (() => void) | undefined;
      const firstUpdateCanFinish = new Promise<void>((resolve) => {
        releaseFirstUpdate = resolve;
      });
      let firstUpdateStarted: (() => void) | undefined;
      const firstUpdateHasStarted = new Promise<void>((resolve) => {
        firstUpdateStarted = resolve;
      });
      const runUpdate = (update: Parameters<typeof updateAiUsageConfig>[0]) =>
        Effect.runPromise(updateAiUsageConfig(update).pipe(Effect.provideService(LocalHistoryStorage, storage)));

      const projectAliasesUpdate = runUpdate(async (current) => {
        firstUpdateStarted?.();
        await firstUpdateCanFinish;
        return {
          ...current,
          projectAliases: [{ match: ['/work/alpha'], name: 'alpha' }],
        };
      });
      await firstUpdateHasStarted;
      const cursorUpdate = runUpdate((current) => ({
        ...current,
        cursor: { ...(current.cursor ?? {}), clusterGapMs: 1234 },
      }));

      releaseFirstUpdate?.();
      await Promise.all([projectAliasesUpdate, cursorUpdate]);

      const config = await Effect.runPromise(
        readAiUsageConfig.pipe(Effect.provideService(LocalHistoryStorage, storage)),
      );
      expect(config.projectAliases).toEqual([{ match: ['/work/alpha'], name: 'alpha' }]);
      expect(config.cursor?.clusterGapMs).toBe(1234);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('preserves concurrent config updates across processes', async () => {
    const home = await mkdtemp('ai-usage-machine-config-process-');
    try {
      const readyDirectory = path.join(home, 'ready');
      const barrierPath = path.join(home, 'go');
      await mkdir(readyDirectory);
      const workerPath = path.join(import.meta.dir, 'testing', 'machine-config-subprocess.ts');
      const groupIds = Array.from({ length: 6 }, (_, index) => `process-group-${index}`);
      const workers = groupIds.map((groupId) =>
        Bun.spawn([process.execPath, workerPath, home, groupId, readyDirectory, barrierPath], {
          stderr: 'pipe',
          stdout: 'pipe',
        }),
      );
      while ((await Array.fromAsync(new Bun.Glob('*').scan({ cwd: readyDirectory }))).length < groupIds.length) {
        await Bun.sleep(5);
      }
      await writeFile(barrierPath, 'go', 'utf8');

      const exitCodes = await Promise.all(workers.map((worker) => worker.exited));
      expect(exitCodes).toEqual(groupIds.map(() => 0));
      const storage = createLocalHistoryStorage(home);
      const config = await Effect.runPromise(
        readAiUsageConfig.pipe(Effect.provideService(LocalHistoryStorage, storage)),
      );
      expect(config.projectGroups?.map((group) => group.id).sort()).toEqual(groupIds);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 20_000);

  test('recovers a config lock left by an exited local process', async () => {
    const home = await mkdtemp('ai-usage-machine-config-stale-lock-');
    try {
      const storage = createLocalHistoryStorage(home);
      const configPath = aiUsageConfigPath(storage);
      mkdirSync(path.dirname(configPath), { recursive: true });
      const exitedWorker = Bun.spawn([process.execPath, '-e', 'process.exit(0)']);
      const exitedPid = exitedWorker.pid;
      await exitedWorker.exited;
      writeFileSync(
        `${configPath}.lock`,
        `${JSON.stringify({
          createdAt: new Date().toISOString(),
          hostname: hostname(),
          ownerId: 'exited-fixture',
          pid: exitedPid,
          version: 1,
        })}\n`,
      );

      await Effect.runPromise(
        updateAiUsageConfig(() => ({ cursor: { clusterGapMs: 1234 } })).pipe(
          Effect.provideService(LocalHistoryStorage, storage),
        ),
      );

      expect(readdirSync(path.dirname(configPath))).toEqual(['config.json']);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  describe('config lock hard age', () => {
    test('keeps the reclaim hook for tests off the public machine-config subpath', async () => {
      const publicModule: Record<string, unknown> = await import('@ai-usage/local-machine/machine-config');

      expect(Object.keys(publicModule)).not.toContain('setConfigLockReclaimHookForTesting');
    });

    const lockMetadata = (ownerId: string, host = hostname()) =>
      `${JSON.stringify({ createdAt: new Date().toISOString(), hostname: host, ownerId, pid: process.pid, version: 1 })}\n`;
    const ageLock = (lockPath: string, ageMs: number) => {
      const then = new Date(Date.now() - ageMs);
      utimesSync(lockPath, then, then);
    };
    const lockFixture = async (prefix: string) => {
      const home = await mkdtemp(prefix);
      const storage = createLocalHistoryStorage(home);
      const configPath = aiUsageConfigPath(storage);
      mkdirSync(path.dirname(configPath), { recursive: true });
      const failureOf = (update: Parameters<typeof updateAiUsageConfig>[0]) =>
        Effect.runPromise(
          updateAiUsageConfig(update).pipe(Effect.flip, Effect.provideService(LocalHistoryStorage, storage)),
        );
      const run = (update: Parameters<typeof updateAiUsageConfig>[0]) =>
        Effect.runPromise(updateAiUsageConfig(update).pipe(Effect.provideService(LocalHistoryStorage, storage)));
      return { configPath, failureOf, home, lockPath: `${configPath}.lock`, run };
    };
    /** Starts an update whose updater waits for `release`; resolves once the updater holds the lock. */
    const pausedUpdate = async (run: (update: Parameters<typeof updateAiUsageConfig>[0]) => Promise<unknown>) => {
      let release: (() => void) | undefined;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      let started: (() => void) | undefined;
      const holding = new Promise<void>((resolve) => {
        started = resolve;
      });
      const outcome = run(async (current) => {
        started?.();
        await released;
        return { ...current, cursor: { clusterGapMs: 1111 } };
      });
      await holding;
      return { outcome, release: () => release?.() };
    };

    test('replaces a lock a minute old even when it names a live local process', async () => {
      const fixture = await lockFixture('ai-usage-config-lock-aged-');
      try {
        writeFileSync(fixture.lockPath, lockMetadata('live-fixture'));
        ageLock(fixture.lockPath, 61_000);

        await fixture.run(() => ({ cursor: { clusterGapMs: 1234 } }));

        expect(readdirSync(path.dirname(fixture.configPath))).toEqual(['config.json']);
      } finally {
        rmSync(fixture.home, { recursive: true, force: true });
      }
    });

    test('honours a fresh lock that names a live local process until it is removed', async () => {
      const fixture = await lockFixture('ai-usage-config-lock-fresh-');
      try {
        writeFileSync(fixture.lockPath, lockMetadata('live-fixture'));

        const update = fixture.run(() => ({ cursor: { clusterGapMs: 1234 } }));
        const early = await Promise.race([update.then(() => 'settled'), Bun.sleep(200).then(() => 'pending')]);
        expect(early).toBe('pending');
        rmSync(fixture.lockPath);
        await update;

        expect(readdirSync(path.dirname(fixture.configPath))).toEqual(['config.json']);
      } finally {
        rmSync(fixture.home, { recursive: true, force: true });
      }
    });

    test('replaces a lock a minute old that names another host', async () => {
      const fixture = await lockFixture('ai-usage-config-lock-host-');
      try {
        writeFileSync(fixture.lockPath, lockMetadata('remote-fixture', `${hostname()}-elsewhere`));
        ageLock(fixture.lockPath, 61_000);

        await fixture.run(() => ({ cursor: { clusterGapMs: 1234 } }));

        expect(readdirSync(path.dirname(fixture.configPath))).toEqual(['config.json']);
      } finally {
        rmSync(fixture.home, { recursive: true, force: true });
      }
    });

    test('a paused holder does not overwrite the commit of the writer that took its expired lock', async () => {
      const fixture = await lockFixture('ai-usage-config-lock-paused-');
      try {
        const readyDirectory = path.join(fixture.home, 'ready');
        const barrierPath = path.join(fixture.home, 'go');
        await mkdir(readyDirectory);
        await writeFile(barrierPath, 'go', 'utf8');
        const paused = await pausedUpdate(fixture.failureOf);

        ageLock(fixture.lockPath, 61_000);
        const workerPath = path.join(import.meta.dir, 'testing', 'machine-config-subprocess.ts');
        const takeover = Bun.spawn(
          [process.execPath, workerPath, fixture.home, 'takeover-group', readyDirectory, barrierPath],
          { stderr: 'pipe', stdout: 'pipe' },
        );
        expect(await takeover.exited).toBe(0);
        paused.release();
        const failure = await paused.outcome;

        expect(failure).toBeInstanceOf(LocalHistoryError);
        expect((failure as LocalHistoryError).cause).toMatchObject({ name: 'ConfigLockLostError' });
        const config = JSON.parse(readFileSync(fixture.configPath, 'utf8'));
        expect(config.projectGroups.map((group: { id: string }) => group.id)).toEqual(['takeover-group']);
        expect(config.cursor).toBeUndefined();
        expect(readdirSync(path.dirname(fixture.configPath))).toEqual(['config.json']);
      } finally {
        rmSync(fixture.home, { recursive: true, force: true });
      }
    }, 20_000);

    test('leaves a stale lock that another writer re-created in place between judgement and removal', async () => {
      // Writer C reclaimed the expired lock and re-created it on the same inode (file systems reuse a freed
      // inode at once) after this writer judged it stale: rewriting the same file makes that deterministic.
      const fixture = await lockFixture('ai-usage-config-lock-reclaimed-');
      try {
        writeFileSync(fixture.lockPath, lockMetadata('stale-owner'));
        ageLock(fixture.lockPath, 61_000);
        const staleInode = lstatSync(fixture.lockPath).ino;
        const otherOwner = lockMetadata('reclaiming-writer');
        let reclaimed: (() => void) | undefined;
        const reclaimedInPlace = new Promise<void>((resolve) => {
          reclaimed = resolve;
        });
        const restore = setConfigLockReclaimHookForTesting(() => {
          writeFileSync(fixture.lockPath, otherOwner);
          reclaimed?.();
        });
        let update: Promise<unknown> | undefined;
        try {
          update = fixture.run((current) => ({ ...current, cursor: { clusterGapMs: 1234 } }));
          await reclaimedInPlace;
        } finally {
          restore();
        }
        await Bun.sleep(100);

        expect(lstatSync(fixture.lockPath).ino).toBe(staleInode);
        expect(readFileSync(fixture.lockPath, 'utf8')).toBe(otherOwner);
        rmSync(fixture.lockPath);
        await update;

        expect(JSON.parse(readFileSync(fixture.configPath, 'utf8'))).toEqual({ cursor: { clusterGapMs: 1234 } });
        expect(readdirSync(path.dirname(fixture.configPath))).toEqual(['config.json']);
      } finally {
        rmSync(fixture.home, { recursive: true, force: true });
      }
    });

    test('a holder whose lock another writer re-created in place neither writes nor removes that lock', async () => {
      // File systems reuse a freed inode at once, so a lock re-created by another writer can carry the
      // holder's file identity; rewriting the same file is that case made deterministic.
      const fixture = await lockFixture('ai-usage-config-lock-reused-');
      try {
        await fixture.run(() => ({ cursor: { clusterGapMs: 1234 } }));
        const paused = await pausedUpdate(fixture.failureOf);

        const otherOwner = lockMetadata('other-writer');
        writeFileSync(fixture.lockPath, otherOwner);
        paused.release();
        const failure = await paused.outcome;

        expect((failure as LocalHistoryError).cause).toMatchObject({ name: 'ConfigLockLostError' });
        expect(JSON.parse(readFileSync(fixture.configPath, 'utf8'))).toEqual({ cursor: { clusterGapMs: 1234 } });
        expect(readFileSync(fixture.lockPath, 'utf8')).toBe(otherOwner);
      } finally {
        rmSync(fixture.home, { recursive: true, force: true });
      }
    });
  });

  test('rejects a multiply-linked authoritative config without changing its alias', async () => {
    const home = await mkdtemp('ai-usage-machine-config-');
    try {
      const storage = createLocalHistoryStorage(home);
      const runUpdate = (update: Parameters<typeof updateAiUsageConfig>[0]) =>
        Effect.runPromise(updateAiUsageConfig(update).pipe(Effect.provideService(LocalHistoryStorage, storage)));
      await runUpdate(() => ({ cursor: { clusterGapMs: 1234 } }));
      const configPath = aiUsageConfigPath(storage);
      const previousConfigPath = path.join(path.dirname(configPath), 'previous-config.json');
      linkSync(configPath, previousConfigPath);

      await expect(
        runUpdate((config) => ({
          ...config,
          projectAliases: [{ match: ['/work/beta'], name: 'beta' }],
        })),
      ).rejects.toThrow();

      expect(JSON.parse(readFileSync(previousConfigPath, 'utf8'))).toEqual({ cursor: { clusterGapMs: 1234 } });
      expect(readdirSync(path.dirname(configPath)).sort()).toEqual(['config.json', 'previous-config.json']);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  describe('typed config read failures', () => {
    // `Effect.flip` turns a typed failure into the value; a defect would still reject the promise.
    const readFailure = (storage: ReturnType<typeof createLocalHistoryStorage>) =>
      Effect.runPromise(readAiUsageConfig.pipe(Effect.flip, Effect.provideService(LocalHistoryStorage, storage)));

    test('a malformed config fails typed without quoting its content', async () => {
      const home = await mkdtemp('ai-usage-machine-config-malformed-');
      try {
        const storage = createLocalHistoryStorage(home);
        mkdirSync(path.dirname(aiUsageConfigPath(storage)), { recursive: true });
        writeFileSync(aiUsageConfigPath(storage), '{"sourcePolicies": fixturetoken}', { mode: 0o600 });

        const failure = await readFailure(storage);

        expect(failure).toBeInstanceOf(LocalHistoryError);
        expect(failure.operation).toBe('readAiUsageConfig');
        expect(formatLocalHistoryError(failure)).not.toContain('fixturetoken');
        expect(JSON.stringify(failure)).not.toContain('fixturetoken');
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    });

    test('a multiply-linked config fails typed', async () => {
      const home = await mkdtemp('ai-usage-machine-config-linked-');
      try {
        const storage = createLocalHistoryStorage(home);
        const configPath = aiUsageConfigPath(storage);
        mkdirSync(path.dirname(configPath), { recursive: true });
        writeFileSync(configPath, '{"cursor": {"clusterGapMs": 1234}}', { mode: 0o600 });
        linkSync(configPath, path.join(path.dirname(configPath), 'alias.json'));

        const failure = await readFailure(storage);

        expect(failure).toBeInstanceOf(LocalHistoryError);
        expect(failure.operation).toBe('readAiUsageConfig');
        expect(formatLocalHistoryError(failure)).not.toContain('clusterGapMs');
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    });

    const malformedFileFailure = async (
      filePathOf: (storage: ReturnType<typeof createLocalHistoryStorage>) => string,
      read: Effect.Effect<unknown, LocalHistoryError, LocalHistoryStorage>,
    ): Promise<LocalHistoryError> => {
      const home = await mkdtemp('ai-usage-machine-config-malformed-file-');
      try {
        const storage = createLocalHistoryStorage(home);
        mkdirSync(path.dirname(filePathOf(storage)), { recursive: true });
        writeFileSync(filePathOf(storage), '{"id": fixturetoken}', { mode: 0o600 });
        return await Effect.runPromise(read.pipe(Effect.flip, Effect.provideService(LocalHistoryStorage, storage)));
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    };

    test('a malformed machine config read fails typed without quoting its content', async () => {
      const failure = await malformedFileFailure(machineConfigPath, readMachineConfigIfPresent);

      expect(failure.operation).toBe('readMachineConfig');
      expect(formatLocalHistoryError(failure)).not.toContain('fixturetoken');
      expect(JSON.stringify(failure)).not.toContain('fixturetoken');
    });

    test('a malformed machine config met by the engine fails typed without quoting its content', async () => {
      const failure = await malformedFileFailure(machineConfigPath, ensureMachineConfig);

      expect(failure.operation).toBe('writeMachineConfig');
      expect(formatLocalHistoryError(failure)).not.toContain('fixturetoken');
      expect(JSON.stringify(failure)).not.toContain('fixturetoken');
    });

    test('a malformed config met by an update fails typed without quoting its content', async () => {
      const failure = await malformedFileFailure(
        aiUsageConfigPath,
        updateAiUsageConfig((config) => config),
      );

      expect(failure.operation).toBe('updateAiUsageConfig');
      expect(formatLocalHistoryError(failure)).not.toContain('fixturetoken');
      expect(JSON.stringify(failure)).not.toContain('fixturetoken');
    });
  });

  // One rule for the three config readers. A read never dies: whatever makes a config unusable is a
  // `LocalHistoryError` in the typed channel. Every config the base commit accepted is returned with the
  // same values, and every config it refused in the typed channel is refused the same way. Each row runs
  // through the direct reader of its side (home or repository) and through the merged reader.
  describe('the config readers fail typed and otherwise return what the export declares', () => {
    type Expected =
      | { readonly outcome: 'success'; readonly config?: Record<string, unknown> }
      | { readonly outcome: 'fail'; readonly side: 'home' | 'repo'; readonly kind: 'parse' | 'shape' | 'home-only' };
    interface ConfigRow {
      readonly direct: Expected;
      readonly home: string;
      readonly merged: Expected;
      readonly name: string;
      readonly repo?: string;
    }

    const homeCursor = { user: 'fixture-user' };
    const homeWithCursor = JSON.stringify({ cursor: homeCursor });
    const homeParse: Expected = { outcome: 'fail', side: 'home', kind: 'parse' };
    const homeShape: Expected = { outcome: 'fail', side: 'home', kind: 'shape' };
    const repoParse: Expected = { outcome: 'fail', side: 'repo', kind: 'parse' };
    const repoShape: Expected = { outcome: 'fail', side: 'repo', kind: 'shape' };
    const repoHomeOnly: Expected = { outcome: 'fail', side: 'repo', kind: 'home-only' };
    // A success whose value is not compared: comparing would read the export again (see the getter rows).
    const accepted: Expected = { outcome: 'success' };
    const ok = (config: Record<string, unknown>): Expected => ({ outcome: 'success', config });
    const homeRow = (name: string, home: string, expected: Expected): ConfigRow => ({
      name: `home config: ${name}`,
      home,
      direct: expected,
      merged: expected,
    });
    const repoRow = (name: string, repo: string, direct: Expected, merged: Expected = direct): ConfigRow => ({
      name: `repository config: ${name}`,
      home: homeWithCursor,
      repo,
      direct,
      merged,
    });
    const cyclic = (fields: Record<string, unknown>, key: string) => {
      const value: Record<string, unknown> = { ...fields };
      value[key] = value;
      return value;
    };

    const rows: readonly ConfigRow[] = [
      homeRow('text that is not JSON', '{"sourcePolicies": fixturetoken}', homeParse),
      homeRow('an array', '[]', homeShape),
      homeRow('a number', '7', homeShape),
      homeRow('null', 'null', homeShape),
      homeRow('a string', '"config"', homeShape),
      homeRow('a boolean', 'true', homeShape),
      homeRow('campaignLabelOverrides of the wrong type', '{"campaignLabelOverrides":7}', homeShape),
      homeRow('projectAliases of the wrong type', '{"projectAliases":7}', homeShape),
      homeRow(
        'a projectAliases entry of the wrong shape',
        '{"projectAliases":[{"name":"one","match":"one"}]}',
        homeShape,
      ),
      homeRow(
        'projectGroups of the wrong shape',
        '{"projectGroups":[{"id":"group-1","name":"one","sources":[{}]}]}',
        homeShape,
      ),
      homeRow('cursor of the wrong type', '{"cursor":[]}', homeShape),
      homeRow('cursor.usageExportPaths of the wrong type', '{"cursor":{"usageExportPaths":[1]}}', homeShape),
      homeRow('cursor.usageExportDir of the wrong type', '{"cursor":{"usageExportDir":1}}', homeShape),
      homeRow('cursor.reconcileWindowMs out of range', '{"cursor":{"reconcileWindowMs":0}}', homeShape),
      homeRow('cursor.clusterGapMs of the wrong type', '{"cursor":{"clusterGapMs":1.5}}', homeShape),
      homeRow('cursor.maxSessionSpanMs of the wrong type', '{"cursor":{"maxSessionSpanMs":"1"}}', homeShape),
      homeRow('cursor.user of the wrong type', '{"cursor":{"user":1}}', homeShape),
      homeRow('skills of the wrong shape', '{"skills":{"projectsRootPath":""}}', homeShape),
      homeRow('sourcePolicies of the wrong type', '{"sourcePolicies":7}', homeShape),
      homeRow('routing of the wrong shape', '{"routing":{"executors":"all"}}', homeShape),
      homeRow('delegation of the wrong shape', '{"delegation":{"rules":"none"}}', homeShape),
      homeRow('github of the wrong type', '{"github":7}', homeShape),
      homeRow('jira of the wrong type', '{"jira":7}', homeShape),
      homeRow(
        'a valid config',
        '{"cursor":{"user":"fixture-user"},"projectAliases":[{"name":"one","match":["one"]}]}',
        ok({ cursor: homeCursor, projectAliases: [{ name: 'one', match: ['one'] }] }),
      ),
      homeRow(
        'an own __proto__ key inside cursor',
        '{"cursor":{"__proto__":{"usageExportDir":7}}}',
        ok({ cursor: JSON.parse('{"__proto__":{"usageExportDir":7}}') }),
      ),
      homeRow(
        'a large value under a key the config does not define',
        `{"cursor":{"user":"fixture-user"},"extra":[${Array.from({ length: 10_000 }, (_, index) => index).join(',')}]}`,
        ok({ cursor: homeCursor, extra: Array.from({ length: 10_000 }, (_, index) => index) }),
      ),

      repoRow('text that is not a module', 'export default {', repoParse),
      repoRow('a home-only section', 'export default { routing: { executors: [] } };', repoHomeOnly),
      repoRow('an array export', 'export default [];', repoShape),
      repoRow('a number export', 'export default 7;', repoShape),
      repoRow('a null export', 'export default null;', repoShape),
      repoRow('a string export', "export default 'config';", repoShape),
      repoRow('no default or config export', 'export const other = {};', repoShape),
      repoRow('a config export of the wrong shape', 'export const config = { projectAliases: 7 };', repoShape),
      repoRow('projectAliases of the wrong type', 'export default { projectAliases: 7 };', repoShape),
      repoRow('cursor of the wrong type', 'export default { cursor: 5 };', repoShape),
      repoRow('skills of the wrong shape', "export default { skills: { projectsRootPath: '' } };", repoShape),
      repoRow(
        'a field whose getter throws',
        "export default { get projectAliases() { throw new Error('fixture getter'); } };",
        repoShape,
      ),
      repoRow(
        'an export whose own keys cannot be read',
        "export default new Proxy({}, { getOwnPropertyDescriptor() { throw new Error('fixture trap'); } });",
        repoShape,
      ),
      repoRow(
        'a valid config',
        "export default { cursor: { usageExportDir: 'exports' }, projectAliases: [{ name: 'one', match: ['one'] }] };",
        ok({ cursor: { usageExportDir: 'exports' }, projectAliases: [{ name: 'one', match: ['one'] }] }),
        ok({
          cursor: { ...homeCursor, usageExportDir: 'exports' },
          projectAliases: [{ name: 'one', match: ['one'] }],
        }),
      ),
      // The merge reads the export again: a throw there is the same unusable repository config.
      repoRow(
        'an export whose own keys cannot be listed',
        "export default new Proxy({}, { ownKeys() { throw new Error('fixture trap'); } });",
        accepted,
        repoShape,
      ),
      repoRow(
        'a field whose getter throws on its second read',
        "let reads = 0; export default { get cursor() { if (reads++) { throw new Error('fixture second read'); } return undefined; } };",
        accepted,
        repoShape,
      ),
      repoRow(
        'a cursor field whose getter throws on its second read',
        "let reads = 0; export default { cursor: { get usageExportDir() { if (reads++) { throw new Error('fixture second read'); } return 'exports'; } } };",
        accepted,
        repoShape,
      ),
      repoRow(
        'a skills field whose getter throws on its second read',
        "let reads = 0; export default { skills: { get sourceRepoPath() { if (reads++) { throw new Error('fixture second read'); } return 'skills-source'; } } };",
        accepted,
        repoShape,
      ),
      repoRow(
        'a non-enumerable cursor of the wrong type',
        "export default Object.defineProperty({}, 'cursor', { value: 7 });",
        repoShape,
      ),
      repoRow(
        'a non-enumerable valid cursor',
        "export default Object.defineProperty({}, 'cursor', { value: { usageExportDir: 'exports' } });",
        ok({ cursor: { usageExportDir: 'exports' } }),
        ok({ cursor: { ...homeCursor, usageExportDir: 'exports' } }),
      ),
      repoRow(
        'an inherited valid cursor',
        "export default Object.create({ cursor: { usageExportDir: 'exports' } });",
        ok({ cursor: { usageExportDir: 'exports' } }),
        ok({ cursor: { ...homeCursor, usageExportDir: 'exports' } }),
      ),
      repoRow(
        'a non-enumerable cursor field of the wrong type',
        "export default { cursor: Object.defineProperty({}, 'usageExportDir', { value: 1 }) };",
        repoShape,
      ),
      repoRow(
        'a non-enumerable home-only section',
        "export default Object.defineProperty({}, 'routing', { value: { executors: [] } });",
        repoHomeOnly,
      ),
      // An inherited home-only section is validated and then left out by the merge, as on the base commit.
      repoRow(
        'an inherited home-only section',
        'export default Object.create({ routing: { executors: [] } });',
        ok({ routing: { executors: [] } }),
        ok({ cursor: homeCursor }),
      ),
      repoRow(
        'a function-valued field the config does not define',
        "export default { cursor: { usageExportDir: 'exports' }, describe() { return 'x'; } };",
        ok({ cursor: { usageExportDir: 'exports' }, describe: expect.any(Function) }),
        ok({ cursor: { ...homeCursor, usageExportDir: 'exports' }, describe: expect.any(Function) }),
      ),
      repoRow(
        'a function-valued extra key inside cursor',
        "export default { cursor: { usageExportDir: 'exports', helper: () => 1 } };",
        ok({ cursor: { usageExportDir: 'exports', helper: expect.any(Function) } }),
        ok({ cursor: { ...homeCursor, usageExportDir: 'exports', helper: expect.any(Function) } }),
      ),
      repoRow(
        'a symbol-valued field the config does not define',
        "export default { cursor: { usageExportDir: 'exports' }, tag: Symbol('fixture') };",
        ok({ cursor: { usageExportDir: 'exports' }, tag: expect.any(Symbol) }),
        ok({ cursor: { ...homeCursor, usageExportDir: 'exports' }, tag: expect.any(Symbol) }),
      ),
      repoRow(
        'a transparent Proxy around a valid config',
        "export default new Proxy({ projectAliases: [{ name: 'one', match: ['one'] }] }, {});",
        ok({ projectAliases: [{ name: 'one', match: ['one'] }] }),
        ok({ cursor: homeCursor, projectAliases: [{ name: 'one', match: ['one'] }] }),
      ),
      repoRow('a Promise default export', 'export default Promise.resolve(7);', ok({}), ok({ cursor: homeCursor })),
      repoRow(
        'an own __proto__ key inside cursor',
        `export default { cursor: JSON.parse('{"__proto__":{"usageExportDir":7}}') };`,
        ok({ cursor: JSON.parse('{"__proto__":{"usageExportDir":7}}') }),
        ok({ cursor: { ...homeCursor, ...JSON.parse('{"__proto__":{"usageExportDir":7}}') } }),
      ),
      repoRow(
        'a cyclic value inside cursor',
        "const cursor = { usageExportDir: 'exports' }; cursor.self = cursor; export default { cursor };",
        ok({ cursor: cyclic({ usageExportDir: 'exports' }, 'self') }),
        ok({
          cursor: { ...homeCursor, usageExportDir: 'exports', self: cyclic({ usageExportDir: 'exports' }, 'self') },
        }),
      ),
      repoRow(
        'an inherited cursor field of the wrong type',
        'export default { cursor: Object.create({ usageExportDir: 1 }) };',
        repoShape,
      ),
      repoRow(
        'an inherited skills field',
        "export default { skills: Object.create({ sourceRepoPath: 'skills-source' }) };",
        // The direct reader returns the section as exported; `toEqual` compares its own keys (none).
        ok({ skills: {} }),
        ok({ cursor: homeCursor, skills: { sourceRepoPath: 'skills-source' } }),
      ),
      // `toEqual` reads a hole as `undefined`: the arrays returned keep their holes.
      repoRow(
        'a sparse projectAliases array',
        'export default { projectAliases: [ , ] };',
        ok({ projectAliases: [undefined] }),
        ok({ cursor: homeCursor, projectAliases: [undefined] }),
      ),
      repoRow(
        'a sparse match array',
        "export default { projectAliases: [{ name: 'one', match: ['one', ,] }] };",
        ok({ projectAliases: [{ name: 'one', match: ['one', undefined] }] }),
        ok({ cursor: homeCursor, projectAliases: [{ name: 'one', match: ['one', undefined] }] }),
      ),
      repoRow(
        'a cyclic value under a key the config does not define',
        "const meta = { name: 'fixture' }; meta.self = meta; export default { cursor: { usageExportDir: 'exports' }, meta };",
        ok({ cursor: { usageExportDir: 'exports' }, meta: cyclic({ name: 'fixture' }, 'self') }),
        ok({ cursor: { ...homeCursor, usageExportDir: 'exports' }, meta: cyclic({ name: 'fixture' }, 'self') }),
      ),
      repoRow(
        'a deep graph of shared references under a key the config does not define',
        "let node = {}; for (let depth = 0; depth < 40; depth++) { node = { left: node, right: node }; } export default { cursor: { usageExportDir: 'exports' }, graph: node };",
        ok({ cursor: { usageExportDir: 'exports' }, graph: expect.any(Object) }),
        ok({ cursor: { ...homeCursor, usageExportDir: 'exports' }, graph: expect.any(Object) }),
      ),
      repoRow(
        'a throwing getter the config does not define inside cursor',
        "export default { cursor: Object.defineProperty({ usageExportDir: 'exports' }, 'debug', { get() { throw new Error('fixture getter'); } }) };",
        ok({ cursor: { usageExportDir: 'exports' } }),
        ok({ cursor: { ...homeCursor, usageExportDir: 'exports' } }),
      ),
    ];

    const configFields = [
      'campaignLabelOverrides',
      'projectAliases',
      'projectGroups',
      'cursor',
      'skills',
      'sourcePolicies',
      'routing',
      'delegation',
      'github',
      'jira',
    ];
    // The fields a consumer reads: every supported field by name (own or inherited) and every own key.
    const projectConfig = (config: object) => {
      const record = config as Record<string, unknown>;
      const projection: Record<string, unknown> = {};
      for (const key of new Set([...Object.keys(record), ...configFields])) {
        if (record[key] !== undefined) {
          projection[key] = record[key];
        }
      }
      return projection;
    };

    const observe = (
      exit: Exit.Exit<object, LocalHistoryError>,
      paths: { readonly home: string; readonly repo: string },
      compareConfig: boolean,
    ) => {
      if (Exit.isSuccess(exit)) {
        return compareConfig ? { outcome: 'success', config: projectConfig(exit.value) } : { outcome: 'success' };
      }
      if (Cause.hasDies(exit.cause)) {
        return { outcome: 'die' };
      }
      const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause));
      if (!(error instanceof LocalHistoryError)) {
        return { outcome: 'fail', error };
      }
      const homeSide = error.operation === 'readAiUsageConfig' && error.path === paths.home;
      const repoSide = error.operation === 'importAiUsageConfig' && error.path === paths.repo;
      let side = `${error.operation} ${error.path}`;
      if (homeSide) {
        side = 'home';
      } else if (repoSide) {
        side = 'repo';
      }
      const formatted = formatLocalHistoryError(error);
      let kind = 'parse';
      if (error.message === `Invalid ai-usage config: ${error.path}`) {
        kind = 'shape';
      } else if (formatted.includes('may only be configured in the user home config')) {
        kind = 'home-only';
      }
      return { outcome: 'fail', side, kind, leaksContent: formatted.includes('fixturetoken') };
    };

    const expectedObservation = (expected: Expected) =>
      expected.outcome === 'fail' ? { ...expected, leaksContent: false } : expected;

    const cases = rows.flatMap((row) => [[row.name, 'direct', row] as const, [row.name, 'merged', row] as const]);

    test.each(cases)('%s, %s reader', async (_name, reader, row) => {
      const home = await mkdtemp('ai-usage-machine-config-readers-home-');
      const cwd = await mkdtemp('ai-usage-machine-config-readers-repo-');
      try {
        const storage = createLocalHistoryStorage(home);
        const paths = { home: aiUsageConfigPath(storage), repo: repoAiUsageConfigPath(cwd) };
        mkdirSync(path.dirname(paths.home), { recursive: true });
        writeFileSync(paths.home, row.home, { mode: 0o600 });
        if (row.repo !== undefined) {
          writeFileSync(paths.repo, row.repo);
        }
        const expected = reader === 'direct' ? row.direct : row.merged;
        const directRead = row.repo === undefined ? readAiUsageConfig : readRepoAiUsageConfig(cwd);
        const read = (reader === 'merged' ? readMergedAiUsageConfigFrom(cwd) : directRead).pipe(
          Effect.provideService(LocalHistoryStorage, storage),
        );

        const exit = await Effect.runPromiseExit(read);

        expect(observe(exit, paths, expected.outcome === 'success' && expected.config !== undefined)).toEqual(
          expectedObservation(expected),
        );
      } finally {
        rmSync(home, { recursive: true, force: true });
        rmSync(cwd, { recursive: true, force: true });
      }
    });
  });

  test('reads valid project groups from user config', async () => {
    const home = await mkdtemp('ai-usage-machine-config-');
    try {
      const storage = createLocalHistoryStorage(home);
      mkdirSync(path.dirname(aiUsageConfigPath(storage)), { recursive: true });
      writeFileSync(
        aiUsageConfigPath(storage),
        JSON.stringify({
          projectGroups: [
            {
              id: 'group-1',
              name: 'meridian',
              sources: [{ machineId: 'machine-a', sourcePath: '/work/meridian' }],
            },
          ],
        }),
      );

      const config = await Effect.runPromise(
        readAiUsageConfig.pipe(Effect.provideService(LocalHistoryStorage, storage)),
      );

      expect(config.projectGroups?.[0]?.name).toBe('meridian');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('rejects invalid project groups', async () => {
    const home = await mkdtemp('ai-usage-machine-config-');
    try {
      const storage = createLocalHistoryStorage(home);
      mkdirSync(path.dirname(aiUsageConfigPath(storage)), { recursive: true });
      writeFileSync(
        aiUsageConfigPath(storage),
        JSON.stringify({
          projectGroups: [{ id: 'group-1', name: 'meridian', sources: [{}] }],
        }),
      );

      await expect(
        Effect.runPromise(readAiUsageConfig.pipe(Effect.provideService(LocalHistoryStorage, storage))),
      ).rejects.toThrow('Invalid ai-usage config');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('reads valid skills config from user config', async () => {
    const home = await mkdtemp('ai-usage-machine-config-');
    try {
      const storage = createLocalHistoryStorage(home);
      mkdirSync(path.dirname(aiUsageConfigPath(storage)), { recursive: true });
      writeFileSync(
        aiUsageConfigPath(storage),
        JSON.stringify({
          skills: {
            sourceRepoPath: '/repo/agent-skills',
            targets: {
              codex: {
                enabled: true,
                kind: 'standard-interop',
                path: '/home/user/.codex/skills',
                scope: 'system',
              },
            },
          },
        }),
      );

      const config = await Effect.runPromise(
        readAiUsageConfig.pipe(Effect.provideService(LocalHistoryStorage, storage)),
      );

      expect(config.skills).toEqual({
        sourceRepoPath: '/repo/agent-skills',
        targets: {
          codex: {
            enabled: true,
            kind: 'standard-interop',
            path: '/home/user/.codex/skills',
            scope: 'system',
          },
        },
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('rejects invalid skills config', async () => {
    const home = await mkdtemp('ai-usage-machine-config-');
    try {
      const storage = createLocalHistoryStorage(home);
      mkdirSync(path.dirname(aiUsageConfigPath(storage)), { recursive: true });
      writeFileSync(
        aiUsageConfigPath(storage),
        JSON.stringify({
          skills: {
            projectsRootPath: '',
          },
        }),
      );

      await expect(
        Effect.runPromise(readAiUsageConfig.pipe(Effect.provideService(LocalHistoryStorage, storage))),
      ).rejects.toThrow('Invalid ai-usage config');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('rejects duplicate ids and overlapping selectors across project groups', async () => {
    const home = await mkdtemp('ai-usage-machine-config-');
    try {
      const storage = createLocalHistoryStorage(home);
      mkdirSync(path.dirname(aiUsageConfigPath(storage)), { recursive: true });
      writeFileSync(
        aiUsageConfigPath(storage),
        JSON.stringify({
          projectGroups: [
            {
              id: 'group-1',
              name: 'broad',
              sources: [{ machineId: 'machine-a', project: 'Meridian' }],
            },
            {
              id: 'group-2',
              name: 'precise',
              sources: [{ machineId: 'machine-a', sourcePath: '/work/meridian' }],
            },
          ],
        }),
      );

      await expect(
        Effect.runPromise(readAiUsageConfig.pipe(Effect.provideService(LocalHistoryStorage, storage))),
      ).rejects.toThrow('Invalid ai-usage config');

      writeFileSync(
        aiUsageConfigPath(storage),
        JSON.stringify({
          projectGroups: [
            { id: 'group-1', name: 'one', sources: [{ sourcePath: '/work/one' }] },
            { id: 'group-1', name: 'two', sources: [{ sourcePath: '/work/two' }] },
          ],
        }),
      );

      await expect(
        Effect.runPromise(readAiUsageConfig.pipe(Effect.provideService(LocalHistoryStorage, storage))),
      ).rejects.toThrow('Invalid ai-usage config');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('preserves home project groups when repo config omits them', async () => {
    const home = await mkdtemp('ai-usage-machine-config-');
    const repo = await mkdtemp('ai-usage-repo-config-');
    try {
      const storage = createLocalHistoryStorage(home);
      mkdirSync(path.dirname(aiUsageConfigPath(storage)), { recursive: true });
      writeFileSync(
        aiUsageConfigPath(storage),
        JSON.stringify({
          projectGroups: [
            {
              id: 'group-1',
              name: 'meridian',
              sources: [{ machineId: 'machine-a', sourcePath: '/work/meridian' }],
            },
          ],
        }),
      );

      writeFileSync(
        path.join(repo, 'ai-usage.config.ts'),
        'export default { cursor: { clusterGapMs: 1234 }, projectGroups: undefined };\n',
      );

      const config = await Effect.runPromise(
        readMergedAiUsageConfigFrom(repo).pipe(Effect.provideService(LocalHistoryStorage, storage)),
      );

      expect(config.projectGroups?.[0]?.name).toBe('meridian');
      expect(config.cursor?.clusterGapMs).toBe(1234);
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test('keeps legacy sync config inert and preserves it during unrelated updates', async () => {
    const home = await mkdtemp('ai-usage-machine-config-legacy-sync-');
    try {
      const storage = createLocalHistoryStorage(home);
      const configPath = aiUsageConfigPath(storage);
      const legacySync = {
        remotes: [
          {
            enabled: true,
            name: 'old-macbook',
            tokenEnv: 'AI_USAGE_OLD_TOKEN',
            url: 'http://192.0.2.1:3847/snapshot',
          },
        ],
        unknownNestedState: { lastPulledAt: '2026-01-01T00:00:00.000Z' },
      };
      mkdirSync(path.dirname(configPath), { recursive: true });
      writeFileSync(configPath, JSON.stringify({ cursor: { clusterGapMs: 1234 }, sync: legacySync }));

      const read = await Effect.runPromise(readAiUsageConfig.pipe(Effect.provideService(LocalHistoryStorage, storage)));
      await Effect.runPromise(
        updateAiUsageConfig((config) => ({
          ...config,
          projectAliases: [{ match: ['/work/alpha'], name: 'alpha' }],
        })).pipe(Effect.provideService(LocalHistoryStorage, storage)),
      );
      const persisted = JSON.parse(readFileSync(configPath, 'utf8')) as Record<string, unknown>;

      expect((read as Record<string, unknown>).sync).toEqual(legacySync);
      expect(persisted.sync).toEqual(legacySync);
      expect(persisted.projectAliases).toEqual([{ match: ['/work/alpha'], name: 'alpha' }]);
      expect(persisted.cursor).toEqual({ clusterGapMs: 1234 });
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('merges skills config without inventing a projects root', async () => {
    const home = await mkdtemp('ai-usage-machine-config-');
    const repo = await mkdtemp('ai-usage-repo-config-');
    try {
      const storage = createLocalHistoryStorage(home);
      mkdirSync(path.dirname(aiUsageConfigPath(storage)), { recursive: true });
      writeFileSync(
        aiUsageConfigPath(storage),
        JSON.stringify({
          skills: {
            targets: {
              codex: {
                enabled: true,
                kind: 'standard-interop',
                path: '/home/user/.codex/skills',
                scope: 'system',
              },
            },
            projectPaths: ['/work/home-project'],
          },
        }),
      );

      writeFileSync(
        path.join(repo, 'ai-usage.config.ts'),
        "export default { skills: { sourceRepoPath: '/repo/agent-skills' } };\n",
      );

      const config = await Effect.runPromise(
        readMergedAiUsageConfigFrom(repo).pipe(Effect.provideService(LocalHistoryStorage, storage)),
      );

      expect(config.skills).toEqual({
        projectPaths: ['/work/home-project'],
        sourceRepoPath: '/repo/agent-skills',
        targets: {
          codex: {
            enabled: true,
            kind: 'standard-interop',
            path: '/home/user/.codex/skills',
            scope: 'system',
          },
        },
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test('persists only non-default home source policy overrides', async () => {
    const home = await mkdtemp('ai-usage-source-policy-');
    try {
      const storage = createLocalHistoryStorage(home);
      const runSetPolicy = (enabled: boolean | undefined) =>
        Effect.runPromise(
          setSourcePolicyOverride('codex.sessions', enabled).pipe(Effect.provideService(LocalHistoryStorage, storage)),
        );

      await runSetPolicy(false);
      expect(JSON.parse(readFileSync(aiUsageConfigPath(storage), 'utf8')).sourcePolicies).toEqual({
        'codex.sessions': { enabled: false },
      });

      await runSetPolicy(true);
      const resetConfig = JSON.parse(readFileSync(aiUsageConfigPath(storage), 'utf8')) as Record<string, unknown>;
      expect(Object.hasOwn(resetConfig, 'sourcePolicies')).toBe(false);
      if (process.platform !== 'win32') {
        expect(lstatSync(aiUsageConfigPath(storage)).mode % 0o1000).toBe(0o600);
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('preserves unrelated config across concurrent source policy mutations', async () => {
    const home = await mkdtemp('ai-usage-source-policy-concurrent-');
    try {
      const storage = createLocalHistoryStorage(home);
      await Effect.runPromise(
        updateAiUsageConfig(() => ({
          cursor: { clusterGapMs: 1234 },
          projectAliases: [{ match: ['/work/alpha'], name: 'alpha' }],
        })).pipe(Effect.provideService(LocalHistoryStorage, storage)),
      );

      await Promise.all([
        Effect.runPromise(
          setSourcePolicyOverride('codex.sessions', false).pipe(Effect.provideService(LocalHistoryStorage, storage)),
        ),
        Effect.runPromise(
          setSourcePolicyOverride('rtk.savings', false).pipe(Effect.provideService(LocalHistoryStorage, storage)),
        ),
      ]);

      const config = await Effect.runPromise(
        readAiUsageConfig.pipe(Effect.provideService(LocalHistoryStorage, storage)),
      );
      expect(config.sourcePolicies).toEqual({
        'codex.sessions': { enabled: false },
        'rtk.savings': { enabled: false },
      });
      expect(config.cursor?.clusterGapMs).toBe(1234);
      expect(config.projectAliases).toEqual([{ match: ['/work/alpha'], name: 'alpha' }]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('rejects source policy in repository configuration', async () => {
    const home = await mkdtemp('ai-usage-source-policy-home-');
    const repo = await mkdtemp('ai-usage-source-policy-repo-');
    try {
      const storage = createLocalHistoryStorage(home);
      writeFileSync(
        path.join(repo, 'ai-usage.config.ts'),
        "export default { sourcePolicies: { 'codex.sessions': { enabled: false } } };\n",
      );

      const error = await Effect.runPromise(
        readMergedAiUsageConfigFrom(repo).pipe(Effect.provideService(LocalHistoryStorage, storage), Effect.flip),
      );
      expect(formatLocalHistoryError(error)).toContain('sourcePolicies may only be configured in the user home config');
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test('rejects unknown source policy ids in home configuration', async () => {
    const home = await mkdtemp('ai-usage-source-policy-invalid-');
    try {
      const storage = createLocalHistoryStorage(home);
      mkdirSync(path.dirname(aiUsageConfigPath(storage)), { recursive: true });
      writeFileSync(
        aiUsageConfigPath(storage),
        JSON.stringify({ sourcePolicies: { 'cursor.sqlite': { enabled: false } } }),
      );

      await expect(
        Effect.runPromise(readAiUsageConfig.pipe(Effect.provideService(LocalHistoryStorage, storage))),
      ).rejects.toThrow('Invalid ai-usage config');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('reads a routing section whose entries are validated later and rejects a malformed section', async () => {
    const home = await mkdtemp('ai-usage-routing-home-');
    try {
      const storage = createLocalHistoryStorage(home);
      mkdirSync(path.dirname(aiUsageConfigPath(storage)), { recursive: true });
      // One entry is wrong on purpose: the section still reads, and the entry is reported by the
      // routing parser instead of making the whole configuration unreadable.
      const routing = { executors: [{ harness: 'claude-code', authorization: 'maybe' }] };
      writeFileSync(aiUsageConfigPath(storage), JSON.stringify({ routing }));
      const config = await Effect.runPromise(
        readAiUsageConfig.pipe(Effect.provideService(LocalHistoryStorage, storage)),
      );
      expect(config.routing).toEqual(routing);

      writeFileSync(aiUsageConfigPath(storage), JSON.stringify({ routing: { executors: 'all' } }));
      await expect(
        Effect.runPromise(readAiUsageConfig.pipe(Effect.provideService(LocalHistoryStorage, storage))),
      ).rejects.toThrow('Invalid ai-usage config');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('reads a delegation section whose entries are validated later and rejects a malformed section (ADR 0077)', async () => {
    const home = await mkdtemp('ai-usage-delegation-home-');
    try {
      const storage = createLocalHistoryStorage(home);
      mkdirSync(path.dirname(aiUsageConfigPath(storage)), { recursive: true, mode: 0o700 });
      // A bad rule is the delegation parser's to report; the section's shape is what makes the config readable.
      const delegation = { rules: [{ effect: 'maybe', id: 'r1', match: {} }] };
      writeFileSync(aiUsageConfigPath(storage), JSON.stringify({ delegation }));
      const config = await Effect.runPromise(
        readAiUsageConfig.pipe(Effect.provideService(LocalHistoryStorage, storage)),
      );
      expect(config.delegation).toEqual(delegation);

      for (const malformed of [{ rules: {} }, { unknownSection: [] }, [], 'none']) {
        writeFileSync(aiUsageConfigPath(storage), JSON.stringify({ delegation: malformed }));
        await expect(
          Effect.runPromise(readAiUsageConfig.pipe(Effect.provideService(LocalHistoryStorage, storage))),
        ).rejects.toThrow('Invalid ai-usage config');
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('rejects a delegation section in repository configuration', async () => {
    const home = await mkdtemp('ai-usage-delegation-home-only-');
    const repo = await mkdtemp('ai-usage-delegation-repo-');
    try {
      const storage = createLocalHistoryStorage(home);
      writeFileSync(path.join(repo, 'ai-usage.config.ts'), 'export default { delegation: { rules: [] } };\n');

      const error = await Effect.runPromise(
        readMergedAiUsageConfigFrom(repo).pipe(Effect.provideService(LocalHistoryStorage, storage), Effect.flip),
      );
      expect(formatLocalHistoryError(error)).toContain('delegation may only be configured in the user home config');
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test('rejects routing declarations in repository configuration', async () => {
    const home = await mkdtemp('ai-usage-routing-home-only-');
    const repo = await mkdtemp('ai-usage-routing-repo-');
    try {
      const storage = createLocalHistoryStorage(home);
      writeFileSync(path.join(repo, 'ai-usage.config.ts'), 'export default { routing: { executors: [] } };\n');

      const error = await Effect.runPromise(
        readMergedAiUsageConfigFrom(repo).pipe(Effect.provideService(LocalHistoryStorage, storage), Effect.flip),
      );
      expect(formatLocalHistoryError(error)).toContain('routing may only be configured in the user home config');
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

const mkdtemp = async (prefix: string) => {
  const { mkdtemp: makeTemporaryDirectory } = await import('node:fs/promises');
  return makeTemporaryDirectory(path.join(tmpdir(), prefix));
};

describe('github config', () => {
  const writeHomeConfig = (home: string, value: unknown): ReturnType<typeof createLocalHistoryStorage> => {
    const storage = createLocalHistoryStorage(home);
    mkdirSync(path.dirname(aiUsageConfigPath(storage)), { recursive: true });
    writeFileSync(aiUsageConfigPath(storage), `${JSON.stringify(value)}\n`, { mode: 0o600 });
    return storage;
  };

  test('reads a strict github section from the user home config', async () => {
    const home = await mkdtemp('ai-usage-github-config-');
    try {
      const storage = writeHomeConfig(home, {
        github: {
          accounts: [{ ghUser: 'alice', host: 'github.com', owner: 'fixture' }],
          enabled: true,
          hostAliases: { 'github-perso.com': 'github.com' },
          sharedBranches: ['release'],
        },
      });
      const config = await Effect.runPromise(
        readAiUsageConfig.pipe(Effect.provideService(LocalHistoryStorage, storage)),
      );
      expect(config.github).toEqual({
        accounts: [{ ghUser: 'alice', host: 'github.com', owner: 'fixture' }],
        enabled: true,
        hostAliases: { 'github-perso.com': 'github.com' },
        sharedBranches: ['release'],
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('rejects a malformed github section instead of ignoring it', async () => {
    const invalid: unknown[] = [
      { enabled: 'yes' },
      { accounts: [{ ghUser: 'alice', host: 'ghe.example.com', owner: 'fixture' }] },
      { accounts: [{ ghUser: '', host: 'github.com', owner: 'fixture' }] },
      { accounts: [{ ghUser: 'alice', host: 'github.com', owner: 'fixture/project' }] },
      { accounts: [{ ghUser: 'alice', host: 'github.com', owner: 'fixture', token: 'never' }] },
      { enabled: false, hostOwnerPattern: 'fixture/*' },
      { hostAliases: { 'github-perso.com': 'https://github.com' } },
      { hostAliases: ['github.com'] },
      { sharedBranches: 'release' },
      { sharedBranches: [''] },
      [],
    ];
    for (const github of invalid) {
      const home = await mkdtemp('ai-usage-github-config-invalid-');
      try {
        const storage = writeHomeConfig(home, { github });
        await expect(
          Effect.runPromise(readAiUsageConfig.pipe(Effect.provideService(LocalHistoryStorage, storage))),
        ).rejects.toThrow('Invalid ai-usage config');
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    }
  });

  test('refuses a github section in repository config', async () => {
    const home = await mkdtemp('ai-usage-github-config-repo-');
    const repo = await mkdtemp('ai-usage-github-config-repo-cwd-');
    try {
      const storage = createLocalHistoryStorage(home);
      writeFileSync(path.join(repo, 'ai-usage.config.ts'), 'export default { github: { enabled: false } };\n');
      const failure = await Effect.runPromise(
        Effect.flip(readMergedAiUsageConfigFrom(repo).pipe(Effect.provideService(LocalHistoryStorage, storage))),
      );
      expect(formatLocalHistoryError(failure)).toContain('github may only be configured in the user home config');
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe('jira config', () => {
  const writeHomeConfig = (home: string, value: unknown): ReturnType<typeof createLocalHistoryStorage> => {
    const storage = createLocalHistoryStorage(home);
    mkdirSync(path.dirname(aiUsageConfigPath(storage)), { recursive: true });
    writeFileSync(aiUsageConfigPath(storage), `${JSON.stringify(value)}\n`, { mode: 0o600 });
    return storage;
  };

  test('reads a strict jira section from the user home config', async () => {
    const home = await mkdtemp('ai-usage-jira-config-');
    try {
      const jira = { enabled: false, handedOffStatuses: ['To Review (IT)'], site: 'example.atlassian.net' };
      const storage = writeHomeConfig(home, { jira });
      const config = await Effect.runPromise(
        readAiUsageConfig.pipe(Effect.provideService(LocalHistoryStorage, storage)),
      );
      expect(config.jira).toEqual(jira);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('rejects a malformed jira section instead of ignoring it', async () => {
    const invalid: unknown[] = [
      { enabled: 'yes' },
      { site: 'https://example.atlassian.net' },
      { site: 'not a host' },
      { enabled: true, token: 'never' },
      { handedOffStatuses: 'To Review' },
      { handedOffStatuses: [''] },
      [],
    ];
    for (const jira of invalid) {
      const home = await mkdtemp('ai-usage-jira-config-invalid-');
      try {
        const storage = writeHomeConfig(home, { jira });
        await expect(
          Effect.runPromise(readAiUsageConfig.pipe(Effect.provideService(LocalHistoryStorage, storage))),
        ).rejects.toThrow('Invalid ai-usage config');
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    }
  });

  test('refuses a jira section in repository config', async () => {
    const home = await mkdtemp('ai-usage-jira-config-repo-');
    const repo = await mkdtemp('ai-usage-jira-config-repo-cwd-');
    try {
      const storage = createLocalHistoryStorage(home);
      writeFileSync(path.join(repo, 'ai-usage.config.ts'), 'export default { jira: { enabled: false } };\n');
      const failure = await Effect.runPromise(
        Effect.flip(readMergedAiUsageConfigFrom(repo).pipe(Effect.provideService(LocalHistoryStorage, storage))),
      );
      expect(formatLocalHistoryError(failure)).toContain('jira may only be configured in the user home config');
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe('durable JSON replacement', () => {
  // Delegates to the real file system and records each operation; the temporary file's name is random, so
  // it is recorded by its role.
  const recordingFileSystem = (target: string, calls: string[]) => {
    const descriptors = new Map<number, string>();
    const role = (filePath: string): string => {
      if (filePath === target) {
        return 'target';
      }
      return filePath === path.dirname(target) ? 'directory' : 'temporary';
    };
    return {
      chmodSync: (filePath: string, mode: number) => {
        calls.push(`chmod ${role(filePath)} ${mode.toString(8)}`);
        chmodSync(filePath, mode);
      },
      closeSync: (descriptor: number) => {
        calls.push(`close ${descriptors.get(descriptor)}`);
        closeSync(descriptor);
      },
      fsyncSync: (descriptor: number) => {
        calls.push(`fsync ${descriptors.get(descriptor)}`);
        fsyncSync(descriptor);
      },
      openSync: (filePath: string, flags: string, mode?: number) => {
        calls.push(`open ${role(filePath)} ${flags}${mode === undefined ? '' : ` ${mode.toString(8)}`}`);
        const descriptor = openSync(filePath, flags, mode);
        descriptors.set(descriptor, role(filePath));
        return descriptor;
      },
      renameSync: (from: string, to: string) => {
        calls.push(`rename ${role(from)} ${role(to)}`);
        renameSync(from, to);
      },
      rmSync: (filePath: string, options: { force: boolean }) => {
        calls.push(`rm ${role(filePath)}`);
        rmSync(filePath, options);
      },
      writeSync: (descriptor: number, buffer: Uint8Array, offset: number, length: number) => {
        calls.push(`write ${descriptors.get(descriptor)}`);
        return writeSync(descriptor, buffer, offset, length);
      },
    };
  };

  test('syncs the new file before the rename and the directory after it', async () => {
    const home = await mkdtemp('ai-usage-durable-config-');
    try {
      const target = path.join(home, 'config', 'config.json');
      const calls: string[] = [];

      writeJsonAtomically(target, { cursor: { clusterGapMs: 1234 } }, recordingFileSystem(target, calls));

      expect(calls).toEqual([
        'open temporary wx 600',
        'write temporary',
        'fsync temporary',
        'close temporary',
        'rename temporary target',
        ...(process.platform === 'win32'
          ? []
          : ['chmod target 600', 'open directory r', 'fsync directory', 'close directory']),
      ]);
      expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ cursor: { clusterGapMs: 1234 } });
      expect(readdirSync(path.dirname(target))).toEqual(['config.json']);
      if (process.platform !== 'win32') {
        expect(lstatSync(target).mode % 0o1000).toBe(0o600);
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('a first write syncs the parent of every directory it creates', async () => {
    const home = await mkdtemp('ai-usage-durable-config-directories-');
    const opened = new Map<number, string>();
    const synced: string[] = [];
    const openSpy = spyOn(fs, 'openSync').mockImplementation(((...args: Parameters<typeof openSync>) => {
      const descriptor = openSync(...args);
      opened.set(descriptor, path.resolve(String(args[0])));
      return descriptor;
    }) as typeof openSync);
    const fsyncSpy = spyOn(fs, 'fsyncSync').mockImplementation((descriptor: number) => {
      synced.push(opened.get(descriptor) ?? `descriptor ${descriptor}`);
      fsyncSync(descriptor);
    });
    try {
      const target = path.join(home, '.config', 'ai-usage', 'machine.json');

      writeJsonAtomically(target, { id: 'machine-1', label: 'First label' });

      expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ id: 'machine-1', label: 'First label' });
      if (process.platform !== 'win32') {
        expect(synced).toEqual(expect.arrayContaining([home, path.join(home, '.config')]));
      }
    } finally {
      openSpy.mockRestore();
      fsyncSpy.mockRestore();
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('a failed sync of the new file keeps the previous file byte for byte and leaves no temporary file', async () => {
    const home = await mkdtemp('ai-usage-durable-config-failure-');
    try {
      const target = path.join(home, 'config', 'machine.json');
      writeJsonAtomically(target, { id: 'machine-1', label: 'Previous label' });
      const before = readFileSync(target);
      const calls: string[] = [];
      const failingSync = {
        ...recordingFileSystem(target, calls),
        fsyncSync: () => {
          throw new Error('injected fsync failure');
        },
      };

      expect(() => writeJsonAtomically(target, { id: 'machine-1', label: 'Next label' }, failingSync)).toThrow(
        'injected fsync failure',
      );

      expect(readFileSync(target)).toEqual(before);
      expect(readdirSync(path.dirname(target))).toEqual(['machine.json']);
      expect(calls).not.toContain('rename temporary target');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('config tolerance at each level (recorded on f9f963c1, before the config guards became schemas)', () => {
  const homeWith = async (files: Readonly<Record<string, string>>) => {
    const home = await mkdtemp('ai-usage-config-tolerance-');
    const storage = createLocalHistoryStorage(home);
    const directory = path.dirname(aiUsageConfigPath(storage));
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(path.join(directory, name), text, { mode: 0o600 });
    }
    return { home, storage };
  };
  const run = <A, E>(
    storage: ReturnType<typeof createLocalHistoryStorage>,
    effect: Effect.Effect<A, E, LocalHistoryStorage>,
  ) => Effect.runPromise(effect.pipe(Effect.provideService(LocalHistoryStorage, storage)));
  const persistedConfig = (storage: ReturnType<typeof createLocalHistoryStorage>): unknown =>
    JSON.parse(readFileSync(aiUsageConfigPath(storage), 'utf8'));

  const withUnknownKeys = {
    cursor: { user: 'fixture-user', zzCursorExtra: { nested: true } },
    projectAliases: [{ match: ['/work/alpha'], name: 'alpha', zzAliasExtra: 1 }],
    zzTopExtra: ['kept'],
  };

  test('keeps unknown keys at the top, in a projectAliases entry and in cursor through reads, updates and writes', async () => {
    const { home, storage } = await homeWith({ 'config.json': JSON.stringify(withUnknownKeys) });
    try {
      expect<unknown>(await run(storage, readAiUsageConfig)).toEqual(withUnknownKeys);

      const jira = { enabled: false };
      await run(
        storage,
        updateAiUsageConfig((config) => ({ ...config, jira })),
      );
      expect(persistedConfig(storage)).toEqual({ ...withUnknownKeys, jira });

      await run(storage, writeAiUsageConfig(await run(storage, readAiUsageConfig)));
      expect(persistedConfig(storage)).toEqual({ ...withUnknownKeys, jira });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('accepts an optional section set to undefined in a config an updater returns', async () => {
    const { home, storage } = await homeWith({ 'config.json': JSON.stringify({ cursor: { user: 'fixture-user' } }) });
    try {
      // The declared type forbids a present `undefined`; an untyped caller can still return one, and the check
      // reads it as an absent section.
      const withUndefinedSections = (config: AiUsageConfig) =>
        ({ ...config, github: undefined, jira: undefined, skills: undefined }) as unknown as AiUsageConfig;
      const written = await run(storage, updateAiUsageConfig(withUndefinedSections));

      expect(written).toEqual({ cursor: { user: 'fixture-user' } });
      expect(persistedConfig(storage)).toEqual({ cursor: { user: 'fixture-user' } });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('a machine.json with an extra key is accepted and returned with it by both machine readers', async () => {
    const machine = { id: 'machine-fixture', label: 'Fixture workstation', zzExtra: 'kept' };
    const { home, storage } = await homeWith({ 'machine.json': JSON.stringify(machine) });
    try {
      expect<unknown>(await run(storage, readMachineConfigIfPresent)).toEqual(machine);
      expect<unknown>(await run(storage, ensureMachineConfig)).toEqual(machine);
      expect(JSON.parse(readFileSync(machineConfigPath(storage), 'utf8'))).toEqual(machine);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  const account = { ghUser: 'fixture-user', host: 'github.com', owner: 'fixture-owner' };
  const refused: readonly (readonly [string, Record<string, unknown>])[] = [
    ['an unknown key in github', { github: { enabled: true, zzExtra: 1 } }],
    ['an unknown key in a github account', { github: { accounts: [{ ...account, zzExtra: 1 }] } }],
    ['an unknown key in jira', { jira: { enabled: true, zzExtra: 1 } }],
    ...[
      'campaignLabelOverrides',
      'projectAliases',
      'projectGroups',
      'cursor',
      'skills',
      'sourcePolicies',
      'routing',
      'delegation',
      'github',
      'jira',
    ].map((section): readonly [string, Record<string, unknown>] => [`${section} set to null`, { [section]: null }]),
  ];

  test.each(refused)('refuses %s', async (_name, config) => {
    const { home, storage } = await homeWith({ 'config.json': JSON.stringify(config) });
    try {
      const failure = await run(storage, readAiUsageConfig.pipe(Effect.flip));

      expect(failure).toBeInstanceOf(LocalHistoryError);
      expect(failure.message).toBe(`Invalid ai-usage config: ${aiUsageConfigPath(storage)}`);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  const aliases = (count: number) =>
    Object.fromEntries(Array.from({ length: count }, (_, index) => [`alias-${index}.example.test`, 'github.com']));
  const branches = (count: number) => Array.from({ length: count }, (_, index) => `branch-${index}`);
  const bounds: readonly (readonly [string, string, boolean])[] = [
    ['a cursor duration past the safe-integer range', '{"cursor":{"clusterGapMs":1e300}}', true],
    ['a cursor duration one past 2^53', '{"cursor":{"reconcileWindowMs":9007199254740993}}', true],
    ['a cursor duration of minus zero', '{"cursor":{"maxSessionSpanMs":-0}}', false],
    ['a negative cursor duration', '{"cursor":{"clusterGapMs":-1}}', false],
    [
      'a github user of 256 two-byte characters',
      JSON.stringify({ github: { accounts: [{ ...account, ghUser: 'é'.repeat(256) }] } }),
      true,
    ],
    [
      'a github user of 257 characters',
      JSON.stringify({ github: { accounts: [{ ...account, ghUser: 'a'.repeat(257) }] } }),
      false,
    ],
    ['a blank github user', JSON.stringify({ github: { accounts: [{ ...account, ghUser: '   ' }] } }), false],
    ['32 github host aliases', JSON.stringify({ github: { hostAliases: aliases(32) } }), true],
    ['33 github host aliases', JSON.stringify({ github: { hostAliases: aliases(33) } }), false],
    ['32 shared branches', JSON.stringify({ github: { sharedBranches: branches(32) } }), true],
    ['33 shared branches', JSON.stringify({ github: { sharedBranches: branches(33) } }), false],
    ['a blank shared branch', JSON.stringify({ github: { sharedBranches: [' '] } }), false],
    ['32 handed-off statuses', JSON.stringify({ jira: { handedOffStatuses: branches(32) } }), true],
    ['33 handed-off statuses', JSON.stringify({ jira: { handedOffStatuses: branches(33) } }), false],
    [
      'a handed-off status of 129 characters',
      JSON.stringify({ jira: { handedOffStatuses: ['s'.repeat(129)] } }),
      false,
    ],
    [
      'a jira site of 256 characters',
      JSON.stringify({
        jira: { site: `${'a'.repeat(60)}.${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(60)}.${'e'.repeat(12)}` },
      }),
      true,
    ],
    [
      'a jira site of 257 characters',
      JSON.stringify({
        jira: { site: `${'a'.repeat(60)}.${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(60)}.${'e'.repeat(13)}` },
      }),
      false,
    ],
  ];

  test.each(bounds)('bounds: %s', async (_name, text, accepted) => {
    const { home, storage } = await homeWith({ 'config.json': text });
    try {
      const exit = await Effect.runPromiseExit(
        readAiUsageConfig.pipe(Effect.provideService(LocalHistoryStorage, storage)),
      );

      expect(Exit.isSuccess(exit) ? 'accepted' : 'refused').toBe(accepted ? 'accepted' : 'refused');
      if (Exit.isSuccess(exit)) {
        expect<unknown>(exit.value).toEqual(JSON.parse(text));
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('a repository module config with an unknown key is accepted and returned with it', async () => {
    const { home, storage } = await homeWith({ 'config.json': JSON.stringify({ cursor: { user: 'fixture-user' } }) });
    const cwd = await mkdtemp('ai-usage-config-tolerance-repo-');
    try {
      writeFileSync(
        repoAiUsageConfigPath(cwd),
        "export default { cursor: { usageExportDir: 'exports', zzCursorExtra: 1 }, zzRepoExtra: { nested: true } };\n",
      );

      expect<unknown>(await run(storage, readRepoAiUsageConfig(cwd))).toEqual({
        cursor: { usageExportDir: 'exports', zzCursorExtra: 1 },
        zzRepoExtra: { nested: true },
      });
      expect<unknown>(await run(storage, readMergedAiUsageConfigFrom(cwd))).toEqual({
        cursor: { usageExportDir: 'exports', user: 'fixture-user', zzCursorExtra: 1 },
        zzRepoExtra: { nested: true },
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
