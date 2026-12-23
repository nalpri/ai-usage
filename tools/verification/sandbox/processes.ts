import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { errorCode } from '../refusal';

const PID = /^\d+$/;
const WHITESPACE = /\s+/;
const RESIDENT = /^VmRSS:\s+(\d+) kB$/m;
const KIBIBYTE = 1024;
/** An ended process holds no memory, file or port: only its exit status waits to be read. */
const ENDED = new Set(['X', 'Z']);

/** Absent when the process exited between its listing and this read. */
const ifPresent = (read: () => string): string | undefined => {
  try {
    return read();
  } catch {
    // It exited.
  }
};

const processIds = (): number[] =>
  readdirSync('/proc')
    .filter((name) => PID.test(name))
    .map(Number);

/** Parent of every running process, as the host numbers them. */
const parentsByPid = (): Map<number, number> => {
  const parents = new Map<number, number>();
  for (const pid of processIds()) {
    const stat = ifPresent(() => readFileSync(`/proc/${pid}/stat`, 'utf8'));
    // The command may hold spaces and parentheses; the fields after its closing one do not.
    const [state, parent] = stat?.slice(stat.lastIndexOf(')') + 2).split(WHITESPACE) ?? [];
    if (state !== undefined && parent !== undefined && !ENDED.has(state)) {
      parents.set(pid, Number(parent));
    }
  }
  return parents;
};

const treeOf = (roots: readonly number[], parents: ReadonlyMap<number, number>): Set<number> => {
  const tree = new Set(roots.filter((root) => parents.has(root)));
  let grew = true;
  while (grew) {
    grew = false;
    for (const [pid, parent] of parents) {
      if (tree.has(parent) && !tree.has(pid)) {
        tree.add(pid);
        grew = true;
      }
    }
  }
  return tree;
};

/** The PID namespace of a running process. Never reused while a process of it runs. */
export const pidNamespaceOf = (pid: number): string | undefined => ifPresent(() => readlinkSync(`/proc/${pid}/ns/pid`));

export const isRunning = (pid: number): boolean => parentsByPid().has(pid);

export const childrenOf = (pid: number): number[] =>
  [...parentsByPid()].filter(([, parent]) => parent === pid).map(([child]) => child);

/** `roots` and everything below them, as far as they still run. */
export const processTree = (roots: readonly number[]): number[] => [...treeOf(roots, parentsByPid())];

/**
 * Every running process of the PID namespace whose first process is `init`. Descent alone misses one whose parent
 * outside the namespace died, and the namespace link alone misses one that hides its details: the union is read.
 */
export const namespaceMembers = (namespaceId: string, init: number): number[] => {
  const parents = parentsByPid();
  const members = treeOf([init], parents);
  for (const pid of parents.keys()) {
    if (pidNamespaceOf(pid) === namespaceId) {
      members.add(pid);
    }
  }
  return [...members];
};

/** Resident bytes of the processes still running among `pids`. Shared pages count once per process. */
export const residentBytes = (pids: readonly number[]): number =>
  pids.reduce((total, pid) => {
    const status = ifPresent(() => readFileSync(`/proc/${pid}/status`, 'utf8'));
    return total + Number(RESIDENT.exec(status ?? '')?.[1] ?? 0) * KIBIBYTE;
  }, 0);

export const killIfRunning = (pid: number): void => {
  try {
    process.kill(pid, 'SIGKILL');
  } catch (error) {
    if (errorCode(error) !== 'ESRCH') {
      throw error;
    }
  }
};
