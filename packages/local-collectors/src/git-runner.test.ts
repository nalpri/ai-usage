import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { GitRunError, runGit } from './git-runner';

const directories: string[] = [];
const holderPidFiles: string[] = [];
const DECIMAL_PID = /^\d+$/;
/**
 * Kills the background holder whose PID the fake git wrote. An empty or malformed file signals nothing:
 * `Number('')` is 0, and a kill of PID 0 would reach the test runner's whole process group.
 */
const killHolderNamedIn = (pidFile: string, kill: (pid: number, signal: NodeJS.Signals) => unknown): void => {
  if (!existsSync(pidFile)) {
    return;
  }
  const text = readFileSync(pidFile, 'utf8').trim();
  const pid = DECIMAL_PID.test(text) ? Number(text) : 0;
  if (!(Number.isSafeInteger(pid) && pid > 0)) {
    return;
  }
  try {
    kill(pid, 'SIGKILL');
  } catch {
    // Already gone.
  }
};
afterEach(async () => {
  for (const pidFile of holderPidFiles.splice(0)) {
    killHolderNamedIn(pidFile, (pid, signal) => process.kill(pid, signal));
  }
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
});

/** A directory holding one executable `git` shell script, and the PATH that finds it alone. */
const fakeGit = async (body: string): Promise<{ readonly directory: string; readonly env: Record<string, string> }> => {
  const directory = await mkdtemp(path.join(tmpdir(), 'git-runner-bin-'));
  directories.push(directory);
  await writeFile(path.join(directory, 'git'), `#!/bin/sh\n${body}\n`);
  await chmod(path.join(directory, 'git'), 0o700);
  return { directory, env: { PATH: directory } };
};

const failureOf = async (run: Promise<unknown>): Promise<GitRunError> => {
  const caught = await run.then(
    () => null,
    (error: unknown) => error,
  );
  if (!(caught instanceof GitRunError)) {
    throw new Error(`Expected a GitRunError, received ${String(caught)}`);
  }
  return caught;
};

describe('holder cleanup', () => {
  test('signals no process when the PID file is empty or holds no positive PID', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'git-runner-pid-'));
    directories.push(directory);
    const signalled: number[] = [];
    for (const [name, content] of [
      ['empty.pid', ''],
      ['blank.pid', '\n'],
      ['zero.pid', '0\n'],
      ['negative.pid', '-1\n'],
      ['garbage.pid', 'not-a-pid\n'],
      ['live.pid', '4242\n'],
    ] as const) {
      const pidFile = path.join(directory, name);
      await writeFile(pidFile, content);
      killHolderNamedIn(pidFile, (pid) => signalled.push(pid));
    }
    expect(signalled).toEqual([4242]);
  });
});

describe('git runner failure kinds', () => {
  test('a git that exits while a child it started keeps stdout open fails as stdio-held, not signalled', async () => {
    const sleep = Bun.which('sleep');
    expect(sleep).not.toBeNull();
    const pidDirectory = await mkdtemp(path.join(tmpdir(), 'git-runner-holder-'));
    directories.push(pidDirectory);
    const pidFile = path.join(pidDirectory, 'pid');
    holderPidFiles.push(pidFile);
    const { directory, env } = await fakeGit(
      `echo answered\n${JSON.stringify(sleep)} 30 &\necho $! > ${JSON.stringify(pidFile)}\nexit 0`,
    );

    const error = await failureOf(runGit(directory, ['rev-parse', 'HEAD'], env, 1024));

    expect(error.kind).toBe('stdio-held');
    expect(error.subcommand).toBe('rev-parse');
  });

  test('a git killed by a signal it was not sent still fails as signalled', async () => {
    const { directory, env } = await fakeGit('kill -9 $$');

    const error = await failureOf(runGit(directory, ['diff-tree'], env, 1024));

    expect(error.kind).toBe('signalled');
    expect(error.subcommand).toBe('diff-tree');
  });

  test('a git whose output is not UTF-8 fails as not-text', async () => {
    const { directory, env } = await fakeGit("printf 'caf\\351\\n'");

    const error = await failureOf(runGit(directory, ['show'], env, 1024));

    expect(error.kind).toBe('not-text');
  });
});
