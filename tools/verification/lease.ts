import { link, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { errorCode, VerificationRefusal } from './refusal';

const WHITESPACE = /\s+/;
const START_TIME_FIELD = 19;

/** A PID and the kernel's start time for it: a PID alone may be reused after its process died. */
const processIdentity = async (pid: number): Promise<string | undefined> => {
  try {
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8');
    // The command may hold spaces and parentheses; the fields after its closing one do not.
    const startTime = stat.slice(stat.lastIndexOf(')') + 2).split(WHITESPACE)[START_TIME_FIELD];
    return `${pid} ${startTime}`;
  } catch (error) {
    if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ESRCH') {
      return;
    }
    throw error;
  }
};

const readOwner = async (leasePath: string): Promise<string | undefined> => {
  try {
    return await readFile(leasePath, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return;
    }
    throw error;
  }
};

const claim = async (leasePath: string, owner: string): Promise<boolean> => {
  // Linked into place complete, so another process never reads a lease that does not name its owner yet.
  const staged = `${leasePath}.${process.pid}`;
  await writeFile(staged, owner, { mode: 0o600 });
  try {
    await link(staged, leasePath);
    return true;
  } catch (error) {
    if (errorCode(error) === 'EEXIST') {
      return false;
    }
    throw error;
  } finally {
    await rm(staged, { force: true });
  }
};

/**
 * Run under an exclusive lease on disk. A lease whose owner died is taken over, so an interrupted run never
 * needs a manual cleanup; a live owner is refused with `code`.
 */
export const withLease = async <Value>(leasePath: string, code: string, run: () => Promise<Value>): Promise<Value> => {
  const owner = await processIdentity(process.pid);
  if (owner === undefined) {
    throw new VerificationRefusal('environment.no-process-table', 'This host exposes no readable /proc.');
  }
  if (!(await claim(leasePath, owner))) {
    const holder = await readOwner(leasePath);
    if (holder !== undefined && holder === (await processIdentity(Number.parseInt(holder, 10)))) {
      throw new VerificationRefusal(code, `Another process holds ${path.basename(leasePath)}.`);
    }
    await rm(leasePath, { force: true });
    if (!(await claim(leasePath, owner))) {
      throw new VerificationRefusal(code, `Another process took over ${path.basename(leasePath)}.`);
    }
  }
  try {
    return await run();
  } finally {
    await rm(leasePath, { force: true });
  }
};
