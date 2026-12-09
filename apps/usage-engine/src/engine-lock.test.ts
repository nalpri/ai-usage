import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { closeSync, fsyncSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  truncate,
  unlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import os, { tmpdir } from 'node:os';
import path from 'node:path';
import { USAGE_ENGINE_PROTOCOL_VERSION } from '@ai-usage/usage-engine-control';
import {
  createUsageEngineBearerToken,
  readProcessStartTimeTicks,
  usageEngineTargetIdFor,
} from '@ai-usage/usage-engine-control/node';
import {
  acquireUsageEngineLock,
  inspectUsageEngineLock,
  UsageEngineWriterLockContendedError,
  usageEngineLockPath,
} from './engine-lock';
import { LOCK_TEMPORARY_FILE_PATTERN } from './engine-lock-files';
import { publishUsageEngineRendezvous, usageEngineRendezvousPath } from './rendezvous-file';

const fixtures: string[] = [];
const INSTANCE_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_INSTANCE_ID = '33333333-3333-4333-8333-333333333333';
const THIRD_INSTANCE_ID = '44444444-4444-4444-8444-444444444444';
const TOKEN = createUsageEngineBearerToken('a'.repeat(43));
const LOCK_ARTIFACT_PATTERN = /\.(claim|intent|tmp)$/;

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((fixture) => rm(fixture, { force: true, recursive: true })));
});

const createFixture = async (): Promise<string> => {
  const fixture = await mkdtemp(path.join(tmpdir(), 'plan052-engine-lock-'));
  fixtures.push(fixture);
  return fixture;
};

const databasePathFor = (stateDirectory: string): string => path.join(stateDirectory, 'store', 'usage.sqlite');
const targetIdFor = (stateDirectory: string) =>
  usageEngineTargetIdFor({ configCwd: stateDirectory, databasePath: databasePathFor(stateDirectory) });

const acquireLock = (stateDirectory: string, instanceId = INSTANCE_ID) =>
  acquireUsageEngineLock({
    databasePath: databasePathFor(stateDirectory),
    instanceId,
    stateDirectory,
  });

const lockMetadata = async (stateDirectory: string, pid: number, processStartTimeTicks: string | null = '1') => {
  const databasePath = databasePathFor(stateDirectory);
  await mkdir(path.dirname(databasePath), { mode: 0o700, recursive: true });
  return {
    createdAt: '2026-07-29T00:00:00.000Z',
    databasePath,
    hostname: os.hostname(),
    instanceId: INSTANCE_ID,
    ownerId: '22222222-2222-4222-8222-222222222222',
    pid,
    processStartTimeTicks,
    stateDirectory: await realpath(stateDirectory),
    version: 1,
  };
};

const writeLock = async (stateDirectory: string, value: unknown, mode = 0o600): Promise<string> => {
  await mkdir(stateDirectory, { mode: 0o700, recursive: true });
  const databasePath = databasePathFor(stateDirectory);
  await mkdir(path.dirname(databasePath), { mode: 0o700, recursive: true });
  const lockPath = usageEngineLockPath(databasePath);
  await writeFile(lockPath, `${JSON.stringify(value)}\n`, { mode });
  return lockPath;
};

/** A rendezvous document exactly as the previous protocol's engine published it. */
const previousProtocolRendezvous = (stateDirectory: string, instanceId: string) => ({
  instanceId,
  port: 41_052,
  protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION - 1,
  targetId: targetIdFor(stateDirectory),
  token: 'a'.repeat(43),
});

/** Writes rendezvous.json directly, as a JSON document or as raw text. */
const writeRendezvousDocument = async (stateDirectory: string, document: unknown): Promise<string> => {
  const rendezvousPath = usageEngineRendezvousPath(stateDirectory);
  const text = typeof document === 'string' ? document : `${JSON.stringify(document)}\n`;
  await writeFile(rendezvousPath, text, { mode: 0o600 });
  return rendezvousPath;
};

const recoveryClaimPathFor = (
  lockPath: string,
  pid: number,
  processStartTimeTicks = 'none',
  claimId = '11111111-1111-4111-8111-111111111111',
): string => {
  const scopeKey = createHash('sha256').update(lockPath, 'utf8').digest('hex').slice(0, 16);
  return path.join(
    path.dirname(lockPath),
    `.ai-usage-engine-recovery-${scopeKey}-${pid}-${processStartTimeTicks}-${Date.now() - 60_000}-${claimId}.claim`,
  );
};

describe('usage engine writer lock', () => {
  test('allows one engine and rejects a second live owner with its PID and path', async () => {
    const stateDirectory = await createFixture();
    const first = await acquireLock(stateDirectory);
    const lockPath = usageEngineLockPath(databasePathFor(stateDirectory));

    const contender = acquireLock(stateDirectory);
    await expect(contender).rejects.toBeInstanceOf(UsageEngineWriterLockContendedError);
    await expect(contender).rejects.toThrow(`Usage engine lock ${lockPath} is owned by live PID ${process.pid}`);

    await first.release();
    await expect(Bun.file(lockPath).exists()).resolves.toBe(false);
  });

  test('canonicalizes database parent aliases into one exclusion scope', async () => {
    const fixture = await createFixture();
    const databaseDirectory = path.join(fixture, 'canonical-store');
    const aliasDirectory = path.join(fixture, 'store-alias');
    const firstStateDirectory = path.join(fixture, 'state-a');
    const secondStateDirectory = path.join(fixture, 'state-b');
    await mkdir(databaseDirectory, { mode: 0o700 });
    await symlink(databaseDirectory, aliasDirectory, 'dir');
    const first = await acquireUsageEngineLock({
      databasePath: path.join(databaseDirectory, 'usage.sqlite'),
      instanceId: INSTANCE_ID,
      stateDirectory: firstStateDirectory,
    });

    await expect(
      acquireUsageEngineLock({
        databasePath: path.join(aliasDirectory, 'usage.sqlite'),
        instanceId: OTHER_INSTANCE_ID,
        stateDirectory: secondStateDirectory,
      }),
    ).rejects.toThrow(`owned by live PID ${process.pid}`);
    await first.release();
  });

  test.each([
    ['absent', false],
    ['present', true],
  ] as const)(
    'takes the lock and database paths under the validated directory when the database is %s',
    async (_database, present) => {
      const fixture = await realpath(await createFixture());
      const databaseDirectory = path.join(fixture, 'canonical-store');
      const aliasDirectory = path.join(fixture, 'store-alias');
      await mkdir(databaseDirectory, { mode: 0o700 });
      await symlink(databaseDirectory, aliasDirectory, 'dir');
      if (present) {
        await writeFile(path.join(databaseDirectory, 'usage.sqlite'), '', { mode: 0o600 });
      }
      const databasePath = path.join(databaseDirectory, 'usage.sqlite');

      const lock = await acquireUsageEngineLock({
        databasePath: path.join(aliasDirectory, 'usage.sqlite'),
        instanceId: INSTANCE_ID,
        stateDirectory: path.join(fixture, 'state'),
      });

      expect(lock.path).toBe(usageEngineLockPath(databasePath));
      expect(JSON.parse(await readFile(lock.path, 'utf8'))).toMatchObject({ databasePath });
      expect(await inspectUsageEngineLock(path.join(aliasDirectory, 'usage.sqlite'))).toMatchObject({
        path: usageEngineLockPath(databasePath),
        state: 'live',
      });
      await lock.release();
    },
  );

  // A case-folding directory answers to several spellings of one database file. Linux expresses it without privileges
  // in a user and mount namespace with a casefold tmpfs (kernel 6.13 or later, unprivileged user namespaces allowed);
  // where the probe cannot build one, the row is left out, as the root-only rows are.
  const CASE_FOLDING_SETUP =
    'mount -t tmpfs -o casefold,mode=700 tmpfs "$1" && mkdir -m 700 "$1/folded" && chattr +F "$1/folded" || exit 77';
  const runInCaseFoldingDirectory = (mountPoint: string, then: string, args: readonly string[] = []) =>
    Bun.spawnSync(['unshare', '-rm', 'sh', '-c', `${CASE_FOLDING_SETUP}; ${then}`, 'sh', mountPoint, ...args], {
      stderr: 'pipe',
      stdout: 'pipe',
    });
  const caseFoldingDirectoryAvailable = ((): boolean => {
    const mountPoint = mkdtempSync(path.join(tmpdir(), 'plan159-casefold-probe-'));
    try {
      return runInCaseFoldingDirectory(mountPoint, 'exit 0').exitCode === 0;
    } catch {
      return false;
    } finally {
      rmSync(mountPoint, { force: true, recursive: true });
    }
  })();
  const CASE_FOLDING_CHILD = `
    const [directory, modulePath] = process.argv.slice(-2);
    const { mkdir, writeFile } = await import('node:fs/promises');
    const { acquireUsageEngineLock, inspectUsageEngineLock, usageEngineLockPath } = await import(modulePath);
    const store = directory + '/store';
    await mkdir(store, { mode: 0o700 });
    await writeFile(store + '/usage.sqlite', '', { mode: 0o600 });
    const first = await acquireUsageEngineLock({
      databasePath: store + '/usage.sqlite',
      instanceId: '${INSTANCE_ID}',
      stateDirectory: directory + '/state-first',
    });
    const second = await acquireUsageEngineLock({
      databasePath: store + '/USAGE.sqlite',
      instanceId: '${OTHER_INSTANCE_ID}',
      stateDirectory: directory + '/state-second',
    }).then(
      async (lock) => { await lock.release(); return { name: 'acquired', path: lock.path }; },
      (error) => ({ message: error.message, name: error.name }),
    );
    const inspection = await inspectUsageEngineLock(store + '/USAGE.sqlite');
    await first.release();
    console.log(JSON.stringify({
      first: first.path,
      helper: usageEngineLockPath(store + '/usage.sqlite'),
      inspection: { path: inspection.path, state: inspection.state },
      second,
    }));
  `;

  test.each(caseFoldingDirectoryAvailable ? (['a case-folding directory'] as const) : [])(
    'gives two spellings of an existing database one lock path in %s',
    async () => {
      const mountPoint = await createFixture();
      const run = runInCaseFoldingDirectory(mountPoint, 'exec "$2" -e "$3" "$1/folded" "$4"', [
        process.execPath,
        CASE_FOLDING_CHILD,
        path.join(import.meta.dir, 'engine-lock.ts'),
      ]);

      expect({ exitCode: run.exitCode, stderr: run.stderr.toString() }).toEqual({ exitCode: 0, stderr: '' });
      const result = JSON.parse(run.stdout.toString());
      const lockPath = usageEngineLockPath(path.join(mountPoint, 'folded', 'store', 'usage.sqlite'));
      expect(result).toEqual({
        first: lockPath,
        helper: lockPath,
        inspection: { path: lockPath, state: 'live' },
        second: {
          message: expect.stringContaining(lockPath),
          name: 'UsageEngineWriterLockContendedError',
        },
      });
    },
    30_000,
  );

  test('rejects a shared database parent without changing its mode', async () => {
    const fixture = await createFixture();
    const sharedDirectory = path.join(fixture, 'shared-store');
    const stateDirectory = path.join(fixture, 'private-state');
    await mkdir(sharedDirectory, { mode: 0o755 });
    const modeBefore = (await lstat(sharedDirectory)).mode % 0o1000;

    await expect(
      acquireUsageEngineLock({
        databasePath: path.join(sharedDirectory, 'usage.sqlite'),
        instanceId: INSTANCE_ID,
        stateDirectory,
      }),
    ).rejects.toThrow('must be an owned directory');
    expect((await lstat(sharedDirectory)).mode % 0o1000).toBe(modeBefore);
  });

  describe('store directory durability', () => {
    const nestedDatabasePathFor = (stateDirectory: string): string =>
      path.join(stateDirectory, 'config', 'store', 'usage.sqlite');
    const acquireRecordingSyncs = (stateDirectory: string, syncDirectory: (directory: string) => void) =>
      acquireUsageEngineLock({
        databasePath: nestedDatabasePathFor(stateDirectory),
        instanceId: INSTANCE_ID,
        stateDirectory,
        syncDirectory,
      });
    const failingSync = (directory: string): void => {
      throw new Error(`fsync failed: ${directory}`);
    };

    test('syncs the parent of every store directory a first acquisition creates', async () => {
      const stateDirectory = await createFixture();
      const synced: string[] = [];

      const lock = await acquireRecordingSyncs(stateDirectory, (directory) => synced.push(directory));

      expect(synced).toEqual([path.join(stateDirectory, 'config'), stateDirectory]);
      await lock.release();
    });

    test('syncs nothing when the store directory already exists', async () => {
      const stateDirectory = await createFixture();
      await mkdir(path.dirname(nestedDatabasePathFor(stateDirectory)), { mode: 0o700, recursive: true });
      const synced: string[] = [];

      const lock = await acquireRecordingSyncs(stateDirectory, (directory) => synced.push(directory));

      expect(synced).toEqual([]);
      await lock.release();
    });

    test('starts an established store whose parent can be traversed but not read', async () => {
      const stateDirectory = await createFixture();
      const parent = path.join(stateDirectory, 'config');
      await mkdir(path.join(parent, 'store'), { mode: 0o700, recursive: true });
      await chmod(parent, 0o300);
      try {
        const lock = await acquireUsageEngineLock({
          databasePath: nestedDatabasePathFor(stateDirectory),
          instanceId: INSTANCE_ID,
          stateDirectory,
        });
        await lock.release();
      } finally {
        await chmod(parent, 0o700);
      }
    });

    test('rejects a failed store directory sync by name, holds no lock and removes what it created', async () => {
      const stateDirectory = await createFixture();
      const databasePath = nestedDatabasePathFor(stateDirectory);

      const failure = await acquireRecordingSyncs(stateDirectory, failingSync).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(Error);
      expect(failure).toMatchObject({ name: 'UsageEngineStoreDirectorySyncError' });
      expect(await inspectUsageEngineLock(databasePath)).toEqual({
        path: usageEngineLockPath(databasePath),
        state: 'absent',
      });
      expect(await readdir(stateDirectory)).toEqual([]);
    });

    test('syncs every created parent again on the start after the sync of the higher ancestor failed', async () => {
      const stateDirectory = await createFixture();
      const failingOnStateDirectory = (directory: string): void => {
        if (directory === stateDirectory) {
          failingSync(directory);
        }
      };
      await expect(acquireRecordingSyncs(stateDirectory, failingOnStateDirectory)).rejects.toMatchObject({
        name: 'UsageEngineStoreDirectorySyncError',
      });
      const synced: string[] = [];

      const lock = await acquireRecordingSyncs(stateDirectory, (directory) => synced.push(directory));

      expect(synced).toEqual([path.join(stateDirectory, 'config'), stateDirectory]);
      await lock.release();
    });

    test('names both failures when the directories a failed sync created cannot be removed', async () => {
      const stateDirectory = await createFixture();
      const storeDirectory = path.dirname(nestedDatabasePathFor(stateDirectory));
      const syncAfterAConcurrentWrite = (directory: string): void => {
        writeFileSync(path.join(storeDirectory, 'concurrent-starter.intent'), '');
        failingSync(directory);
      };

      const failure = await acquireRecordingSyncs(stateDirectory, syncAfterAConcurrentWrite).catch(
        (error: unknown) => error,
      );

      expect(failure).toMatchObject({ name: 'UsageEngineStoreDirectorySyncError' });
      expect((failure as Error).message).toBe(
        `Usage engine store directory could not be synced to disk: ${storeDirectory}`,
      );
      expect((failure as Error).cause).toBeInstanceOf(AggregateError);
      expect(((failure as Error).cause as AggregateError).errors).toHaveLength(2);
    });

    test.each([
      ['the created parent', 'nothing'],
      ['the existing parent', 'parent'],
    ] as const)(
      'removes nothing it no longer recognises when %s is swapped for a symlink',
      async (_swapped, existing) => {
        const fixture = await realpath(await createFixture());
        const base = path.join(fixture, 'base');
        const parent = path.join(base, 'config');
        const parked = path.join(base, 'parked');
        const foreign = path.join(fixture, 'other');
        const foreignStore = path.join(foreign, 'store');
        await mkdir(base, { mode: 0o700 });
        if (existing === 'parent') {
          await mkdir(parent, { mode: 0o700 });
        }
        await mkdir(foreignStore, { mode: 0o700, recursive: true });
        await chmod(foreignStore, 0o755);
        const swapParentForSymlink = async (): Promise<void> => {
          await rename(parent, parked);
          await symlink(foreign, parent);
        };

        const failure = await acquireUsageEngineLock({
          afterStoreDirectoryCreated: swapParentForSymlink,
          databasePath: path.join(parent, 'store', 'usage.sqlite'),
          instanceId: INSTANCE_ID,
          stateDirectory: path.join(fixture, 'state'),
        }).catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(Error);
        expect((failure as Error).message).toBe(
          `Usage engine state directory must be an owned directory: ${foreignStore}`,
        );
        expect(String((failure as Error).cause)).toContain('changed during start');
        expect((await lstat(foreignStore)).isDirectory()).toBe(true);
        expect((await lstat(path.join(parked, 'store'))).isDirectory()).toBe(true);
      },
    );

    test.each([
      ['a private', 0o700],
      ['an unsafe', 0o755],
    ] as const)(
      'refuses, keeps the safety rejection first and says the directories remain when the created parent is swapped for a symlink to %s store before it is recorded',
      async (_foreign, foreignMode) => {
        const fixture = await realpath(await createFixture());
        const base = path.join(fixture, 'base');
        const parent = path.join(base, 'config');
        const parked = path.join(base, 'parked');
        const foreignStore = path.join(fixture, 'other', 'store');
        await mkdir(base, { mode: 0o700 });
        await mkdir(foreignStore, { mode: 0o700, recursive: true });
        await chmod(foreignStore, foreignMode);
        const synced: string[] = [];

        const failure = await acquireUsageEngineLock({
          beforeCreatedDirectoriesRecorded: async (directory) => {
            if (directory !== path.join(parent, 'store')) {
              return;
            }
            await rename(parent, parked);
            await symlink(path.dirname(foreignStore), parent);
          },
          databasePath: path.join(parent, 'store', 'usage.sqlite'),
          instanceId: INSTANCE_ID,
          stateDirectory: path.join(fixture, 'state'),
          syncDirectory: (directory) => synced.push(directory),
        }).catch((error: unknown) => error);

        const unrecorded = `Usage engine store directories this start created could not be recorded; they remain: ${path.join(parent, 'store')}`;
        expect(failure).toBeInstanceOf(Error);
        if (foreignMode === 0o700) {
          expect((failure as Error).message).toBe(unrecorded);
          expect(String((failure as Error).cause)).toContain('changed during start');
        } else {
          expect((failure as Error).message).toBe(
            `Usage engine state directory must be an owned directory: ${foreignStore}`,
          );
          expect((failure as Error).cause).toMatchObject({ message: unrecorded });
        }
        expect(synced).toEqual([]);
        expect((await lstat(foreignStore)).isDirectory()).toBe(true);
        expect((await lstat(path.join(parked, 'store'))).isDirectory()).toBe(true);
      },
    );

    test('refuses, syncs nothing and removes what it created when an ancestor symlink is repointed to another store', async () => {
      const fixture = await realpath(await createFixture());
      const base = path.join(fixture, 'base');
      const ancestor = path.join(base, 'link');
      const created = path.join(fixture, 'created');
      const otherStore = path.join(fixture, 'other', 'config', 'store');
      await mkdir(base, { mode: 0o700 });
      await mkdir(created, { mode: 0o700 });
      await mkdir(otherStore, { mode: 0o700, recursive: true });
      await symlink(created, ancestor);
      const storeDirectory = path.join(ancestor, 'config', 'store');
      const synced: string[] = [];

      const failure = await acquireUsageEngineLock({
        afterStoreDirectoryCreated: async () => {
          await unlink(ancestor);
          await symlink(path.join(fixture, 'other'), ancestor);
        },
        databasePath: path.join(storeDirectory, 'usage.sqlite'),
        instanceId: INSTANCE_ID,
        stateDirectory: path.join(fixture, 'state'),
        syncDirectory: (directory) => synced.push(directory),
      }).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toBe(
        `Usage engine store directory was replaced during start: ${storeDirectory}`,
      );
      expect((failure as Error).cause).toBeUndefined();
      expect(synced).toEqual([]);
      expect(await readdir(created)).toEqual([]);
      expect(await readdir(otherStore)).toEqual([]);
    });

    // Two honest first starts on the same missing chain: the second creates the store directory while the first is
    // between its own `mkdir` calls, resolves and stops; the first is then refused. The table's model is one start,
    // so this sequence sits beside it.
    test.each([
      ['a failed sync', 'sync'],
      ['a safety rejection', 'safety'],
    ] as const)(
      'a start refused by %s after a concurrent start created the store directory removes only what its own mkdir created',
      async (_refusal, refusal) => {
        const fixture = await realpath(await createFixture());
        const base = path.join(fixture, 'base');
        const parent = path.join(base, 'config');
        const store = path.join(parent, 'store');
        const database = path.join(store, 'usage.sqlite');
        await mkdir(base, { mode: 0o700 });
        const secondSynced: string[] = [];
        let second: { readonly resolved: boolean } | undefined;
        const runSecondStart = async (): Promise<void> => {
          if (second) {
            return;
          }
          second = await acquireUsageEngineLock({
            databasePath: database,
            instanceId: OTHER_INSTANCE_ID,
            stateDirectory: path.join(fixture, 'state-b'),
            syncDirectory: (directory) => secondSynced.push(directory),
          }).then(
            async (lock) => {
              await lock.release();
              return { resolved: true };
            },
            () => ({ resolved: false }),
          );
        };

        const failure = await acquireUsageEngineLock({
          afterStoreDirectoryCreated: async () => {
            if (refusal === 'safety') {
              await chmod(store, 0o755);
            }
          },
          beforeCreatedDirectoriesRecorded: runSecondStart,
          databasePath: database,
          instanceId: INSTANCE_ID,
          stateDirectory: path.join(fixture, 'state-a'),
          syncDirectory: (directory) => {
            if (refusal === 'sync' && directory === base) {
              throw Object.assign(new Error(`EIO: fsync ${directory}`), { code: 'EIO', syscall: 'fsync' });
            }
          },
        }).catch((error: unknown) => error);

        expect(second).toEqual({ resolved: true });
        expect(secondSynced).toEqual([parent]);
        expect(failure).toBeInstanceOf(Error);
        expect((failure as Error).message).toBe(
          refusal === 'sync'
            ? `Usage engine store directory could not be synced to disk: ${store}`
            : `Usage engine state directory must be an owned directory: ${store}`,
        );
        const removalFailure =
          refusal === 'sync' ? ((failure as Error).cause as AggregateError).errors[1] : (failure as Error).cause;
        expect(removalFailure).toMatchObject({ code: 'ENOTEMPTY', path: parent });
        expect((await lstat(store)).isDirectory()).toBe(true);
        expect((await lstat(parent)).isDirectory()).toBe(true);
      },
    );

    test('refuses and removes nothing when a parent another start created is swapped for a symlink before this start records its directory', async () => {
      const fixture = await realpath(await createFixture());
      const base = path.join(fixture, 'base');
      const parent = path.join(base, 'config');
      const profile = path.join(parent, 'profile');
      const store = path.join(profile, 'store');
      const parked = path.join(parent, 'parked');
      const foreignStore = path.join(fixture, 'other', 'store');
      await mkdir(base, { mode: 0o700 });
      await mkdir(foreignStore, { mode: 0o700, recursive: true });
      const synced: string[] = [];

      const failure = await acquireUsageEngineLock({
        beforeCreatedDirectoriesRecorded: async (directory) => {
          if (directory === parent) {
            // Another start creates the next directory down while this one is between its own `mkdir` calls.
            await mkdir(profile, { mode: 0o700 });
          } else if (directory === store) {
            await rename(profile, parked);
            await symlink(path.dirname(foreignStore), profile);
          }
        },
        databasePath: path.join(store, 'usage.sqlite'),
        instanceId: INSTANCE_ID,
        stateDirectory: path.join(fixture, 'state'),
        syncDirectory: (directory) => {
          synced.push(directory);
          failingSync(directory);
        },
      }).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toBe(
        `Usage engine store directories this start created could not be recorded; they remain: ${store}`,
      );
      expect(String((failure as Error).cause)).toContain('changed during start');
      expect(synced).toEqual([]);
      expect((await lstat(foreignStore)).isDirectory()).toBe(true);
      expect((await lstat(path.join(parked, 'store'))).isDirectory()).toBe(true);
    });

    // A later component's own `mkdir` fails after this start created the directory above it: the creation's error
    // refuses the start and the created directory is removed, or kept with the removal failure as the cause. Root
    // ignores the read-only mode, so that row runs only for another user.
    const mkdirFailureRunsAsRoot = typeof process.getuid === 'function' && process.getuid() === 0;
    test.each(
      (
        [
          ['its parent turned read-only', 'read-only'],
          ['a file in its place', 'obstructed'],
        ] as const
      ).filter(([, cause]) => !(mkdirFailureRunsAsRoot && cause === 'read-only')),
    )(
      'a start whose mkdir fails below a directory it created, because of %s, refuses with the mkdir error',
      async (_cause, cause) => {
        const fixture = await realpath(await createFixture());
        const base = path.join(fixture, 'base');
        const parent = path.join(base, 'config');
        const store = path.join(parent, 'store');
        await mkdir(base, { mode: 0o700 });
        await writeFile(path.join(base, 'existing'), '');

        const failure = await acquireUsageEngineLock({
          beforeCreatedDirectoriesRecorded: async (directory) => {
            if (directory !== parent) {
              return;
            }
            if (cause === 'read-only') {
              await chmod(parent, 0o500);
            } else {
              await writeFile(store, '');
            }
          },
          databasePath: path.join(store, 'usage.sqlite'),
          instanceId: INSTANCE_ID,
          stateDirectory: path.join(fixture, 'state'),
        }).catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(Error);
        if (cause === 'read-only') {
          expect(failure).toMatchObject({ code: 'EACCES', syscall: 'mkdir' });
          expect((failure as Error).cause).toBeUndefined();
          expect(await readdir(base)).toEqual(['existing']);
        } else {
          expect(failure).toMatchObject({ code: 'EEXIST', syscall: 'mkdir' });
          expect((failure as Error).cause).toMatchObject({ code: 'ENOTEMPTY', path: parent });
          expect((await readdir(base)).sort()).toEqual(['config', 'existing']);
          expect(await readdir(parent)).toEqual(['store']);
        }
      },
    );

    // An existing entry on the store path that is not a directory: the start creates nothing and removes nothing;
    // the lock target's own checks refuse an entry at the store path, the lookup of the path refuses a file in
    // place of an ancestor (ENOTDIR).
    test.each([
      ['a regular file at the store path', 'file'],
      ['a symlink to a file at the store path', 'file-symlink'],
      ['a dangling symlink at the store path', 'dangling-symlink'],
      ['a regular file in place of an ancestor', 'file-ancestor'],
    ] as const)('refuses %s and creates nothing', async (_obstruction, obstruction) => {
      const fixture = await realpath(await createFixture());
      const base = path.join(fixture, 'base');
      const parent = path.join(base, 'config');
      const store = path.join(parent, 'store');
      const target = path.join(fixture, 'target');
      await mkdir(parent, { mode: 0o700, recursive: true });
      if (obstruction === 'file') {
        await writeFile(store, '');
      } else if (obstruction === 'file-symlink') {
        await writeFile(target, '');
        await symlink(target, store);
      } else if (obstruction === 'dangling-symlink') {
        await symlink(target, store);
      } else {
        await rm(parent, { recursive: true });
        await writeFile(parent, '');
      }
      const synced: string[] = [];

      const failure = await acquireUsageEngineLock({
        databasePath: path.join(store, 'usage.sqlite'),
        instanceId: INSTANCE_ID,
        stateDirectory: path.join(fixture, 'state'),
        syncDirectory: (directory) => synced.push(directory),
      }).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(Error);
      if (obstruction === 'file' || obstruction === 'file-symlink') {
        expect((failure as Error).message).toBe(
          `Usage engine state directory must be an owned directory: ${obstruction === 'file' ? store : target}`,
        );
      } else if (obstruction === 'dangling-symlink') {
        expect(failure).toMatchObject({ code: 'ENOENT' });
      } else {
        expect(failure).toMatchObject({ code: 'ENOTDIR', path: store, syscall: 'lstat' });
      }
      expect(synced).toEqual([]);
      expect((await lstat(obstruction === 'file-ancestor' ? parent : store)).isDirectory()).toBe(false);
      expect(await readdir(base)).toEqual(['config']);
      expect((await readdir(fixture)).includes('target')).toBe(obstruction === 'file-symlink');
    });

    describe('the creation rule', () => {
      // One acquisition that creates directories either resolves with the parent of every directory it created
      // synced (or not permitted to be opened), or rejects with its first error and removes what it created.
      // An acquisition that creates nothing syncs nothing and removes nothing.
      type Existing = 'nothing' | 'parent' | 'store';
      type Permission = 'readable' | 'write-traverse';
      type Safety = 'safe' | 'store-directory-unsafe' | 'database-unsafe';
      type SyncOutcome = 'succeeds' | 'io-error' | 'cannot-open' | 'real';
      // `not-empty` obstructs the store directory, `parent-not-empty` only the created directory above it.
      type Removal = 'succeeds' | 'not-empty' | 'parent-not-empty' | 'not-attempted';
      interface Row {
        readonly existing: Existing;
        readonly permission: Permission;
        readonly removal: Removal;
        readonly safety: Safety;
        readonly sync: SyncOutcome;
      }
      interface Layout {
        readonly base: string;
        readonly database: string;
        readonly parent: string;
        readonly state: string;
        readonly store: string;
      }
      interface Expected {
        readonly cause: 'none' | 'io-error' | 'not-empty' | 'io-error-and-not-empty';
        readonly message: string | undefined;
        readonly name: string | undefined;
        readonly remaining: readonly string[];
        readonly synced: readonly string[];
      }

      // The second acquisition of a rejected row: no injected fault, the real sync.
      const normalRow: Row = {
        existing: 'nothing',
        permission: 'readable',
        removal: 'not-attempted',
        safety: 'safe',
        sync: 'succeeds',
      };
      const runningAsRoot = typeof process.getuid === 'function' && process.getuid() === 0;
      const FOREIGN_FILE = 'concurrent-starter.intent';

      const createdBy = (row: Row, layout: Layout): readonly string[] => {
        if (row.existing === 'nothing') {
          return [layout.store, layout.parent];
        }
        return row.existing === 'parent' ? [layout.store] : [];
      };
      // The existing directory the acquisition creates under: the one whose permission the row sets.
      const nearestExisting = (row: Row, layout: Layout): string =>
        row.existing === 'nothing' ? layout.base : layout.parent;
      const parentsToSync = (created: readonly string[]): readonly string[] =>
        created.map((directory) => path.dirname(directory));
      const unopenable = (row: Row, layout: Layout): string | undefined =>
        row.permission === 'write-traverse' || row.sync === 'cannot-open' ? nearestExisting(row, layout) : undefined;

      const safetyFailure = (row: Row, layout: Layout): Pick<Expected, 'message' | 'name'> | undefined => {
        if (row.safety === 'store-directory-unsafe') {
          return { message: `Usage engine state directory must be an owned directory: ${layout.store}`, name: 'Error' };
        }
        if (row.safety === 'database-unsafe') {
          return { message: `Usage engine database path is unsafe: ${layout.database}`, name: 'Error' };
        }
      };

      const expectedFor = (row: Row, layout: Layout): Expected => {
        const created = createdBy(row, layout);
        const skipped = unopenable(row, layout);
        const synced: string[] = [];
        let failure = safetyFailure(row, layout);
        let primaryCause: 'none' | 'io-error' = 'none';
        if (!failure && created.length > 0) {
          for (const directory of parentsToSync(created)) {
            if (row.sync === 'io-error' && directory === nearestExisting(row, layout)) {
              failure = {
                message: `Usage engine store directory could not be synced to disk: ${layout.store}`,
                name: 'UsageEngineStoreDirectorySyncError',
              };
              primaryCause = 'io-error';
              break;
            }
            if (directory !== skipped) {
              synced.push(directory);
            }
          }
        }
        if (!failure) {
          return { cause: 'none', message: undefined, name: undefined, remaining: created, synced };
        }
        // The removal stops at the first directory it cannot remove: that one and every created one above it stay.
        let remaining: readonly string[] = [];
        if (created.length > 0 && row.removal === 'not-empty') {
          remaining = created;
        }
        if (created.length > 0 && row.removal === 'parent-not-empty') {
          remaining = [layout.parent];
        }
        let cause: Expected['cause'] = primaryCause;
        if (remaining.length > 0) {
          cause = primaryCause === 'io-error' ? 'io-error-and-not-empty' : 'not-empty';
        }
        return { cause, ...failure, remaining, synced };
      };

      const allRows = (): Row[] => {
        const rows: Row[] = [];
        for (const existing of ['nothing', 'parent', 'store'] as const) {
          for (const permission of ['readable', 'write-traverse'] as const) {
            for (const safety of ['safe', 'store-directory-unsafe', 'database-unsafe'] as const) {
              const syncs: readonly SyncOutcome[] =
                permission === 'readable' ? ['succeeds', 'io-error', 'cannot-open'] : ['real'];
              for (const sync of syncs) {
                for (const removal of ['succeeds', 'not-empty', 'parent-not-empty'] as const) {
                  rows.push({ existing, permission, removal, safety, sync });
                }
              }
            }
          }
        }
        return rows;
      };

      // Rows that cannot exist, or that collapse into another row:
      // - nothing created: no sync and no removal is attempted, so only one sync and removal outcome remains;
      // - a safety rejection comes before the sync, so only one sync outcome remains for it;
      // - a resolving acquisition attempts no removal;
      // - an unsafe database inside a directory this acquisition created is itself an entry of that directory,
      //   so the removal of a creating start always finds it not empty;
      // - only a start that creates both directories has a created parent to obstruct, and an unsafe database
      //   obstructs the store directory itself;
      // - a write-and-traverse-only directory is real, so its sync is the real one;
      // - a process running as root opens any directory, so the write-and-traverse-only rows are left out there.
      const canExist = (row: Row): boolean => {
        const creates = row.existing !== 'store';
        if (!creates) {
          return row.sync === (row.permission === 'readable' ? 'succeeds' : 'real') && row.removal === 'succeeds';
        }
        if (row.safety !== 'safe' && row.sync !== (row.permission === 'readable' ? 'succeeds' : 'real')) {
          return false;
        }
        const rejects = row.safety !== 'safe' || row.sync === 'io-error';
        if (!rejects) {
          return row.removal === 'succeeds';
        }
        if (row.removal === 'parent-not-empty' && (row.existing !== 'nothing' || row.safety === 'database-unsafe')) {
          return false;
        }
        return !(row.safety === 'database-unsafe' && row.removal === 'succeeds');
      };
      const rows = allRows()
        .filter(canExist)
        .filter((row) => !(runningAsRoot && row.permission === 'write-traverse'))
        .map((row): Row => {
          const creates = row.existing !== 'store';
          const rejects = row.safety !== 'safe' || row.sync === 'io-error';
          return creates && rejects ? row : { ...row, removal: 'not-attempted' };
        });

      const layoutFor = async (): Promise<Layout> => {
        const fixture = await realpath(await createFixture());
        const base = path.join(fixture, 'base');
        const parent = path.join(base, 'config');
        const store = path.join(parent, 'store');
        return { base, database: path.join(store, 'usage.sqlite'), parent, state: path.join(fixture, 'state'), store };
      };

      const exists = async (directory: string): Promise<boolean> =>
        (await lstat(directory).catch(() => undefined)) !== undefined;

      const realSync = (directory: string): void => {
        const descriptor = openSync(directory, 'r');
        try {
          fsyncSync(descriptor);
        } finally {
          closeSync(descriptor);
        }
      };
      const errnoError = (code: string, syscall: string, directory: string): Error =>
        Object.assign(new Error(`${code}: ${syscall} ${directory}`), { code, syscall });

      const recordingSync =
        (row: Row, layout: Layout, synced: string[]) =>
        (directory: string): void => {
          if (directory === nearestExisting(row, layout)) {
            if (row.sync === 'io-error') {
              throw errnoError('EIO', 'fsync', directory);
            }
            if (row.sync === 'cannot-open') {
              throw errnoError('EACCES', 'open', directory);
            }
          }
          realSync(directory);
          synced.push(directory);
        };

      const arrange = async (row: Row, layout: Layout): Promise<void> => {
        await mkdir(layout.base, { mode: 0o700 });
        if (row.existing !== 'nothing') {
          await mkdir(layout.parent, { mode: 0o700 });
        }
        if (row.existing === 'store') {
          await mkdir(layout.store, { mode: 0o700 });
          await faultAfterCreation(row, layout);
        }
        if (row.permission === 'write-traverse') {
          await chmod(nearestExisting(row, layout), 0o300);
        }
      };

      // Something the acquisition does not create: a concurrent actor between the creation and the checks.
      const faultAfterCreation = async (row: Row, layout: Layout): Promise<void> => {
        if (row.safety === 'store-directory-unsafe') {
          await chmod(layout.store, 0o755);
        }
        if (row.safety === 'database-unsafe') {
          const elsewhere = path.join(path.dirname(layout.state), 'elsewhere.sqlite');
          await writeFile(elsewhere, '', { mode: 0o600 });
          await symlink(elsewhere, layout.database);
        }
        if (row.removal === 'not-empty') {
          await writeFile(path.join(layout.store, FOREIGN_FILE), '', { mode: 0o600 });
        }
        if (row.removal === 'parent-not-empty') {
          await writeFile(path.join(layout.parent, FOREIGN_FILE), '', { mode: 0o600 });
        }
      };

      const restoreNormalConditions = async (layout: Layout): Promise<void> => {
        await rm(layout.database, { force: true });
        await rm(path.join(layout.store, FOREIGN_FILE), { force: true });
        await rm(path.join(layout.parent, FOREIGN_FILE), { force: true });
        if (await exists(layout.store)) {
          await chmod(layout.store, 0o700);
        }
      };

      // 'none' only for an absent cause: any cause the model does not name is reported as itself, so the row fails.
      const causeOf = (failure: unknown): Expected['cause'] | `unexpected: ${string}` => {
        const cause = failure instanceof Error ? failure.cause : undefined;
        if (cause === undefined) {
          return 'none';
        }
        const codeOf = (error: unknown): unknown => (error as { code?: unknown } | null)?.code;
        if (cause instanceof AggregateError) {
          const codes = cause.errors.map(codeOf);
          if (codes.length === 2 && codes[0] === 'EIO' && codes[1] === 'ENOTEMPTY') {
            return 'io-error-and-not-empty';
          }
        } else if (codeOf(cause) === 'EIO') {
          return 'io-error';
        } else if (codeOf(cause) === 'ENOTEMPTY') {
          return 'not-empty';
        }
        return `unexpected: ${String(cause)}`;
      };

      const acquireIn = (layout: Layout, row: Row | undefined, synced: string[]) =>
        acquireUsageEngineLock({
          ...(row === undefined ? {} : { afterStoreDirectoryCreated: () => faultAfterCreation(row, layout) }),
          databasePath: layout.database,
          instanceId: INSTANCE_ID,
          stateDirectory: layout.state,
          syncDirectory: recordingSync(row ?? normalRow, layout, synced),
        });

      const acquireAndObserve = async (row: Row, layout: Layout) => {
        const synced: string[] = [];
        const outcome = await acquireIn(layout, row, synced).then(
          async (lock) => {
            await lock.release();
            return { failure: undefined, resolved: true };
          },
          (failure: unknown) => ({ failure, resolved: false }),
        );
        const remaining: string[] = [];
        for (const directory of createdBy(row, layout)) {
          if (await exists(directory)) {
            remaining.push(directory);
          }
        }
        return { ...outcome, remaining, synced };
      };

      const retryUnderNormalConditions = async (row: Row, layout: Layout, remaining: readonly string[]) => {
        await restoreNormalConditions(layout);
        const synced: string[] = [];
        const lock = await acquireIn(layout, undefined, synced);
        await lock.release();
        const recreated = createdBy(row, layout).filter((directory) => !remaining.includes(directory));
        const skipped = row.permission === 'write-traverse' ? nearestExisting(row, layout) : undefined;
        return { expected: parentsToSync(recreated).filter((directory) => directory !== skipped), synced };
      };

      for (const row of rows) {
        const name = `${row.existing} exists, ${row.permission} parent, ${row.safety}, sync ${row.sync}, removal ${row.removal}`;
        test(name, async () => {
          const layout = await layoutFor();
          await arrange(row, layout);
          try {
            const expected = expectedFor(row, layout);
            const observed = await acquireAndObserve(row, layout);

            expect({
              cause: causeOf(observed.failure),
              message: observed.failure instanceof Error ? observed.failure.message : undefined,
              name: observed.failure instanceof Error ? observed.failure.name : undefined,
              remaining: observed.remaining,
              resolved: observed.resolved,
              synced: observed.synced,
            }).toEqual({
              ...expected,
              remaining: [...expected.remaining],
              resolved: expected.name === undefined,
              synced: [...expected.synced],
            });
            if (!observed.resolved) {
              const retry = await retryUnderNormalConditions(row, layout, observed.remaining);
              expect(retry.synced).toEqual(retry.expected);
            }
          } finally {
            await chmod(nearestExisting(row, layout), 0o700).catch(() => undefined);
          }
        });
      }
    });
  });

  test('recovers a validated dead owner and a reused live PID without weakening permissions', async () => {
    const deadDirectory = await createFixture();
    const deadPath = await writeLock(deadDirectory, await lockMetadata(deadDirectory, 2_147_483_647));
    const recovered = await acquireLock(deadDirectory);
    expect((await lstat(deadDirectory)).mode % 0o1000).toBe(0o700);
    expect((await lstat(deadPath)).mode % 0o1000).toBe(0o600);
    await recovered.release();

    const reusedDirectory = await createFixture();
    const reusedPath = await writeLock(reusedDirectory, await lockMetadata(reusedDirectory, process.pid, '0'));
    const reused = await acquireLock(reusedDirectory);
    expect(JSON.parse(await readFile(reusedPath, 'utf8')).instanceId).toBe(INSTANCE_ID);
    await reused.release();
  });

  test('admits exactly one writer when stale-lock recovery races', async () => {
    const stateDirectory = await createFixture();
    const databasePath = databasePathFor(stateDirectory);
    await writeLock(stateDirectory, await lockMetadata(stateDirectory, 2_147_483_647));
    const workerPath = path.join(import.meta.dir, 'test-fixtures', 'engine-lock-race-worker.ts');
    const barrierPath = path.join(stateDirectory, 'race.go');
    const releasePath = path.join(stateDirectory, 'race.release');
    const workerInputs = [INSTANCE_ID, OTHER_INSTANCE_ID].map((instanceId, index) => ({
      instanceId,
      readyPath: path.join(stateDirectory, `worker-${index}.ready`),
      resultPath: path.join(stateDirectory, `worker-${index}.json`),
      statePath: path.join(stateDirectory, `worker-${index}-state`),
    }));
    const workers = workerInputs.map((input) =>
      Bun.spawn(
        [
          process.execPath,
          workerPath,
          databasePath,
          input.statePath,
          input.instanceId,
          input.readyPath,
          barrierPath,
          input.resultPath,
          releasePath,
        ],
        { stderr: 'pipe', stdout: 'pipe' },
      ),
    );
    const waitForPaths = async (paths: readonly string[]): Promise<void> => {
      const deadline = Date.now() + 5000;
      while (!(await Promise.all(paths.map((filePath) => Bun.file(filePath).exists()))).every(Boolean)) {
        if (Date.now() >= deadline) {
          throw new Error('Timed out waiting for usage engine lock race workers.');
        }
        await Bun.sleep(5);
      }
    };

    try {
      await waitForPaths(workerInputs.map(({ readyPath }) => readyPath));
      await writeFile(barrierPath, 'go\n', { mode: 0o600 });
      await waitForPaths(workerInputs.map(({ resultPath }) => resultPath));
      const results = await Promise.all(
        workerInputs.map(async ({ resultPath }) => JSON.parse(await readFile(resultPath, 'utf8'))),
      );

      expect(results.filter(({ state }) => state === 'acquired')).toHaveLength(1);
      expect(results.filter(({ state }) => state === 'rejected')).toHaveLength(1);
    } finally {
      await writeFile(barrierPath, 'go\n', { mode: 0o600 });
      await writeFile(releasePath, 'release\n', { mode: 0o600 });
      const exitCodes = await Promise.all(workers.map((worker) => worker.exited));
      expect(exitCodes).toEqual([0, 0]);
    }
    const remainingArtifacts = (await readdir(path.dirname(databasePath))).filter((entry) =>
      LOCK_ARTIFACT_PATTERN.test(entry),
    );
    expect(remainingArtifacts).toEqual([]);
  }, 10_000);

  describe('stale-lock recovery claims', () => {
    /** PID 1 is alive on every host and its claim name sorts before any other start's claim. */
    const LIVE_PEER_PID = 1;
    /** A claim name with this PID sorts after any real start's claim. */
    const LATE_PEER_PID = 999_999_999_999;
    type ClaimStep = 'adopted' | 'created' | 'elected' | 'listed' | 'opened' | 'surveyed' | 'unlinked';
    type ClaimStepHook = (step: ClaimStep, claimPath: string) => Promise<void>;

    const STALE_PID = 2_147_483_647;

    const claimsIn = async (directory: string): Promise<string[]> =>
      (await readdir(directory))
        .filter((entry) => entry.endsWith('.claim'))
        .map((entry) => path.join(directory, entry))
        .sort();

    const otherArtifactsIn = async (directory: string): Promise<string[]> =>
      (await readdir(directory)).filter((entry) => entry.endsWith('.intent') || entry.endsWith('.tmp'));

    const failureOf = (attempt: Promise<unknown>): Promise<unknown> =>
      attempt.then(
        () => new Error('the acquisition resolved'),
        (error: unknown) => error,
      );

    const staleStore = async () => {
      const stateDirectory = await createFixture();
      const lockPath = await writeLock(stateDirectory, await lockMetadata(stateDirectory, STALE_PID));
      return {
        lockPath,
        stateDirectory,
        staleText: await readFile(lockPath, 'utf8'),
        storeDirectory: path.dirname(lockPath),
      };
    };

    const acquireWithSteps = (stateDirectory: string, atRecoveryClaimStep: ClaimStepHook) =>
      acquireUsageEngineLock({
        atRecoveryClaimStep,
        databasePath: databasePathFor(stateDirectory),
        instanceId: OTHER_INSTANCE_ID,
        stateDirectory,
      });

    describe('a peer step during the scan is not suspicious, and a start that fails leaves no claim of its own', () => {
      type PeerStep = 'adopts during the read' | 'withdraws after the listing' | 'withdraws during the read';
      interface Peer {
        acted: boolean;
        readonly adoptedPath: string;
        readonly claimPath: string;
        readonly step: PeerStep;
      }

      const PEER_ACTIONS: Record<PeerStep, { readonly at: ClaimStep; readonly act: (peer: Peer) => Promise<void> }> = {
        'adopts during the read': { act: (peer) => rename(peer.claimPath, peer.adoptedPath), at: 'opened' },
        'withdraws after the listing': { act: (peer) => unlink(peer.claimPath), at: 'listed' },
        'withdraws during the read': { act: (peer) => unlink(peer.claimPath), at: 'opened' },
      };

      const actAsPeer = async (peers: readonly Peer[], step: ClaimStep, claimPath: string): Promise<void> => {
        const peer = peers.find((candidate) => candidate.claimPath === claimPath && !candidate.acted);
        if (peer && PEER_ACTIONS[peer.step].at === step) {
          peer.acted = true;
          await PEER_ACTIONS[peer.step].act(peer);
        }
      };

      const rows: readonly {
        readonly fault?: 'created' | 'listed' | 'opened';
        readonly name: string;
        readonly outcome: 'acquired' | 'contended' | 'injected';
        readonly peers: readonly PeerStep[];
      }[] = [
        {
          name: 'a peer withdraws its claim after the listing',
          outcome: 'acquired',
          peers: ['withdraws after the listing'],
        },
        {
          name: 'a peer withdraws its claim while it is read',
          outcome: 'acquired',
          peers: ['withdraws during the read'],
        },
        {
          name: 'two peers withdraw in one scan',
          outcome: 'acquired',
          peers: ['withdraws after the listing', 'withdraws during the read'],
        },
        { name: 'a peer adopts its claim while it is read', outcome: 'contended', peers: ['adopts during the read'] },
        {
          name: 'one peer withdraws and another adopts in one scan',
          outcome: 'contended',
          peers: ['withdraws after the listing', 'adopts during the read'],
        },
        { fault: 'created', name: 'the start fails right after creating its claim', outcome: 'injected', peers: [] },
        { fault: 'listed', name: 'the start fails while it scans with its claim', outcome: 'injected', peers: [] },
        { fault: 'opened', name: 'the start fails while it reads its new claim', outcome: 'injected', peers: [] },
      ];

      test.each(rows)('$name', async (row) => {
        const { lockPath, stateDirectory, staleText, storeDirectory } = await staleStore();
        const peers: Peer[] = row.peers.map((step, index) => ({
          acted: false,
          adoptedPath: recoveryClaimPathFor(
            lockPath,
            LIVE_PEER_PID,
            'none',
            `bbbbbbbb-bbbb-4bbb-8bbb-00000000000${index}`,
          ),
          claimPath: recoveryClaimPathFor(
            lockPath,
            LIVE_PEER_PID,
            'none',
            `aaaaaaaa-aaaa-4aaa-8aaa-00000000000${index}`,
          ),
          step,
        }));
        let ownClaimPath: string | undefined;
        const attempt = acquireWithSteps(stateDirectory, async (step, claimPath) => {
          const readsOwnNewClaim =
            step === 'opened' && ownClaimPath === undefined && path.basename(claimPath).includes(`-${process.pid}-`);
          if (row.fault === 'opened' && readsOwnNewClaim) {
            ownClaimPath = claimPath;
            throw new Error('injected failure after the claim was created');
          }
          if (step === 'created' && ownClaimPath === undefined) {
            ownClaimPath = claimPath;
            await Promise.all(peers.map((peer) => link(lockPath, peer.claimPath)));
            if (row.fault === 'created') {
              throw new Error('injected failure after the claim was created');
            }
            return;
          }
          if (row.fault === 'listed' && step === 'listed' && claimPath === ownClaimPath) {
            throw new Error('injected failure after the claim was created');
          }
          await actAsPeer(peers, step, claimPath);
        });
        const adoptedPaths = peers
          .filter(({ step }) => step === 'adopts during the read')
          .map((peer) => peer.adoptedPath);

        if (row.outcome === 'acquired') {
          const lease = await attempt;
          expect(JSON.parse(await readFile(lockPath, 'utf8')).instanceId).toBe(OTHER_INSTANCE_ID);
          await lease.release();
        } else {
          const failure = await failureOf(attempt);
          if (row.outcome === 'contended') {
            expect(failure).toBeInstanceOf(UsageEngineWriterLockContendedError);
          } else {
            expect(failure).toMatchObject({ message: 'injected failure after the claim was created' });
          }
          expect(await readFile(lockPath, 'utf8')).toBe(staleText);
          expect((await lstat(lockPath)).nlink).toBe(1 + adoptedPaths.length);
        }
        expect(ownClaimPath).toBeDefined();
        expect(peers.every(({ acted }) => acted)).toBe(true);
        expect(await claimsIn(storeDirectory)).toEqual([...adoptedPaths].sort());
        expect(await otherArtifactsIn(storeDirectory)).toEqual([]);
      });

      test.each([
        { name: 'the start fails right after adopting an abandoned claim of the stale lock', staleLock: 'kept' },
        {
          name: 'the start fails right after adopting an abandoned claim the stale lock was moved into',
          staleLock: 'moved',
        },
      ] as const)('$name', async ({ staleLock }) => {
        const { lockPath, stateDirectory, staleText, storeDirectory } = await staleStore();
        const abandonedClaimPath = recoveryClaimPathFor(lockPath, STALE_PID);
        await link(lockPath, abandonedClaimPath);
        if (staleLock === 'moved') {
          await unlink(lockPath);
        }
        let adoptedPath: string | undefined;

        const failure = await failureOf(
          acquireWithSteps(stateDirectory, (step, claimPath) => {
            if (step === 'adopted' && adoptedPath === undefined) {
              adoptedPath = claimPath;
              return Promise.reject(new Error('injected failure after the claim was adopted'));
            }
            return Promise.resolve();
          }),
        );

        expect(failure).toMatchObject({ message: 'injected failure after the claim was adopted' });
        expect(adoptedPath).toBeDefined();
        expect(await readFile(lockPath, 'utf8')).toBe(staleText);
        expect((await lstat(lockPath)).nlink).toBe(1);
        expect(await claimsIn(storeDirectory)).toEqual([]);
        expect(await otherArtifactsIn(storeDirectory)).toEqual([]);
      });

      test('a failed adoption whose claim can no longer be inspected says the claim was not withdrawn', async () => {
        const { lockPath, stateDirectory, storeDirectory } = await staleStore();
        await link(lockPath, recoveryClaimPathFor(lockPath, STALE_PID));
        let adoptedPath: string | undefined;

        const parkedStoreDirectory = `${storeDirectory}.parked`;

        const failure = await failureOf(
          acquireWithSteps(stateDirectory, async (step, claimPath) => {
            if (step === 'adopted' && adoptedPath === undefined) {
              adoptedPath = claimPath;
              // A regular file takes the store directory's place: nothing under that path can be inspected any more,
              // whatever the user the test runs as (a permission change would not stop root).
              await rename(storeDirectory, parkedStoreDirectory);
              await writeFile(storeDirectory, '', { mode: 0o600 });
              throw new Error('injected failure after the claim was adopted');
            }
          }),
        );
        expect(adoptedPath).toBeDefined();
        await unlink(storeDirectory);
        await rename(parkedStoreDirectory, storeDirectory);

        // The start's own intent cannot be removed either, so the whole failure is an aggregate of both.
        expect(failure).toBeInstanceOf(AggregateError);
        const [acquisitionFailure] = (failure as AggregateError).errors;
        expect(acquisitionFailure).toBeInstanceOf(AggregateError);
        expect(acquisitionFailure).toMatchObject({
          message: expect.stringContaining('its claim was not withdrawn'),
        });
        expect((acquisitionFailure as AggregateError).errors).toEqual([
          expect.objectContaining({ message: 'injected failure after the claim was adopted' }),
          expect.objectContaining({
            cause: expect.objectContaining({ code: 'ENOTDIR' }),
            message: expect.stringContaining('could not be inspected'),
          }),
        ]);
        expect(await claimsIn(storeDirectory)).toEqual([adoptedPath as string]);
      });

      test.each([
        { name: 'an adopted claim of the stale lock rewritten in place is preserved where it was', staleLock: 'kept' },
        {
          name: 'an adopted claim the stale lock was moved into, rewritten in place, is preserved where it was',
          staleLock: 'moved',
        },
      ] as const)('$name', async ({ staleLock }) => {
        const { lockPath, stateDirectory, storeDirectory } = await staleStore();
        const abandonedClaimPath = recoveryClaimPathFor(lockPath, STALE_PID);
        await link(lockPath, abandonedClaimPath);
        if (staleLock === 'moved') {
          await unlink(lockPath);
        }
        const tampered = 'not lock metadata\n';
        let adoptedPath: string | undefined;

        const failure = await failureOf(
          acquireWithSteps(stateDirectory, async (step, claimPath) => {
            if (step === 'adopted' && adoptedPath === undefined) {
              adoptedPath = claimPath;
              await writeFile(claimPath, tampered, { flag: 'r+' });
              await truncate(claimPath, Buffer.byteLength(tampered));
            }
          }),
        );

        expect(failure).toBeInstanceOf(AggregateError);
        expect(failure).not.toBeInstanceOf(UsageEngineWriterLockContendedError);
        expect((failure as AggregateError).errors.map(({ message }: Error) => message)).toEqual([
          expect.stringContaining('recovery claim ownership was not validated'),
          expect.stringContaining('recovery claim was suspicious and preserved'),
        ]);
        expect(adoptedPath).toBeDefined();
        expect(await claimsIn(storeDirectory)).toEqual([adoptedPath as string]);
        expect(await readFile(adoptedPath as string, 'utf8')).toBe(tampered);
        if (staleLock === 'moved') {
          await expect(Bun.file(lockPath).exists()).resolves.toBe(false);
        } else {
          expect((await lstat(lockPath)).nlink).toBe(2);
        }
        expect(await otherArtifactsIn(storeDirectory)).toEqual([]);
      });
    });

    describe('a start that loses the recovery to a peer is refused as contended', () => {
      const rows: readonly {
        readonly at: ClaimStep;
        readonly name: string;
        /** Another live start's acquisition intent stands for the whole attempt, so this start's drain times out. */
        readonly liveIntent?: true;
        readonly peer: (lockPath: string, peerClaimPath: string) => Promise<void>;
        readonly peerPid: number;
        readonly staleLockLinks: number | 'absent';
      }[] = [
        {
          at: 'surveyed',
          name: 'a peer links its claim after this start listed the claims',
          peer: (lockPath, peerClaimPath) => link(lockPath, peerClaimPath),
          peerPid: LIVE_PEER_PID,
          staleLockLinks: 2,
        },
        {
          at: 'surveyed',
          name: 'a peer claims and removes the stale lock after this start listed the claims',
          peer: async (lockPath, peerClaimPath) => {
            await link(lockPath, peerClaimPath);
            await unlink(lockPath);
          },
          peerPid: LIVE_PEER_PID,
          staleLockLinks: 'absent',
        },
        {
          at: 'created',
          name: "a peer's claim stays beside this start's leading claim past the settle deadline",
          peer: (lockPath, peerClaimPath) => link(lockPath, peerClaimPath),
          peerPid: LATE_PEER_PID,
          staleLockLinks: 2,
        },
        {
          at: 'elected',
          name: 'a late peer links a claim that sorts first after this start was elected',
          peer: (lockPath, peerClaimPath) => link(lockPath, peerClaimPath),
          peerPid: LIVE_PEER_PID,
          staleLockLinks: 2,
        },
        {
          at: 'elected',
          liveIntent: true,
          name: "a late peer links a claim that sorts after this start's while this start drains a live start's intent",
          peer: (lockPath, peerClaimPath) => link(lockPath, peerClaimPath),
          peerPid: LATE_PEER_PID,
          staleLockLinks: 2,
        },
      ];

      test.each(rows)('$name', async (row) => {
        const { lockPath, stateDirectory, staleText, storeDirectory } = await staleStore();
        const peerClaimPath = recoveryClaimPathFor(lockPath, row.peerPid);
        const liveIntents = row.liveIntent
          ? [
              path
                .basename(recoveryClaimPathFor(lockPath, LIVE_PEER_PID))
                .replace('-recovery-', '-acquire-')
                .replace('.claim', '.intent'),
            ]
          : [];
        for (const liveIntent of liveIntents) {
          await writeFile(path.join(storeDirectory, liveIntent), '', { flag: 'wx', mode: 0o600 });
        }
        let peerActed = false;

        const failure = await failureOf(
          acquireWithSteps(stateDirectory, async (step) => {
            if (step === row.at && !peerActed) {
              peerActed = true;
              await row.peer(lockPath, peerClaimPath);
            }
          }),
        );

        expect(failure).toBeInstanceOf(UsageEngineWriterLockContendedError);
        expect(peerActed).toBe(true);
        expect(await claimsIn(storeDirectory)).toEqual([peerClaimPath]);
        expect(await readFile(peerClaimPath, 'utf8')).toBe(staleText);
        if (row.staleLockLinks === 'absent') {
          await expect(Bun.file(lockPath).exists()).resolves.toBe(false);
        } else {
          expect((await lstat(lockPath)).nlink).toBe(row.staleLockLinks);
        }
        expect(await otherArtifactsIn(storeDirectory)).toEqual(liveIntents);
      });

      test('a start that recovers after a peer published its lock, before the peer removed its claim, is refused as contended', async () => {
        const { lockPath, stateDirectory, storeDirectory } = await staleStore();
        let loserFailure: unknown;

        const lease = await acquireUsageEngineLock({
          afterRecoveredLockLinked: async () => {
            loserFailure = await failureOf(acquireLock(stateDirectory));
          },
          databasePath: databasePathFor(stateDirectory),
          instanceId: OTHER_INSTANCE_ID,
          stateDirectory,
        });

        expect(loserFailure).toBeInstanceOf(UsageEngineWriterLockContendedError);
        expect(JSON.parse(await readFile(lockPath, 'utf8')).instanceId).toBe(OTHER_INSTANCE_ID);
        expect((await lstat(lockPath)).nlink).toBe(1);
        expect(await claimsIn(storeDirectory)).toEqual([]);
        expect(await otherArtifactsIn(storeDirectory)).toEqual([]);
        await lease.release();
      });
    });

    describe('a recovery that fails after it unlinked the stale lock links the stale lock back', () => {
      test('a failure right after the unlink restores the stale lock and leaves no claim', async () => {
        const { lockPath, stateDirectory, staleText, storeDirectory } = await staleStore();

        const failure = await failureOf(
          acquireWithSteps(stateDirectory, (step) => {
            if (step === 'unlinked') {
              return Promise.reject(new Error('injected failure after the stale lock was unlinked'));
            }
            return Promise.resolve();
          }),
        );

        expect(failure).toMatchObject({ message: 'injected failure after the stale lock was unlinked' });
        expect(await readFile(lockPath, 'utf8')).toBe(staleText);
        expect((await lstat(lockPath)).nlink).toBe(1);
        expect(await claimsIn(storeDirectory)).toEqual([]);
        expect(await otherArtifactsIn(storeDirectory)).toEqual([]);
      });

      test("a peer's claim linked to the stale lock before the unlink keeps this start's claim and says the restore was not proven", async () => {
        const { lockPath, stateDirectory, staleText, storeDirectory } = await staleStore();
        const peerClaimPath = recoveryClaimPathFor(lockPath, LATE_PEER_PID);
        let ownClaimPath: string | undefined;

        const failure = await failureOf(
          acquireWithSteps(stateDirectory, async (step, claimPath) => {
            if (step === 'unlinked') {
              // The peer linked the stale lock between this start's link-count check and its unlink.
              ownClaimPath = claimPath;
              await link(claimPath, peerClaimPath);
            }
          }),
        );

        expect(failure).toBeInstanceOf(AggregateError);
        expect(failure).not.toBeInstanceOf(UsageEngineWriterLockContendedError);
        expect((failure as AggregateError).errors).toEqual([
          expect.objectContaining({ message: expect.stringContaining('stale lock removal could not be validated') }),
          expect.objectContaining({ name: 'UnprovenPublishedLockRollbackError' }),
        ]);
        expect(ownClaimPath).toBeDefined();
        expect(await readFile(lockPath, 'utf8')).toBe(staleText);
        expect((await lstat(lockPath)).nlink).toBe(3);
        expect(await claimsIn(storeDirectory)).toEqual([ownClaimPath as string, peerClaimPath].sort());
        expect(await otherArtifactsIn(storeDirectory)).toEqual([]);
      });
    });

    test('a scan that a peer keeps changing polls between its passes and is refused as contended at the deadline', async () => {
      const { lockPath, stateDirectory, staleText, storeDirectory } = await staleStore();
      const peerClaimAt = (pass: number): string =>
        recoveryClaimPathFor(
          lockPath,
          LIVE_PEER_PID,
          'none',
          `cccccccc-cccc-4ccc-8ccc-${String(pass).padStart(12, '0')}`,
        );
      let peerClaimPath = peerClaimAt(0);
      await link(lockPath, peerClaimPath);
      let passes = 0;

      const failure = await failureOf(
        acquireWithSteps(stateDirectory, async (step, claimPath) => {
          if (step === 'listed' && claimPath === peerClaimPath) {
            // The peer renames its claim on every pass, so each pass sees it withdrawn.
            passes += 1;
            peerClaimPath = peerClaimAt(passes);
            await rename(claimPath, peerClaimPath);
          }
        }),
      );

      expect(failure).toBeInstanceOf(UsageEngineWriterLockContendedError);
      expect(failure).toMatchObject({ message: expect.stringContaining('claims kept changing while they were read') });
      // The settle deadline is 500 ms and the poll 10 ms: about 50 passes, not one per filesystem round trip.
      expect(passes).toBeGreaterThan(1);
      expect(passes).toBeLessThanOrEqual(80);
      expect(await claimsIn(storeDirectory)).toEqual([peerClaimPath]);
      expect(await readFile(lockPath, 'utf8')).toBe(staleText);
      expect(await otherArtifactsIn(storeDirectory)).toEqual([]);
    });

    describe("a live peer's claim of a lock the canonical path no longer holds", () => {
      const detachedStore = async () => {
        const store = await staleStore();
        const peerClaimPath = recoveryClaimPathFor(store.lockPath, LIVE_PEER_PID);
        await link(store.lockPath, peerClaimPath);
        await unlink(store.lockPath);
        await writeLock(store.stateDirectory, await lockMetadata(store.stateDirectory, STALE_PID - 1));
        return { ...store, peerClaimPath };
      };

      test('linked once more outside the claim names, is refused plainly and preserved', async () => {
        const { lockPath, peerClaimPath, stateDirectory, storeDirectory } = await detachedStore();
        const foreignLinkPath = `${lockPath}.foreign-link`;
        await link(peerClaimPath, foreignLinkPath);

        const failure = await failureOf(acquireWithSteps(stateDirectory, () => Promise.resolve()));

        expect(failure).toBeInstanceOf(Error);
        expect(failure).not.toBeInstanceOf(UsageEngineWriterLockContendedError);
        expect(failure).toMatchObject({ message: expect.stringContaining('detached recovery claim was preserved') });
        expect(await claimsIn(storeDirectory)).toEqual([peerClaimPath]);
        expect((await lstat(peerClaimPath)).nlink).toBe(2);
        await expect(lstat(foreignLinkPath)).resolves.toBeDefined();
        expect(await otherArtifactsIn(storeDirectory)).toEqual([]);
      });

      test('linked back at the canonical path by its rollback after this start read that path, is contention', async () => {
        const { lockPath, peerClaimPath, stateDirectory, storeDirectory } = await detachedStore();
        let rolledBack = false;

        const failure = await failureOf(
          acquireWithSteps(stateDirectory, async (step, claimPath) => {
            if (step === 'listed' && claimPath === peerClaimPath && !rolledBack) {
              // The peer's publication failed: its new lock is gone and its claim is linked back at the lock path.
              rolledBack = true;
              await unlink(lockPath);
              await link(peerClaimPath, lockPath);
            }
          }),
        );

        expect(rolledBack).toBe(true);
        expect(failure).toBeInstanceOf(UsageEngineWriterLockContendedError);
        expect(await claimsIn(storeDirectory)).toEqual([peerClaimPath]);
        expect((await lstat(lockPath)).nlink).toBe(2);
        expect(await otherArtifactsIn(storeDirectory)).toEqual([]);
      });
    });

    test("a file that replaced this start's new claim while it was read is preserved, and the failure says so", async () => {
      const { lockPath, stateDirectory, staleText, storeDirectory } = await staleStore();
      const replacementText = `${staleText.trimEnd()} \n`;
      let ownClaimPath: string | undefined;

      const failure = await failureOf(
        acquireWithSteps(stateDirectory, async (step, claimPath) => {
          if (
            step === 'opened' &&
            ownClaimPath === undefined &&
            path.basename(claimPath).includes(`-${process.pid}-`)
          ) {
            ownClaimPath = claimPath;
            const replacement = path.join(storeDirectory, 'replacement');
            await writeFile(replacement, replacementText, { mode: 0o600 });
            await rename(replacement, claimPath);
          }
        }),
      );

      expect(failure).toBeInstanceOf(AggregateError);
      expect(failure).not.toBeInstanceOf(UsageEngineWriterLockContendedError);
      expect(failure).toMatchObject({ message: expect.stringContaining('its claim was not withdrawn') });
      expect((failure as AggregateError).errors.map(({ message }: Error) => message)).toEqual([
        expect.stringContaining('recovery claim changed while it was read'),
        expect.stringContaining('recovery claim changed before withdrawal'),
      ]);
      expect(await claimsIn(storeDirectory)).toEqual([ownClaimPath as string]);
      expect(await readFile(ownClaimPath as string, 'utf8')).toBe(replacementText);
      expect(await readFile(lockPath, 'utf8')).toBe(staleText);
      expect((await lstat(lockPath)).nlink).toBe(1);
      expect(await otherArtifactsIn(storeDirectory)).toEqual([]);
    });

    test('a live peer that withdraws its claim after this start sampled it does not refuse this start', async () => {
      const { lockPath, stateDirectory, storeDirectory } = await staleStore();
      // The peer was elected, timed out draining this start's intent, and withdraws its claim.
      const peerClaimPath = recoveryClaimPathFor(lockPath, LIVE_PEER_PID);
      await link(lockPath, peerClaimPath);
      let withdrawn = false;

      const lease = await acquireWithSteps(stateDirectory, async (step) => {
        if (step === 'surveyed' && !withdrawn) {
          withdrawn = true;
          await unlink(peerClaimPath);
        }
      });

      expect(withdrawn).toBe(true);
      expect(JSON.parse(await readFile(lockPath, 'utf8')).instanceId).toBe(OTHER_INSTANCE_ID);
      await lease.release();
      expect(await claimsIn(storeDirectory)).toEqual([]);
      expect(await otherArtifactsIn(storeDirectory)).toEqual([]);
    });

    describe("the election's settle deadline", () => {
      /** Longer than the module's settle deadline (500 ms), measured from the end of the `created` step. */
      const PAST_THE_SETTLE_DEADLINE_MS = 650;

      test('a start whose leading claim settles after a sample that straddled its deadline wins the election', async () => {
        const { lockPath, stateDirectory, storeDirectory } = await staleStore();
        const peerClaimPath = recoveryClaimPathFor(lockPath, LATE_PEER_PID);
        let electionStartedAt: number | undefined;
        let listedSinceCreated = 0;

        const lease = await acquireWithSteps(stateDirectory, async (step) => {
          if (step === 'created' && electionStartedAt === undefined) {
            await link(lockPath, peerClaimPath);
            electionStartedAt = Date.now();
            return;
          }
          if (step !== 'listed' || electionStartedAt === undefined) {
            return;
          }
          listedSinceCreated += 1;
          if (listedSinceCreated === 2) {
            // The first election pass has listed both claims; it ends only after the deadline.
            await Bun.sleep(electionStartedAt + PAST_THE_SETTLE_DEADLINE_MS - Date.now());
          } else if (listedSinceCreated === 3) {
            // The peer saw this start's earlier claim and yields its own.
            await unlink(peerClaimPath);
          }
        });

        expect(listedSinceCreated).toBeGreaterThanOrEqual(3);
        expect(JSON.parse(await readFile(lockPath, 'utf8')).instanceId).toBe(OTHER_INSTANCE_ID);
        await lease.release();
        expect(await claimsIn(storeDirectory)).toEqual([]);
        expect(await otherArtifactsIn(storeDirectory)).toEqual([]);
      });

      test('a link of the stale lock that no claim explains keeps the refusal plain, even beside a peer claim', async () => {
        const { lockPath, stateDirectory, staleText, storeDirectory } = await staleStore();
        const peerClaimPath = recoveryClaimPathFor(lockPath, LATE_PEER_PID);
        const extraLinkPath = `${lockPath}.second-link`;
        let linked = false;

        const failure = await failureOf(
          acquireWithSteps(stateDirectory, async (step) => {
            if (step === 'created' && !linked) {
              linked = true;
              await link(lockPath, peerClaimPath);
              await link(lockPath, extraLinkPath);
            }
          }),
        );

        expect(failure).toBeInstanceOf(Error);
        expect(failure).not.toBeInstanceOf(UsageEngineWriterLockContendedError);
        expect(failure).toMatchObject({ message: expect.stringContaining('recovery contention did not settle') });
        expect(await claimsIn(storeDirectory)).toEqual([peerClaimPath]);
        await expect(lstat(extraLinkPath)).resolves.toBeDefined();
        expect(await readFile(lockPath, 'utf8')).toBe(staleText);
        expect((await lstat(lockPath)).nlink).toBe(3);
        expect(await otherArtifactsIn(storeDirectory)).toEqual([]);
      });

      test('a link no claim explains keeps the refusal plain when a peer renames its claim after the last sample', async () => {
        const { lockPath, stateDirectory, staleText, storeDirectory } = await staleStore();
        const peerClaimPath = recoveryClaimPathFor(lockPath, LATE_PEER_PID);
        const renamedPeerClaimPath = recoveryClaimPathFor(
          lockPath,
          LATE_PEER_PID,
          'none',
          'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        );
        const extraLinkPath = `${lockPath}.second-link`;
        let ownClaimPath: string | undefined;
        let renamed = false;

        const failure = await failureOf(
          acquireWithSteps(stateDirectory, async (step, claimPath) => {
            if (step === 'created' && ownClaimPath === undefined) {
              ownClaimPath = claimPath;
              await link(lockPath, peerClaimPath);
              await link(lockPath, extraLinkPath);
              return;
            }
            const ownClaimWithdrawn =
              ownClaimPath !== undefined && !(await Bun.file(ownClaimPath).exists()) && step === 'listed';
            if (ownClaimWithdrawn && claimPath === peerClaimPath && !renamed) {
              // After this start's election gave up, a peer adopts the claim under a new name.
              renamed = true;
              await rename(peerClaimPath, renamedPeerClaimPath);
            }
          }),
        );

        expect(renamed).toBe(true);
        expect(failure).toBeInstanceOf(Error);
        expect(failure).not.toBeInstanceOf(UsageEngineWriterLockContendedError);
        expect(failure).toMatchObject({ message: expect.stringContaining('recovery contention did not settle') });
        expect(await claimsIn(storeDirectory)).toEqual([renamedPeerClaimPath]);
        await expect(lstat(extraLinkPath)).resolves.toBeDefined();
        expect(await readFile(lockPath, 'utf8')).toBe(staleText);
        expect((await lstat(lockPath)).nlink).toBe(3);
        expect(await otherArtifactsIn(storeDirectory)).toEqual([]);
      });
    });

    describe('a claim that is there and wrong stays refused and preserved', () => {
      const rows: readonly {
        readonly message: string;
        readonly name: string;
        readonly tamper: (store: {
          readonly lockPath: string;
          readonly staleText: string;
          readonly storeDirectory: string;
        }) => Promise<{ readonly atStep?: ClaimStepHook; readonly preserved: string }>;
      }[] = [
        {
          message: 'recovery claim was suspicious and preserved',
          name: 'a symlink at a claim name',
          tamper: async ({ lockPath }) => {
            const preserved = recoveryClaimPathFor(lockPath, LIVE_PEER_PID);
            await symlink(lockPath, preserved);
            return { preserved };
          },
        },
        {
          message: 'recovery claim was suspicious and preserved',
          name: 'a directory at a claim name',
          tamper: async ({ lockPath }) => {
            const preserved = recoveryClaimPathFor(lockPath, LIVE_PEER_PID);
            await mkdir(preserved, { mode: 0o700 });
            return { preserved };
          },
        },
        {
          message: 'recovery claim was suspicious and preserved',
          name: 'an empty claim',
          tamper: async ({ lockPath }) => {
            const preserved = recoveryClaimPathFor(lockPath, LIVE_PEER_PID);
            await writeFile(preserved, '', { mode: 0o600 });
            return { preserved };
          },
        },
        {
          message: 'recovery claim was suspicious and preserved',
          name: 'a claim over the metadata byte limit',
          tamper: async ({ lockPath }) => {
            const preserved = recoveryClaimPathFor(lockPath, LIVE_PEER_PID);
            await writeFile(preserved, 'x'.repeat(5000), { mode: 0o600 });
            return { preserved };
          },
        },
        {
          message: 'recovery claim was suspicious and preserved',
          name: 'a claim others may read',
          tamper: async ({ lockPath, staleText }) => {
            const preserved = recoveryClaimPathFor(lockPath, LIVE_PEER_PID);
            await writeFile(preserved, staleText, { mode: 0o600 });
            await chmod(preserved, 0o644);
            return { preserved };
          },
        },
        {
          message: 'recovery claim ownership was not validated',
          name: 'a claim whose content does not parse',
          tamper: async ({ lockPath }) => {
            const preserved = recoveryClaimPathFor(lockPath, LIVE_PEER_PID);
            await writeFile(preserved, 'not lock metadata\n', { mode: 0o600 });
            return { preserved };
          },
        },
        {
          message: 'recovery claim ownership was not validated',
          name: 'a claim for another database',
          tamper: async ({ lockPath, staleText }) => {
            const preserved = recoveryClaimPathFor(lockPath, LIVE_PEER_PID);
            const metadata = { ...JSON.parse(staleText), databasePath: `${lockPath}.other.sqlite` };
            await writeFile(preserved, `${JSON.stringify(metadata)}\n`, { mode: 0o600 });
            return { preserved };
          },
        },
        {
          message: 'recovery claim name was invalid and preserved',
          name: 'a claim whose name carries no valid PID',
          tamper: async ({ lockPath }) => {
            const preserved = recoveryClaimPathFor(lockPath, 0);
            await link(lockPath, preserved);
            return { preserved };
          },
        },
        {
          message: 'recovery claim changed while it was read',
          name: 'a claim replaced by another file while it is read',
          tamper: async ({ lockPath, staleText, storeDirectory }) => {
            const preserved = recoveryClaimPathFor(lockPath, LIVE_PEER_PID);
            await link(lockPath, preserved);
            let replaced = false;
            return {
              atStep: async (step, claimPath) => {
                if (step === 'opened' && claimPath === preserved && !replaced) {
                  replaced = true;
                  const replacement = path.join(storeDirectory, 'replacement');
                  await writeFile(replacement, staleText, { mode: 0o600 });
                  await rename(replacement, preserved);
                }
              },
              preserved,
            };
          },
        },
        {
          message: 'recovery claim ownership was not validated',
          name: 'a wrong claim that appears after this start created its own',
          tamper: ({ lockPath }) => {
            const preserved = recoveryClaimPathFor(lockPath, LIVE_PEER_PID);
            let written = false;
            return Promise.resolve({
              atStep: async (step) => {
                if (step === 'created' && !written) {
                  written = true;
                  await writeFile(preserved, 'not lock metadata\n', { mode: 0o600 });
                }
              },
              preserved,
            });
          },
        },
        {
          message: 'lock must be owner-only and singly linked',
          name: 'a second link of the stale lock outside the claim names',
          tamper: async ({ lockPath }) => {
            const preserved = `${lockPath}.second-link`;
            await link(lockPath, preserved);
            return { preserved };
          },
        },
      ];

      test.each(rows)('$name', async (row) => {
        const store = await staleStore();
        const { atStep, preserved } = await row.tamper(store);

        const failure = await failureOf(acquireWithSteps(store.stateDirectory, atStep ?? (() => Promise.resolve())));

        expect(failure).toBeInstanceOf(Error);
        expect(failure).not.toBeInstanceOf(UsageEngineWriterLockContendedError);
        expect(failure).toMatchObject({ message: expect.stringContaining(row.message) });
        await expect(lstat(preserved)).resolves.toBeDefined();
        expect(await readFile(store.lockPath, 'utf8')).toBe(store.staleText);
        expect(await claimsIn(store.storeDirectory)).toEqual(preserved.endsWith('.claim') ? [preserved] : []);
        expect(await otherArtifactsIn(store.storeDirectory)).toEqual([]);
      });
    });

    describe('the files a start killed while it acquired or recovered the lock left behind', () => {
      /** Beyond the PID range of every host: no process has it. */
      const DEAD_PID = 2_147_483_646;
      type OwnerState =
        | 'alive'
        | 'dead'
        | 'dead, start time not recorded'
        | 'alive, start time not recorded'
        | 'reused';
      interface Owner {
        readonly pid: number;
        readonly provenDead: boolean;
        readonly startTimeTicks: string | null;
      }

      const ownerIn = async (state: OwnerState): Promise<Owner> => {
        const ownStartTime = await readProcessStartTimeTicks(process.pid);
        if (ownStartTime === null) {
          throw new Error('This host records no process start time; the owner table needs one.');
        }
        const owners: Record<OwnerState, Owner> = {
          alive: { pid: process.pid, provenDead: false, startTimeTicks: ownStartTime },
          'alive, start time not recorded': { pid: process.pid, provenDead: false, startTimeTicks: null },
          dead: { pid: DEAD_PID, provenDead: true, startTimeTicks: '4242' },
          'dead, start time not recorded': { pid: DEAD_PID, provenDead: true, startTimeTicks: null },
          // This PID now names a live process that started at another time than the owner recorded.
          reused: { pid: process.pid, provenDead: true, startTimeTicks: `${ownStartTime}1` },
        };
        return owners[state];
      };

      /**
       * A creation time ahead of the clock: the file reads as made within any grace a recovery may give a young file,
       * however slow the run.
       */
      const youngCreatedAtMs = (): number => Date.now() + 60_000;

      const ownerFilePath = (lockPath: string, kind: 'acquire' | 'recovery', owner: Owner, id: string): string => {
        const scopeKey = createHash('sha256').update(lockPath, 'utf8').digest('hex').slice(0, 16);
        const extension = kind === 'acquire' ? 'intent' : 'claim';
        return path.join(
          path.dirname(lockPath),
          `.ai-usage-engine-${kind}-${scopeKey}-${owner.pid}-${owner.startTimeTicks ?? 'none'}-${youngCreatedAtMs()}-${id}.${extension}`,
        );
      };

      interface Planted {
        readonly lockPath: string;
        readonly owner: Owner;
        readonly stateDirectory: string;
      }
      type Artefact = (planted: Planted) => Promise<void>;

      const intent: Artefact = async ({ lockPath, owner }) => {
        await writeFile(ownerFilePath(lockPath, 'acquire', owner, 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'), '', {
          flag: 'wx',
          mode: 0o600,
        });
      };
      const claim: Artefact = ({ lockPath, owner }) =>
        link(lockPath, ownerFilePath(lockPath, 'recovery', owner, 'ffffffff-ffff-4fff-8fff-ffffffffffff'));
      /** The killed start had removed the stale lock: its claim is the stale lock's only name. */
      const detachedClaim: Artefact = ({ lockPath, owner }) =>
        rename(lockPath, ownerFilePath(lockPath, 'recovery', owner, 'ffffffff-ffff-4fff-8fff-ffffffffffff'));
      /** The killed start had published its own lock and not yet removed its claim. */
      const detachedClaimBesideItsLock: Artefact = async (planted) => {
        await detachedClaim(planted);
        await writeLock(
          planted.stateDirectory,
          await lockMetadata(planted.stateDirectory, planted.owner.pid, planted.owner.startTimeTicks),
        );
      };
      const temporaryLock: Artefact = async ({ lockPath, owner }) => {
        const temporaryPath = path.join(
          path.dirname(lockPath),
          `.ai-usage-engine-lock-${owner.pid}-99999999-9999-4999-8999-999999999999.tmp`,
        );
        await writeFile(temporaryPath, await readFile(lockPath, 'utf8'), { flag: 'wx', mode: 0o600 });
        const young = new Date(youngCreatedAtMs());
        await utimes(temporaryPath, young, young);
      };

      const artefacts: readonly { readonly name: string; readonly plant: readonly Artefact[] }[] = [
        { name: 'an intent beside the stale lock', plant: [intent] },
        { name: 'a claim with the stale lock still there', plant: [claim] },
        { name: 'a detached claim and no lock', plant: [detachedClaim] },
        { name: 'a detached claim beside the lock it published', plant: [detachedClaimBesideItsLock] },
        { name: 'a temporary lock file beside the stale lock', plant: [temporaryLock] },
        { name: 'an intent and a claim with the stale lock still there', plant: [intent, claim] },
        { name: 'an intent and a detached claim, no lock', plant: [intent, detachedClaim] },
        { name: 'a temporary lock file and a detached claim, no lock', plant: [temporaryLock, detachedClaim] },
        { name: 'an intent and a temporary lock file beside the stale lock', plant: [temporaryLock, intent] },
      ];
      const ownerStates: readonly OwnerState[] = [
        'dead',
        'reused',
        'dead, start time not recorded',
        'alive',
        'alive, start time not recorded',
      ];
      const rows = artefacts.flatMap((artefact) => ownerStates.map((state) => ({ ...artefact, state })));

      const lockArtefactsIn = async (directory: string): Promise<string[]> =>
        (await readdir(directory)).filter((entry) => LOCK_ARTIFACT_PATTERN.test(entry)).sort();

      /**
       * A temporary file's name carries no start time: only a PID with no process proves its owner dead.
       * Only the name's PID field is compared: its id's digit groups (`-9999-`) can equal this test's PID.
       */
      const temporaryOwnerIsAlive = (entry: string): boolean =>
        LOCK_TEMPORARY_FILE_PATTERN.exec(entry)?.[1] === String(process.pid);

      test.each(rows)('$name, owner $state', async (row) => {
        const { lockPath, stateDirectory, storeDirectory } = await staleStore();
        const owner = await ownerIn(row.state);
        for (const plant of row.plant) {
          await plant({ lockPath, owner, stateDirectory });
        }
        const planted = await lockArtefactsIn(storeDirectory);
        const lockBefore = (await Bun.file(lockPath).exists()) ? await readFile(lockPath, 'utf8') : undefined;
        const ownerFileStands = row.plant.some((plant) => plant !== temporaryLock);

        const attempt = acquireLock(stateDirectory, OTHER_INSTANCE_ID);

        if (ownerFileStands && !owner.provenDead) {
          // A competitor that may be alive refuses this start, exactly as before; nothing of this start is left.
          expect(await failureOf(attempt)).toBeInstanceOf(UsageEngineWriterLockContendedError);
          expect(await lockArtefactsIn(storeDirectory)).toEqual(planted);
          if (lockBefore === undefined) {
            await expect(Bun.file(lockPath).exists()).resolves.toBe(false);
          } else {
            expect(await readFile(lockPath, 'utf8')).toBe(lockBefore);
          }
          return;
        }
        const lease = await attempt;
        expect(JSON.parse(await readFile(lockPath, 'utf8')).instanceId).toBe(OTHER_INSTANCE_ID);
        expect((await lstat(lockPath)).nlink).toBe(1);
        await lease.release();
        // A dead owner's files are gone; a temporary file whose PID is alive stays.
        expect(await lockArtefactsIn(storeDirectory)).toEqual(planted.filter(temporaryOwnerIsAlive));
      });

      test.each([
        {
          at: 'surveyed',
          name: 'its detached claim beside the lock it published',
          plant: [detachedClaimBesideItsLock],
        },
        {
          at: 'adopted',
          name: 'its second claim of the stale lock, while this start adopts the first',
          plant: [
            claim,
            ({ lockPath, owner }: Planted) =>
              link(lockPath, ownerFilePath(lockPath, 'recovery', owner, 'ffffffff-ffff-4fff-8fff-fffffffffff2')),
          ],
        },
      ] as const)('a peer that found the same owner dead removed $name first: this start goes on', async (row) => {
        const { lockPath, stateDirectory, storeDirectory } = await staleStore();
        const owner = await ownerIn('dead');
        for (const plant of row.plant) {
          await plant({ lockPath, owner, stateDirectory });
        }
        const removedByPeer = (await claimsIn(storeDirectory)).at(-1) as string;
        let peerActed = false;

        const lease = await acquireWithSteps(stateDirectory, async (step) => {
          if (step === row.at && !peerActed) {
            peerActed = true;
            await unlink(removedByPeer);
          }
        });

        expect(peerActed).toBe(true);
        expect(JSON.parse(await readFile(lockPath, 'utf8')).instanceId).toBe(OTHER_INSTANCE_ID);
        await lease.release();
        expect(await lockArtefactsIn(storeDirectory)).toEqual([]);
      });

      /**
       * The invariant these sequences test: until a new writer's lock is published, the stale lock keeps a name a later
       * start recovers from (the lock path or a recovery claim). So after any one failure or death of a start, at any
       * step of its recovery, the next start with no engine alive acquires, and never two writers at once.
       *
       * Start A is scripted: its files are named after a live child process, it takes the steps of a recovery on disk,
       * and it dies (the child is killed) right after one of them. Start B is a real acquisition driven through its step
       * seam: it may see A take its last step at one of B's points, or fail or die at any of its own points. Start C is
       * the next real acquisition, once neither A nor B is alive.
       */
      describe('after a start failed or died at any step of a recovery, the next start acquires', () => {
        const deadStart: Owner = { pid: DEAD_PID, provenDead: true, startTimeTicks: '4242' };
        const A_FILE_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

        interface SequenceStore {
          readonly a: Owner;
          readonly claimPath: string;
          readonly intentPath: string;
          readonly lockPath: string;
          readonly rendezvousPath: string;
          readonly stateDirectory: string;
          readonly storeDirectory: string;
          readonly temporaryPath: string;
        }

        /** The files a recovering start leaves, step by step, in the protocol's order. */
        const RECOVERY_STEPS: readonly {
          readonly name: string;
          readonly take: (store: SequenceStore) => Promise<void>;
        }[] = [
          {
            name: 'created its intent',
            take: ({ intentPath }) => writeFile(intentPath, '', { flag: 'wx', mode: 0o600 }),
          },
          { name: 'linked its claim to the stale lock', take: ({ claimPath, lockPath }) => link(lockPath, claimPath) },
          { name: 'unlinked the stale lock', take: ({ lockPath }) => unlink(lockPath) },
          { name: 'removed the stale rendezvous', take: ({ rendezvousPath }) => unlink(rendezvousPath) },
          {
            name: 'wrote its new lock',
            take: async ({ a, stateDirectory, temporaryPath }) =>
              writeFile(
                temporaryPath,
                `${JSON.stringify(await lockMetadata(stateDirectory, a.pid, a.startTimeTicks))}\n`,
                { flag: 'wx', mode: 0o600 },
              ),
          },
          { name: 'linked its new lock', take: ({ lockPath, temporaryPath }) => link(temporaryPath, lockPath) },
          { name: 'removed its temporary lock file', take: ({ temporaryPath }) => unlink(temporaryPath) },
          { name: 'removed its claim', take: ({ claimPath }) => unlink(claimPath) },
        ];
        const NO_STEP = -1;
        const aStates = [NO_STEP, ...RECOVERY_STEPS.keys()];
        const aStateName = (diesAfter: number): string =>
          diesAfter === NO_STEP ? 'no earlier start' : `A died after it ${RECOVERY_STEPS[diesAfter]?.name}`;

        const sequenceStore = async (a: Owner): Promise<SequenceStore> => {
          const { lockPath, stateDirectory, storeDirectory } = await staleStore();
          const rendezvous = await publishUsageEngineRendezvous({
            instanceId: INSTANCE_ID,
            port: 41_052,
            stateDirectory,
            targetId: targetIdFor(stateDirectory),
            token: TOKEN,
          });
          return {
            a,
            claimPath: ownerFilePath(lockPath, 'recovery', a, A_FILE_ID),
            intentPath: ownerFilePath(lockPath, 'acquire', a, A_FILE_ID),
            lockPath,
            rendezvousPath: rendezvous.path,
            stateDirectory,
            storeDirectory,
            temporaryPath: path.join(storeDirectory, `.ai-usage-engine-lock-${a.pid}-${A_FILE_ID}.tmp`),
          };
        };

        /** A start's process ended: its files stay exactly as they are, named after a PID no process has. */
        const endThisStartsProcess = async (storeDirectory: string): Promise<void> => {
          const ownStartTime = (await ownerIn('alive')).startTimeTicks;
          for (const entry of await readdir(storeDirectory)) {
            const renamed = entry
              .replace(`-${process.pid}-${ownStartTime}-`, `-${deadStart.pid}-${deadStart.startTimeTicks}-`)
              .replace(`-lock-${process.pid}-`, `-lock-${deadStart.pid}-`);
            if (renamed !== entry) {
              await rename(path.join(storeDirectory, entry), path.join(storeDirectory, renamed));
            }
          }
        };

        type BPoint = string;
        /** B's death after its lock is linked is a writer's death: the stale-lock rows of A cover it. */
        const LINKED_POINT = 'after its lock was linked';

        interface Sequence {
          readonly aDiesAfter: number;
          /** A takes its next step at this point of B (after B's survey, by default for the rows), then dies. */
          readonly aStepsAt?: BPoint;
          readonly bFault?: { readonly at: BPoint; readonly kind: 'dies' | 'fails' };
        }

        /** Runs A, B and C and returns B's trace of points and every way the sequence broke the invariant. */
        interface SequenceRun {
          /** Whether A's step at `aStepsAt` was taken, or could not be (its files no longer allow it). */
          readonly aStep: 'impossible' | 'not reached' | 'taken' | undefined;
          readonly trace: BPoint[];
          readonly violations: string[];
        }

        const runSequence = async (sequence: Sequence): Promise<SequenceRun> => {
          const aProcess = Bun.spawn(['sleep', '600'], { stderr: 'ignore', stdout: 'ignore' });
          const killA = async (): Promise<void> => {
            aProcess.kill('SIGKILL');
            await aProcess.exited;
          };
          try {
            return await runSequenceWithA(sequence, aProcess.pid, killA);
          } finally {
            await killA();
          }
        };

        const runSequenceWithA = async (
          sequence: Sequence,
          aPid: number,
          killA: () => Promise<void>,
        ): Promise<SequenceRun> => {
          const store = await sequenceStore({
            pid: aPid,
            provenDead: false,
            startTimeTicks: await readProcessStartTimeTicks(aPid),
          });
          for (const step of RECOVERY_STEPS.slice(0, sequence.aDiesAfter + 1)) {
            await step.take(store);
          }
          if (!sequence.aStepsAt) {
            await killA();
          }
          const trace: BPoint[] = [];
          const counts = new Map<string, number>();
          const aNextStep = sequence.aStepsAt ? RECOVERY_STEPS[sequence.aDiesAfter + 1] : undefined;
          let aStep: SequenceRun['aStep'] = aNextStep ? 'not reached' : undefined;
          let announceDeath: (() => void) | undefined;
          const death = new Promise<'died'>((resolve) => {
            announceDeath = () => resolve('died');
          });
          let bury: ((reason: Error) => void) | undefined;
          const at = async (point: string): Promise<void> => {
            const occurrence = (counts.get(point) ?? 0) + 1;
            counts.set(point, occurrence);
            const label = `${point} #${occurrence}`;
            trace.push(label);
            if (label === sequence.aStepsAt && aNextStep) {
              aStep = await aNextStep.take(store).then(
                () => 'taken',
                () => 'impossible',
              );
              await killA();
            }
            if (sequence.bFault?.at !== label) {
              return;
            }
            if (sequence.bFault.kind === 'fails') {
              throw new Error('injected failure of start B');
            }
            await endThisStartsProcess(store.storeDirectory);
            announceDeath?.();
            // A dead start takes no further step. Once its store is gone it is let go, so that it closes what it holds.
            await new Promise<never>((_resolve, reject) => {
              bury = reject;
            });
          };

          const bAttempt = acquireUsageEngineLock({
            afterRecoveredLockLinked: () => at(LINKED_POINT),
            atRecoveryClaimStep: (step) => at(step),
            beforeRecoveredLockPublication: () => at('before its lock is published'),
            databasePath: databasePathFor(store.stateDirectory),
            instanceId: OTHER_INSTANCE_ID,
            stateDirectory: store.stateDirectory,
          }).then(
            (lease) => ({ lease }),
            (error: unknown) => ({ error }),
          );
          try {
            const b = await Promise.race([bAttempt, death]);
            await killA();
            return { aStep, trace, violations: await thenBAndC(store, trace, b) };
          } finally {
            await rm(store.stateDirectory, { force: true, recursive: true });
            bury?.(new Error('start B is dead'));
            await bAttempt;
          }
        };

        /** B's outcome is checked, then C starts with no engine alive. */
        const thenBAndC = async (
          store: SequenceStore,
          trace: BPoint[],
          b: 'died' | { readonly error: unknown } | { readonly lease: Awaited<ReturnType<typeof acquireLock>> },
        ): Promise<string[]> => {
          const violations: string[] = [];
          if (b !== 'died' && 'lease' in b) {
            const whileBHolds = await failureOf(acquireLock(store.stateDirectory));
            if (!(whileBHolds instanceof UsageEngineWriterLockContendedError)) {
              violations.push(`a start while B held the lock was not refused as contended: ${String(whileBHolds)}`);
            }
            await b.lease.release();
          } else if (b !== 'died') {
            trace.push(`B failed: ${b.error instanceof Error ? b.error.message : String(b.error)}`);
            await endThisStartsProcess(store.storeDirectory);
          }

          const c = await acquireLock(store.stateDirectory, THIRD_INSTANCE_ID).then(
            (lease) => ({ lease }),
            (error: unknown) => ({ error }),
          );
          if ('error' in c) {
            violations.push(`C was refused: ${c.error instanceof Error ? c.error.message : String(c.error)}`);
            return violations;
          }
          const lock = await lstat(store.lockPath);
          if (lock.nlink !== 1 || JSON.parse(await readFile(store.lockPath, 'utf8')).instanceId !== THIRD_INSTANCE_ID) {
            violations.push("the lock C acquired is not C's alone");
          }
          if (await Bun.file(store.rendezvousPath).exists()) {
            violations.push('the stale rendezvous was left');
          }
          const leftover = await lockArtefactsIn(store.storeDirectory);
          if (leftover.length > 0) {
            violations.push(`files of a recovery were left: ${leftover.join(', ')}`);
          }
          await c.lease.release();
          return violations;
        };

        test.each(aStates.map((aDiesAfter) => ({ aDiesAfter, name: aStateName(aDiesAfter) })))(
          '$name, then B and C start: both acquire in turn',
          async ({ aDiesAfter }) => {
            const { trace, violations } = await runSequence({ aDiesAfter });
            expect(violations).toEqual([]);
            expect(trace.filter((point) => point.startsWith('B failed'))).toEqual([]);
          },
        );

        test.each(RECOVERY_STEPS.map((step, index) => ({ aDiesAfter: index - 1, name: step.name })))(
          'A $name after B surveyed, then died: B goes on, then C acquires',
          async ({ aDiesAfter }) => {
            const { aStep, violations } = await runSequence({ aDiesAfter, aStepsAt: 'surveyed #1' });
            expect(aStep).toBe('taken');
            expect(violations).toEqual([]);
          },
        );

        test.each(
          aStates.flatMap((aDiesAfter) =>
            (['fails', 'dies'] as const).map((kind) => ({ aDiesAfter, kind, name: aStateName(aDiesAfter) })),
          ),
        )(
          '$name, B $kind at each of its steps: C acquires',
          async ({ aDiesAfter, kind }) => {
            const { trace, violations: cleanRun } = await runSequence({ aDiesAfter });
            expect(cleanRun).toEqual([]);
            const points = trace.filter((point) => !(kind === 'dies' && point.startsWith(LINKED_POINT)));
            expect(points.length).toBeGreaterThan(0);
            const violations: string[] = [];
            for (const at of points) {
              const run = await runSequence({ aDiesAfter, bFault: { at, kind } });
              if (!run.trace.includes(at)) {
                violations.push(`${at}: B never reached it`);
              }
              violations.push(...run.violations.map((violation) => `${at}: ${violation}`));
            }
            expect(violations).toEqual([]);
          },
          60_000,
        );
      });
    });
  });

  test('rolls back a takeover when recovered-lock publication is denied', async () => {
    const stateDirectory = await createFixture();
    const lockPath = await writeLock(stateDirectory, await lockMetadata(stateDirectory, 2_147_483_647));
    const staleIdentity = await lstat(lockPath);
    let faultCount = 0;

    await expect(
      acquireUsageEngineLock({
        beforeRecoveredLockPublication: () => {
          faultCount++;
          return Promise.reject(
            Object.assign(new Error('injected recovered publication permission failure'), { code: 'EACCES' }),
          );
        },
        databasePath: databasePathFor(stateDirectory),
        instanceId: OTHER_INSTANCE_ID,
        stateDirectory,
      }),
    ).rejects.toThrow('injected recovered publication permission failure');

    const restored = await lstat(lockPath);
    expect({ dev: restored.dev, ino: restored.ino, nlink: restored.nlink }).toEqual({
      dev: staleIdentity.dev,
      ino: staleIdentity.ino,
      nlink: 1,
    });
    expect(faultCount).toBe(1);
    expect((await readdir(path.dirname(lockPath))).filter((entry) => LOCK_ARTIFACT_PATTERN.test(entry))).toEqual([]);

    const retry = await acquireLock(stateDirectory, OTHER_INSTANCE_ID);
    await retry.release();
  });

  test('preserves the recovery claim when replacement-final rollback is unproven', async () => {
    const stateDirectory = await createFixture();
    const lockPath = await writeLock(stateDirectory, await lockMetadata(stateDirectory, 2_147_483_647));
    const displacedPath = `${lockPath}.displaced`;

    await expect(
      acquireUsageEngineLock({
        afterRecoveredLockLinked: async (linkedPath) => {
          await rename(linkedPath, displacedPath);
          await writeFile(linkedPath, 'foreign\n', { mode: 0o600 });
        },
        databasePath: databasePathFor(stateDirectory),
        instanceId: OTHER_INSTANCE_ID,
        stateDirectory,
      }),
    ).rejects.toThrow('publication rollback could not be proven');

    expect(await readFile(lockPath, 'utf8')).toBe('foreign\n');
    await expect(Bun.file(displacedPath).exists()).resolves.toBe(true);
    const artifacts = await readdir(path.dirname(lockPath));
    expect(artifacts.filter((entry) => entry.endsWith('.claim'))).toHaveLength(1);
    expect(artifacts.filter((entry) => entry.endsWith('.intent'))).toHaveLength(0);
    expect(artifacts.filter((entry) => entry.endsWith('.tmp'))).toHaveLength(0);
    await expect(inspectUsageEngineLock(databasePathFor(stateDirectory))).resolves.toMatchObject({
      reason: 'Usage engine lock recovery is in progress and was not mutated.',
      state: 'unsafe',
    });
  });

  test('preserves the recovery claim when a foreign final appears after absence is proven', async () => {
    const stateDirectory = await createFixture();
    const lockPath = await writeLock(stateDirectory, await lockMetadata(stateDirectory, 2_147_483_647));
    const displacedPath = `${lockPath}.displaced`;

    await expect(
      acquireUsageEngineLock({
        afterPublishedLockRollbackAbsent: async (absentPath) => {
          await writeFile(absentPath, 'foreign\n', { mode: 0o600 });
        },
        afterRecoveredLockLinked: async (linkedPath) => {
          await rename(linkedPath, displacedPath);
          throw new Error('injected post-publication failure');
        },
        databasePath: databasePathFor(stateDirectory),
        instanceId: OTHER_INSTANCE_ID,
        stateDirectory,
      }),
    ).rejects.toThrow('rollback failed');

    expect(await readFile(lockPath, 'utf8')).toBe('foreign\n');
    await expect(Bun.file(displacedPath).exists()).resolves.toBe(true);
    const artifacts = await readdir(path.dirname(lockPath));
    expect(artifacts.filter((entry) => entry.endsWith('.claim'))).toHaveLength(1);
    expect(artifacts.filter((entry) => entry.endsWith('.intent'))).toHaveLength(0);
    expect(artifacts.filter((entry) => entry.endsWith('.tmp'))).toHaveLength(0);
  });

  test('preserves the recovery claim when rollback inspection fails with a non-absence error', async () => {
    const stateDirectory = await createFixture();
    const lockPath = await writeLock(stateDirectory, await lockMetadata(stateDirectory, 2_147_483_647));
    const displacedPath = `${lockPath}.displaced`;

    await expect(
      acquireUsageEngineLock({
        afterRecoveredLockLinked: async (linkedPath) => {
          await rename(linkedPath, displacedPath);
          throw new Error('injected post-publication failure');
        },
        beforePublishedLockRollbackInspection: () =>
          Promise.reject(Object.assign(new Error('injected I/O failure'), { code: 'EIO' })),
        databasePath: databasePathFor(stateDirectory),
        instanceId: OTHER_INSTANCE_ID,
        stateDirectory,
      }),
    ).rejects.toThrow('publication rollback could not be proven');

    await expect(Bun.file(lockPath).exists()).resolves.toBe(false);
    await expect(Bun.file(displacedPath).exists()).resolves.toBe(true);
    const artifacts = await readdir(path.dirname(lockPath));
    expect(artifacts.filter((entry) => entry.endsWith('.claim'))).toHaveLength(1);
    expect(artifacts.filter((entry) => entry.endsWith('.intent'))).toHaveLength(0);
    expect(artifacts.filter((entry) => entry.endsWith('.tmp'))).toHaveLength(0);
  });

  test('adopts a dead final-linked claim whose PID was reused', async () => {
    const stateDirectory = await createFixture();
    const lockPath = await writeLock(stateDirectory, await lockMetadata(stateDirectory, 2_147_483_647));
    const claimPath = recoveryClaimPathFor(lockPath, process.pid, '0');
    await link(lockPath, claimPath);

    const recovered = await acquireLock(stateDirectory, OTHER_INSTANCE_ID);

    await expect(Bun.file(claimPath).exists()).resolves.toBe(false);
    expect((await lstat(lockPath)).nlink).toBe(1);
    await recovered.release();
  });

  test('recovers a dead claim after the stale final was unlinked', async () => {
    const stateDirectory = await createFixture();
    const stalePid = 2_147_483_647;
    const rendezvous = await publishUsageEngineRendezvous({
      instanceId: INSTANCE_ID,
      port: 41_052,
      stateDirectory,
      targetId: targetIdFor(stateDirectory),
      token: TOKEN,
    });
    const lockPath = await writeLock(stateDirectory, await lockMetadata(stateDirectory, stalePid));
    const claimPath = recoveryClaimPathFor(lockPath, stalePid);
    await link(lockPath, claimPath);
    await unlink(lockPath);

    const recovered = await acquireLock(stateDirectory, OTHER_INSTANCE_ID);

    await expect(Bun.file(claimPath).exists()).resolves.toBe(false);
    await expect(Bun.file(rendezvous.path).exists()).resolves.toBe(false);
    await expect(Bun.file(lockPath).exists()).resolves.toBe(true);
    await recovered.release();
  });

  test('preserves a live recovery claim and reports it read-only', async () => {
    const stateDirectory = await createFixture();
    const lockPath = await writeLock(stateDirectory, await lockMetadata(stateDirectory, 2_147_483_647));
    const claimPath = recoveryClaimPathFor(lockPath, process.pid);
    await link(lockPath, claimPath);

    await expect(acquireLock(stateDirectory, OTHER_INSTANCE_ID)).rejects.toThrow(
      `recovery is owned by live PID ${process.pid}`,
    );
    await expect(Bun.file(lockPath).exists()).resolves.toBe(true);
    await expect(Bun.file(claimPath).exists()).resolves.toBe(true);

    await unlink(lockPath);
    await expect(acquireLock(stateDirectory, OTHER_INSTANCE_ID)).rejects.toThrow(
      `recovery is owned by live PID ${process.pid}`,
    );
    await expect(inspectUsageEngineLock(databasePathFor(stateDirectory))).resolves.toMatchObject({
      reason: 'Usage engine lock recovery is in progress and was not mutated.',
      state: 'unsafe',
    });
    await expect(Bun.file(claimPath).exists()).resolves.toBe(true);
  });

  test('revalidates stale rendezvous ownership and instance identity before recovery', async () => {
    const matchingDirectory = await createFixture();
    await publishUsageEngineRendezvous({
      instanceId: INSTANCE_ID,
      port: 41_052,
      stateDirectory: matchingDirectory,
      targetId: targetIdFor(matchingDirectory),
      token: TOKEN,
    });
    await writeLock(matchingDirectory, await lockMetadata(matchingDirectory, 2_147_483_647));
    const recovered = await acquireLock(matchingDirectory, OTHER_INSTANCE_ID);
    await expect(Bun.file(usageEngineRendezvousPath(matchingDirectory)).exists()).resolves.toBe(false);
    await recovered.release();
    await writeLock(matchingDirectory, {
      ...(await lockMetadata(matchingDirectory, 2_147_483_647)),
      instanceId: OTHER_INSTANCE_ID,
    });
    const recoveredAfterCrashBoundary = await acquireLock(matchingDirectory);
    await recoveredAfterCrashBoundary.release();

    const mismatchedDirectory = await createFixture();
    await publishUsageEngineRendezvous({
      instanceId: OTHER_INSTANCE_ID,
      port: 41_053,
      stateDirectory: mismatchedDirectory,
      targetId: targetIdFor(mismatchedDirectory),
      token: TOKEN,
    });
    const mismatchedLock = await writeLock(mismatchedDirectory, await lockMetadata(mismatchedDirectory, 2_147_483_647));
    await expect(acquireLock(mismatchedDirectory, OTHER_INSTANCE_ID)).rejects.toThrow(
      'stale lock and rendezvous identities differ and were preserved',
    );
    await expect(Bun.file(mismatchedLock).exists()).resolves.toBe(true);
    await expect(Bun.file(usageEngineRendezvousPath(mismatchedDirectory)).exists()).resolves.toBe(true);
  });

  test('recovers a stale lock whose rendezvous a previous-protocol engine published', async () => {
    // An engine from the previous release, killed while serving, leaves its own protocol version
    // in rendezvous.json beside a dead-PID lock; ownership, not the version, decides recovery.
    const stateDirectory = await createFixture();
    const rendezvousPath = await writeRendezvousDocument(
      stateDirectory,
      previousProtocolRendezvous(stateDirectory, INSTANCE_ID),
    );
    const lockPath = await writeLock(stateDirectory, await lockMetadata(stateDirectory, 2_147_483_647));

    const recovered = await acquireLock(stateDirectory, OTHER_INSTANCE_ID);

    await expect(Bun.file(rendezvousPath).exists()).resolves.toBe(false);
    expect(JSON.parse(await readFile(lockPath, 'utf8'))).toMatchObject({ instanceId: OTHER_INSTANCE_ID });
    await recovered.release();
  });

  test('preserves a previous-protocol stale rendezvous owned by another instance', async () => {
    const stateDirectory = await createFixture();
    const rendezvousPath = await writeRendezvousDocument(
      stateDirectory,
      previousProtocolRendezvous(stateDirectory, OTHER_INSTANCE_ID),
    );
    const lockPath = await writeLock(stateDirectory, await lockMetadata(stateDirectory, 2_147_483_647));
    const [lockBefore, rendezvousBefore] = await Promise.all([
      readFile(lockPath, 'utf8'),
      readFile(rendezvousPath, 'utf8'),
    ]);

    await expect(acquireLock(stateDirectory, OTHER_INSTANCE_ID)).rejects.toThrow(
      'stale lock and rendezvous identities differ and were preserved',
    );
    await expect(readFile(lockPath, 'utf8')).resolves.toBe(lockBefore);
    await expect(readFile(rendezvousPath, 'utf8')).resolves.toBe(rendezvousBefore);
  });

  test.each([
    ['is not JSON', (_stateDirectory: string) => '{"instanceId":'],
    [
      'carries a fractional protocol version',
      (stateDirectory: string) => ({
        ...previousProtocolRendezvous(stateDirectory, INSTANCE_ID),
        protocolVersion: 3.5,
      }),
    ],
    [
      'carries a zero protocol version',
      (stateDirectory: string) => ({ ...previousProtocolRendezvous(stateDirectory, INSTANCE_ID), protocolVersion: 0 }),
    ],
    [
      'carries a textual protocol version',
      (stateDirectory: string) => ({
        ...previousProtocolRendezvous(stateDirectory, INSTANCE_ID),
        protocolVersion: '3',
      }),
    ],
    [
      'carries an unknown field',
      (stateDirectory: string) => ({ ...previousProtocolRendezvous(stateDirectory, INSTANCE_ID), host: '127.0.0.1' }),
    ],
    [
      'carries a malformed token',
      (stateDirectory: string) => ({ ...previousProtocolRendezvous(stateDirectory, INSTANCE_ID), token: 'short' }),
    ],
  ])('preserves a stale rendezvous that %s and refuses recovery', async (_case, document) => {
    const stateDirectory = await createFixture();
    const rendezvousPath = await writeRendezvousDocument(stateDirectory, document(stateDirectory));
    const lockPath = await writeLock(stateDirectory, await lockMetadata(stateDirectory, 2_147_483_647));
    const [lockBefore, rendezvousBefore] = await Promise.all([
      readFile(lockPath, 'utf8'),
      readFile(rendezvousPath, 'utf8'),
    ]);

    await expect(acquireLock(stateDirectory, OTHER_INSTANCE_ID)).rejects.toThrow(
      'stale rendezvous ownership could not be validated and was preserved',
    );
    await expect(readFile(lockPath, 'utf8')).resolves.toBe(lockBefore);
    await expect(readFile(rendezvousPath, 'utf8')).resolves.toBe(rendezvousBefore);
  });

  test('repairs the exact interrupted rendezvous hard link before stale recovery', async () => {
    const stateDirectory = await createFixture();
    const stalePid = 2_147_483_647;
    const rendezvous = await publishUsageEngineRendezvous({
      instanceId: INSTANCE_ID,
      port: 41_052,
      stateDirectory,
      targetId: targetIdFor(stateDirectory),
      token: TOKEN,
    });
    const interruptedTemporaryPath = path.join(
      stateDirectory,
      `.rendezvous-${stalePid}-11111111-1111-4111-8111-111111111111.tmp`,
    );
    await link(rendezvous.path, interruptedTemporaryPath);
    await writeLock(stateDirectory, await lockMetadata(stateDirectory, stalePid));

    const recovered = await acquireLock(stateDirectory, OTHER_INSTANCE_ID);

    await expect(Bun.file(interruptedTemporaryPath).exists()).resolves.toBe(false);
    await expect(Bun.file(rendezvous.path).exists()).resolves.toBe(false);
    await recovered.release();
  });

  test('repairs the exact interrupted lock hard link before validating its owner', async () => {
    const stateDirectory = await createFixture();
    const first = await acquireLock(stateDirectory);
    const lockPath = usageEngineLockPath(databasePathFor(stateDirectory));
    const interruptedTemporaryPath = path.join(
      path.dirname(lockPath),
      `.ai-usage-engine-lock-${process.pid}-11111111-1111-4111-8111-111111111111.tmp`,
    );
    await link(lockPath, interruptedTemporaryPath);

    await expect(acquireLock(stateDirectory, OTHER_INSTANCE_ID)).rejects.toThrow(`owned by live PID ${process.pid}`);
    await expect(Bun.file(interruptedTemporaryPath).exists()).resolves.toBe(false);
    expect((await lstat(lockPath)).nlink).toBe(1);
    await first.release();
  });

  test('scavenges an old dead-owner prepublication lock temporary file', async () => {
    const stateDirectory = await createFixture();
    const databasePath = databasePathFor(stateDirectory);
    const databaseDirectory = path.dirname(databasePath);
    await mkdir(databaseDirectory, { mode: 0o700, recursive: true });
    const temporaryPath = path.join(
      databaseDirectory,
      '.ai-usage-engine-lock-2147483647-11111111-1111-4111-8111-111111111111.tmp',
    );
    await writeFile(temporaryPath, 'incomplete\n', { mode: 0o600 });
    const old = new Date(Date.now() - 60_000);
    await utimes(temporaryPath, old, old);

    const lock = await acquireLock(stateDirectory);

    await expect(Bun.file(temporaryPath).exists()).resolves.toBe(false);
    await lock.release();
  });

  describe('a lock temporary file that changes after the scavenger listed it', () => {
    const listedTemporary = async () => {
      const stateDirectory = await createFixture();
      const databaseDirectory = path.dirname(databasePathFor(stateDirectory));
      await mkdir(databaseDirectory, { mode: 0o700, recursive: true });
      const temporaryPath = path.join(
        databaseDirectory,
        `.ai-usage-engine-lock-${process.pid}-22222222-2222-4222-8222-222222222222.tmp`,
      );
      await writeFile(temporaryPath, 'published by a peer\n', { mode: 0o600 });
      return { stateDirectory, temporaryPath };
    };

    test('is a peer step when it is gone: a winner unlinks its temporary file after publication', async () => {
      const { stateDirectory, temporaryPath } = await listedTemporary();
      let removed = false;

      const lock = await acquireUsageEngineLock({
        afterLockTemporaryListed: async (listedPath) => {
          if (listedPath === temporaryPath && !removed) {
            removed = true;
            await unlink(listedPath);
          }
        },
        databasePath: databasePathFor(stateDirectory),
        instanceId: INSTANCE_ID,
        stateDirectory,
      });

      expect(removed).toBe(true);
      await lock.release();
    });

    test('stays refused and preserved when it is replaced by a symlink', async () => {
      const { stateDirectory, temporaryPath } = await listedTemporary();
      let replaced = false;

      const failure = await acquireUsageEngineLock({
        afterLockTemporaryListed: async (listedPath) => {
          if (listedPath === temporaryPath && !replaced) {
            replaced = true;
            await unlink(listedPath);
            await symlink(path.join(path.dirname(listedPath), 'elsewhere'), listedPath);
          }
        },
        databasePath: databasePathFor(stateDirectory),
        instanceId: INSTANCE_ID,
        stateDirectory,
      }).then(
        () => new Error('the acquisition resolved'),
        (error: unknown) => error,
      );

      expect(failure).not.toBeInstanceOf(UsageEngineWriterLockContendedError);
      expect(failure).toMatchObject({
        message: expect.stringContaining('lock temporary file was suspicious and preserved'),
      });
      expect((await lstat(temporaryPath)).isSymbolicLink()).toBe(true);
    });
  });

  test('preserves and rejects an orphan rendezvous without a lock', async () => {
    const stateDirectory = await createFixture();
    const rendezvous = await publishUsageEngineRendezvous({
      instanceId: INSTANCE_ID,
      port: 41_052,
      stateDirectory,
      targetId: targetIdFor(stateDirectory),
      token: TOKEN,
    });

    await expect(acquireLock(stateDirectory, OTHER_INSTANCE_ID)).rejects.toThrow('orphan rendezvous was preserved');
    await expect(Bun.file(rendezvous.path).exists()).resolves.toBe(true);
    await rendezvous.remove();
  });

  test('preserves malformed, symlinked, hard-linked, and permissive locks', async () => {
    const malformedDirectory = await createFixture();
    const malformedPath = await writeLock(malformedDirectory, { pid: 123 });
    await expect(acquireLock(malformedDirectory)).rejects.toThrow('invalid metadata and was preserved');
    await expect(Bun.file(malformedPath).exists()).resolves.toBe(true);

    const symlinkDirectory = await createFixture();
    const symlinkTarget = path.join(symlinkDirectory, 'foreign');
    await writeFile(symlinkTarget, 'foreign\n');
    const symlinkDatabasePath = databasePathFor(symlinkDirectory);
    await mkdir(path.dirname(symlinkDatabasePath), { mode: 0o700, recursive: true });
    await symlink(symlinkTarget, usageEngineLockPath(symlinkDatabasePath));
    await expect(acquireLock(symlinkDirectory)).rejects.toThrow('must not be a symlink');

    const permissiveDirectory = await createFixture();
    const permissivePath = await writeLock(permissiveDirectory, await lockMetadata(permissiveDirectory, 2_147_483_647));
    await chmod(permissivePath, 0o640);
    await expect(acquireLock(permissiveDirectory)).rejects.toThrow('owner-only and singly linked');

    const hardLinkedDirectory = await createFixture();
    const hardLinkedPath = await writeLock(hardLinkedDirectory, await lockMetadata(hardLinkedDirectory, 2_147_483_647));
    const hardLinkedAlias = `${hardLinkedPath}.alias`;
    await link(hardLinkedPath, hardLinkedAlias);
    await expect(acquireLock(hardLinkedDirectory)).rejects.toThrow('owner-only and singly linked');
    await expect(Bun.file(hardLinkedPath).exists()).resolves.toBe(true);
    await expect(Bun.file(hardLinkedAlias).exists()).resolves.toBe(true);
  });

  test('removes only the inode acquired by this process during release', async () => {
    const stateDirectory = await createFixture();
    const lock = await acquireLock(stateDirectory);
    const lockPath = usageEngineLockPath(databasePathFor(stateDirectory));
    const oldPath = `${lockPath}.old`;
    await rename(lockPath, oldPath);
    await writeFile(lockPath, 'foreign\n', { mode: 0o600 });

    await expect(lock.release()).rejects.toThrow('changed before release');

    expect(await readFile(lockPath, 'utf8')).toBe('foreign\n');
    await expect(Bun.file(oldPath).exists()).resolves.toBe(true);
  });

  test('inspects absent, live, stale, and unsafe locks without creating or recovering them', async () => {
    const fixture = await createFixture();
    const absentDatabasePath = path.join(fixture, 'absent-store', 'usage.sqlite');
    await expect(inspectUsageEngineLock(absentDatabasePath)).resolves.toMatchObject({ state: 'absent' });
    await expect(Bun.file(path.dirname(absentDatabasePath)).exists()).resolves.toBe(false);

    const liveDirectory = path.join(fixture, 'live-state');
    const live = await acquireLock(liveDirectory);
    await expect(inspectUsageEngineLock(databasePathFor(liveDirectory))).resolves.toMatchObject({
      pid: process.pid,
      state: 'live',
    });
    await live.release();

    const staleDirectory = path.join(fixture, 'stale-state');
    await mkdir(staleDirectory, { mode: 0o700 });
    const stalePath = await writeLock(staleDirectory, await lockMetadata(staleDirectory, 2_147_483_647));
    await expect(inspectUsageEngineLock(databasePathFor(staleDirectory))).resolves.toMatchObject({ state: 'stale' });
    await expect(Bun.file(stalePath).exists()).resolves.toBe(true);

    const unsafeDirectory = path.join(fixture, 'unsafe-state');
    await mkdir(unsafeDirectory, { mode: 0o700 });
    const unsafePath = await writeLock(unsafeDirectory, { pid: 123 });
    await expect(inspectUsageEngineLock(databasePathFor(unsafeDirectory))).resolves.toMatchObject({ state: 'unsafe' });
    await expect(Bun.file(unsafePath).exists()).resolves.toBe(true);
  });
});
