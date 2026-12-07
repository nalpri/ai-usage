// Kept out of the package `exports` map on purpose: only `machine-config.ts` and its tests import this
// module, by relative path, so no other package can install a hook that runs inside lock reclamation.

let configLockReclaimHook: ((lockPath: string) => void) | undefined;

/** Runs the hook a test installed, if any, after a writer judged a config lock stale. */
export const runConfigLockReclaimHook = (lockPath: string): void => {
  configLockReclaimHook?.(lockPath);
};

/**
 * Tests only: runs `hook` after a writer judged a lock stale and before it removes it, the gap in which
 * another writer can reclaim the same lock. Returns the function that removes the hook.
 */
export const setConfigLockReclaimHookForTesting = (hook: (lockPath: string) => void): (() => void) => {
  if (configLockReclaimHook) {
    throw new Error('A config lock reclaim hook is already active');
  }
  configLockReclaimHook = hook;
  return () => {
    if (configLockReclaimHook === hook) {
      configLockReclaimHook = undefined;
    }
  };
};
