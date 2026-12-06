import { describe, expect, test } from 'bun:test';
import { mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type AtomicWritePort, atomicWriteFile, syncDirectory } from './filesystem';

const withTemporaryDirectory = async (run: (directory: string) => Promise<void>): Promise<void> => {
  const directory = await mkdtemp(path.join(tmpdir(), 'ai-usage-skills-filesystem-'));
  try {
    await run(directory);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
};

const recordingPort = (calls: string[], options: { failSync?: Error } = {}): AtomicWritePort => ({
  rename: async (from, to) => {
    // The temporary file is complete (written and synced by `writeExclusiveFile`) before it takes the name.
    calls.push(`rename ${path.basename(from).endsWith('.tmp') ? 'temporary' : from} ${to}`);
    calls.push(`temporary holds ${await readFile(from, 'utf8')}`);
    await rename(from, to);
  },
  syncDirectory: async (directory) => {
    calls.push(`sync ${directory}`);
    if (options.failSync !== undefined) {
      throw options.failSync;
    }
    await syncDirectory(directory);
  },
});

describe('atomicWriteFile', () => {
  test('renames the synced temporary file onto the name, then syncs the directory', async () => {
    await withTemporaryDirectory(async (directory) => {
      const target = path.join(directory, 'state.json');
      await writeFile(target, 'old\n', { mode: 0o600 });
      const calls: string[] = [];

      await atomicWriteFile(target, 'new\n', 0o600, recordingPort(calls));

      expect(calls).toEqual([`rename temporary ${target}`, 'temporary holds new\n', `sync ${directory}`]);
      await expect(readFile(target, 'utf8')).resolves.toBe('new\n');
      expect(await readdir(directory)).toEqual(['state.json']);
    });
  });

  test('a failing directory sync rejects after the rename', async () => {
    await withTemporaryDirectory(async (directory) => {
      const target = path.join(directory, 'state.json');
      const failure = Object.assign(new Error('directory sync failed'), { code: 'EIO' });
      const calls: string[] = [];

      await expect(atomicWriteFile(target, 'new\n', 0o600, recordingPort(calls, { failSync: failure }))).rejects.toBe(
        failure,
      );

      expect(calls.at(-1)).toBe(`sync ${directory}`);
      await expect(readFile(target, 'utf8')).resolves.toBe('new\n');
      expect(await readdir(directory)).toEqual(['state.json']);
    });
  });

  test('the default port writes and syncs through the real file system', async () => {
    await withTemporaryDirectory(async (directory) => {
      const target = path.join(directory, 'state.json');

      await atomicWriteFile(target, 'new\n');

      await expect(readFile(target, 'utf8')).resolves.toBe('new\n');
      expect(await readdir(directory)).toEqual(['state.json']);
    });
  });
});

describe('syncDirectory', () => {
  test('opens and syncs an existing directory', async () => {
    await withTemporaryDirectory(async (directory) => {
      await expect(syncDirectory(directory, 'linux')).resolves.toBeUndefined();
    });
  });

  test('rejects when the directory cannot be opened', async () => {
    await withTemporaryDirectory(async (directory) => {
      await expect(syncDirectory(path.join(directory, 'missing'), 'linux')).rejects.toMatchObject({ code: 'ENOENT' });
    });
  });

  test('skips the sync on Windows, which cannot open a directory for fsync', async () => {
    await withTemporaryDirectory(async (directory) => {
      await expect(syncDirectory(path.join(directory, 'missing'), 'win32')).resolves.toBeUndefined();
    });
  });
});
