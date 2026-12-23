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
  /** The first process of the sandbox. It becomes the parent of whatever outlives the one that started it. */
  readonly adopter: number;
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
  startedAtMs: 0,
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

const sizeOf = (file: string | undefined): number | undefined =>
  file === undefined ? undefined : statSync(file, { throwIfNoEntry: false })?.size;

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

interface Peaks {
  readonly anonymous: number;
  readonly descendants: number;
  readonly group: number;
  readonly samples: number;
  /** Absent as long as there is no such file. */
  readonly wal?: number;
}

const NO_PEAKS: Peaks = { anonymous: 0, descendants: 0, group: 0, samples: 0 };

/**
 * Looks at one process, at everything it started and at its write-ahead log until it is stopped. The programs of the
 * harness leave no process behind, so whatever was adopted counts as started by the measured one.
 */
export const startMeter = (
  pid: number,
  { adopter, mayEnd = false, startedAtMs: startMs, wal }: MeterOptions,
): Meter => {
  let startedAtMs = startMs;
  let before: ProcessCounters | undefined = NOTHING_YET;
  let last: ProcessCounters | undefined;
  let peaks = NO_PEAKS;
  /** The high-water mark the kernel kept of every descendant that was seen. */
  let children = new Map<number, number>();
  /** The first look comes after the process began, and what it did until then went unseen. */
  let lookedAtMs: number | undefined;
  let goneAtMs: number | undefined;
  let longestGapMs = 0;
  let hasFailed = false;
  const look = (): void => {
    const own = readCounters(pid);
    const now = uptimeMs();
    if (own === undefined) {
      goneAtMs ??= now;
      return;
    }
    goneAtMs = undefined;
    lookedAtMs ??= own.startedAtMs;
    longestGapMs = Math.max(longestGapMs, now - lookedAtMs);
    lookedAtMs = now;
    last = own;
    let descendants = 0;
    for (const child of [...descendantsOf(pid), ...descendantsOf(adopter)]) {
      const counters = readCounters(child);
      if (counters !== undefined && !counters.isBecoming) {
        descendants += counters.residentBytes;
        children.set(child, Math.max(children.get(child) ?? 0, counters.residentPeakBytes));
      }
    }
    const walBytes = sizeOf(wal) ?? peaks.wal;
    peaks = {
      anonymous: Math.max(peaks.anonymous, own.anonymousBytes),
      descendants: Math.max(peaks.descendants, descendants),
      group: Math.max(peaks.group, own.residentBytes + descendants),
      samples: peaks.samples + 1,
      ...(walBytes === undefined ? {} : { wal: Math.max(peaks.wal ?? 0, walBytes) }),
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
      peaks = NO_PEAKS;
      children = new Map();
      lookedAtMs = startedAtMs;
      longestGapMs = 0;
    },
    end: () => {
      const now = uptimeMs();
      const endedAtMs = mayEnd ? (goneAtMs ?? now) : now;
      const unseenMs = endedAtMs - (lookedAtMs ?? startedAtMs);
      const isBlind = hasFailed || peaks.samples === 0 || Math.max(longestGapMs, unseenMs) > LONGEST_GAP_MS;
      // What it did last is not in a look that came too long before its end.
      const after = readCounters(pid) ?? (mayEnd && unseenMs <= LONGEST_GAP_MS ? last : undefined);
      const largestChild = Math.max(0, ...children.values());
      return {
        endedAtMs,
        kernel: after === undefined || before === undefined ? 'failed' : spent(after, before),
        samples: isBlind
          ? 'failed'
          : {
              anonymousPeakBytes: peaks.anonymous,
              childResidentPeakBytes: largestChild,
              childrenSeen: children.size,
              descendantsResidentPeakBytes: Math.max(peaks.descendants, largestChild),
              // The kernel misses no peak of the process itself, and the group is never smaller than that.
              groupResidentPeakBytes: Math.max(peaks.group, after?.residentPeakBytes ?? 0),
              ...(peaks.wal === undefined ? {} : { walPeakBytes: peaks.wal }),
            },
        startedAtMs,
      };
    },
    stop: () => clearInterval(timer),
  };
};
