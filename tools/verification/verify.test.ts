import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { failed, passed } from './checks';
import { loadReferencePin } from './reference/pin';
import { hostToolEnvironment, requireCommand } from './run-command';
import { type VerifyRequest, verifyPackets } from './verify';

/** Each rests on the one before it. */
const PACKETS = ['H0', 'H1', 'H2'];

let repository: string;
beforeEach(async () => {
  repository = await mkdtemp(path.join(tmpdir(), 'verify-'));
  await mkdir(path.join(repository, 'register', 'packets'), { recursive: true });
  await mkdir(path.join(repository, 'register', 'receipts'));
  await writeFile(path.join(repository, 'bun.lock'), '');
  await requireCommand(
    ['git', '-C', repository, 'init', '--quiet'],
    { cwd: repository, env: hostToolEnvironment() },
    'test.no-repository',
  );
  for (const [index, id] of PACKETS.entries()) {
    const record = {
      allowedPaths: [],
      attemptBudget: 1,
      behaviours: ['a behaviour'],
      checks: [`${id}.check`],
      data: [],
      forbiddenEffects: [],
      id,
      owner: 'test',
      prerequisites: PACKETS.slice(Math.max(0, index - 1), index),
      stopCondition: 'never',
      title: id,
      version: 1,
    };
    await writeFile(path.join(repository, 'register', 'packets', `${id}.json`), JSON.stringify(record));
  }
});
afterEach(async () => {
  await rm(repository, { force: true, recursive: true });
});

/** What a run did, where the packet `broken` fails. */
const verify = async (request: Partial<VerifyRequest>, broken?: string) => {
  const ran: string[] = [];
  const packets = Object.fromEntries(
    PACKETS.map((packet) => {
      const run = () => Promise.resolve(packet === broken ? failed('broken') : passed('whole'));
      return [packet, { checks: [{ id: `${packet}.check`, kind: 'requirement' as const, run }], module: 'digest.ts' }];
    }),
  );
  const location = { packets, register: path.join(repository, 'register'), repository, verifier: import.meta.dir };
  const { outcome, restsOn } = await verifyPackets(location, await loadReferencePin(), {
    isFast: false,
    isPart: false,
    onCheck: ({ id }) => ran.push(id),
    onDiagnostic: () => undefined,
    onRejected: () => undefined,
    record: false,
    requested: [],
    ...request,
  });
  return { outcome, ran, restsOn };
};

describe('a part of a verification', () => {
  test('runs the packets named and says what it takes for granted', async () => {
    expect(await verify({ requested: ['H2'] })).toEqual({
      outcome: 'pass',
      ran: ['H0.check', 'H1.check', 'H2.check'],
      restsOn: [],
    });
    expect(await verify({ isPart: true, requested: ['H2'] })).toEqual({
      outcome: 'pass',
      ran: ['H2.check'],
      restsOn: ['H1'],
    });
  });

  test('keeps the order of its own packets, and goes on with none that rests on one that failed', async () => {
    const part = { isPart: true, requested: ['H2', 'H1'] };
    expect(await verify(part)).toEqual({ outcome: 'pass', ran: ['H1.check', 'H2.check'], restsOn: ['H0'] });
    expect(await verify(part, 'H1')).toEqual({ outcome: 'fail', ran: ['H1.check'], restsOn: ['H0'] });
  });

  test('has names that are declared, and leaves no receipt', async () => {
    await expect(verify({ isPart: true })).rejects.toThrow('Name the packets');
    await expect(verify({ isPart: true, requested: ['H3'] })).rejects.toThrow('No packet H3');
    await expect(verify({ isPart: true, record: true, requested: ['H2'] })).rejects.toThrow('no receipt');
  });
});
