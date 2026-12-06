import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { preparePrivateStoreFile, syncDirectory, syncParentsOfCreatedDirectories } from './private-storage';

const withTemporaryDirectory = (run: (directory: string) => void): void => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'ai-usage-private-storage-')));
  try {
    run(directory);
  } finally {
    fs.rmSync(directory, { force: true, recursive: true });
  }
};

describe('preparePrivateStoreFile', () => {
  test('syncs the parent of every directory it creates for the store', () => {
    withTemporaryDirectory((root) => {
      const filePath = path.join(root, 'config', 'ai-usage', 'usage.sqlite');
      const synced: string[] = [];

      preparePrivateStoreFile(filePath, (directory) => {
        synced.push(directory);
        syncDirectory(directory);
      });

      expect(synced).toEqual([path.join(root, 'config'), root]);
      expect(fs.lstatSync(filePath).isFile()).toBe(true);
    });
  });

  test('syncs nothing when the store directory already exists', () => {
    withTemporaryDirectory((root) => {
      const filePath = path.join(root, 'usage.sqlite');
      const synced: string[] = [];

      preparePrivateStoreFile(filePath, (directory) => {
        synced.push(directory);
      });

      expect(synced).toEqual([]);
      expect(fs.lstatSync(filePath).isFile()).toBe(true);
    });
  });

  test('a failing directory sync fails the preparation', () => {
    withTemporaryDirectory((root) => {
      const filePath = path.join(root, 'store', 'usage.sqlite');
      const failure = Object.assign(new Error('directory sync failed'), { code: 'EIO' });

      expect(() =>
        preparePrivateStoreFile(filePath, () => {
          throw failure;
        }),
      ).toThrow(failure);
    });
  });
});

describe('syncParentsOfCreatedDirectories', () => {
  test('syncs from the deepest created directory up to the parent of the first one', () => {
    const synced: string[] = [];

    syncParentsOfCreatedDirectories('/root/a', '/root/a/b/c', (directory) => {
      synced.push(directory);
    });

    expect(synced).toEqual(['/root/a/b', '/root/a', '/root']);
  });
});

describe('syncDirectory', () => {
  test('opens and syncs an existing directory', () => {
    withTemporaryDirectory((root) => {
      expect(() => syncDirectory(root, 'linux')).not.toThrow();
    });
  });

  test('throws when the directory cannot be opened', () => {
    withTemporaryDirectory((root) => {
      expect(() => syncDirectory(path.join(root, 'missing'), 'linux')).toThrow(
        expect.objectContaining({ code: 'ENOENT' }),
      );
    });
  });

  test('skips the sync on Windows, which cannot open a directory for fsync', () => {
    withTemporaryDirectory((root) => {
      expect(() => syncDirectory(path.join(root, 'missing'), 'win32')).not.toThrow();
    });
  });
});
