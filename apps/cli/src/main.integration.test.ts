import { expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';
import type { WideEventSnapshot } from '@ai-usage/effect-runtime';
import { isProviderStatusDataset, type ProviderStatusDataset } from '@ai-usage/report-core/provider-status';
import {
  createUsageSnapshot,
  parseUsageSnapshot,
  serializeUsageSnapshot,
  snapshotPlatform,
  USAGE_SNAPSHOT_SCHEMA_VERSION,
} from '@ai-usage/report-core/snapshot';
import { createUsageEngineControlClient } from '@ai-usage/usage-engine-control/client';
import { loadUsageEngineRendezvous } from '@ai-usage/usage-engine-control/node';
import { importProviderQuotaBatch, updateUsageMachineLabel } from '@ai-usage/usage-store/testing';
import { Effect } from 'effect';
import { type CliRunResult, type RunningCli, withCliSandbox } from './test-support/run-cli';

const CODEX_REFRESH_FAILED_WARNING =
  '! codex: Codex quota refresh failed; the last successful history remains available.';

type StoredWideEvent = Omit<WideEventSnapshot, 'resource' | 'schemaVersion'> &
  (
    | { readonly resource?: never; readonly schemaVersion: 1 }
    | { readonly resource: WideEventSnapshot['resource']; readonly schemaVersion: 2 }
  );

const codexHistory =
  JSON.stringify({
    timestamp: '2026-01-01T00:00:00.000Z',
    type: 'session_meta',
    payload: { cwd: '/work/fixture-project', id: 'fixture-thread' },
  }) +
  `\n${JSON.stringify({
    timestamp: '2026-01-01T00:04:00.000Z',
    payload: {
      info: { total_token_usage: { cached_input_tokens: 2, input_tokens: 12, output_tokens: 18, total_tokens: 30 } },
      type: 'token_count',
    },
  })}\n`;

const PROCESS_INTEGRATION_TEST_TIMEOUT_MS = 20_000;
const DAEMON_INTEGRATION_TEST_TIMEOUT_MS = 40_000;
const usageEngineMainPath = path.resolve(import.meta.dir, '../../usage-engine/src/main.ts');

const spawnUsageEngineDaemon = (root: string, environment: Readonly<Record<string, string>>) => {
  const child = Bun.spawn([process.execPath, '--no-env-file', usageEngineMainPath, 'serve', '--port', '0'], {
    cwd: root,
    env: environment,
    stderr: 'pipe',
    stdout: 'pipe',
  });
  return {
    child,
    stderr: new Response(child.stderr).text(),
    stdout: new Response(child.stdout).text(),
  };
};

const waitForUsageEngineDaemon = async (
  daemon: ReturnType<typeof spawnUsageEngineDaemon>,
  rendezvousPath: string,
): Promise<void> => {
  const deadline = Date.now() + PROCESS_INTEGRATION_TEST_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (daemon.child.exitCode !== null) {
      throw new Error(`Usage engine daemon exited before readiness: ${await daemon.stderr}`);
    }
    try {
      await loadUsageEngineRendezvous(rendezvousPath);
      return;
    } catch {
      await Bun.sleep(10);
    }
  }
  throw new Error('Timed out waiting for the usage engine daemon.');
};

const stopUsageEngineDaemon = async (daemon: ReturnType<typeof spawnUsageEngineDaemon>): Promise<number> => {
  if (daemon.child.exitCode === null) {
    daemon.child.kill('SIGTERM');
  }
  const exitCode = await daemon.child.exited;
  await Promise.all([daemon.stderr, daemon.stdout]);
  return exitCode;
};

const errorCode = (error: unknown): string | undefined =>
  typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;

/**
 * The sandbox's curated PATH behind a directory of fake binaries. Never the host PATH: the engine a
 * test starts must not find the operator's `gh`, `acli`, `opencode`, `claude` or `codex`.
 */
const curatedPathWith = (binaryDirectory: string, environment: Readonly<Record<string, string>>): string => {
  const curatedPath = environment.PATH;
  if (curatedPath === undefined) {
    throw new Error('The CLI sandbox environment carries no curated PATH.');
  }
  return `${binaryDirectory}:${curatedPath}`;
};

/**
 * The absolute host path of a command the curated PATH leaves out, for a fake binary that needs it.
 * Resolved from the test process, so the sandboxed engine still cannot find it by name.
 */
const hostCommandPath = (command: string): string => {
  const target = Bun.which(command);
  if (target === null) {
    throw new Error(`A fake binary needs \`${command}\` on the host PATH, and it is not there.`);
  }
  return target;
};

/**
 * A `codex app-server` that never answers. It records its parent (the engine that spawned it) and
 * its own pid, then blocks well past the engine's quota read timeout. The engine only spawns it from
 * inside an active `collect-fresh-quota` command, after taking its writer lease, so the marker
 * appearing is the moment the CLI is held mid-command.
 */
const unansweredCodexAppServer = (
  markerPath: string,
  commands: { readonly mv: string; readonly sleep: string } = {
    mv: hostCommandPath('mv'),
    sleep: hostCommandPath('sleep'),
  },
): string =>
  `#!/bin/sh\nprintf '%s %s\\n' "$PPID" "$$" > "${markerPath}.tmp"\n"${commands.mv}" "${markerPath}.tmp" "${markerPath}"\nexec "${commands.sleep}" 30\n`;

interface HeldProvider {
  readonly enginePid: number;
  readonly providerPid: number;
}

const MARKER_PIDS_PATTERN = /^(\d+) (\d+)\n$/;

const waitForHeldProvider = async (markerPath: string, cli: RunningCli): Promise<HeldProvider> => {
  let cliExitCode: number | undefined;
  cli.exited.then(
    (exitCode) => {
      cliExitCode = exitCode;
    },
    () => undefined,
  );
  const deadline = Date.now() + PROCESS_INTEGRATION_TEST_TIMEOUT_MS / 2;
  while (Date.now() < deadline) {
    const marker = await readFile(markerPath, 'utf8').catch((error: unknown) => {
      if (errorCode(error) === 'ENOENT') {
        return;
      }
      throw error;
    });
    if (marker !== undefined) {
      const pids = MARKER_PIDS_PATTERN.exec(marker);
      if (pids?.[1] === undefined || pids[2] === undefined) {
        throw new Error(`The held provider wrote a malformed marker: ${JSON.stringify(marker)}`);
      }
      return { enginePid: Number(pids[1]), providerPid: Number(pids[2]) };
    }
    if (cliExitCode !== undefined) {
      throw new Error(`The CLI exited ${cliExitCode} before its engine reached the held provider.`);
    }
    await Bun.sleep(10);
  }
  throw new Error('Timed out waiting for the foreground engine to reach the held provider.');
};

const processExists = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (errorCode(error) === 'ESRCH') {
      return false;
    }
    throw error;
  }
};

/** The engine's cross-process coordination files in its state directory: writer leases and rendezvous. */
const engineCoordinationFiles = async (stateDirectory: string): Promise<string[]> =>
  (await readdir(stateDirectory)).filter((name) => name.endsWith('.engine.lock') || name === 'rendezvous.json').sort();

const PROC_PID_PATTERN = /^\d+$/;

/** Every live process whose environment carries `entry`, read from Linux procfs. */
const processesCarryingEnvironmentEntry = async (entry: string): Promise<number[]> => {
  const pids = (await readdir('/proc')).filter((name) => PROC_PID_PATTERN.test(name));
  const carriers = await Promise.all(
    pids.map(async (pid) => {
      try {
        return (await readFile(path.join('/proc', pid, 'environ'), 'utf8')).split('\0').includes(entry)
          ? [Number(pid)]
          : [];
      } catch (error) {
        // Another user's process, or one that exited between the listing and the read.
        if (['EACCES', 'ENOENT', 'EPERM', 'ESRCH'].includes(errorCode(error) ?? '')) {
          return [];
        }
        throw error;
      }
    }),
  );
  return carriers.flat();
};

const parseWideEventLines = (body: string): StoredWideEvent[] =>
  body
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as StoredWideEvent);

const readWideEvents = async (directory: string): Promise<StoredWideEvent[]> => {
  const files = (await readdir(directory)).filter((name) => name.endsWith('.ndjson'));
  const bodies = await Promise.all(files.map((name) => readFile(path.join(directory, name), 'utf8')));
  return bodies.flatMap(parseWideEventLines);
};

test('the unanswered app-server fake still writes its marker when its host commands sit under a path with a space', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ai-usage-cli-fake-'));
  try {
    const toolDirectory = path.join(root, 'host tools');
    await mkdir(toolDirectory);
    const commands = { mv: path.join(toolDirectory, 'mv'), sleep: path.join(toolDirectory, 'sleep') };
    await symlink(hostCommandPath('mv'), commands.mv);
    await symlink(hostCommandPath('sleep'), commands.sleep);
    const markerPath = path.join(root, 'held');
    const scriptPath = path.join(root, 'codex');
    await writeFile(scriptPath, unansweredCodexAppServer(markerPath, commands));
    await chmod(scriptPath, 0o700);
    const fake = Bun.spawn([scriptPath], { stderr: 'ignore', stdout: 'ignore' });
    try {
      const deadline = Date.now() + 5000;
      while (!(await Bun.file(markerPath).exists()) && fake.exitCode === null && Date.now() < deadline) {
        await Bun.sleep(10);
      }
      expect({ exited: fake.exitCode, marker: await Bun.file(markerPath).exists() }).toEqual({
        exited: null,
        marker: true,
      });
    } finally {
      fake.kill('SIGKILL');
      await fake.exited;
    }
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test('wide-event analysis helper accepts historical schema v1 and current schema v2', () => {
  const common = {
    annotations: {},
    boundary: 'fixture.boundary',
    durationMs: 1,
    emittedAt: '2026-07-22T00:00:00.001Z',
    error: null,
    event: 'wide-event' as const,
    eventId: 'fixture-event',
    outcome: 'success' as const,
    services: [],
    spanId: 'span',
    startedAt: '2026-07-22T00:00:00.000Z',
    traceId: 'trace',
  };
  const records = parseWideEventLines(
    `${JSON.stringify({ ...common, schemaVersion: 1 })}\n${JSON.stringify({
      ...common,
      resource: {
        instanceId: 'fixture-instance',
        runtimeMode: 'test',
        serviceName: 'ai-usage',
        serviceVersion: '0.1.0-test',
        surface: 'cli',
      },
      schemaVersion: 2,
    })}\n`,
  );

  expect(records.map(({ schemaVersion }) => schemaVersion)).toEqual([1, 2]);
  expect(records[0]?.resource).toBeUndefined();
  expect(records[1]?.resource?.surface).toBe('cli');
});

test(
  'runs stateful machine and snapshot commands in an isolated profile',
  async () => {
    await withCliSandbox(async ({ root, runCli }) => {
      const first = await runCli(['machine']);
      const second = await runCli(['machine']);
      if (first.exitCode !== 0) {
        throw new Error(`Initial machine lookup failed: ${first.stderr}`);
      }
      expect(first.exitCode).toBe(0);
      expect(first.stdout).toBe(second.stdout);
      const labelled = await runCli(['machine', 'set-label', 'Fixture Machine']);
      expect(labelled.exitCode).toBe(0);
      expect(labelled.stdout).toContain('Fixture Machine');
      const renamed = await runCli(['machine']);
      expect(renamed.stdout).toBe(labelled.stdout);

      const home = path.join(root, 'profile');
      await mkdir(path.join(home, '.codex', 'sessions', '2026', '01', '01'), { recursive: true });
      await writeFile(path.join(home, '.codex', 'sessions', '2026', '01', '01', 'fixture.jsonl'), codexHistory);
      const snapshotPath = path.join(root, 'snapshot.json');
      const snapshot = await runCli(['snapshot', '--no-cursor', '--out', snapshotPath]);
      expect(snapshot.exitCode).toBe(0);
      expect(snapshot.stdout).toContain(snapshotPath);
      const written = parseUsageSnapshot(await readFile(snapshotPath, 'utf8'));
      expect(written.rows).toHaveLength(1);
      // The CLI process reads the host facts; report-core only records them.
      expect(written.source).toMatchObject({ hostname: hostname(), platform: snapshotPlatform(process.platform) });
    });
  },
  PROCESS_INTEGRATION_TEST_TIMEOUT_MS,
);

test(
  'keeps stored outputs byte-identical and fresh daemon/foreground rows identical under concurrency',
  async () => {
    await withCliSandbox(async ({ environment, root, runCli }) => {
      const home = path.join(root, 'profile');
      await mkdir(path.join(home, '.codex', 'sessions', '2026', '01', '01'), { recursive: true });
      await writeFile(path.join(home, '.codex', 'sessions', '2026', '01', '01', 'fixture.jsonl'), codexHistory);
      const selection = ['--harness', 'codex', '--no-cursor', '--no-color'];
      const initial = await runCli([...selection, '--json']);
      expect(initial.exitCode).toBe(0);

      const formats = [[], ['--json'], ['--csv'], ['--payload-json']];
      const rendezvousPath = path.join(root, 'state', 'rendezvous.json');
      const daemon = spawnUsageEngineDaemon(root, environment);
      let expected: Awaited<ReturnType<typeof runCli>>[] = [];
      try {
        await waitForUsageEngineDaemon(daemon, rendezvousPath);
        const daemonFresh = await runCli([...selection, '--json']);
        if (daemonFresh.exitCode !== 0) {
          const rendezvous = await loadUsageEngineRendezvous(rendezvousPath);
          const daemonStatus = await createUsageEngineControlClient({
            resolveRendezvous: () => Promise.resolve(rendezvous),
          }).getStatus();
          await stopUsageEngineDaemon(daemon);
          throw new Error(
            `Daemon fresh report failed: ${daemonFresh.stderr}\nDaemon status:\n${JSON.stringify(daemonStatus)}\nEngine diagnostics:\n${await daemon.stderr}`,
          );
        }
        expect(daemonFresh).toMatchObject({
          exitCode: 0,
          stderr: initial.stderr,
          stdout: initial.stdout,
        });

        const concurrent = await Promise.all([runCli([...selection, '--json']), runCli([...selection, '--json'])]);
        expect(concurrent.map(({ exitCode }) => exitCode)).toEqual([0, 0]);
        expect(concurrent.map(({ stdout }) => stdout)).toEqual([initial.stdout, initial.stdout]);
        expect(concurrent.map(({ stderr }) => stderr)).toEqual([initial.stderr, initial.stderr]);
        await expect(Bun.file(rendezvousPath).exists()).resolves.toBe(true);

        expected = await Promise.all(
          formats.map(async (format) => await runCli([...selection, '--stored', ...format])),
        );
        expect(expected.every(({ exitCode }) => exitCode === 0)).toBe(true);
        expect(expected.every(({ stderr }) => stderr === '')).toBe(true);
      } finally {
        expect(await stopUsageEngineDaemon(daemon)).toBe(0);
      }

      const stopped = await Promise.all(
        formats.map(async (format) => await runCli([...selection, '--stored', ...format])),
      );
      expect(stopped.map(({ stdout }) => stdout)).toEqual(expected.map(({ stdout }) => stdout));
      expect(stopped.map(({ stderr }) => stderr)).toEqual(expected.map(({ stderr }) => stderr));
      await expect(Bun.file(rendezvousPath).exists()).resolves.toBe(false);
    });
  },
  DAEMON_INTEGRATION_TEST_TIMEOUT_MS,
);

test('fails an empty stored read without starting an engine and can then publish foreground', async () => {
  await withCliSandbox(async ({ root, runCli }) => {
    const databasePath = path.join(root, 'store', 'usage.sqlite');
    const rendezvousPath = path.join(root, 'state', 'rendezvous.json');
    const stored = await runCli(['--stored', '--json', '--harness', 'codex', '--no-cursor']);
    expect(stored.exitCode).toBe(1);
    expect(stored.stdout).toBe('');
    expect(stored.stderr).toContain('Usage store');
    await expect(Bun.file(databasePath).exists()).resolves.toBe(false);
    await expect(Bun.file(rendezvousPath).exists()).resolves.toBe(false);

    const fresh = await runCli(['--json', '--harness', 'codex', '--no-cursor']);
    expect(fresh.exitCode).toBe(0);
    expect(JSON.parse(fresh.stdout)).toEqual([]);
    await expect(Bun.file(databasePath).exists()).resolves.toBe(true);
    await expect(Bun.file(rendezvousPath).exists()).resolves.toBe(false);
    await expect(Bun.file(`${databasePath}.engine.lock`).exists()).resolves.toBe(false);
  });
});

// Two refused values that differ in every character and in length: a refusal that carried any part
// of the value would differ between them.
const REFUSED_VALUES = ['lower/case', 'UPPER_CASE_VALUE'] as const;

test.each([
  ['LOG_LEVEL', 'log-level-invalid'],
  ['LOG_FORMAT', 'log-format-invalid'],
  ['AI_USAGE_PERF', 'perf-flag-invalid'],
] as const)(
  'a command that starts its own engine names the closed reason when %s is outside its vocabulary, never the value',
  async (variable, reason) => {
    await withCliSandbox(async ({ root, runCli }) => {
      const results: CliRunResult[] = [];
      for (const value of REFUSED_VALUES) {
        results.push(await runCli(['--json', '--harness', 'codex', '--no-cursor'], { env: { [variable]: value } }));
      }

      for (const result of results) {
        expect(result).toMatchObject({
          exitCode: 1,
          stderr: `Error: Usage engine foreground process failed (startupFailureKind=startup-failure startupReason=${reason}).\n`,
          stdout: '',
        });
      }
      expect(results[0]?.stderr).toBe(results[1]?.stderr);
      await expect(Bun.file(path.join(root, 'store', 'usage.sqlite')).exists()).resolves.toBe(false);
    });
  },
  PROCESS_INTEGRATION_TEST_TIMEOUT_MS,
);

test(
  'a relative AI_USAGE_LOG_DIR refuses --help and a stored read with one line naming the variable',
  async () => {
    await withCliSandbox(async ({ runCli }) => {
      for (const argv of [['--help'], ['quota', '--stored', '--json']]) {
        const results: CliRunResult[] = [];
        for (const value of REFUSED_VALUES) {
          results.push(await runCli(argv, { env: { AI_USAGE_LOG_DIR: value } }));
        }
        for (const result of results) {
          expect(result).toMatchObject({
            exitCode: 1,
            stderr: 'Error: AI_USAGE_LOG_DIR must be unset or an absolute path.\n',
            stdout: '',
          });
        }
        expect(results[0]?.stderr).toBe(results[1]?.stderr);
      }
    });
  },
  PROCESS_INTEGRATION_TEST_TIMEOUT_MS,
);

test.each(['LOG_LEVEL', 'LOG_FORMAT'])(
  'a stored read ignores a %s outside its vocabulary, since the CLI does not read it',
  async (variable) => {
    await withCliSandbox(async ({ runCli }) => {
      const result = await runCli(['quota', '--stored', '--json'], { env: { [variable]: REFUSED_VALUES[0] } });

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe('');
      expect(parseQuotaFeed(result.stdout).providers).toEqual([]);
    });
  },
);

// A terminal delivers Ctrl-C to its whole foreground process group, not only to the CLI. The engine
// must still see one SIGINT, the CLI's, or its second-signal path exits it without cleanup.
test.each([
  ['the CLI', 'cli'],
  ['its whole foreground process group (as a terminal does)', 'process-group'],
] as const)(
  'forwards Ctrl-C sent to %s through a foreground engine held mid-command and leaves no writer, listener or process behind',
  async (_recipient, target) => {
    await withCliSandbox(async ({ environment, root, runCli }) => {
      const profile = path.join(root, 'profile');
      const binaryDirectory = path.join(root, 'bin');
      const databasePath = path.join(root, 'store', 'usage.sqlite');
      const stateDirectory = path.join(root, 'state');
      const markerPath = path.join(root, 'codex-app-server-held');
      await mkdir(binaryDirectory, { recursive: true });
      const fakeCodexPath = path.join(binaryDirectory, 'codex');
      await writeFile(fakeCodexPath, unansweredCodexAppServer(markerPath));
      await chmod(fakeCodexPath, 0o700);
      const observed: { held?: HeldProvider } = {};

      const interrupted = await runCli(['quota', '--json'], {
        env: { PATH: curatedPathWith(binaryDirectory, environment) },
        interrupt: {
          signal: 'SIGINT',
          target,
          when: async (cli) => {
            const held = await waitForHeldProvider(markerPath, cli);
            if (held.enginePid === cli.pid) {
              throw new Error('The provider was spawned by the CLI itself, not by a foreground engine.');
            }
            // The interruption has to land while the engine owns its writer lease, or "nothing
            // left behind" proves nothing. A foreground engine publishes no rendezvous.
            const coordination = {
              state: await engineCoordinationFiles(stateDirectory),
              usageLock: await Bun.file(`${databasePath}.engine.lock`).exists(),
            };
            expect(coordination).toEqual({
              state: [],
              usageLock: true,
            });
            observed.held = held;
          },
        },
      });

      const { held } = observed;
      if (held === undefined) {
        throw new Error('The CLI was interrupted without observing the held provider.');
      }
      if (interrupted.exitCode !== 130) {
        throw new Error(
          `Expected quota to exit 130 after SIGINT, got ${interrupted.exitCode}. stderr: ${interrupted.stderr}`,
        );
      }
      expect(interrupted.signalCode).toBeNull();
      expect(interrupted.stdout).toBe('');
      expect(interrupted.stderr).toContain('Usage engine command was cancelled.');
      await expect(Bun.file(`${databasePath}.engine.lock`).exists()).resolves.toBe(false);
      await expect(engineCoordinationFiles(stateDirectory)).resolves.toEqual([]);
      // The CLI waits for its engine, and the engine for its provider, so both are gone by now.
      expect(processExists(held.enginePid)).toBe(false);
      expect(processExists(held.providerPid)).toBe(false);
      if (process.platform === 'linux') {
        expect(await processesCarryingEnvironmentEntry(`HOME=${profile}`)).toEqual([]);
      }

      expect((await runCli(['--json', '--harness', 'codex', '--no-cursor'])).exitCode).toBe(0);
    });
  },
  PROCESS_INTEGRATION_TEST_TIMEOUT_MS,
);

test('renders a snapshot merge and rejects retired HTML arguments as real processes', async () => {
  await withCliSandbox(async ({ root, runCli }) => {
    const home = path.join(root, 'profile');
    await mkdir(path.join(home, '.codex', 'sessions', '2026', '01', '01'), { recursive: true });
    await writeFile(path.join(home, '.codex', 'sessions', '2026', '01', '01', 'fixture.jsonl'), codexHistory);
    const snapshotPath = path.join(root, 'snapshot.json');
    const snapshot = await runCli(['snapshot', '--no-cursor', '--out', snapshotPath]);
    expect(snapshot.exitCode).toBe(0);

    const json = await runCli(['merge', snapshotPath, '--json']);
    const csv = await runCli(['merge', snapshotPath, '--csv']);
    expect(json.exitCode).toBe(0);
    expect(csv.exitCode).toBe(0);
    expect(csv.stdout).toContain('fixture-project');

    const reportHtml = await runCli(['--html']);
    const mergeHtml = await runCli(['merge', snapshotPath, '--html']);
    expect(reportHtml.exitCode).toBe(1);
    expect(reportHtml.stderr).toContain('Unknown option: --html');
    expect(mergeHtml.exitCode).toBe(1);
    expect(mergeHtml.stderr).toContain('Unknown option for merge: --html');
  });
});

test('merge without --local tolerates a missing store and rejects an incompatible one', async () => {
  await withCliSandbox(async ({ root, runCli }) => {
    const snapshotPath = path.join(root, 'portable.json');
    const databasePath = path.join(root, 'store', 'usage.sqlite');
    const snapshot = createUsageSnapshot({
      machine: { id: 'peer', label: 'Peer' },
      rows: [],
      source: { hostname: 'peer-host', platform: 'linux' },
    });
    await writeFile(snapshotPath, serializeUsageSnapshot(snapshot));
    const args = ['merge', snapshotPath, '--json'];
    const absent = await runCli(args);
    expect(absent.exitCode).toBe(0);
    expect(JSON.parse(absent.stdout)).toEqual([]);
    await expect(Bun.file(databasePath).exists()).resolves.toBe(false);

    // SQLite opens an empty file at user_version 0.
    await mkdir(path.dirname(databasePath), { mode: 0o700, recursive: true });
    await writeFile(databasePath, '', { mode: 0o600 });
    const incompatible = await runCli(args);
    expect(incompatible.exitCode).toBe(1);
    expect(incompatible.stderr).toContain('Usage store schema 0 is older than required schema');
    expect(incompatible.stdout).toBe('');
    expect((await stat(databasePath)).size).toBe(0);
  });
});

const traceServedReads = {
  env: { BUN_OPTIONS: `--preload=${new URL('./test-support/fixtures/trace-served-reads.ts', import.meta.url)}` },
};

test(
  'merge reads grouping once with or without --local and keeps private inputs out of exports',
  async () => {
    await withCliSandbox(async ({ root, runCli }) => {
      const profile = path.join(root, 'profile');
      const configPath = path.join(root, 'ai-usage.config.ts');
      const databasePath = path.join(root, 'store', 'usage.sqlite');
      const rendezvousPath = path.join(root, 'state', 'rendezvous.json');
      const snapshotPath = path.join(root, 'portable.json');
      const sessions = path.join(profile, '.codex', 'sessions', '2026', '01', '01');
      await mkdir(sessions, { recursive: true });
      await writeFile(path.join(sessions, 'fixture.jsonl'), codexHistory);
      await writeFile(
        path.join(sessions, 'grouped.jsonl'),
        codexHistory.replace('fixture-project', 'grouped-project').replace('fixture-thread', 'grouped-thread'),
      );
      const config = {
        projectAliases: [{ name: 'Durable Alias', match: ['/work/fixture-project', 'private-alias-rule'] }],
        projectGroups: [
          {
            id: 'private-group-id',
            name: 'Durable Group',
            sources: [{ sourcePath: '/work/grouped-project' }, { sourcePath: '/private/partial-selector' }],
          },
          { id: 'private-unmatched-id', name: 'Unused Group', sources: [{ sourcePath: '/private/missing-selector' }] },
        ],
      };
      await writeFile(configPath, `export default ${JSON.stringify(config)};\n`);

      const snapshot = await runCli(['snapshot', '--no-cursor', '--out', snapshotPath]);
      expect(snapshot.exitCode).toBe(0);
      expect(snapshot.stderr).toContain('/private/partial-selector');
      const text = await readFile(snapshotPath, 'utf8');
      expect(JSON.parse(text).schemaVersion).toBe(USAGE_SNAPSHOT_SCHEMA_VERSION);
      const parsed = parseUsageSnapshot(text);
      expect(parsed.schemaVersion).toBe(USAGE_SNAPSHOT_SCHEMA_VERSION);
      expect(parsed.machine.id).toBeTruthy();
      expect(parsed.machine.label).toBeTruthy();
      expect(
        parsed.warnings?.filter(({ operation }) => operation === 'projectGrouping').map(({ reason }) => reason),
      ).toEqual(['partial-group', 'unmatched-group', 'legacy-alias']);
      expect(parsed.rows.map(({ project }) => project).sort()).toEqual(['fixture-project', 'grouped-project']);
      for (const { source } of parsed.rows) {
        expect(source).toMatchObject({ machineId: parsed.machine.id, machineLabel: parsed.machine.label });
      }
      for (const privateField of [
        'private-alias-rule',
        'private-group-id',
        'private-unmatched-id',
        '/private/partial-selector',
        '/private/missing-selector',
        'projectAliases',
        'projectGroupConfigs',
        'localContext',
        'sourceAuthority',
        'sourceAuthorities',
        'local-observed',
        'portable-opaque',
        'snapshotIndex',
      ]) {
        expect(text).not.toContain(privateField);
      }

      const local = await runCli(['merge', '--local', '--json', '--no-cursor'], traceServedReads);
      const projects = await runCli(['projects', 'list', '--paths', '--local']);
      expect(projects.exitCode).toBe(0);
      expect(projects.stdout).toContain('fixture-project');
      expect(projects.stdout).toContain('grouped-project');
      expect(projects.stdout).not.toContain('private-alias-rule');
      expect(projects.stdout).not.toContain('private-group-id');

      await rm(configPath);
      await expect(Bun.file(rendezvousPath).exists()).resolves.toBe(false);
      const before = await stat(databasePath);

      const merged = await runCli(['merge', snapshotPath, '--json', '--no-cursor'], traceServedReads);

      for (const result of [local, merged]) {
        expect(result.exitCode).toBe(0);
        const rows: { project: string }[] = JSON.parse(result.stdout);
        expect(rows.map(({ project }) => project).sort()).toEqual(['Durable Alias', 'Durable Group']);
        expect(result.stderr.match(/served-read:after-resolve/g)).toHaveLength(1);
      }
      expect(merged.stderr).toContain('Durable Alias');
      const after = await stat(databasePath);
      expect({ mtimeMs: after.mtimeMs, size: after.size }).toEqual({ mtimeMs: before.mtimeMs, size: before.size });
      await expect(Bun.file(rendezvousPath).exists()).resolves.toBe(false);
      await expect(Bun.file(`${databasePath}.engine.lock`).exists()).resolves.toBe(false);
    });
  },
  PROCESS_INTEGRATION_TEST_TIMEOUT_MS,
);

test('imports Cursor files idempotently and keeps invalid input out of state', async () => {
  await withCliSandbox(async ({ root, runCli }) => {
    const validPath = path.join(root, 'cursor-valid.csv');
    const invalidPath = path.join(root, 'cursor-invalid.csv');
    await writeFile(validPath, 'Date,User,Kind,Model,Cost\n2026-01-01,user,usage,model,1.25\n');
    await writeFile(invalidPath, 'wrong,header\nvalue,value\n');

    const first = await runCli(['cursor', 'import', validPath]);
    const second = await runCli(['cursor', 'import', validPath]);
    const invalid = await runCli(['cursor', 'import', invalidPath]);

    expect(first.exitCode).toBe(0);
    expect(first.stdout).toContain('Imported Cursor usage export');
    expect(second.stdout).toContain('Already imported');
    expect(invalid.exitCode).toBe(1);
    expect(invalid.stdout).toBe('');
    const imported = await readdir(path.join(root, '.ai-usage', 'cursor-exports'));
    expect(imported).toHaveLength(1);
  });
});

test('drains a payload larger than one MiB without truncation', async () => {
  await withCliSandbox(async ({ root, runCli }) => {
    const sourcePath = path.join(root, 'source.json');
    const baseSnapshot = path.join(root, 'base.json');
    const home = path.join(root, 'profile');
    await mkdir(path.join(home, '.codex', 'sessions', '2026', '01', '01'), { recursive: true });
    await writeFile(path.join(home, '.codex', 'sessions', '2026', '01', '01', 'fixture.jsonl'), codexHistory);
    expect((await runCli(['snapshot', '--no-cursor', '--out', baseSnapshot])).exitCode).toBe(0);
    const snapshot = parseUsageSnapshot(await readFile(baseSnapshot, 'utf8'));
    const sourceRow = snapshot.rows[0];
    if (!sourceRow) {
      throw new Error('Expected the fixture snapshot row');
    }
    const rows = Array.from({ length: 4000 }, (_, index) => {
      const name = `payload-row-${index}`;
      return {
        ...sourceRow,
        name,
        sessionLabel: name,
        source: { ...sourceRow.source, sourceSessionId: `payload-session-${index}` },
      };
    });
    await writeFile(sourcePath, `${JSON.stringify({ ...snapshot, rows })}\n`);

    const result = await runCli(['merge', sourcePath, '--payload-json']);
    if (result.exitCode !== 0) {
      throw new Error(result.stderr);
    }
    expect(result.exitCode).toBe(0);
    expect(new TextEncoder().encode(result.stdout).byteLength).toBeGreaterThan(1024 * 1024);
    const payload = JSON.parse(result.stdout) as { rows: Array<{ name: string }> };
    expect(payload.rows).toHaveLength(rows.length);
    expect(payload.rows.at(-1)?.name).toBe('payload-row-3999');
    expect((await stat(sourcePath)).isFile()).toBe(true);
  });
});

test('normal reports do not invoke provider quota collection', async () => {
  await withCliSandbox(async ({ environment, root, runCli }) => {
    const home = path.join(root, 'profile');
    const binaryDirectory = path.join(root, 'bin');
    const markerPath = path.join(root, 'codex-invoked');
    await mkdir(binaryDirectory, { recursive: true });
    const fakeCodexPath = path.join(binaryDirectory, 'codex');
    await writeFile(fakeCodexPath, `#!/bin/sh\n: > "${markerPath}"\nexit 1\n`);
    await chmod(fakeCodexPath, 0o700);
    await mkdir(path.join(home, '.codex', 'sessions', '2026', '01', '01'), {
      recursive: true,
    });
    await writeFile(path.join(home, '.codex', 'sessions', '2026', '01', '01', 'fixture.jsonl'), codexHistory);

    const result = await runCli(['--json', '--no-cursor'], {
      env: { PATH: curatedPathWith(binaryDirectory, environment) },
    });

    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toHaveLength(1);
    expect(Bun.file(markerPath).exists()).resolves.toBe(false);

    const configDirectory = path.join(home, '.config', 'ai-usage');
    await mkdir(configDirectory, { mode: 0o700, recursive: true });
    await writeFile(
      path.join(configDirectory, 'config.json'),
      JSON.stringify({
        sourcePolicies: {
          'codex.sessions': { enabled: false },
        },
      }),
    );
    const pausedResult = await runCli(['--json', '--no-cursor'], {
      env: { PATH: curatedPathWith(binaryDirectory, environment) },
    });

    expect(pausedResult.exitCode).toBe(0);
    expect(JSON.parse(pausedResult.stdout)).toHaveLength(1);
    expect(pausedResult.stderr).toContain('paused by user policy');
    expect(Bun.file(markerPath).exists()).resolves.toBe(false);
  });
});

test('quota reports a paused policy without invoking the provider', async () => {
  await withCliSandbox(async ({ root, runCli }) => {
    const logDirectory = path.join(root, 'logs');
    const configDirectory = path.join(root, 'profile', '.config', 'ai-usage');
    await mkdir(configDirectory, { mode: 0o700, recursive: true });
    await writeFile(
      path.join(configDirectory, 'config.json'),
      // Every provider-usage source, not just one: the command is only fatal when they are all
      // paused, and leaving one enabled would have this sandbox poll a live provider.
      JSON.stringify({
        sourcePolicies: {
          'claude.usage-limits': { enabled: false },
          'codex.usage-limits': { enabled: false },
          'opencode.usage-limits': { enabled: false },
        },
      }),
    );

    const result = await runCli(['quota'], { env: { AI_USAGE_LOG_DIR: logDirectory } });

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Provider usage-limit collection is paused');
    expect(result.stderr).not.toContain('[wide-event]');
    const events = await readWideEvents(logDirectory);
    const cliEvents = events.filter((event) => event.resource?.surface === 'cli');
    expect(cliEvents).toHaveLength(1);
    expect(cliEvents[0]?.boundary).toBe('cli.quota');
    expect(cliEvents[0]?.outcome).toBe('failure');
    expect(events.some((event) => event.resource?.surface === 'engine')).toBe(true);
  });
});

test('quota persists a degraded boundary and names the failed live refresh on stderr', async () => {
  await withCliSandbox(async ({ environment, root, runCli }) => {
    const profile = path.join(root, 'profile');
    const binaryDirectory = path.join(root, 'bin');
    const logDirectory = path.join(root, 'logs');
    const sessionDirectory = path.join(profile, '.codex', 'sessions', '2026', '07', '15');
    await mkdir(binaryDirectory, { recursive: true });
    await mkdir(sessionDirectory, { recursive: true });
    const fakeCodexPath = path.join(binaryDirectory, 'codex');
    await writeFile(fakeCodexPath, '#!/bin/sh\nexit 1\n');
    await chmod(fakeCodexPath, 0o700);
    const observedAt = new Date(Date.now() - 60_000);
    const resetsAt = new Date(observedAt.getTime() + 5 * 60 * 60 * 1000);
    await writeFile(
      path.join(sessionDirectory, 'rollout.jsonl'),
      `${JSON.stringify({
        timestamp: observedAt.toISOString(),
        type: 'event_msg',
        payload: {
          type: 'token_count',
          rate_limits: {
            primary: {
              resets_at: resetsAt.toISOString(),
              used_percent: 20,
              window_minutes: 300,
            },
          },
        },
      })}\n`,
    );

    const result = await runCli(['quota', '--no-color'], {
      env: {
        AI_USAGE_LOG_DIR: logDirectory,
        PATH: curatedPathWith(binaryDirectory, environment),
      },
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('20%');
    expect(result.stderr).toContain(CODEX_REFRESH_FAILED_WARNING);
    const events = await readWideEvents(logDirectory);
    const cliEvent = events.find((event) => event.resource?.surface === 'cli');
    expect(cliEvent?.boundary).toBe('cli.quota');
    expect(cliEvent?.outcome).toBe('degraded');
    expect(cliEvent?.schemaVersion).toBe(2);
    expect(cliEvent?.resource).toMatchObject({ serviceName: 'ai-usage', surface: 'cli' });
    expect(cliEvent?.annotations.warningCodes).toEqual(['provider-warning']);
    expect(events.some((event) => event.resource?.surface === 'engine' && event.boundary === 'source.run')).toBe(true);
  });
});

test('quota persists a failed boundary when refresh fails without durable data', async () => {
  await withCliSandbox(async ({ environment, root, runCli }) => {
    const binaryDirectory = path.join(root, 'bin');
    const logDirectory = path.join(root, 'logs');
    await mkdir(binaryDirectory, { recursive: true });
    const fakeCodexPath = path.join(binaryDirectory, 'codex');
    await writeFile(fakeCodexPath, '#!/bin/sh\nexit 1\n');
    await chmod(fakeCodexPath, 0o700);

    const result = await runCli(['quota', '--no-color'], {
      env: {
        AI_USAGE_LOG_DIR: logDirectory,
        PATH: curatedPathWith(binaryDirectory, environment),
      },
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('No stored provider usage-limit observation is available.');
    expect(result.stderr).toContain(CODEX_REFRESH_FAILED_WARNING);
    const events = await readWideEvents(logDirectory);
    const cliEvent = events.find((event) => event.resource?.surface === 'cli');
    expect(cliEvent).toMatchObject({
      annotations: {
        domainOutcome: 'warning',
        outputCount: 0,
        warningCodes: ['provider-warning'],
      },
      boundary: 'cli.quota',
      outcome: 'failure',
    });
    expect(
      events.some(
        (event) =>
          event.resource?.surface === 'engine' &&
          event.boundary === 'source.run' &&
          event.services.some((service) => service.name === 'source.execute'),
      ),
    ).toBe(true);
  });
});

test('quota --history reads stored observations without invoking provider collection', async () => {
  await withCliSandbox(async ({ environment, root, runCli }) => {
    const binaryDirectory = path.join(root, 'bin');
    const logDirectory = path.join(root, 'logs');
    const markerPath = path.join(root, 'codex-invoked');
    await mkdir(binaryDirectory, { recursive: true });
    const fakeCodexPath = path.join(binaryDirectory, 'codex');
    await writeFile(fakeCodexPath, `#!/bin/sh\n: > "${markerPath}"\nexit 1\n`);
    await chmod(fakeCodexPath, 0o700);

    const result = await runCli(['quota', '--history', '--no-color'], {
      env: {
        AI_USAGE_LOG_DIR: logDirectory,
        PATH: curatedPathWith(binaryDirectory, environment),
      },
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('No stored provider quota history in the last 7d.');
    expect(result.stderr).toBe('');
    // The read-only seam is the whole point of --history: no provider is polled and no engine runs.
    expect(await Bun.file(markerPath).exists()).toBe(false);
    const events = await readWideEvents(logDirectory);
    const cliEvent = events.find((event) => event.resource?.surface === 'cli');
    expect(cliEvent).toMatchObject({
      annotations: { domainOutcome: 'empty', outputCount: 0, quotaHistoryRange: '7d' },
      boundary: 'cli.quota',
      outcome: 'success',
    });
    expect(events.some((event) => event.resource?.surface === 'engine')).toBe(false);
  });
});

/** Parses the whole of stdout as one feed: any extra line or ANSI escape makes JSON.parse throw. */
const parseQuotaFeed = (stdout: string): ProviderStatusDataset => {
  const feed: unknown = JSON.parse(stdout);
  if (!isProviderStatusDataset(feed)) {
    throw new Error(`stdout is not a provider-status dataset: ${stdout}`);
  }
  return feed;
};

test('Ctrl-C during a stored quota read exits 130 without a feed or a stack trace', async () => {
  await withCliSandbox(async ({ root, runCli }) => {
    const preload = new URL('./test-support/fixtures/interrupt-store-read.ts', import.meta.url);
    const result = await runCli(['quota', '--stored', '--json'], { env: { BUN_OPTIONS: `--preload=${preload}` } });
    expect(result).toMatchObject({ exitCode: 130, signalCode: null, stdout: '', stderr: '' });
    const events = await readWideEvents(path.join(root, 'logs'));
    expect(events).toMatchObject([{ boundary: 'cli.quota', outcome: 'interrupted' }]);
  });
});

test('quota --stored --json reads an empty sandbox as an empty feed without starting an engine', async () => {
  // No codex stub on PATH on purpose: a stored read must never reach a provider or an engine.
  await withCliSandbox(async ({ root, runCli }) => {
    const databasePath = path.join(root, 'store', 'usage.sqlite');
    const logDirectory = path.join(root, 'logs');

    const result = await runCli(['quota', '--stored', '--json']);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout.endsWith('}\n')).toBe(true);
    const feed = parseQuotaFeed(result.stdout);
    expect(feed.schemaVersion).toBe(1);
    expect(feed.providers).toEqual([]);
    expect(Math.abs(Date.parse(feed.generatedAt) - Date.now())).toBeLessThan(60_000);
    await expect(Bun.file(databasePath).exists()).resolves.toBe(false);
    await expect(Bun.file(`${databasePath}.engine.lock`).exists()).resolves.toBe(false);
    await expect(Bun.file(path.join(root, 'state', 'rendezvous.json')).exists()).resolves.toBe(false);
    const events = await readWideEvents(logDirectory);
    expect(events.some((event) => event.resource?.surface === 'engine')).toBe(false);
    expect(events.filter((event) => event.resource?.surface === 'cli')).toEqual([
      expect.objectContaining({
        annotations: { domainOutcome: 'empty', outputCount: 0, quotaRead: 'stored' },
        boundary: 'cli.quota',
        outcome: 'success',
      }),
    ]);

    const human = await runCli(['quota', '--stored']);

    expect(human).toMatchObject({
      exitCode: 0,
      stderr: '',
      stdout: 'No stored provider usage-limit observation is available.\n',
    });
    await expect(Bun.file(databasePath).exists()).resolves.toBe(false);
  });
});

test('quota --json refreshes into the feed and quota --stored reads it back without collecting', async () => {
  await withCliSandbox(async ({ environment, root, runCli }) => {
    const binaryDirectory = path.join(root, 'bin');
    const databasePath = path.join(root, 'store', 'usage.sqlite');
    const markerPath = path.join(root, 'codex-invoked');
    const sessionDirectory = path.join(root, 'profile', '.codex', 'sessions', '2026', '07', '15');
    await mkdir(binaryDirectory, { recursive: true });
    await mkdir(sessionDirectory, { recursive: true });
    const fakeCodexPath = path.join(binaryDirectory, 'codex');
    await writeFile(fakeCodexPath, `#!/bin/sh\n: > "${markerPath}"\nexit 1\n`);
    await chmod(fakeCodexPath, 0o700);
    const observedAt = new Date(Date.now() - 60_000);
    await writeFile(
      path.join(sessionDirectory, 'rollout.jsonl'),
      `${JSON.stringify({
        timestamp: observedAt.toISOString(),
        type: 'event_msg',
        payload: {
          type: 'token_count',
          rate_limits: {
            primary: {
              resets_at: new Date(observedAt.getTime() + 5 * 60 * 60 * 1000).toISOString(),
              used_percent: 20,
              window_minutes: 300,
            },
          },
        },
      })}\n`,
    );
    const env = { PATH: curatedPathWith(binaryDirectory, environment) };

    // The refresh path: collect-fresh-quota through a bounded engine, then the same feed shape. The live
    // provider fails, so the run is degraded and still exits 0 exactly as the human path does; the
    // failure goes to stderr so stdout stays the pure feed.
    const refreshed = await runCli(['quota', '--json'], { env });

    expect(refreshed.exitCode).toBe(0);
    expect(refreshed.stderr).toContain(CODEX_REFRESH_FAILED_WARNING);
    const refreshedFeed = parseQuotaFeed(refreshed.stdout);
    expect(refreshedFeed.providers).toEqual([
      expect.objectContaining({
        key: 'codex',
        label: 'Codex',
        windows: [expect.objectContaining({ usedPercent: 20 })],
      }),
    ]);
    expect(await Bun.file(markerPath).exists()).toBe(true);
    await rm(markerPath);
    const before = await stat(databasePath);

    const storedLogDirectory = path.join(root, 'stored-logs');
    const stored = await runCli(['quota', '--stored', '--json'], {
      env: { ...env, AI_USAGE_LOG_DIR: storedLogDirectory },
    });

    expect(stored.exitCode).toBe(0);
    expect(stored.stderr).toBe('');
    expect(parseQuotaFeed(stored.stdout).providers).toEqual(refreshedFeed.providers);
    const storedEvents = await readWideEvents(storedLogDirectory);
    expect(storedEvents.some((event) => event.resource?.surface === 'engine')).toBe(false);
    expect(storedEvents).toEqual([
      expect.objectContaining({
        annotations: { domainOutcome: 'success', outputCount: 1, quotaRead: 'stored' },
        boundary: 'cli.quota',
        outcome: 'success',
      }),
    ]);

    const human = await runCli(['quota', '--stored', '--no-color'], { env });

    expect(human.exitCode).toBe(0);
    expect(human.stderr).toBe('');
    expect(human.stdout).toContain('═══ Codex subscription quota ═══');
    expect(human.stdout).toContain('20%');
    // Neither stored read polled the provider, started an engine, or wrote the store.
    expect(await Bun.file(markerPath).exists()).toBe(false);
    await expect(Bun.file(`${databasePath}.engine.lock`).exists()).resolves.toBe(false);
    await expect(Bun.file(path.join(root, 'state', 'rendezvous.json')).exists()).resolves.toBe(false);
    const after = await stat(databasePath);
    expect({ mtimeMs: after.mtimeMs, size: after.size }).toEqual({ mtimeMs: before.mtimeMs, size: before.size });
  });
});

test('quota --json keeps the human failure contract when every provider source is paused', async () => {
  await withCliSandbox(async ({ root, runCli }) => {
    const configDirectory = path.join(root, 'profile', '.config', 'ai-usage');
    await mkdir(configDirectory, { mode: 0o700, recursive: true });
    await writeFile(
      path.join(configDirectory, 'config.json'),
      JSON.stringify({
        sourcePolicies: {
          'claude.usage-limits': { enabled: false },
          'codex.usage-limits': { enabled: false },
          'opencode.usage-limits': { enabled: false },
        },
      }),
    );

    const result = await runCli(['quota', '--json']);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Provider usage-limit collection is paused');
  });
});

const MINUTE_MS = 60_000;

/** Writes identical Codex rate-limit readings at each time; the store merges them into one row. */
const writeIdenticalCodexReadings = async (root: string, observedAt: readonly Date[]): Promise<void> => {
  const sessionDirectory = path.join(root, 'profile', '.codex', 'sessions', '2026', '07', '15');
  await mkdir(sessionDirectory, { recursive: true });
  const resetsAt = new Date(Date.now() + 3 * 60 * MINUTE_MS).toISOString();
  const lines = observedAt.map((at) =>
    JSON.stringify({
      timestamp: at.toISOString(),
      type: 'event_msg',
      payload: {
        type: 'token_count',
        rate_limits: { primary: { resets_at: resetsAt, used_percent: 20, window_minutes: 300 } },
      },
    }),
  );
  await writeFile(path.join(sessionDirectory, 'rollout.jsonl'), `${lines.join('\n')}\n`);
};

const failingCodexPath = async (
  root: string,
  environment: Readonly<Record<string, string>>,
): Promise<Record<string, string>> => {
  const binaryDirectory = path.join(root, 'bin');
  await mkdir(binaryDirectory, { recursive: true });
  await writeFile(path.join(binaryDirectory, 'codex'), '#!/bin/sh\nexit 1\n');
  await chmod(path.join(binaryDirectory, 'codex'), 0o700);
  return { PATH: curatedPathWith(binaryDirectory, environment) };
};

test('quota --json dates a merged reading by its newest confirmation, so a steady reading stays fresh', async () => {
  await withCliSandbox(async ({ environment, root, runCli }) => {
    const env = await failingCodexPath(root, environment);
    const now = Date.now();
    // First seen 20 minutes ago, confirmed unchanged 2 minutes ago: one stored row, still current.
    const lastConfirmedAt = new Date(now - 2 * MINUTE_MS);
    await writeIdenticalCodexReadings(root, [new Date(now - 20 * MINUTE_MS), lastConfirmedAt]);

    const refreshed = await runCli(['quota', '--json'], { env });
    const stored = await runCli(['quota', '--stored', '--json'], { env });

    expect(refreshed.exitCode).toBe(0);
    const expected = [
      expect.objectContaining({
        generatedAt: lastConfirmedAt.toISOString(),
        key: 'codex',
        source: 'local-history',
        state: 'ok',
      }),
    ];
    expect(parseQuotaFeed(refreshed.stdout).providers).toEqual(expected);
    expect(stored.exitCode).toBe(0);
    expect(parseQuotaFeed(stored.stdout).providers).toEqual(expected);
  });
});

test('quota --stored --json reports a session-log reading as stale once its newest confirmation is old', async () => {
  await withCliSandbox(async ({ environment, root, runCli }) => {
    const env = await failingCodexPath(root, environment);
    const now = Date.now();
    const lastConfirmedAt = new Date(now - 25 * MINUTE_MS);
    await writeIdenticalCodexReadings(root, [new Date(now - 40 * MINUTE_MS), lastConfirmedAt]);
    expect((await runCli(['quota', '--no-color'], { env })).exitCode).toBe(0);

    const stored = await runCli(['quota', '--stored', '--json'], { env });

    expect(stored.exitCode).toBe(0);
    expect(parseQuotaFeed(stored.stdout).providers).toEqual([
      expect.objectContaining({
        generatedAt: lastConfirmedAt.toISOString(),
        source: 'local-history',
        state: 'stale',
      }),
    ]);
  });
});

test('quota --stored fails visibly on a store that exists but cannot be read', async () => {
  await withCliSandbox(async ({ root, runCli }) => {
    const databasePath = path.join(root, 'store', 'usage.sqlite');
    const logDirectory = path.join(root, 'logs');
    await mkdir(path.dirname(databasePath), { recursive: true });
    const corrupt = 'not a usage store\n';
    await writeFile(databasePath, corrupt);

    const json = await runCli(['quota', '--stored', '--json']);
    const human = await runCli(['quota', '--stored']);

    for (const result of [json, human]) {
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toStartWith('Error: ');
      expect(result.stderr).toContain(databasePath);
    }
    expect(await readFile(databasePath, 'utf8')).toBe(corrupt);
    await expect(Bun.file(`${databasePath}.engine.lock`).exists()).resolves.toBe(false);
    await expect(Bun.file(path.join(root, 'state', 'rendezvous.json')).exists()).resolves.toBe(false);
    const events = await readWideEvents(logDirectory);
    expect(events.some((event) => event.resource?.surface === 'engine')).toBe(false);
    const cliEvents = events.filter((event) => event.resource?.surface === 'cli');
    expect(cliEvents).toHaveLength(2);
    for (const event of cliEvents) {
      expect(event).toMatchObject({
        annotations: { failureKind: 'quota-command-failed', quotaRead: 'stored' },
        boundary: 'cli.quota',
        outcome: 'failure',
      });
    }
  });
});

/**
 * The store shape that showed two "Codex" entries on the desktop feed: the unscoped head the
 * app-server wrote before it scoped by account fingerprint, beside the scoped head it now refreshes.
 */
test('quota --stored --json prints one Codex entry when a scoped head supersedes the unscoped one', async () => {
  await withCliSandbox(async ({ root, runCli }) => {
    const databasePath = path.join(root, 'store', 'usage.sqlite');
    await mkdir(path.dirname(databasePath), { recursive: true });
    const reading = (accountScope: string | null, observedAt: string) => ({
      accountScope,
      machineId: 'fixture-machine',
      machineLabel: 'Fixture Machine',
      observedAt,
      plan: 'plus',
      providerGeneratedAt: null,
      providerKey: 'codex',
      providerLabel: 'Codex',
      source: { confidence: 'authoritative', key: 'codex-app-server', mode: 'poll' } as const,
      state: 'ok' as const,
      windows: [
        {
          blocked: false,
          group: '5h',
          id: 'codex:primary',
          label: '5h',
          limitSeconds: 18_000,
          remainingPercent: accountScope === null ? 90 : 60,
          resetsAt: '2026-10-28T01:00:00.000Z',
          scope: 'provider' as const,
          usedPercent: accountScope === null ? 10 : 40,
        },
      ],
    });
    await Effect.runPromise(
      updateUsageMachineLabel({ dbPath: databasePath, machine: { id: 'fixture-machine', label: 'Fixture Machine' } }),
    );
    await Effect.runPromise(
      importProviderQuotaBatch({
        checkpointUpdates: [],
        dbPath: databasePath,
        items: [
          { observation: reading(null, '2026-10-27T20:21:00.000Z') },
          { observation: reading('ee40c8e243efcef5', '2026-10-27T20:33:00.000Z') },
        ],
      }),
    );

    const stored = await runCli(['quota', '--stored', '--json']);

    expect(stored.exitCode).toBe(0);
    expect(stored.stderr).toBe('');
    const dataset = JSON.parse(stored.stdout) as ProviderStatusDataset;
    expect(isProviderStatusDataset(dataset)).toBe(true);
    expect(dataset.providers.map(({ generatedAt, key }) => ({ generatedAt, key }))).toEqual([
      { generatedAt: '2026-10-27T20:33:00.000Z', key: 'codex:ee40c8e243efcef5' },
    ]);
  });
});
