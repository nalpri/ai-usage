import { describe, expect, test } from 'bun:test';
import { createDebouncedCommit, type DebounceTimers } from './debounced-commit';

interface ManualTimers extends DebounceTimers {
  readonly delays: number[];
  readonly fire: () => void;
  readonly scheduled: () => number;
}

/** A timer port that runs nothing until the test fires the pending callbacks. */
const manualTimers = (): ManualTimers => {
  const pending = new Map<number, () => void>();
  const delays: number[] = [];
  let next = 0;
  return {
    clear: (handle) => {
      if (typeof handle === 'number') {
        pending.delete(handle);
      }
    },
    delays,
    fire: () => {
      const callbacks = [...pending.values()];
      pending.clear();
      for (const callback of callbacks) {
        callback();
      }
    },
    scheduled: () => pending.size,
    set: (callback, delayMs) => {
      next += 1;
      pending.set(next, callback);
      delays.push(delayMs);
      return next;
    },
  };
};

describe('createDebouncedCommit', () => {
  test('two schedules inside the delay commit once, with the last value', () => {
    const timers = manualTimers();
    const commits: string[] = [];
    const commit = createDebouncedCommit((value: string) => commits.push(value), 150, timers);

    commit.schedule('a');
    commit.schedule('ab');

    expect(commit.pending).toBe(true);
    expect(timers.scheduled()).toBe(1);
    expect(timers.delays).toEqual([150, 150]);
    timers.fire();
    expect(commits).toEqual(['ab']);
    expect(commit.pending).toBe(false);
  });

  test('flush commits a pending value at once and clears pending', () => {
    const timers = manualTimers();
    const commits: string[] = [];
    const commit = createDebouncedCommit((value: string) => commits.push(value), 150, timers);

    commit.schedule('draft');
    commit.flush();

    expect(commits).toEqual(['draft']);
    expect(commit.pending).toBe(false);
    expect(timers.scheduled()).toBe(0);
    timers.fire();
    expect(commits).toEqual(['draft']);
  });

  test('flush with nothing pending commits nothing', () => {
    const timers = manualTimers();
    const commits: string[] = [];
    const commit = createDebouncedCommit((value: string) => commits.push(value), 150, timers);

    commit.flush();
    commit.schedule('once');
    timers.fire();
    commit.flush();

    expect(commits).toEqual(['once']);
  });

  test('cancel drops the pending value', () => {
    const timers = manualTimers();
    const commits: string[] = [];
    const commit = createDebouncedCommit((value: string) => commits.push(value), 150, timers);

    commit.schedule('dropped');
    commit.cancel();
    timers.fire();
    commit.flush();

    expect(commits).toEqual([]);
    expect(commit.pending).toBe(false);
  });

  test('a commit that schedules again keeps the new value pending', () => {
    const timers = manualTimers();
    const commits: string[] = [];
    const commit = createDebouncedCommit(
      (value: string) => {
        commits.push(value);
        if (value === 'first') {
          commit.schedule('second');
        }
      },
      150,
      timers,
    );

    commit.schedule('first');
    timers.fire();

    expect(commits).toEqual(['first']);
    expect(commit.pending).toBe(true);
    timers.fire();
    expect(commits).toEqual(['first', 'second']);
  });

  test('defaults to the global timers', async () => {
    const commits: string[] = [];
    const commit = createDebouncedCommit((value: string) => commits.push(value), 1);

    commit.schedule('real');
    expect(commits).toEqual([]);
    await Bun.sleep(20);

    expect(commits).toEqual(['real']);
  });
});
