import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, linkSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { preparePrivateSqliteFile } from './private-storage';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { force: true, recursive: true });
  }
});

const scratch = (): string => {
  const root = mkdtempSync(path.join(tmpdir(), 'private-sqlite-file-'));
  roots.push(root);
  return root;
};

const modeOf = (filePath: string): number => lstatSync(filePath).mode % 0o1000;

describe('preparePrivateSqliteFile', () => {
  test('creates an empty owner-only file in an owner-only directory', () => {
    const filePath = path.join(scratch(), 'cache', 'session-cache.sqlite');
    preparePrivateSqliteFile(filePath);
    expect(lstatSync(filePath).isFile()).toBe(true);
    expect(lstatSync(filePath).size).toBe(0);
    expect(modeOf(filePath)).toBe(0o600);
    expect(modeOf(path.dirname(filePath))).toBe(0o700);
  });

  test('repairs an existing file created with a wider mode, keeping its content', () => {
    const filePath = path.join(scratch(), 'session-cache.sqlite');
    writeFileSync(filePath, 'existing', { mode: 0o644 });
    chmodSync(filePath, 0o644);
    preparePrivateSqliteFile(filePath);
    expect(modeOf(filePath)).toBe(0o600);
    expect(lstatSync(filePath).size).toBe('existing'.length);
  });

  test('refuses a symlink at the path and leaves its target untouched', () => {
    const root = scratch();
    const target = path.join(root, 'target');
    writeFileSync(target, '', { mode: 0o644 });
    chmodSync(target, 0o644);
    const filePath = path.join(root, 'session-cache.sqlite');
    symlinkSync(target, filePath);
    expect(() => preparePrivateSqliteFile(filePath)).toThrow('unsafe');
    expect(modeOf(target)).toBe(0o644);
  });

  test('refuses a directory at the path', () => {
    const filePath = path.join(scratch(), 'session-cache.sqlite');
    mkdirSync(filePath);
    expect(() => preparePrivateSqliteFile(filePath)).toThrow('unsafe');
  });

  test('refuses a file with a second hard link and leaves the other link as it was', () => {
    const root = scratch();
    const other = path.join(root, 'other');
    writeFileSync(other, '', { mode: 0o644 });
    chmodSync(other, 0o644);
    const filePath = path.join(root, 'session-cache.sqlite');
    linkSync(other, filePath);
    expect(() => preparePrivateSqliteFile(filePath)).toThrow('unsafe');
    expect(modeOf(other)).toBe(0o644);
  });
});
