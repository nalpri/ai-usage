import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { digestJson } from '../digest';
import { hostToolEnvironment, requireCommand } from '../run-command';
import {
  assertOwnNotes,
  CHECK_DIRECTORY_PREFIX,
  type Current,
  emptyJournal,
  endJournal,
  isLatest,
  type Journal,
  journalPath,
  removeJournal,
  resumeJournal,
  saveJournal,
  withFinished,
  withProgress,
} from './journal';
import type { ReceiptIdentity, ReceiptRecord } from './records';
import type { Register } from './register';

const COMMAND = 'bun run verification verify';
const SHA = 'a'.repeat(64);

const identity = (verifierSha256 = SHA): ReceiptIdentity => ({
  candidateCommit: null,
  clock: 'fixed',
  locks: {},
  packetSha256: SHA,
  platform: 'linux-x64',
  referenceCommit: 'b'.repeat(40),
  referenceSourceSha256: SHA,
  seed: 1,
  toolchain: {},
  verifierSha256,
});

const receipt = (packet: string, prerequisites: Record<string, string> = {}): ReceiptRecord => ({
  attempt: 1,
  decision: { approvedDifferences: [], nextAction: 'next', reason: 'all-checks-passed', verdict: 'pass' },
  execution: { checks: [], command: COMMAND, endedAt: 'later', resumedChecks: [], startedAt: 'earlier' },
  identity: identity(),
  packet,
  prerequisites,
  version: 1,
});

const FIRST = receipt('H0');
const SECOND = receipt('H1', { H0: digestJson(FIRST) });
const running = (overrides: Partial<Current> = {}): Current => ({
  checks: [{ durationMs: 1, id: 'H2.first', kind: 'requirement', reason: 'because', verdict: 'fail' }],
  identity: identity(),
  packet: 'H2',
  prerequisites: { H1: digestJson(SECOND) },
  startedAt: 'earlier',
  temporaryDirectory: null,
  ...overrides,
});
const LEFT: Journal = { ...emptyJournal(COMMAND), finished: [FIRST, SECOND], unfinished: [running()] };

const nothingFiled: Register = { packets: [], receipts: new Map() };
const identities = (moved?: string) =>
  new Map(['H0', 'H1', 'H2'].map((id) => [id, identity(id === moved ? 'c'.repeat(64) : SHA)]));

let directory = '';
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'verification-journal-'));
});
afterEach(() => rm(directory, { force: true, recursive: true }));

const resume = (moved?: string, register = nothingFiled, command = COMMAND) =>
  resumeJournal(directory, command, { identities: identities(moved), register });

test('a receipt is the latest, superseded, or not filed yet', () => {
  const filed = (...receipts: ReceiptRecord[]): Register => ({ packets: [], receipts: new Map([['H0', receipts]]) });
  const other = { ...FIRST, execution: { ...FIRST.execution, startedAt: 'at another time' } };
  expect(isLatest(FIRST, filed())).toBeUndefined();
  expect(isLatest(FIRST, filed(FIRST))).toBe(true);
  // Somebody else took its place, or has filed the next one already.
  expect(isLatest(FIRST, filed(other))).toBe(false);
  expect(isLatest(FIRST, filed(FIRST, { ...other, attempt: 2 }))).toBe(false);
  // The ones before it are gone.
  expect(isLatest({ ...FIRST, attempt: 3 }, filed(FIRST))).toBe(false);
});

describe('an interrupted run', () => {
  test('leaves nothing when there was none, or when it ended', async () => {
    const nothing = { journal: emptyJournal(COMMAND), rejections: [] };
    expect(await resume()).toEqual(nothing);
    await saveJournal(directory, LEFT);
    await removeJournal(directory);
    expect(await resume()).toEqual(nothing);
  });

  test('goes on with all it had found out, a failure included', async () => {
    await saveJournal(directory, LEFT);
    expect(await resume()).toEqual({ journal: LEFT, rejections: [] });
  });

  test('loses a packet whose inputs moved, and those that rest on it', async () => {
    await saveJournal(directory, LEFT);
    expect(await resume('H2')).toEqual({
      journal: { ...LEFT, unfinished: [] },
      rejections: [{ code: 'resume.stale', identity: 'H2' }],
    });
    expect(await resume('H0')).toEqual({
      journal: emptyJournal(COMMAND),
      rejections: ['H0', 'H1', 'H2'].map((id) => ({ code: 'resume.stale', identity: id })),
    });
  });

  test('keeps a later packet, its failure included, while an earlier one is made again', async () => {
    // H2 rests on nothing of H1 here, as H5 rests on nothing of H4.
    const later = running({ prerequisites: { H0: digestJson(FIRST) } });
    await saveJournal(directory, { ...LEFT, unfinished: [later] });
    const { journal, rejections } = await resume('H1');
    expect(rejections).toEqual([{ code: 'resume.stale', identity: 'H1' }]);
    expect(journal.unfinished).toEqual([later]);
    const again = withProgress(journal, running({ checks: [], packet: 'H1' }));
    expect(again.unfinished.map(({ packet }) => packet)).toEqual(['H2', 'H1']);
    expect(withFinished(again, SECOND)).toEqual({ ...LEFT, unfinished: [later] });
  });

  test('keeps what was left of a later packet when an earlier one fails again', async () => {
    const later = running({ prerequisites: { H0: digestJson(FIRST) } });
    const failedAgain: Journal = { ...LEFT, unfinished: [later] };
    await saveJournal(directory, failedAgain);
    await endJournal(directory, failedAgain, 'H1');
    expect((await resume()).journal).toEqual({ ...failedAgain, finished: [FIRST] });
    // Nothing is left to go on from after a failure with nothing behind it, or after the last packet.
    for (const [ended, failed] of [
      [{ ...LEFT, unfinished: [] }, 'H1'],
      [LEFT, undefined],
    ] as const) {
      await saveJournal(directory, LEFT);
      await endJournal(directory, ended, failed);
      expect((await resume()).journal).toEqual(emptyJournal(COMMAND));
    }
  });

  test('takes notes only from this machine', async () => {
    const git = (...args: string[]) =>
      requireCommand(['git', '-C', directory, ...args], { cwd: directory, env: hostToolEnvironment() }, 'test.git');
    await expect(assertOwnNotes(directory, directory)).rejects.toMatchObject({ code: 'resume.unknown-origin' });
    await git('init', '--quiet');
    await assertOwnNotes(directory, directory);
    await saveJournal(directory, LEFT);
    await assertOwnNotes(directory, directory);
    await git('add', '--all');
    await expect(assertOwnNotes(directory, directory)).rejects.toMatchObject({ code: 'resume.committed' });
  });

  test('knows a receipt that it filed itself from one that somebody else filed since', async () => {
    await saveJournal(directory, LEFT);
    const filed = (first: ReceiptRecord): Register => ({ packets: [], receipts: new Map([['H0', [first]]]) });
    expect((await resume(undefined, filed(FIRST))).rejections).toEqual([]);
    const other = { ...FIRST, execution: { ...FIRST.execution, startedAt: 'at another time' } };
    expect((await resume(undefined, filed(other))).rejections).toHaveLength(3);
    const since: Register = { packets: [], receipts: new Map([['H0', [FIRST, { ...other, attempt: 2 }]]]) };
    expect((await resume(undefined, since)).rejections).toHaveLength(3);
  });

  test('does not answer another question', async () => {
    await saveJournal(directory, LEFT);
    expect(await resume(undefined, nothingFiled, `${COMMAND} H2`)).toEqual({
      journal: emptyJournal(`${COMMAND} H2`),
      rejections: [{ code: 'resume.other-command', identity: COMMAND }],
    });
  });

  test('is not believed once its record was edited or cut short', async () => {
    await saveJournal(directory, LEFT);
    const text = await readFile(journalPath(directory), 'utf8');
    for (const altered of [text.replace('"fail"', '"pass"'), text.slice(0, -10), '', '[]']) {
      await writeFile(journalPath(directory), altered);
      expect(await resume()).toEqual({
        journal: emptyJournal(COMMAND),
        rejections: [{ code: 'resume.altered' }],
      });
    }
  });

  test('has the directory of its last check removed, and no other', async () => {
    const own = path.join(tmpdir(), `${CHECK_DIRECTORY_PREFIX}${path.basename(directory)}`);
    const foreign = path.join(directory, 'kept');
    await mkdir(path.join(own, 'nested'), { recursive: true });
    await mkdir(foreign);
    for (const temporaryDirectory of [own, foreign]) {
      await saveJournal(directory, { ...LEFT, unfinished: [running({ temporaryDirectory })] });
      await resume();
    }
    expect(await stat(own).catch(() => 'removed')).toBe('removed');
    expect((await stat(foreign)).isDirectory()).toBe(true);
  });
});
