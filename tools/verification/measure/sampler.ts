import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { errorCode } from '../refusal';
import { type ProcessCounters, readCounters, UNREADABLE } from './counters';

const SAMPLE_MS = 10;
const PID = /\d+/g;

/** What the samples of one stretch of time showed. A shorter event than the distance of two samples may be missed. */
export interface Samples {
  /** Of every descendant that was seen, the one that held the most, by the high-water mark the kernel kept of it. */
  readonly childResidentPeakBytes: number;
  readonly childrenSeen: number;
  readonly engineAnonymousPeakBytes: number;
  /** The engine and its descendants at one moment. A page that two of them share counts twice. */
  readonly groupResidentPeakBytes: number;
  /** The longest it went without seeing the engine. */
  readonly longestGapMs: number;
  readonly samples: number;
  readonly walPeakBytes: number;
}

export interface Sampler {
  /** Forgets what was seen so far. */
  readonly begin: () => void;
  readonly end: () => Samples;
  /** Why nothing it says can be used, if it failed. */
  readonly failure: () => string | undefined;
  readonly stop: () => void;
}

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

const sizeOf = (file: string): number => statSync(file, { throwIfNoEntry: false })?.size ?? 0;

/** Makes the high-water mark of a process start again from what it holds now. */
export const resetPeak = (pid: number): void => writeFileSync(`/proc/${pid}/clear_refs`, '5');

/** Looks at one process, at everything below it and at its write-ahead log until it is stopped. */
export const startSampler = (pid: number, wal: string): Sampler => {
  let seen = { anonymous: 0, group: 0, samples: 0, wal: 0 };
  let children = new Map<number, number>();
  let lastAt = performance.now();
  let longestGapMs = 0;
  let failure: string | undefined;
  const look = (): void => {
    const engine = readCounters(pid);
    if (engine === undefined) {
      return;
    }
    const now = performance.now();
    longestGapMs = Math.max(longestGapMs, now - lastAt);
    lastAt = now;
    const below = descendantsOf(pid).flatMap((child): (readonly [number, ProcessCounters])[] => {
      const counters = readCounters(child);
      return counters === undefined ? [] : [[child, counters]];
    });
    for (const [child, { residentPeakBytes }] of below) {
      children.set(child, Math.max(children.get(child) ?? 0, residentPeakBytes));
    }
    const group = below.reduce((total, [, { residentBytes }]) => total + residentBytes, engine.residentBytes);
    seen = {
      anonymous: Math.max(seen.anonymous, engine.anonymousBytes),
      group: Math.max(seen.group, group),
      samples: seen.samples + 1,
      wal: Math.max(seen.wal, sizeOf(wal)),
    };
  };
  const timer = setInterval(() => {
    try {
      look();
    } catch (error) {
      failure ??= errorCode(error) ?? 'unknown';
      clearInterval(timer);
    }
  }, SAMPLE_MS);
  return {
    begin: () => {
      seen = { anonymous: 0, group: 0, samples: 0, wal: 0 };
      children = new Map();
      lastAt = performance.now();
      longestGapMs = 0;
    },
    end: () => {
      const { anonymous, group, samples, wal: walPeakBytes } = seen;
      return {
        childResidentPeakBytes: Math.max(0, ...children.values()),
        childrenSeen: children.size,
        engineAnonymousPeakBytes: anonymous,
        groupResidentPeakBytes: group,
        longestGapMs: Math.round(Math.max(longestGapMs, performance.now() - lastAt)),
        samples,
        walPeakBytes,
      };
    },
    failure: () => failure,
    stop: () => clearInterval(timer),
  };
};
