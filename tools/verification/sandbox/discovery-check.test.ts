import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { chmod, link, mkdir, mkdtemp, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hostToolEnvironment, runCommand } from '../run-command';
import { type Found, type Look, lookAt, settledRefusal } from './discovery';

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

const find = async (timeoutMs = 5000, publishMs = timeoutMs): Promise<Found | string> => {
  const script = path.join(import.meta.dir, 'discovery-check.ts');
  const { exitCode, stdout } = await runCommand(
    [process.execPath, script, document, INSTALLATION, String(PORT), database, String(timeoutMs), String(publishMs)],
    { cwd: root, env: hostToolEnvironment() },
  );
  return exitCode === 0 ? (JSON.parse(stdout) as Found) : `exited ${exitCode}`;
};
const check = async (timeoutMs?: number) => {
  const found = await find(timeoutMs);
  return typeof found === 'string' ? found : found.refusal;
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

test('a directory that its owner has yet to open to itself is waited for', async () => {
  const directory = path.dirname(document);
  await chmod(directory, 0o600);
  const checked = check();
  await Bun.sleep(1000);
  await chmod(directory, 0o700);
  await publish(right);
  expect(await checked).toBeNull();
  await chmod(directory, 0o600);
  expect(await check(600)).toBe('unreadable');
  await chmod(directory, 0o700);
});

/** What comes of these readings, the last one for ever, and when. The clock moves with each pause, and as a look says. */
const settle = async (
  looks: readonly (Look & { readonly takes?: number })[],
  { appearMs = 20_000, publishMs = 20_000 } = {},
) => {
  let at = 0;
  let turn = 0;
  const settled = await settledRefusal(
    () => {
      const reading = looks[Math.min(turn, looks.length - 1)] as (typeof looks)[number];
      turn += 1;
      at += reading.takes ?? 0;
      return Promise.resolve(reading);
    },
    {
      appearMs,
      now: () => at,
      pause: (ms) => {
        at += ms;
        return Promise.resolve();
      },
      publishMs,
    },
  );
  return { at, ...settled };
};
const waitedFor = async (...given: Parameters<typeof settle>) => {
  const { at, refusal } = await settle(...given);
  return { at, refusal };
};
const again = (look: Look, times: number): Look[] => Array.from({ length: times }, () => look);
const RIGHT = { refusal: null, state: 'right' };

test('a document that changed while it was read is read again, right or wrong', async () => {
  expect(
    await waitedFor([
      { refusal: null, state: null },
      { refusal: 'wrong-port', state: 'then' },
    ]),
  ).toEqual({
    at: 270,
    refusal: 'wrong-port',
  });
  expect(await waitedFor([...again({ refusal: 'wrong-port', state: null }, 100), RIGHT])).toEqual({
    at: 1000,
    refusal: null,
  });
});

test('a document is wrong once it stayed so, and not because one look took long', async () => {
  const wrong = (state: string) => again({ refusal: 'wrong-port', state }, 20);
  expect((await waitedFor([...wrong('one'), ...wrong('two'), ...wrong('three'), RIGHT])).refusal).toBeNull();
  expect((await waitedFor([{ refusal: 'wrong-port', state: 'one', takes: 5000 }, RIGHT])).refusal).toBeNull();
  const replacedForEver = Array.from({ length: 3000 }, (_, turn) => ({ refusal: 'wrong-port', state: String(turn) }));
  expect(await waitedFor(replacedForEver)).toEqual({ at: 20_010, refusal: 'wrong-port' });
});

test('a document on its way is waited for as long as there is time for it, and one that is absent separately', async () => {
  for (const refusal of ['never-published', 'not-json', 'unreadable']) {
    const onTheWay = { refusal, state: 'one' };
    expect((await waitedFor([...again(onTheWay, 1900), RIGHT])).refusal).toBeNull();
    expect(await waitedFor([onTheWay])).toEqual({ at: 20_010, refusal });
    // Without any time left it still has what any document has to settle.
    expect((await waitedFor([...again(onTheWay, 20), RIGHT], { publishMs: 0 })).refusal).toBeNull();
    expect(await waitedFor([onTheWay], { publishMs: 0 })).toEqual({ at: 260, refusal });
  }
  const absent = { refusal: 'missing', state: 'none' };
  expect((await waitedFor([...again(absent, 1900), RIGHT], { publishMs: 0 })).refusal).toBeNull();
  expect(await waitedFor([absent])).toEqual({ at: 20_010, refusal: 'missing' });
  expect(await waitedFor([{ refusal: null, state: null }])).toEqual({ at: 20_010, refusal: 'never-published' });
});

test('a document that takes the place of one that was taken away has the time of any other', async () => {
  const old = again({ refusal: 'wrong-port', state: 'old' }, 10);
  const absent = again({ refusal: 'missing', state: null }, 40);
  expect(await waitedFor([...old, ...absent, RIGHT], { publishMs: 0 })).toEqual({ at: 500, refusal: null });
  // One that comes and goes is not waited for without an end.
  const comesAndGoes = Array.from({ length: 5000 }, () => [...old, ...absent]).flat();
  expect(await waitedFor(comesAndGoes, { publishMs: 0 })).toEqual({ at: 20_100, refusal: 'missing' });
});

test('the time that a document was there is told without the time it took to appear', async () => {
  const absent = again({ refusal: 'missing', state: null }, 1990);
  const wrong = { refusal: 'wrong-port', state: 'one' };
  expect(await settle([...absent, wrong])).toEqual({ at: 20_160, refusal: 'wrong-port', thereMs: 260 });
  expect(await settle([...again(wrong, 10), ...again({ refusal: 'missing', state: null }, 10), wrong])).toEqual({
    at: 460,
    refusal: 'wrong-port',
    thereMs: 360,
  });
});

const lookOnce = (readText?: Parameters<typeof lookAt>[1]) =>
  lookAt({ databasePath: database, document, installation: INSTALLATION, port: PORT }, readText);

test('a document that is replaced while it is read is no reading', async () => {
  await publish(right);
  expect(await lookOnce()).toEqual({ refusal: null, state: expect.any(String) });
  const replaced = await lookOnce(async (file) => {
    const next = path.join(root, 'next');
    await writeFile(next, 'no json', { mode: 0o644 });
    await rename(next, document);
    return file.readFile('utf8');
  });
  expect(replaced).toEqual({ refusal: null, state: null });
});

test('a document that is there at neither end of a reading is no reading', async () => {
  expect(await lookOnce()).toEqual({ refusal: 'missing', state: null });
  await publish(right);
  const removed = await lookOnce(async (file) => {
    await unlink(document);
    return file.readFile('utf8');
  });
  expect(removed).toEqual({ refusal: null, state: null });
});

test('an engine can be asked when its document holds a token, whatever else is wrong with it', async () => {
  const { token: _, ...withoutToken } = right;
  const askable: Readonly<Record<string, boolean>> = {
    [JSON.stringify(right)]: true,
    [JSON.stringify({ ...right, port: PORT + 1 })]: true,
    [JSON.stringify({ ...right, more: 1 })]: true,
    [JSON.stringify(withoutToken)]: false,
    [JSON.stringify({ ...right, token: { toString: null } })]: false,
    [JSON.stringify({ ...right, token: 'short' })]: false,
    [JSON.stringify(right).slice(0, -1)]: false,
    null: false,
  };
  for (const [content, canBeAsked] of Object.entries(askable)) {
    await publish(content);
    expect(await find(300)).toMatchObject({ canBeAsked });
  }
  await rm(document);
  await mkdir(document);
  expect(await find(300)).toMatchObject({ canBeAsked: false, refusal: 'not-a-file' });
});

test('what is written beside a document does not change it', async () => {
  await publish(right);
  const { state } = await lookOnce(async (file) => {
    await writeFile(path.join(path.dirname(document), 'engine.log'), 'x');
    return file.readFile('utf8');
  });
  expect(state).not.toBeNull();
  expect((await lookOnce()).state).toBe(state);
});

test('a directory is judged once there is a document in it', async () => {
  await chmod(path.dirname(document), 0o755);
  expect((await lookOnce()).refusal).toBe('missing');
  await publish(right);
  expect((await lookOnce()).refusal).toBe('directory-open-to-others');
});

test('a document with a second name beside it is on its way, and with a third one or one elsewhere it is not', async () => {
  const beside = (name: string) => path.join(path.dirname(document), name);
  await publish(right);
  await link(document, beside('one.tmp'));
  expect((await lookOnce()).refusal).toBe('never-published');
  // Nobody can tell where the second name is.
  await chmod(path.dirname(document), 0o300);
  expect((await lookOnce()).refusal).toBe('never-published');
  await chmod(path.dirname(document), 0o700);
  await link(document, beside('two.tmp'));
  expect((await lookOnce()).refusal).toBe('not-a-file');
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
      [JSON.stringify({ ...right, token: { toString: null } })]: 'wrong-token',
      [JSON.stringify({ ...right, instanceId: { toString: null } })]: 'wrong-instanceId',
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
