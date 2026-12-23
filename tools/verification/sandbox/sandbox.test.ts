import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { assertPublishable } from '../evidence';
import { sandboxEnvironment } from './environment';
import { decodeFixture, digestFixture, installFixture } from './fixture';
import { captureManifest, createWorld, manifestChanges, type World, writeFixture } from './world';

let root = '';
let world: World;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'verification-sandbox-'));
  world = await createWorld(path.join(root, 'world'));
});

afterEach(() => rm(root, { force: true, recursive: true }));

const fixture = (change: Readonly<Record<string, unknown>> = {}) => ({
  files: {},
  id: 'test',
  tools: {},
  version: 1,
  ...change,
});

const refusal = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    return error;
  }
};

describe('a fixture', () => {
  test('is written below its root with the modification time it declares', async () => {
    const modifiedAt = '2026-07-15T10:00:00.000Z';
    const declared = decodeFixture(fixture({ files: { 'home/.codex/a.jsonl': { content: '{}\n', modifiedAt } } }));
    await installFixture(world, declared);
    const file = path.join(world.work, 'home/.codex/a.jsonl');
    expect(await readFile(file, 'utf8')).toBe('{}\n');
    expect((await stat(file)).mtime.toISOString()).toBe(modifiedAt);
  });

  test.each([
    ['a parent path', { files: { '../a': { content: '' } } }, 'fixture.path-escape'],
    ['an absolute path', { files: { '/a': { content: '' } } }, 'fixture.path-escape'],
    ['the root itself', { files: { '': { content: '' } } }, 'fixture.path-escape'],
    ['a host tool', { tools: { claude: { kind: 'host' } } }, 'provider.real-forbidden'],
    ['a local time', { files: { a: { content: '', modifiedAt: '2026-07-15 10:00' } } }, 'fixture.invalid-instant'],
    ['an unknown property', { mounts: [] }, 'fixture.invalid'],
  ])('is refused with %s', (_label, change, code) => {
    expect(refusal(() => decodeFixture(fixture(change)))).toMatchObject({ code });
  });

  test('is never written through a link', async () => {
    const outside = path.join(root, 'outside');
    await mkdir(outside);
    await symlink(outside, path.join(world.work, 'link'));
    const written = await writeFixture(world.work, 'link/a', 'x').catch((error: unknown) => error);
    expect(written).toMatchObject({ code: 'fixture.path-escape' });
  });

  test('has one identity per content, whatever the order of its keys', () => {
    const files = { a: { content: '1' }, b: { content: '2' } };
    const reordered = { b: { content: '2' }, a: { content: '1' } };
    const digest = digestFixture(decodeFixture(fixture({ files })));
    expect(digestFixture(decodeFixture(fixture({ files: reordered })))).toBe(digest);
    expect(digestFixture(decodeFixture(fixture({ files: { ...files, b: { content: '3' } } })))).not.toBe(digest);
  });
});

describe('the environment of a step', () => {
  test('inherits nothing and takes only known names', () => {
    process.env.AI_USAGE_VERIFICATION_LEAK = 'leaked';
    try {
      expect(Object.keys(sandboxEnvironment({ TZ: 'UTC' }, undefined))).not.toContain('AI_USAGE_VERIFICATION_LEAK');
    } finally {
      delete process.env.AI_USAGE_VERIFICATION_LEAK;
    }
    const attempt = (scenario: Record<string, string>) => refusal(() => sandboxEnvironment(scenario, undefined));
    expect(attempt({ OPENAI_API_KEY: 'x' })).toMatchObject({ code: 'environment.not-allowlisted' });
    expect(attempt({ CODEX_HOME: `${homedir()}/.codex` })).toMatchObject({ code: 'environment.host-path' });
    expect(attempt({ AI_USAGE_CLAUDE_EXECUTABLE: 'claude' })).toMatchObject({ code: 'provider.real-forbidden' });
    expect(attempt({ AI_USAGE_CLAUDE_EXECUTABLE: '/tools/claude' })).toBeUndefined();
  });
});

describe('a manifest', () => {
  test('names each added, modified and removed file', async () => {
    await writeFile(path.join(world.work, 'kept'), '1');
    await writeFile(path.join(world.work, 'edited'), '1');
    await writeFile(path.join(world.work, 'dropped'), '1');
    const before = await captureManifest(world.work);
    expect(manifestChanges(before, await captureManifest(world.work))).toEqual([]);
    await writeFile(path.join(world.work, 'edited'), '2');
    await rm(path.join(world.work, 'dropped'));
    await writeFile(path.join(world.work, 'new'), '1');
    expect(manifestChanges(before, await captureManifest(world.work))).toEqual([
      { change: 'removed', path: 'dropped' },
      { change: 'modified', path: 'edited' },
      { change: 'added', path: 'new' },
    ]);
  });
});

describe('recorded evidence', () => {
  test.each([
    ['a home path', '/home/someone/file'],
    ['a macOS home', 'opened /Users/someone/file'],
    ['the temporary directory', path.join(tmpdir(), 'run', 'file')],
    ['a bearer token', 'Authorization: Bearer abcdefghijklmnop1234'],
  ])('is refused with %s', (_label, value) => {
    expect(refusal(() => assertPublishable('Evidence', [value]))).toMatchObject({ code: 'evidence.private-text' });
  });

  test('may name paths of the sandbox', () => {
    expect(refusal(() => assertPublishable('Evidence', ['/work/home/.codex/sessions']))).toBeUndefined();
  });
});
