import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { chmod, link, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hostToolEnvironment, runCommand } from '../run-command';

const PORT = 4180;
const INSTALLATION = '/product';
/** Each document that is wrong is waited for: it may be about to be right. */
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
      expect(await check()).toBe(reason);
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
