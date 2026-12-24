import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { chmod, link, mkdir, mkdtemp, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hostToolEnvironment, runCommand } from '../run-command';

const PORT = 4180;
const INSTALLATION = '/product';
/** Each document that is wrong is waited for: it may still change. */
const SLOW_TEST_MS = 30_000;

let root: string;
let document: string;
let database: string;
let right: Readonly<Record<string, unknown>>;
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), 'discovery-')));
  database = path.join(root, 'usage-store.sqlite');
  document = path.join(root, 'engine', 'rendezvous.json');
  await mkdir(path.dirname(document), { mode: 0o700 });
  right = {
    instanceId: 'b7ff4fd3-0000-4000-8000-000000000001',
    port: PORT,
    protocolVersion: 5,
    targetId: createHash('sha256')
      .update(JSON.stringify([database, INSTALLATION]))
      .digest('hex'),
    token: 'A'.repeat(43),
  };
});
afterEach(() => rm(root, { force: true, recursive: true }));

const publish = (content: unknown, mode = 0o600) =>
  writeFile(document, typeof content === 'string' ? content : JSON.stringify(content), { mode });

const check = async (timeoutMs = 5000) => {
  const script = path.join(import.meta.dir, 'discovery-check.ts');
  const { exitCode, stdout } = await runCommand(
    [process.execPath, script, document, INSTALLATION, String(PORT), database, String(timeoutMs)],
    { cwd: root, env: hostToolEnvironment() },
  );
  return exitCode === 0 ? (JSON.parse(stdout) as string | null) : `exited ${exitCode}`;
};

test('a document that a client of the engine takes is waited for and accepted', async () => {
  const checked = check();
  await Bun.sleep(100);
  await publish(right);
  expect(await checked).toBeNull();
});

test('a document that is still being published is waited for, however slow the engine is', async () => {
  // As the reference publishes it: written under another name, linked to its own, and the other name taken away.
  const temporary = path.join(path.dirname(document), '.rendezvous.tmp');
  await writeFile(temporary, JSON.stringify(right), { mode: 0o600 });
  await link(temporary, document);
  const checked = check();
  await Bun.sleep(1500);
  await unlink(temporary);
  expect(await checked).toBeNull();
});

test('a document that is replaced while it is read is read again', async () => {
  const text = JSON.stringify(right);
  const checked = check();
  const next = path.join(root, 'next');
  // Never the same for long, and wrong in another way each time: cut short, that of another engine, and gone.
  for (let round = 0; round < 60; round += 1) {
    const { [round % 3]: content = '' } = [
      text.slice(0, round),
      JSON.stringify({ ...right, port: PORT + round + 1 }),
      '',
    ];
    await writeFile(next, content, { mode: 0o600 });
    await rename(next, document);
    await Bun.sleep(20);
    if (round % 3 === 2) {
      await unlink(document);
    }
  }
  await publish(right);
  expect(await checked).toBeNull();
});

test('a document that is written slowly is waited for', async () => {
  await publish('');
  const checked = check();
  await Bun.sleep(600);
  await publish(JSON.stringify(right).slice(0, 40));
  await Bun.sleep(600);
  await publish(right);
  expect(await checked).toBeNull();
});

test('a document that stays a directory or a link is no file', async () => {
  await mkdir(document);
  expect(await check()).toBe('not-a-file');
  await rm(document, { recursive: true });
  await symlink('nowhere', document);
  expect(await check()).toBe('not-a-file');
});

test('a document whose publication never ends is refused', async () => {
  await publish(right);
  await link(document, path.join(path.dirname(document), '.rendezvous.tmp'));
  expect(await check(600)).toBe('never-published');
});

test('a document that never comes is no document', async () => {
  expect(await check(50)).toBe('exited 1');
});

test(
  'a document that a client would refuse is refused by what is wrong with it',
  async () => {
    const { token: _, ...withoutToken } = right;
    const refused: Readonly<Record<string, string>> = {
      '{}': 'other-fields',
      'no json': 'not-json',
      [' '.repeat(5000)]: 'too-long',
      [JSON.stringify(withoutToken)]: 'other-fields',
      [JSON.stringify({ ...right, more: 1 })]: 'other-fields',
      [JSON.stringify({ ...right, instanceId: '' })]: 'wrong-instanceId',
      [JSON.stringify({ ...right, port: PORT + 1 })]: 'wrong-port',
      [JSON.stringify({ ...right, port: String(PORT) })]: 'wrong-port',
      [JSON.stringify({ ...right, protocolVersion: 4 })]: 'wrong-protocolVersion',
      [JSON.stringify({ ...right, targetId: 'a'.repeat(64) })]: 'wrong-targetId',
      [JSON.stringify({ ...right, token: 'short' })]: 'wrong-token',
    };
    for (const [content, reason] of Object.entries(refused)) {
      await publish(content);
      expect(await check(1000)).toBe(reason);
    }
  },
  SLOW_TEST_MS,
);

test(
  'a document that others may read, change or replace is refused',
  async () => {
    await publish(right);
    const directory = path.dirname(document);
    await chmod(document, 0o640);
    expect(await check()).toBe('open-to-others');
    await chmod(document, 0o600);
    await chmod(directory, 0o755);
    expect(await check()).toBe('directory-open-to-others');
    await chmod(directory, 0o700);
    expect(await check()).toBeNull();
    await link(document, path.join(root, 'other-name'));
    expect(await check()).toBe('not-a-file');
    await rm(document);
    await symlink(path.join(root, 'other-name'), document);
    expect(await check()).toBe('not-a-file');
    await rename(directory, path.join(root, 'elsewhere'));
    await symlink(path.join(root, 'elsewhere'), directory);
    expect(await check()).toBe('directory-elsewhere');
  },
  SLOW_TEST_MS,
);
