import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { errorCode } from '../refusal';
import { uptimeMs } from '../sandbox/clock';
import { type ProcessCounters, readCounters, UNREADABLE } from './counters';
import type { Counters } from './reading';

const SAMPLE_MS = 10;
/** More than a sample may be late by on a busy host. A longer gap could hide a process that lived in it. */
const LONGEST_GAP_MS = 250;
const PID = /\d+/g;

/** What two instruments saw of one process between two moments. */
export interface Metered {
  readonly endedAtMs: number;
  readonly kernel: Counters | 'failed';
  readonly samples: Counters | 'failed';
  readonly startedAtMs: number;
}

export interface Meter {
  /** Forgets what was seen so far. The first stretch begins with the process itself. */
  readonly begin: () => void;
  readonly end: () => Metered;
  readonly stop: () => void;
}

export interface MeterOptions {
  /** The process ends by itself, so the last look at it stands for its end. It may have been 10 ms before. */
  readonly mayEnd?: boolean;
  readonly startedAtMs: number;
  /** The write-ahead log to watch beside it. */
  readonly wal?: string;
}

const NOTHING_YET: ProcessCounters = {
  anonymousBytes: 0,
  childCpuMs: 0,
  cpuMs: 0,
  isBecoming: false,
  readBytes: 0,
  residentBytes: 0,
  residentPeakBytes: 0,
  storageReadBytes: 0,
  storageWrittenBytes: 0,
  writtenBytes: 0,
};

const childrenOf = (pid: number): number[] => {
  try {
    return readdirSync(`/proc/${pid}/task`).flatMap((thread) =>
      [...readFileSync(`/proc/${pid}/task/${thread}/children`, 'utf8').matchAll(PID)].map(([child]) => Number(child)),
    );
  } catch (error) {
    if (UNREADABLE.has(errorCode(error) ?? '')) {
      return [];
    }
    throw error;
  }
};

const descendantsOf = (pid: number): number[] => childrenOf(pid).flatMap((child) => [child, ...descendantsOf(child)]);

const sizeOf = (file: string | undefined): number =>
  file === undefined ? 0 : (statSync(file, { throwIfNoEntry: false })?.size ?? 0);

/** Makes the high-water mark of a process start again from what it holds now. */
const resetPeak = (pid: number): void => writeFileSync(`/proc/${pid}/clear_refs`, '5');

const spent = (after: ProcessCounters, before: ProcessCounters): Counters => ({
  childCpuMs: after.childCpuMs - before.childCpuMs,
  cpuMs: after.cpuMs - before.cpuMs,
  readBytes: after.readBytes - before.readBytes,
  residentBytes: after.residentBytes,
  residentPeakBytes: after.residentPeakBytes,
  storageReadBytes: after.storageReadBytes - before.storageReadBytes,
  storageWrittenBytes: after.storageWrittenBytes - before.storageWrittenBytes,
  writtenBytes: after.writtenBytes - before.writtenBytes,
});

/** Looks at one process, at everything below it and at its write-ahead log until it is stopped. */
export const startMeter = (pid: number, { mayEnd = false, startedAtMs: startMs, wal }: MeterOptions): Meter => {
  let startedAtMs = startMs;
  let before: ProcessCounters | undefined = NOTHING_YET;
  let last: ProcessCounters | undefined;
  let peaks = { anonymous: 0, group: 0, samples: 0, wal: 0 };
  /** The high-water mark the kernel kept of every descendant that was seen. */
  let children = new Map<number, number>();
  let lookedAtMs = uptimeMs();
  let longestGapMs = 0;
  let hasFailed = false;
  const look = (): void => {
    const own = readCounters(pid);
    if (own === undefined) {
      return;
    }
    const now = uptimeMs();
    longestGapMs = Math.max(longestGapMs, now - lookedAtMs);
    lookedAtMs = now;
    last = own;
    let group = own.residentBytes;
    for (const child of descendantsOf(pid)) {
      const counters = readCounters(child);
      if (counters !== undefined && !counters.isBecoming) {
        group += counters.residentBytes;
        children.set(child, Math.max(children.get(child) ?? 0, counters.residentPeakBytes));
      }
    }
    peaks = {
      anonymous: Math.max(peaks.anonymous, own.anonymousBytes),
      group: Math.max(peaks.group, group),
      samples: peaks.samples + 1,
      wal: Math.max(peaks.wal, sizeOf(wal)),
    };
  };
  const timer = setInterval(() => {
    try {
      look();
    } catch {
      // Whatever kept it from looking, what it saw is not the whole any more.
      hasFailed = true;
      clearInterval(timer);
    }
  }, SAMPLE_MS);
  return {
    begin: () => {
      startedAtMs = uptimeMs();
      resetPeak(pid);
      before = readCounters(pid);
      peaks = { anonymous: 0, group: 0, samples: 0, wal: 0 };
      children = new Map();
      lookedAtMs = startedAtMs;
      longestGapMs = 0;
    },
    end: () => {
      const endedAtMs = uptimeMs();
      const after = readCounters(pid) ?? (mayEnd ? last : undefined);
      const isBlind =
        hasFailed ||
        peaks.samples === 0 ||
        Math.max(longestGapMs, mayEnd ? 0 : endedAtMs - lookedAtMs) > LONGEST_GAP_MS;
      return {
        endedAtMs,
        kernel: after === undefined || before === undefined ? 'failed' : spent(after, before),
        samples: isBlind
          ? 'failed'
          : {
              anonymousPeakBytes: peaks.anonymous,
              childResidentPeakBytes: Math.max(0, ...children.values()),
              childrenSeen: children.size,
              // The kernel misses no peak of the process itself, and the group is never smaller than that.
              groupResidentPeakBytes: Math.max(peaks.group, after?.residentPeakBytes ?? 0),
              walPeakBytes: peaks.wal,
            },
        startedAtMs,
      };
    },
    stop: () => clearInterval(timer),
  };
};
