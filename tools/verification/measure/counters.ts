import { readFileSync } from 'node:fs';
import { errorCode } from '../refusal';

const KIBIBYTE = 1024;
/** The kernel counts processor time in hundredths of a second, whatever the machine. */
const TICK_MS = 10;
const WHITESPACE = /\s+/;
const LINE = /^(\w+):\s+(\d+)/gm;
/** Fields of `/proc/<pid>/stat` after the command, counted from its state. */
const STAT = { childSystem: 14, childUser: 13, system: 12, user: 11 } as const;

/** What the kernel says of one running process. The times and bytes only grow. */
export interface ProcessCounters {
  readonly anonymousBytes: number;
  /** Of the descendants it has waited for, however short they lived. */
  readonly childCpuMs: number;
  readonly cpuMs: number;
  /** From files, sockets and pipes, or from the cache of the host. */
  readonly readBytes: number;
  readonly residentBytes: number;
  /** The highest since it started, or since `resetPeak`. No sample can miss it. */
  readonly residentPeakBytes: number;
  readonly storageReadBytes: number;
  readonly storageWrittenBytes: number;
  readonly writtenBytes: number;
}

/** It ended, or it is just becoming another program and shows nothing until it is. */
export const UNREADABLE: ReadonlySet<string> = new Set(['EACCES', 'ENOENT', 'ESRCH']);

const readIfReadable = (file: string): string | undefined => {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    if (UNREADABLE.has(errorCode(error) ?? '')) {
      return;
    }
    throw error;
  }
};

const numbersIn = (text: string): ReadonlyMap<string, number> =>
  new Map([...text.matchAll(LINE)].map(([, name = '', value]) => [name, Number(value)]));

/** Absent when they cannot be read at this moment. Whoever needs them then has none, and says so. */
export const readCounters = (pid: number): ProcessCounters | undefined => {
  const [status, io, stat] = ['status', 'io', 'stat'].map((name) => readIfReadable(`/proc/${pid}/${name}`));
  if (status === undefined || io === undefined || stat === undefined) {
    return;
  }
  const memory = numbersIn(status);
  const bytes = numbersIn(io);
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(WHITESPACE);
  const residentKib = memory.get('VmRSS');
  if (residentKib === undefined) {
    // An ended process waiting to be read has no memory any more.
    return;
  }
  const ticks = (...indexes: readonly number[]): number =>
    indexes.reduce((total, index) => total + Number(fields[index]), 0) * TICK_MS;
  return {
    anonymousBytes: (memory.get('RssAnon') ?? 0) * KIBIBYTE,
    childCpuMs: ticks(STAT.childUser, STAT.childSystem),
    cpuMs: ticks(STAT.user, STAT.system),
    readBytes: bytes.get('rchar') ?? 0,
    residentBytes: residentKib * KIBIBYTE,
    residentPeakBytes: (memory.get('VmHWM') ?? 0) * KIBIBYTE,
    storageReadBytes: bytes.get('read_bytes') ?? 0,
    storageWrittenBytes: bytes.get('write_bytes') ?? 0,
    writtenBytes: bytes.get('wchar') ?? 0,
  };
};
