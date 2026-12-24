import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { assertPublishable } from '../evidence';
import { openCallLog } from './call-log';
import { sandboxEnvironment } from './environment';
import { CALL_SOCKET_NAME } from './fake-tool-protocol';
import { decodeFixture, digestFixture, installFixture } from './fixture';
import { loadedObjects, programInterpreter, resolveHostTools } from './host-tools';
import {
  captureManifest,
  captureTree,
  createWorld,
  manifestChanges,
  removeTree,
  type World,
  writeFixture,
} from './world';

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

  test('holds bytes that are no text', async () => {
    const bytes = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0xff]);
    const content = bytes.toString('base64');
    await installFixture(world, decodeFixture(fixture({ files: { a: { content, encoding: 'base64' } } })));
    expect(await readFile(path.join(world.work, 'a'))).toEqual(bytes);
  });

  test.each([
    ['a parent path', { files: { '../a': { content: '' } } }, 'fixture.path-escape'],
    ['an absolute path', { files: { '/a': { content: '' } } }, 'fixture.path-escape'],
    ['the root itself', { files: { '': { content: '' } } }, 'fixture.path-escape'],
    ['a host tool', { tools: { claude: { kind: 'host' } } }, 'provider.real-forbidden'],
    ['a local time', { files: { a: { content: '', modifiedAt: '2026-07-15 10:00' } } }, 'fixture.invalid-instant'],
    ['an unknown property', { mounts: [] }, 'fixture.invalid'],
    [
      'an addition to a file that is not there',
      { files: { a: { appended: true, content: '' } } },
      'fixture.nothing-to-append',
    ],
  ])('is refused with %s', (_label, change, code) => {
    expect(refusal(() => decodeFixture(fixture(change)))).toMatchObject({ code });
  });

  test('never replaces what already waits at its staging path', async () => {
    const outside = path.join(root, 'outside');
    await writeFile(outside, 'kept');
    await symlink(outside, path.join(world.work, 'a.staged'));
    expect(writeFixture(world.work, 'a', 'x')).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await readFile(outside, 'utf8')).toBe('kept');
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

describe('removing a tree', () => {
  test('opens locked directories and leaves what a link points to alone', async () => {
    const outside = path.join(root, 'outside');
    await mkdir(outside, { mode: 0o500 });
    const locked = path.join(world.work, 'locked');
    await mkdir(path.join(locked, 'inner'), { recursive: true });
    await writeFile(path.join(locked, 'inner', 'file'), 'x');
    await symlink(outside, path.join(locked, 'link'));
    await chmod(path.join(locked, 'inner'), 0o500);
    await chmod(locked, 0);
    await removeTree(world.root);
    expect(await readdir(root)).toEqual(['outside']);
    expect((await stat(outside)).mode % 0o1000).toBe(0o500);
  });

  test('accepts one that is already gone', async () => {
    await removeTree(path.join(root, 'absent'));
  });
});

describe('the call log', () => {
  const report = (lines: string): Promise<string> =>
    new Promise((resolve, reject) => {
      const socket = connect(path.join(world.effects, CALL_SOCKET_NAME));
      let answer = '';
      socket.setEncoding('utf8');
      socket.on('data', (chunk: string) => {
        answer += chunk;
      });
      socket.on('error', reject);
      socket.on('close', () => resolve(answer));
      socket.write(lines);
    });

  test('acknowledges each call once it holds it, in order, and says how often it came before', async () => {
    const log = await openCallLog(world);
    const calls = ['initialize', null, 'initialize'].map((method) => ({
      arguments: ['app-server'],
      method,
      parameters: { refreshToken: false },
      process: 7,
      tool: 'codex',
    }));
    const answers: string[] = [];
    for (const call of calls) {
      answers.push(await report(`${JSON.stringify(call)}\n`));
    }
    expect(answers).toEqual(['recorded 0\n', 'recorded 0\n', 'recorded 1\n']);
    expect(log.calls()).toEqual(calls);
    expect(log.arrivals().map(({ method }) => method)).toEqual(calls.map(({ method }) => method));
    await log.close();
  });

  test('refuses to answer for a record it cannot read', async () => {
    const log = await openCallLog(world);
    await report('not json\n');
    expect(refusal(log.calls)).toMatchObject({ code: 'evidence.invalid-call' });
    await log.close();
  });
});

describe('a manifest', () => {
  test('tells the size alone of what is too large to be read', async () => {
    await writeFixture(world.work, 'a/small', '1234');
    await writeFixture(world.work, 'b/large', '12345678');
    await writeFixture(world.work, 'c/small', '1234');
    const { manifest } = await captureTree(world.work, undefined, 10);
    expect(manifest.get('b/large')).toBe('file 600 unread 8');
    expect(manifest.get('c/small')).toBe(manifest.get('a/small') ?? '');
    // Larger than any disk, and nothing on this one.
    Bun.spawnSync(['truncate', '--size=1T', path.join(world.work, 'b', 'large')]);
    const unread = await captureManifest(world.work);
    expect(unread.get('b/large')).toBe('file 600 unread 1099511627776');
    // Nobody knows that it stayed the same.
    expect(manifestChanges(unread, unread)).toEqual([{ change: 'modified', path: 'b/large' }]);
  });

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

describe('the libraries of a program', () => {
  test('are listed with its loader, whether or not the program is privileged', async () => {
    const { mount } = await resolveHostTools();
    const loader = await programInterpreter(mount);
    const libraries = await loadedObjects(mount);
    expect(loader).toStartWith('/');
    expect(libraries).toContain(String(loader));
    expect(libraries.some((library) => path.basename(library).startsWith('libmount.so'))).toBe(true);
  });

  test('are refused for what is not a program', async () => {
    const script = path.join(root, 'script');
    await writeFile(script, `#!/bin/sh\n${'exit 0\n'.repeat(20)}`);
    await expect(loadedObjects(script)).rejects.toMatchObject({ code: 'sandbox.unavailable' });
  });
});

describe('recorded evidence', () => {
  test.each([
    ['a home path', '/home/someone/file'],
    ['a macOS home', 'opened /Users/someone/file'],
    ['the temporary directory', path.join(tmpdir(), 'run', 'file')],
    ['a home path on a later line', 'error:\n/home/someone/file'],
    ['a home path after an option letter', 'git -C/home/someone/file'],
    ['a Windows home', String.raw`C:\Users\someone\file`],
    ['a home path as a key', { '/home/someone/file': 1 }],
    ['a home path in a JSON pointer', '/steps/~1home~1someone~1file/0'],
    ['a bearer token', 'Authorization: Bearer abcdefghijklmnop1234'],
  ])('is refused with %s', (_label, value) => {
    expect(refusal(() => assertPublishable('Evidence', [value]))).toMatchObject({ code: 'evidence.private-text' });
  });

  test('may name paths of the sandbox', () => {
    const paths = [
      '/work/home/.codex/sessions',
      '/work/tmp/copy.db',
      'in /product/apps, not on the host',
      '/~1work~1home~1.codex/0',
    ];
    expect(refusal(() => assertPublishable('Evidence', paths))).toBeUndefined();
  });
});
