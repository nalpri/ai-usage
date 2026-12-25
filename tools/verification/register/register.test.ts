import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { link, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { digestJson } from '../digest';
import { digestVerifier, moduleClosure } from './closure';
import type { CheckResult, PacketRecord, ReceiptIdentity, ReceiptRecord } from './records';
import { deriveStatuses, loadRegister, receiptFileName, writeReceipt } from './register';

const SHA = 'a'.repeat(64);

const packet = (id: string, overrides: Partial<PacketRecord> = {}): PacketRecord => ({
  allowedPaths: [],
  attemptBudget: 2,
  behaviours: ['a behaviour'],
  checks: [`${id}.first`, `${id}.second`],
  data: [],
  forbiddenEffects: [],
  id,
  owner: 'test',
  prerequisites: [],
  stopCondition: 'never',
  title: id,
  version: 1,
  ...overrides,
});

const identity = (overrides: Partial<ReceiptIdentity> = {}): ReceiptIdentity => ({
  candidateCommit: null,
  clock: 'fixed',
  locks: { 'bun.lock': SHA },
  packetSha256: SHA,
  platform: 'linux-x64',
  referenceCommit: 'b'.repeat(40),
  referenceSourceSha256: SHA,
  seed: 1,
  toolchain: { bun: '1.4.4' },
  verifierSha256: SHA,
  ...overrides,
});

const identityOf = (record: PacketRecord, overrides: Partial<ReceiptIdentity> = {}): ReceiptIdentity =>
  identity({ packetSha256: digestJson(record), ...overrides });

const result = (id: string, verdict: CheckResult['verdict'] = 'pass'): CheckResult => ({
  durationMs: 1,
  id,
  kind: 'requirement',
  reason: 'because',
  verdict,
});

/** `relied` lists the receipts the prerequisites had when this one was written, in their order. */
const receiptFor = (
  record: PacketRecord,
  overrides: Partial<ReceiptRecord> = {},
  relied: readonly ReceiptRecord[] = [],
): ReceiptRecord => ({
  attempt: 1,
  decision: { approvedDifferences: [], nextAction: 'next', reason: 'all-checks-passed', verdict: 'pass' },
  execution: {
    checks: record.checks.map((id) => result(id)),
    command: 'verify',
    endedAt: '2026-01-01T00:00:01.000Z',
    resumedChecks: [],
    startedAt: '2026-01-01T00:00:00.000Z',
  },
  identity: identityOf(record),
  packet: record.id,
  prerequisites: Object.fromEntries(relied.map((receipt) => [receipt.packet, digestJson(receipt)])),
  version: 1,
  ...overrides,
});

const failing = (record: PacketRecord, attempt: number): ReceiptRecord => {
  const base = receiptFor(record, { attempt });
  return {
    ...base,
    decision: { ...base.decision, reason: 'because', verdict: 'fail' },
    execution: { ...base.execution, checks: record.checks.map((id) => result(id, 'fail')) },
  };
};

let directory = '';

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'verification-register-'));
  await mkdir(path.join(directory, 'packets'));
  await mkdir(path.join(directory, 'receipts'));
});

afterEach(() => rm(directory, { force: true, recursive: true }));

const declare = async (...packets: PacketRecord[]): Promise<void> => {
  for (const record of packets) {
    await writeFile(path.join(directory, 'packets', `${record.id}.json`), JSON.stringify(record));
  }
};

const first = packet('H0');
const second = packet('H1', { prerequisites: ['H0'] });
const secondReceipt = (): ReceiptRecord => receiptFor(second, {}, [receiptFor(first)]);
const current = new Map([
  ['H0', identityOf(first)],
  ['H1', identityOf(second)],
]);

const statesOf = async (identities: ReadonlyMap<string, ReceiptIdentity> = current) =>
  deriveStatuses(await loadRegister(directory), identities).map(({ moved, state }) => [state, ...moved]);

describe('the packet declarations', () => {
  test.each([
    ['no packet at all', [], 'register.empty'],
    ['an unknown prerequisite', [packet('H0', { prerequisites: ['H4'] })], 'register.unknown-prerequisite'],
    ['a cycle', [packet('H0', { prerequisites: ['H1'] }), second], 'register.unknown-prerequisite'],
    ['no check', [packet('H0', { checks: [] })], 'register.no-checks'],
    ['a repeated check', [packet('H0', { checks: ['H0.a', 'H0.a'] })], 'register.duplicate-check'],
  ])('refuse %s', async (_label, packets, code) => {
    await declare(...packets);
    expect(loadRegister(directory)).rejects.toMatchObject({ code });
  });

  test('come in the order of their numbers, which the names of their files do not have', async () => {
    const [fourth, tenth] = [packet('H4'), packet('H10', { prerequisites: ['H4'] })];
    await declare(tenth, fourth);
    await writeReceipt(directory, fourth, receiptFor(fourth));
    await writeReceipt(directory, tenth, receiptFor(tenth, {}, [receiptFor(fourth)]));
    const { packets, receipts } = await loadRegister(directory);
    expect(packets.map(({ id }) => id)).toEqual(['H4', 'H10']);
    expect(receipts.get('H10')).toHaveLength(1);
  });

  test('refuse a property the version does not know', async () => {
    await writeFile(path.join(directory, 'packets', 'H0.json'), JSON.stringify({ ...first, done: true }));
    expect(loadRegister(directory)).rejects.toMatchObject({ code: 'register.invalid-packet' });
  });
});

describe('a receipt', () => {
  test('is written once', async () => {
    await declare(first);
    await writeReceipt(directory, first, receiptFor(first));
    expect(writeReceipt(directory, first, receiptFor(first))).rejects.toMatchObject({ code: 'EEXIST' });
    // As a run leaves it that is killed once the receipt is there: another name of the same file.
    const filed = path.join(directory, 'receipts', receiptFileName(first.id, 1));
    const content = await readFile(filed, 'utf8');
    await link(filed, path.join(directory, 'receipt.next'));
    await writeReceipt(directory, first, receiptFor(first, { attempt: 2 }));
    expect(await readFile(filed, 'utf8')).toBe(content);
    expect(await readdir(directory)).not.toContain('receipt.next');
  });

  test.each([
    ['omits a check', { checks: [result('H0.first')] }, 'register.receipt-checks-mismatch'],
    [
      'repeats a check',
      { checks: [result('H0.first'), result('H0.first'), result('H0.second')] },
      'register.receipt-checks-mismatch',
    ],
    ['ran nothing', { checks: [] }, 'register.receipt-empty'],
    [
      'claims a pass over a failed check',
      { checks: [result('H0.first', 'fail'), result('H0.second')] },
      'register.receipt-verdict-mismatch',
    ],
  ])('is refused when it %s', (_label, execution, code) => {
    const base = receiptFor(first);
    const forged = { ...base, execution: { ...base.execution, ...execution } };
    expect(writeReceipt(directory, first, forged)).rejects.toMatchObject({ code });
  });

  test('is refused once edited, even consistently', async () => {
    await declare(first);
    const name = await writeReceipt(directory, first, failing(first, 1));
    const file = path.join(directory, 'receipts', name);
    await writeFile(file, (await readFile(file, 'utf8')).replaceAll('"fail"', '"pass"'));
    expect(loadRegister(directory)).rejects.toMatchObject({ code: 'register.receipt-altered' });
  });

  test('is refused when it was produced for another record of its packet', () => {
    const outdated = receiptFor(first, { identity: identityOf(second) });
    expect(writeReceipt(directory, first, outdated)).rejects.toMatchObject({ code: 'register.receipt-outdated' });
  });

  test('names exactly the prerequisites of its packet', () => {
    expect(writeReceipt(directory, second, receiptFor(second))).rejects.toMatchObject({
      code: 'register.receipt-prerequisites-mismatch',
    });
  });

  test('cannot skip an attempt', async () => {
    await declare(first);
    await writeReceipt(directory, first, receiptFor(first, { attempt: 2 }));
    expect(loadRegister(directory)).rejects.toMatchObject({ code: 'register.receipt-order' });
    expect(receiptFileName('H0', 2)).toBe('H0-002.json');
  });
});

describe('the state of a packet', () => {
  test('is ready without a receipt, and its dependents wait', async () => {
    await declare(first, second);
    expect(await statesOf()).toEqual([['ready'], ['pending']]);
  });

  test('is passed when receipts match the current inputs', async () => {
    await declare(first, second);
    await writeReceipt(directory, first, receiptFor(first));
    await writeReceipt(directory, second, secondReceipt());
    expect(await statesOf()).toEqual([['passed'], ['passed']]);
  });

  test.each([
    ['the verifier', { verifierSha256: 'c'.repeat(64) }, 'verifierSha256'],
    ['a lockfile', { locks: { 'bun.lock': 'c'.repeat(64) } }, 'locks'],
    ['the reference', { referenceCommit: 'c'.repeat(40) }, 'referenceCommit'],
    ['the toolchain', { toolchain: { bun: '1.4.5' } }, 'toolchain'],
    ['the candidate', { candidateCommit: 'c'.repeat(40) }, 'candidateCommit'],
  ])('is stale once %s changes, and its dependents wait again', async (_label, change, field) => {
    await declare(first, second);
    await writeReceipt(directory, first, receiptFor(first));
    await writeReceipt(directory, second, secondReceipt());
    const moved = new Map(current).set('H0', identityOf(first, change));
    expect(await statesOf(moved)).toEqual([['stale', field], ['pending']]);
  });

  test('is stale when a prerequisite was proved again, even under the same inputs', async () => {
    await declare(first, second);
    await writeReceipt(directory, first, receiptFor(first));
    await writeReceipt(directory, second, secondReceipt());
    await writeReceipt(directory, first, receiptFor(first, { attempt: 2 }));
    expect(await statesOf()).toEqual([['passed'], ['stale', 'prerequisite H0']]);
  });

  test('is blocked once its attempts under one identity are spent, and reopens when the inputs change', async () => {
    await declare(first);
    await writeReceipt(directory, first, failing(first, 1));
    expect(await statesOf()).toEqual([['failed']]);
    await writeReceipt(directory, first, failing(first, 2));
    expect(await statesOf()).toEqual([['blocked']]);
    const changed = new Map([['H0', identityOf(first, { verifierSha256: 'c'.repeat(64) })]]);
    expect(await statesOf(changed)).toEqual([['stale', 'verifierSha256']]);
  });
});

describe('a packet whose record changed', () => {
  test('keeps its older receipts readable, as stale history', async () => {
    const recorded = packet('H1');
    await declare(first, recorded);
    await writeReceipt(directory, first, receiptFor(first));
    await writeReceipt(directory, recorded, receiptFor(recorded));
    const changed = packet('H1', { checks: ['H1.other'], prerequisites: ['H0'] });
    await declare(changed);
    const identities = new Map(current).set('H1', identityOf(changed));
    expect(await statesOf(identities)).toEqual([['passed'], ['stale', 'packetSha256']]);
  });
});

describe('spent attempts', () => {
  const failingSecond = (attempt: number, relied: ReceiptRecord): ReceiptRecord => {
    const { decision, execution } = failing(second, attempt);
    return receiptFor(second, { attempt, decision, execution }, [relied]);
  };

  test('are not handed back by proving a prerequisite again under the same inputs', async () => {
    await declare(first, second);
    const proofs = [1, 2, 3].map((attempt) => receiptFor(first, { attempt }));
    for (const [index, proof] of proofs.slice(0, 2).entries()) {
      await writeReceipt(directory, first, proof);
      await writeReceipt(directory, second, failingSecond(index + 1, proof));
    }
    await writeReceipt(directory, first, receiptFor(first, { attempt: 3 }));
    expect(await statesOf()).toEqual([['passed'], ['blocked']]);
  });

  test('are handed back when a prerequisite passes under other inputs', async () => {
    await declare(first, second);
    const proof = receiptFor(first);
    await writeReceipt(directory, first, proof);
    await writeReceipt(directory, second, failingSecond(1, proof));
    await writeReceipt(directory, second, failingSecond(2, proof));
    const changed = identityOf(first, { verifierSha256: 'c'.repeat(64) });
    await writeReceipt(directory, first, receiptFor(first, { attempt: 2, identity: changed }));
    expect(await statesOf(new Map(current).set('H0', changed))).toEqual([['passed'], ['stale', 'prerequisite H0']]);
  });
});

describe('the verifier closure', () => {
  test('refuses declared data that lives outside the verifier', async () => {
    const verifier = path.join(directory, 'verifier');
    await mkdir(verifier);
    await writeFile(path.join(directory, 'outside.json'), '{}');
    await writeFile(path.join(verifier, 'inside.json'), '{}');
    await symlink(path.join(directory, 'outside.json'), path.join(verifier, 'link.json'));
    expect(await digestVerifier(verifier, [], ['inside.json'])).toHaveLength(64);
    expect(digestVerifier(verifier, [], ['../outside.json'])).rejects.toMatchObject({ code: 'verifier.foreign-data' });
    expect(digestVerifier(verifier, [], ['link.json'])).rejects.toMatchObject({ code: 'verifier.foreign-data' });
    expect(digestVerifier(verifier, [], ['absent.json'])).rejects.toMatchObject({ code: 'verifier.missing-data' });
  });

  test('follows relative imports and refuses one that leaves the verifier', async () => {
    const verifier = path.join(directory, 'verifier');
    await mkdir(verifier);
    await writeFile(path.join(directory, 'product.ts'), 'export const product = 1;\n');
    await writeFile(path.join(verifier, 'leaf.ts'), 'export const leaf = 1;\n');
    await writeFile(path.join(verifier, 'root.ts'), "import { leaf } from './leaf';\nconsole.log(leaf);\n");
    await writeFile(path.join(verifier, 'bad.ts'), "import { product } from '../product';\nconsole.log(product);\n");
    expect(await moduleClosure(verifier, ['root.ts'])).toEqual(['leaf.ts', 'root.ts']);
    expect(moduleClosure(verifier, ['bad.ts'])).rejects.toMatchObject({ code: 'verifier.foreign-import' });
    const before = await digestVerifier(verifier, [], ['root.ts']);
    await writeFile(path.join(verifier, 'leaf.ts'), 'export const leaf = 2;\n');
    expect(await digestVerifier(verifier, [], ['root.ts'])).not.toBe(before);
  });
});
