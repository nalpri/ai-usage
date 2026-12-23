import { readdir, readFile, readlink } from 'node:fs/promises';

const PID = /^\d+$/;
const WHITESPACE = /\s+/;

export const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const readProc = async (path: string): Promise<string | undefined> => {
  try {
    return await readFile(path, 'utf8');
  } catch {
    // The process exited between the listing and the read.
  }
};

const RESIDENT = /^VmRSS:\s+(\d+) kB$/m;
const KIBIBYTE = 1024;

/** Resident bytes of the processes still alive among `pids`. Shared pages count once per process. */
export const residentBytes = async (pids: readonly number[]): Promise<number> => {
  const statuses = await Promise.all(pids.map((pid) => readProc(`/proc/${pid}/status`)));
  return statuses.reduce((total, status) => total + Number(RESIDENT.exec(status ?? '')?.[1] ?? 0) * KIBIBYTE, 0);
};

/** Parent of every live process, as the host numbers them. */
const parentsByPid = async (): Promise<Map<number, number>> => {
  const parents = new Map<number, number>();
  for (const name of await readdir('/proc')) {
    const stat = PID.test(name) ? await readProc(`/proc/${name}/stat`) : undefined;
    // The command may hold spaces and parentheses; the fields after its closing one do not.
    const parent = stat?.slice(stat.lastIndexOf(')') + 2).split(WHITESPACE)[1];
    if (parent !== undefined) {
      parents.set(Number(name), Number(parent));
    }
  }
  return parents;
};

export const childrenOf = async (pid: number): Promise<number[]> =>
  [...(await parentsByPid())].filter(([, parent]) => parent === pid).map(([child]) => child);

/** `roots` and everything below them. A process re-parented to a namespace's first process stays below it. */
export const processTree = async (roots: readonly number[]): Promise<number[]> => {
  const parents = await parentsByPid();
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
  return [...tree];
};

/** Every live process of one PID namespace, by the host's numbers. */
export const namespaceMembers = async (namespaceId: string): Promise<number[]> => {
  const members: number[] = [];
  for (const name of await readdir('/proc')) {
    if (PID.test(name) && (await readlink(`/proc/${name}/ns/pid`).catch(() => undefined)) === namespaceId) {
      members.push(Number(name));
    }
  }
  return members;
};
