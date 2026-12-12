import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { initializeUsageStore, withUsageStoreUnit } from '@ai-usage/usage-store/writer';
import { Effect } from 'effect';
import { reconcileWorkBranchesFromHome } from './work-branches';

const roots: string[] = [];
const NOW = new Date('2026-10-24T10:00:00.000Z');

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

describe('branch reconciliation from the home directory', () => {
  test('takes the store as a path or as a write unit, never both', async () => {
    const home = await mkdtemp(path.join(tmpdir(), 'engine-work-branches-'));
    roots.push(home);
    const dbPath = path.join(home, 'usage.sqlite');
    const otherPath = path.join(home, 'other.sqlite');
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const base = { config: {}, home, machineId: 'branches-machine', now: NOW };
    const byPath = await Effect.runPromise(reconcileWorkBranchesFromHome({ ...base, dbPath }));
    const byUnit = await Effect.runPromise(
      withUsageStoreUnit(dbPath, (store) => {
        // A path beside a unit would be dropped silently; the input type refuses the pair.
        // @ts-expect-error `dbPath` and `store` are exclusive.
        const both: Parameters<typeof reconcileWorkBranchesFromHome>[0] = { ...base, dbPath: otherPath, store };
        expect(both.store).toBe(store);
        return reconcileWorkBranchesFromHome({ ...base, store });
      }),
    );
    expect(byUnit).toEqual(byPath);
  });
});
