// One owner for deferred commits: the report filter, the Work query and the range brushes'
// keyboard settle each hold a value back for a short delay and commit only the last one. No
// existing module owned that timing; it is framework-free so the timers can be injected in tests.

export interface DebounceTimers {
  readonly clear: (handle: unknown) => void;
  readonly set: (callback: () => void, delayMs: number) => unknown;
}

export interface DebouncedCommit<Value> {
  /** Drops a pending value without committing it. */
  readonly cancel: () => void;
  /** Commits a pending value now; does nothing when none is pending. */
  readonly flush: () => void;
  readonly pending: boolean;
  /** Replaces any pending value and restarts the delay. */
  readonly schedule: (value: Value) => void;
}

const globalTimers: DebounceTimers = {
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  set: (callback, delayMs) => setTimeout(callback, delayMs),
};

type Pending<Value> = { readonly handle: unknown; readonly value: Value } | null;

export const createDebouncedCommit = <Value>(
  commit: (value: Value) => void,
  delayMs: number,
  timers: DebounceTimers = globalTimers,
): DebouncedCommit<Value> => {
  let pending: Pending<Value> = null;
  const take = (): Pending<Value> => {
    const current = pending;
    if (current !== null) {
      timers.clear(current.handle);
      pending = null;
    }
    return current;
  };
  const flush = (): void => {
    const current = take();
    if (current !== null) {
      commit(current.value);
    }
  };
  return {
    cancel: () => {
      take();
    },
    flush,
    get pending() {
      return pending !== null;
    },
    schedule: (value) => {
      take();
      pending = { handle: timers.set(flush, delayMs), value };
    },
  };
};
