import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';
import { createCuratedPath, FIXTURE_GIT_ENVIRONMENT } from '@ai-usage/local-machine/testing/curated-path';
import { seedHarnessHome } from '@ai-usage/local-machine/testing/harness-home';
import { USAGE_ENGINE_PROTOCOL_VERSION } from '@ai-usage/usage-engine-control';
import {
  isUsageStoreErrorReason,
  queryCurrentServedReportRevision,
  queryReportRows,
} from '@ai-usage/usage-store/reader';
import { Effect } from 'effect';

/**
 * Crash nets for the foreground engine (`once run-all-enabled`) over a seeded Codex and Claude home:
 * a run killed at random points, and a run whose writes hit the file-size limit (disk full), must
 * leave a store that reopens intact and that the next run completes. Delays come from a seeded
 * PRNG; a failure names the seed and the delays, so the same kill points can be replayed.
 */

const repositoryRoot = path.resolve(import.meta.dir, '../../..');
const mainPath = path.join(repositoryRoot, 'apps/usage-engine/src/main.ts');
const MACHINE = { id: 'crash-recovery-machine', label: 'Crash recovery machine' };
const KILL_SEED = 142;
const KILL_COUNT = 8;
const CODEX_SESSIONS = 120;
const GROWN_CODEX_SESSIONS = 420;
const FILE_SIZE_MARGIN_BYTES = 64 * 1024;
const LIMITED_RUN_BOUND_MS = 60_000;
const RUN_BOUND_MS = 60_000;
const cleanupTasks: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanupTasks.splice(0).reverse()) {
    await cleanup();
  }
});

// biome-ignore-start lint/suspicious/noBitwiseOperators: mulberry32 is defined by 32-bit integer arithmetic.
const mulberry32 = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
};
// biome-ignore-end lint/suspicious/noBitwiseOperators: end of mulberry32.

interface EngineHome {
  readonly databasePath: string;
  readonly env: Record<string, string>;
  readonly home: string;
  readonly root: string;
}

const temporaryRoot = async (label: string): Promise<string> => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), `plan142-${label}-`)));
  cleanupTasks.push(async () => {
    await rm(root, { force: true, recursive: true });
  });
  return root;
};

/** A seeded Codex and Claude home with a fixed machine identity, so two copies key rows alike. */
const seedHome = async (home: string, codexSessionCount: number): Promise<void> => {
  await mkdir(home, { mode: 0o700, recursive: true });
  await seedHarnessHome(home, { codexSessionCount, harnesses: ['claude', 'codex'] });
  await mkdir(path.join(home, '.config', 'ai-usage'), { mode: 0o700, recursive: true });
  await writeFile(path.join(home, '.config', 'ai-usage', 'machine.json'), `${JSON.stringify(MACHINE)}\n`, {
    mode: 0o600,
  });
};

/** The engine environment for a home under `root`: disposable store, curated PATH, no global git config. */
const engineHome = async (root: string): Promise<EngineHome> => {
  const home = path.join(root, 'home');
  const temporary = path.join(root, 'temporary');
  await mkdir(temporary, { mode: 0o700, recursive: true });
  const databasePath = path.join(root, 'store', 'usage.sqlite');
  return {
    databasePath,
    env: {
      ...FIXTURE_GIT_ENVIRONMENT,
      AI_USAGE_DATABASE_PATH: databasePath,
      AI_USAGE_ENGINE_STATE_DIR: path.join(root, 'state'),
      AI_USAGE_HOME: home,
      AI_USAGE_LOG_DIR: path.join(root, 'logs'),
      AI_USAGE_ROOT_DIR: root,
      AI_USAGE_TEMP_ROOT: temporary,
      CODEX_HOME: path.join(home, '.codex'),
      HOME: home,
      NODE_ENV: 'test',
      NO_COLOR: '1',
      PATH: await createCuratedPath(root),
      TMPDIR: temporary,
      XDG_CACHE_HOME: path.join(home, '.cache'),
      XDG_CONFIG_HOME: path.join(home, '.config'),
      XDG_DATA_HOME: path.join(home, '.local', 'share'),
      XDG_STATE_HOME: path.join(home, '.local', 'state'),
    },
    home,
    root,
  };
};

const RUN_ALL_REQUEST = JSON.stringify({
  command: { command: 'run-all-enabled' },
  commandId: 'crash-recovery-run-all',
  protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
});

interface RunOutcome {
  readonly durationMs: number;
  readonly exitCode: number | null;
  readonly signalCode: string | null;
  readonly stderr: string;
}

/** Runs `once run-all-enabled`, optionally through `sh -c <prefix>; exec …`, killing it after `killAfterMs`. */
const runAllEnabled = async (
  engine: EngineHome,
  options: { readonly killAfterMs?: number; readonly shellPrefix?: string } = {},
): Promise<RunOutcome> => {
  const command = [process.execPath, '--no-env-file', mainPath, 'once', RUN_ALL_REQUEST];
  const argv =
    options.shellPrefix === undefined
      ? command
      : ['sh', '-c', `${options.shellPrefix}; exec "$@"`, 'crash-recovery', ...command];
  const startedAt = performance.now();
  const child = Bun.spawn(argv, { cwd: engine.root, env: engine.env, stderr: 'pipe', stdout: 'ignore' });
  const stderr = new Response(child.stderr).text();
  const killer =
    options.killAfterMs === undefined ? undefined : setTimeout(() => child.kill('SIGKILL'), options.killAfterMs);
  const bound = setTimeout(() => child.kill('SIGKILL'), RUN_BOUND_MS);
  try {
    await child.exited;
  } finally {
    clearTimeout(killer);
    clearTimeout(bound);
  }
  return {
    durationMs: performance.now() - startedAt,
    exitCode: child.exitCode,
    signalCode: child.signalCode === null ? null : String(child.signalCode),
    stderr: await stderr,
  };
};

const integrityCheck = (databasePath: string): string => {
  const database = new Database(databasePath, { readonly: true });
  try {
    const rows = database.query('PRAGMA integrity_check').all() as Array<{ integrity_check: string }>;
    return rows.map((row) => row.integrity_check).join('\n');
  } finally {
    database.close();
  }
};

const storedRowKeys = async (databasePath: string): Promise<{ keys: string[]; skipped: number }> => {
  const result = await Effect.runPromise(queryReportRows({ dbPath: databasePath }));
  return {
    keys: result.rows
      .map(({ source }) => `${source.machineId}:${source.harnessKey}:${source.sourceSessionId ?? source.sourcePath}`)
      .sort(),
    skipped: result.skipped,
  };
};

const servedRevision = async (databasePath: string) =>
  await Effect.runPromise(queryCurrentServedReportRevision({ dbPath: databasePath }));

const fileSize = async (file: string): Promise<number> => {
  try {
    return (await stat(file)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return 0;
    }
    throw error;
  }
};

/**
 * Bytes per `ulimit -f` unit in this `sh`: POSIX shells count 512-byte blocks, bash outside POSIX
 * mode 1024. Measured by letting the limit cut one oversized write short.
 */
const ulimitUnitBytes = async (engine: EngineHome): Promise<number> => {
  const probe = path.join(engine.root, 'ulimit-probe');
  const child = Bun.spawn(
    [
      'sh',
      '-c',
      `trap '' XFSZ; ulimit -f 4; exec bun -e "require('node:fs').writeFileSync(process.argv[1], Buffer.alloc(16384))" "$0"`,
      probe,
    ],
    { env: engine.env, stderr: 'ignore', stdout: 'ignore' },
  );
  await child.exited;
  const written = await fileSize(probe);
  if (written !== 2048 && written !== 4096) {
    throw new Error(`ulimit -f 4 let ${written} bytes through; expected 2048 or 4096`);
  }
  return written / 4;
};

const DIAGNOSTIC_LINE = /^usage-engine startupFailureKind=(\S+)(?: startupPhase=(\S+))?(?: startupReason=(\S+))?$/;

/** The engine's one machine-readable failure line: its kind, and whether its reason (if any) is a closed store reason. */
const commandFailureDiagnostic = (stderr: string) => {
  const lines = stderr.split('\n').filter((line) => line.startsWith('usage-engine startupFailureKind='));
  const match = DIAGNOSTIC_LINE.exec(lines[0] ?? '');
  const reason = match?.[3];
  return {
    kind: match?.[2] === undefined ? match?.[1] : `${match[1]} startupPhase=${match[2]}`,
    lines: lines.length,
    reasonIsClosed: reason === undefined || isUsageStoreErrorReason(reason),
  };
};

/** Beyond the PID range of every host: no process has it. */
const KILLED_START_PID = 2_147_483_646;
const WRITER_LOCK_FILE_PATTERN = /\.(engine\.lock|claim|intent|tmp)$/;

/**
 * Leaves, beside a store a run completed, what a start killed during writer-lock recovery leaves: a stale lock of a dead
 * engine, plus the killed start's acquisition intent, or the stale lock moved into its recovery claim (killed after it
 * removed the stale lock). The killed start's files carry a creation time ahead of the clock, so they read as young
 * however slow the run. Returns the planted names.
 */
const plantKilledLockRecovery = async (
  engine: EngineHome,
  state: 'an acquisition intent beside a stale lock' | 'the stale lock moved into a recovery claim',
): Promise<string[]> => {
  const databasePath = await realpath(engine.databasePath);
  const storeDirectory = path.dirname(databasePath);
  const lockPath = `${databasePath}.engine.lock`;
  const staleLock = {
    createdAt: new Date().toISOString(),
    databasePath,
    hostname: hostname(),
    instanceId: randomUUID(),
    ownerId: randomUUID(),
    pid: KILLED_START_PID,
    processStartTimeTicks: null,
    stateDirectory: await realpath(engine.env.AI_USAGE_ENGINE_STATE_DIR as string),
    version: 1,
  };
  await writeFile(lockPath, `${JSON.stringify(staleLock)}\n`, { flag: 'wx', mode: 0o600 });
  const scopeKey = createHash('sha256').update(lockPath, 'utf8').digest('hex').slice(0, 16);
  const owner = `${KILLED_START_PID}-none-${Date.now() + 60_000}-${randomUUID()}`;
  if (state === 'an acquisition intent beside a stale lock') {
    await writeFile(path.join(storeDirectory, `.ai-usage-engine-acquire-${scopeKey}-${owner}.intent`), '', {
      flag: 'wx',
      mode: 0o600,
    });
  } else {
    await rename(lockPath, path.join(storeDirectory, `.ai-usage-engine-recovery-${scopeKey}-${owner}.claim`));
  }
  return (await readdir(storeDirectory)).filter((entry) => WRITER_LOCK_FILE_PATTERN.test(entry)).sort();
};

describe('usage engine crash recovery', () => {
  test(
    'a run killed at seeded points leaves a store the next run completes, matching an uninterrupted run',
    async () => {
      const interrupted = await engineHome(await temporaryRoot('crash-killed'));
      const reference = await engineHome(await temporaryRoot('crash-reference'));
      await seedHome(interrupted.home, CODEX_SESSIONS);
      await cp(interrupted.home, reference.home, { recursive: true });

      const uninterrupted = await runAllEnabled(reference);
      expect({
        exitCode: uninterrupted.exitCode,
        stderr: uninterrupted.exitCode === 0 ? '' : uninterrupted.stderr,
      }).toEqual({
        exitCode: 0,
        stderr: '',
      });
      const random = mulberry32(KILL_SEED);
      const delays = Array.from({ length: KILL_COUNT }, () => Math.round(random() * uninterrupted.durationMs));
      const kills: string[] = [];
      let killed = 0;
      for (const delay of delays) {
        const outcome = await runAllEnabled(interrupted, { killAfterMs: delay });
        kills.push(`${delay} ms → ${outcome.signalCode ?? `exit ${outcome.exitCode}`}`);
        killed += outcome.signalCode === 'SIGKILL' ? 1 : 0;
      }
      const replay = `seed ${KILL_SEED}, reference run ${Math.round(uninterrupted.durationMs)} ms, kills: ${kills.join(', ')}`;
      // Without one run actually killed mid-way, the recovery below would prove nothing.
      expect({ killed: killed > 0, replay }).toEqual({ killed: true, replay });

      const final = await runAllEnabled(interrupted);
      expect({ exitCode: final.exitCode, replay }).toEqual({ exitCode: 0, replay });
      const recovered = await storedRowKeys(interrupted.databasePath);
      const expected = await storedRowKeys(reference.databasePath);
      expect({ ...recovered, replay }).toEqual({ ...expected, replay });
      expect(recovered.skipped).toBe(0);
      expect(recovered.keys.length).toBeGreaterThanOrEqual(CODEX_SESSIONS);
      expect((await servedRevision(interrupted.databasePath)).revision).toEqual(expect.any(String));
      expect({ integrity: integrityCheck(interrupted.databasePath), replay }).toEqual({ integrity: 'ok', replay });
    },
    { timeout: 120_000 },
  );

  test(
    'a run right after a start was killed during writer-lock recovery completes, matching an uninterrupted run',
    async () => {
      const reference = await engineHome(await temporaryRoot('lock-reference'));
      await seedHome(reference.home, CODEX_SESSIONS);
      const interruptedStates = [
        'an acquisition intent beside a stale lock',
        'the stale lock moved into a recovery claim',
      ] as const;
      const engines = await Promise.all(
        interruptedStates.map(async (state) => {
          const engine = await engineHome(await temporaryRoot('lock-killed'));
          await cp(reference.home, engine.home, { recursive: true });
          return { engine, state };
        }),
      );
      expect((await runAllEnabled(reference)).exitCode).toBe(0);
      const expected = await storedRowKeys(reference.databasePath);

      for (const { engine, state } of engines) {
        expect({ first: (await runAllEnabled(engine)).exitCode, state }).toEqual({ first: 0, state });
        const planted = await plantKilledLockRecovery(engine, state);
        // No wait: the killed start's files are as young as they get when the next run starts.
        const next = await runAllEnabled(engine);
        expect({ exitCode: next.exitCode, planted, state, stderr: next.exitCode === 0 ? '' : next.stderr }).toEqual({
          exitCode: 0,
          planted,
          state,
          stderr: '',
        });
        expect({ ...(await storedRowKeys(engine.databasePath)), state }).toEqual({ ...expected, state });
        expect({ integrity: integrityCheck(engine.databasePath), state }).toEqual({ integrity: 'ok', state });
        const leftovers = (await readdir(path.dirname(engine.databasePath))).filter((entry) =>
          WRITER_LOCK_FILE_PATTERN.test(entry),
        );
        expect({ leftovers, state }).toEqual({ leftovers: [], state });
      }
    },
    { timeout: 120_000 },
  );

  test(
    'a run whose writes cross the file-size limit fails, and the store reopens intact and completes next',
    async () => {
      const engine = await engineHome(await temporaryRoot('crash-disk-full'));
      await seedHome(engine.home, CODEX_SESSIONS);
      expect((await runAllEnabled(engine)).exitCode).toBe(0);
      const recorded = await servedRevision(engine.databasePath);
      const storeBytes = await fileSize(engine.databasePath);
      const walBytes = await fileSize(`${engine.databasePath}-wal`);
      const limitBytes = Math.ceil((Math.max(storeBytes, walBytes) + FILE_SIZE_MARGIN_BYTES) / 1024) * 1024;
      const unitBytes = await ulimitUnitBytes(engine);

      // The added sessions write far more than four times the margin: each stored row is several KiB.
      await seedHome(engine.home, GROWN_CODEX_SESSIONS);
      const limited = await runAllEnabled(engine, {
        shellPrefix: `trap '' XFSZ; ulimit -f ${limitBytes / unitBytes}`,
      });
      const limitReport = `limit ${limitBytes} bytes (store ${storeBytes}, wal ${walBytes}), exit ${limited.exitCode}, signal ${limited.signalCode}, ${Math.round(limited.durationMs)} ms`;
      if (limited.exitCode === 0) {
        throw new Error(`The file-size limit was not crossed (${limitReport}); grow the history further.`);
      }
      expect({ failedInTime: limited.durationMs < LIMITED_RUN_BOUND_MS, limitReport }).toEqual({
        failedInTime: true,
        limitReport,
      });
      // The runtime started; the limit is crossed while the command runs or while it releases the store.
      const diagnostic = commandFailureDiagnostic(limited.stderr);
      expect({ diagnostic, limitReport }).toEqual({
        diagnostic: { kind: 'command-failure', lines: 1, reasonIsClosed: true },
        limitReport,
      });

      expect(integrityCheck(engine.databasePath)).toBe('ok');
      const afterFailure = await servedRevision(engine.databasePath);
      if (afterFailure.revision !== recorded.revision) {
        expect(afterFailure.rowCount).toBeGreaterThanOrEqual(recorded.rowCount);
      }
      const rerun = await runAllEnabled(engine);
      expect({ exitCode: rerun.exitCode, limitReport }).toEqual({ exitCode: 0, limitReport });
      const grown = await storedRowKeys(engine.databasePath);
      expect(grown.skipped).toBe(0);
      expect(grown.keys).toContain(
        `${MACHINE.id}:codex:codex-extra-025-${String(GROWN_CODEX_SESSIONS - 1).padStart(3, '0')}`,
      );
      const served = await servedRevision(engine.databasePath);
      expect(served.revision).not.toBe(recorded.revision);
      expect(served.rowCount).toBeGreaterThan(recorded.rowCount);
    },
    { timeout: 120_000 },
  );
});
