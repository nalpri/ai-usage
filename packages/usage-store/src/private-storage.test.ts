import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  preparePrivateStoreFile,
  syncDirectory,
  syncParentsOfCreatedBackupDirectories,
  syncParentsOfCreatedDirectories,
} from './private-storage';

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

      expect(synced).toEqual([path.join(root, 'config'), root, path.join(root, 'config', 'ai-usage')]);
      expect(fs.lstatSync(filePath).isFile()).toBe(true);
    });
  });

  test('syncs the store directory once the empty database file exists in it', () => {
    withTemporaryDirectory((root) => {
      const filePath = path.join(root, 'usage.sqlite');
      const synced: { directory: string; databaseExists: boolean }[] = [];

      preparePrivateStoreFile(filePath, (directory) => {
        synced.push({ databaseExists: fs.existsSync(filePath), directory });
      });

      expect(synced).toEqual([{ databaseExists: true, directory: root }]);
      expect(fs.lstatSync(filePath).isFile()).toBe(true);
    });
  });

  test('syncs nothing when the store directory and the database file already exist', () => {
    withTemporaryDirectory((root) => {
      const filePath = path.join(root, 'usage.sqlite');
      fs.writeFileSync(filePath, '', { mode: 0o600 });
      const synced: string[] = [];

      preparePrivateStoreFile(filePath, (directory) => {
        synced.push(directory);
      });

      expect(synced).toEqual([]);
      expect(fs.lstatSync(filePath).isFile()).toBe(true);
    });
  });

  test('a failing sync of the store directory after the database file is created fails the preparation', () => {
    withTemporaryDirectory((root) => {
      const filePath = path.join(root, 'usage.sqlite');
      const failure = Object.assign(new Error('directory sync failed'), { code: 'EIO' });

      expect(() =>
        preparePrivateStoreFile(filePath, () => {
          throw failure;
        }),
      ).toThrow(failure);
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

  const errnoError = (code: string, syscall: string): Error =>
    Object.assign(new Error(`${code}: ${syscall}`), { code, syscall });

  test('skips a parent this process may not open and syncs the others', () => {
    for (const code of ['EACCES', 'EPERM']) {
      const synced: string[] = [];

      syncParentsOfCreatedDirectories('/root/a', '/root/a/b', (directory) => {
        if (directory === '/root') {
          throw errnoError(code, 'open');
        }
        synced.push(directory);
      });

      expect(synced).toEqual(['/root/a']);
    }
  });

  test('fails on a failed fsync and on any other failed open', () => {
    for (const failure of [errnoError('EIO', 'fsync'), errnoError('EACCES', 'fsync'), errnoError('ENOENT', 'open')]) {
      expect(() =>
        syncParentsOfCreatedDirectories('/root/a', '/root/a', () => {
          throw failure;
        }),
      ).toThrow(failure);
    }
  });

  test('skips, with the real sync, a parent that can be written and traversed but not read', () => {
    if (typeof process.getuid === 'function' && process.getuid() === 0) {
      return; // root opens any directory: there is no unreadable parent to observe
    }
    withTemporaryDirectory((root) => {
      const parent = path.join(root, 'parent');
      fs.mkdirSync(parent, { mode: 0o700 });
      fs.chmodSync(parent, 0o300);
      try {
        const filePath = path.join(parent, 'store', 'usage.sqlite');

        preparePrivateStoreFile(filePath);

        expect(fs.lstatSync(filePath).isFile()).toBe(true);
      } finally {
        fs.chmodSync(parent, 0o700);
      }
    });
  });
});

describe('syncParentsOfCreatedBackupDirectories', () => {
  test('fails when a parent cannot be opened, because the backup would be reported committed', () => {
    const failure = Object.assign(new Error('EACCES: open'), { code: 'EACCES', syscall: 'open' });

    expect(() =>
      syncParentsOfCreatedBackupDirectories('/root/a', '/root/a', () => {
        throw failure;
      }),
    ).toThrow(failure);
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
