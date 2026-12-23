import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Schema } from 'effect';
import type { Rejection } from '../checks';
import { decodeRecord, parseJsonText } from '../decode';
import { digestJson } from '../digest';
import { errorCode, VerificationRefusal } from '../refusal';
import { hostToolEnvironment, runCommand } from '../run-command';
import { removeTree } from '../sandbox/world';
import { CheckResult, ReceiptRecord } from './records';
import { type CurrentIdentities, movedFields, type Register } from './register';

/** Where each check works, below the temporary directory of the machine. */
export const CHECK_DIRECTORY_PREFIX = 'ai-usage-verification-';

const Current = Schema.Struct({
  checks: Schema.Array(CheckResult),
  identity: ReceiptRecord.fields.identity,
  packet: ReceiptRecord.fields.packet,
  prerequisites: ReceiptRecord.fields.prerequisites,
  startedAt: Schema.String,
  /** Of the check that is running. Nobody removes it if the run is killed. */
  temporaryDirectory: Schema.NullOr(Schema.String),
});

const Journal = Schema.Struct({
  /** What was asked for. Another question does not go on with these answers. */
  command: Schema.String,
  /** The packets that ended, as their receipts. */
  finished: Schema.Array(ReceiptRecord),
  /** The packets that did not end. There is more than one when a run had to go back to an earlier packet. */
  unfinished: Schema.Array(Current),
  version: Schema.Literal(1),
});

export type Journal = typeof Journal.Type;
/** What is known of a packet that was interrupted. */
export type Current = typeof Current.Type;

export const emptyJournal = (command: string): Journal => ({ command, finished: [], unfinished: [], version: 1 });

/** The notes with what is now known of one packet that has not ended. */
export const withProgress = (journal: Journal, progress: Current): Journal => ({
  ...journal,
  unfinished: [...journal.unfinished.filter(({ packet }) => packet !== progress.packet), progress],
});

/** The notes once a packet has ended. */
export const withFinished = (journal: Journal, receipt: ReceiptRecord): Journal => ({
  ...journal,
  finished: [...journal.finished, receipt],
  unfinished: journal.unfinished.filter(({ packet }) => packet !== receipt.packet),
});

/** Beside the receipts and ignored by Git: it says how far one run came, and proves nothing to anybody else. */
export const journalPath = (register: string): string => path.join(register, 'interrupted-run.json');

/** Replaced at once, so that a kill leaves the one before or the one after. */
export const saveJournal = async (register: string, journal: Journal): Promise<void> => {
  const file = journalPath(register);
  await writeFile(`${file}.next`, JSON.stringify({ ...journal, sha256: digestJson(journal) }), { mode: 0o600 });
  await rename(`${file}.next`, file);
};

export const removeJournal = async (register: string): Promise<void> => {
  const file = journalPath(register);
  await Promise.all([file, `${file}.next`].map((left) => rm(left, { force: true })));
};

/**
 * Closes the notes of a run that came to its end. A failure of an earlier packet ends it before it reaches what an
 * interruption had left of a later one: that is kept, with the receipts it rests on.
 */
export const endJournal = async (register: string, journal: Journal, failed: string | undefined): Promise<void> => {
  if (failed === undefined || journal.unfinished.length === 0) {
    await removeJournal(register);
  } else {
    await saveJournal(register, {
      ...journal,
      finished: journal.finished.filter(({ packet }) => packet !== failed),
    });
  }
};

/** Notes that Git holds came with the tree, and not from a run on this machine. */
export const assertOwnNotes = async (register: string, repository: string): Promise<void> => {
  const { exitCode } = await runCommand(
    ['git', '-C', repository, 'ls-files', '--error-unmatch', journalPath(register)],
    { cwd: repository, env: hostToolEnvironment() },
  );
  if (exitCode === 0) {
    throw new VerificationRefusal('resume.committed', 'The record of an interrupted run is under version control.');
  }
  if (exitCode !== 1) {
    throw new VerificationRefusal('resume.unknown-origin', `Git cannot say whether it holds the notes (${exitCode}).`);
  }
};

const openJournal = (text: string): Journal => {
  const label = 'The record of the interrupted run';
  const value = parseJsonText(text, 'resume.altered', label);
  const { sha256, ...content } = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  if (sha256 !== digestJson(content)) {
    throw new VerificationRefusal('resume.altered', `${label} no longer matches the digest it was written with.`);
  }
  return decodeRecord(Journal, content, 'resume.altered', label);
};

export interface Resumption {
  readonly journal: Journal;
  /** Why something of the interrupted run is not taken over. */
  readonly rejections: readonly Rejection[];
}

/** Whether a receipt is the latest one of its packet. Undecided when it would be the next one and is not filed yet. */
export const isLatest = (receipt: ReceiptRecord, { receipts }: Register): boolean | undefined => {
  const filed = receipts.get(receipt.packet) ?? [];
  const latest = filed.at(-1);
  if (receipt.attempt === filed.length + 1) {
    return;
  }
  return latest !== undefined && digestJson(latest) === digestJson(receipt);
};

/** What an interrupted run left that holds for a run of the same checks on the same inputs, and only that. */
const takeOver = (
  left: Journal,
  command: string,
  { identities, register }: { readonly identities: CurrentIdentities; readonly register: Register },
): Resumption => {
  if (left.command !== command) {
    return { journal: emptyJournal(command), rejections: [{ code: 'resume.other-command', identity: left.command }] };
  }
  const finished: ReceiptRecord[] = [];
  const digests = new Map<string, string>();
  const isStale = ({ identity, packet, prerequisites }: Pick<Current, 'identity' | 'packet' | 'prerequisites'>) => {
    const now = identities.get(packet);
    return (
      now === undefined ||
      movedFields(identity, now).length > 0 ||
      Object.entries(prerequisites).some(([id, digest]) => digests.get(id) !== digest)
    );
  };
  const rejections: Rejection[] = [];
  for (const receipt of left.finished) {
    // The run was killed before it filed the receipt, or after. Anything else means that somebody filed one since.
    if (isStale(receipt) || isLatest(receipt, register) === false) {
      rejections.push({ code: 'resume.stale', identity: receipt.packet });
    } else {
      finished.push(receipt);
      digests.set(receipt.packet, digestJson(receipt));
    }
  }
  // An unfinished packet rests on receipts that hold already. One that has to be made again makes it stale.
  const unfinished = left.unfinished.filter((progress) => !isStale(progress));
  const lost = left.unfinished.filter((progress) => !unfinished.includes(progress));
  rejections.push(...lost.map(({ packet }) => ({ code: 'resume.stale', identity: packet })));
  return { journal: { command, finished, unfinished, version: 1 }, rejections };
};

/** The killed run could not remove it. Only a directory that a check could have made is touched. */
const removeLeftDirectory = async (directory: string): Promise<void> => {
  if (path.dirname(directory) === tmpdir() && path.basename(directory).startsWith(CHECK_DIRECTORY_PREFIX)) {
    await removeTree(directory);
  }
};

/** Reads what an interrupted run left behind, if one did. The caller holds the register, so that run is over. */
export const resumeJournal = async (
  directory: string,
  command: string,
  current: Parameters<typeof takeOver>[2],
): Promise<Resumption> => {
  let left: Journal;
  try {
    left = openJournal(await readFile(journalPath(directory), 'utf8'));
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return { journal: emptyJournal(command), rejections: [] };
    }
    if (error instanceof VerificationRefusal) {
      return { journal: emptyJournal(command), rejections: [{ code: error.code }] };
    }
    throw error;
  }
  for (const { temporaryDirectory } of left.unfinished) {
    if (temporaryDirectory !== null) {
      await removeLeftDirectory(temporaryDirectory);
    }
  }
  return takeOver(left, command, current);
};
