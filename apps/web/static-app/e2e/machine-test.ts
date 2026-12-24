import { test as base, mergeTests } from '@playwright/test';
import { Machine } from './machine';
import { test as quietTest } from './quiet-page';

/** A machine with its web server, for each test. */
export const test = base.extend<{ machine: Machine }>({
  // Playwright reads the fixtures a fixture needs from this pattern.
  // biome-ignore lint/correctness/noEmptyPattern: it needs none.
  machine: async ({}, use) => {
    const machine = await Machine.create();
    try {
      await machine.codexUses(57);
      await machine.startWeb();
      await use(machine);
    } finally {
      await machine.dispose();
    }
  },
  baseURL: async ({ machine }, use) => {
    await use(machine.origin);
  },
});

/** The same, and the page may write no error to its console. */
export const quietMachineTest = mergeTests(test, quietTest);
