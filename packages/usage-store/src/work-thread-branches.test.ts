import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseCanonicalInstant } from '@ai-usage/report-core/canonical-instant';
import { Effect } from 'effect';
import { initializeUsageStore, reconcileWorkBranches, withUsageStoreUnit } from './writer';

const roots: string[] = [];
const MACHINE = 'branch-unit-machine';
const NOW = parseCanonicalInstant('2026-10-24T10:00:00.000Z');

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

describe('branch reconciliation in a write unit', () => {
  test('reconciles through a write unit as through a path, and refuses a unit that already closed', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-store-branch-unit-'));
    roots.push(root);
    const dbPath = path.join(root, 'usage.sqlite');
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const byPath = await Effect.runPromise(reconcileWorkBranches({ dbPath, machineId: MACHINE, now: NOW }));
    const { result, unit } = await Effect.runPromise(
      withUsageStoreUnit(dbPath, (store) =>
        Effect.map(reconcileWorkBranches({ machineId: MACHINE, now: NOW, store }), (reconciled) => ({
          result: reconciled,
          unit: store,
        })),
      ),
    );
    // A store without a served revision has no branch to index: both forms answer the same empty pass.
    expect(result).toEqual(byPath);
    expect(result).toMatchObject({ created: 0, indexed: false, truncated: false });
    const late = await Effect.runPromise(
      Effect.result(reconcileWorkBranches({ machineId: MACHINE, now: NOW, store: unit })),
    );
    expect(late._tag === 'Failure' ? late.failure.reason : late).toBe('invalid-input');
  });
});
