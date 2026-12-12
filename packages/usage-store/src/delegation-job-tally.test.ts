import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Effect } from 'effect';
import { setUsageStoreConnectionsForTesting } from './connections';
import { DELEGATION_TALLY_BOUNDS } from './delegation-job-tally';
import type { NewDelegationJob } from './delegation-store';
import type { UsageStoreError } from './errors';
import { queryDelegationCatalogTally, queryDelegationModelTally, withUsageStoreReadSnapshot } from './reader';
import { createTrackedSqliteDatabase, type RawSqliteDatabase } from './sqlite-database';
import { initializeUsageStore, requestDelegationJob } from './writer';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

const MACHINE = 'machine-tally';
const CHECKOUT = '/home/fixture/work/project';
const NOW = '2026-10-25T10:00:00.000Z';

const template: NewDelegationJob = {
  accountScope: 'personal',
  action: 'read-only-review',
  checkoutPath: CHECKOUT,
  context: 'personal',
  effort: 'high',
  executorHarness: 'claude-code',
  failureReason: 'No route is admissible for this request.',
  idempotencyKey: 'caller:template',
  launchMarker: null,
  machineId: MACHINE,
  modelRequested: 'claude-opus-4-1',
  poolId: `${MACHINE}/claude-code/personal`,
  qualification: null,
  qualificationId: null,
  refusalReason: 'no-admissible-route',
  request: {
    action: 'read-only-review',
    checkout: { path: CHECKOUT },
    constraints: [],
    criteria: [],
    objective: 'Review it.',
    schemaVersion: 1,
    scope: { commit: 'HEAD', kind: 'commit' },
    taskCategory: 'correctness',
  },
  requestDigest: 'd'.repeat(64),
  requestedAt: NOW,
  retryOf: null,
  routeId: 'route-a',
  scope: null,
  selection: null,
  selectionDigest: null,
  state: 'refused',
  taskCategory: 'correctness',
};

const run = <Value>(effect: Effect.Effect<Value, UsageStoreError>): Promise<Value> => Effect.runPromise(effect);

interface Clone {
  readonly harness?: string;
  readonly modelRequested?: string | null;
  readonly modelResolved?: string | null;
  readonly requestedAt?: string;
}

/**
 * A store holding one job written through the real writer, plus clones of its row that differ only in
 * the tallied columns: the aggregate reads columns, so a clone is as real a row as any for it.
 */
const storeWith = async (clones: readonly Clone[]): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'usage-store-delegation-tally-'));
  roots.push(root);
  const dbPath = path.join(root, 'usage-store.sqlite');
  await run(initializeUsageStore({ dbPath }));
  const inserted = await run(
    requestDelegationJob({ dbPath, job: template, limits: { maxAttempts: 2, maxConcurrent: 1 } }),
  );
  if (inserted.kind !== 'inserted') {
    throw new Error(`the template job was not inserted: ${inserted.kind}`);
  }
  const db = new Database(dbPath);
  try {
    const columns = (db.query('PRAGMA table_info(delegation_jobs)').all() as { name: string }[]).map(
      ({ name }) => name,
    );
    const overridden = [
      'job_id',
      'idempotency_key',
      'executor_harness',
      'model_requested',
      'model_resolved',
      'requested_at',
    ];
    const kept = columns.filter((name) => !overridden.includes(name));
    const insert = db.query(`
      INSERT INTO delegation_jobs (${[...overridden, ...kept].join(', ')})
      SELECT ?, ?, ?, ?, ?, ?, ${kept.join(', ')} FROM delegation_jobs WHERE idempotency_key = 'caller:template'
    `);
    // A harness outside today's vocabulary can only come from another version; let the test store it.
    db.exec('PRAGMA ignore_check_constraints = ON');
    db.transaction(() => {
      clones.forEach((clone, index) => {
        insert.run(
          `clone-${String(index).padStart(5, '0')}`,
          `caller:clone-${index}`,
          clone.harness ?? 'claude-code',
          clone.modelRequested === undefined ? 'claude-opus-4-1' : clone.modelRequested,
          clone.modelResolved === undefined ? 'claude-opus-4-1-20260901' : clone.modelResolved,
          clone.requestedAt ?? NOW,
        );
      });
    })();
    // The template itself carries no resolved model and an old instant; drop it so counts are the clones'.
    db.query("DELETE FROM delegation_jobs WHERE idempotency_key = 'caller:template'").run();
  } finally {
    db.close();
  }
  return dbPath;
};

/** Adds one more clone of the first clone row, from a separate writing connection. */
const addClone = (dbPath: string, id: string, clone: Required<Omit<Clone, 'harness'>>): void => {
  const db = new Database(dbPath);
  try {
    const columns = (db.query('PRAGMA table_info(delegation_jobs)').all() as { name: string }[]).map(
      ({ name }) => name,
    );
    const overridden = ['job_id', 'idempotency_key', 'model_requested', 'model_resolved', 'requested_at'];
    const kept = columns.filter((name) => !overridden.includes(name));
    db.query(`
      INSERT INTO delegation_jobs (${[...overridden, ...kept].join(', ')})
      SELECT ?, ?, ?, ?, ?, ${kept.join(', ')} FROM delegation_jobs WHERE job_id = 'clone-00000'
    `).run(id, `caller:${id}`, clone.modelRequested, clone.modelResolved, clone.requestedAt);
  } finally {
    db.close();
  }
};

/** Runs `write` once, right after the first call to `read` returns. */
const thenWriteOnce =
  <Args extends unknown[], Result>(read: (...args: Args) => Result, write: () => void) =>
  (...args: Args): Result => {
    const result = read(...args);
    write();
    return result;
  };

/**
 * Routes the tally's reader through a read-only connection on which another connection commits `write`
 * right after the tally's first COUNT statement has run: a write landing between its statements.
 */
const interleaveAfterFirstCount = (dbPath: string, write: () => void): (() => void) =>
  setUsageStoreConnectionsForTesting(dbPath, {
    withUsageStoreReader: (_path, use) =>
      Effect.acquireUseRelease(
        // Bun 1.4 types `query` bindings more narrowly than the store's structural reader seam.
        Effect.sync(() =>
          createTrackedSqliteDatabase(new Database(dbPath, { readonly: true }) as unknown as RawSqliteDatabase),
        ),
        (db) => {
          let pending = true;
          const writeOnce = (): void => {
            if (pending) {
              pending = false;
              write();
            }
          };
          const interleaving = new Proxy(db, {
            get: (target, property) => {
              const value = Reflect.get(target, property, target);
              if (property !== 'query') {
                return typeof value === 'function' ? value.bind(target) : value;
              }
              return (sql: string) => {
                const statement = target.query(sql);
                if (!(pending && sql.includes('COUNT(*)'))) {
                  return statement;
                }
                return new Proxy(statement, {
                  get: (inner, name) => {
                    const member = Reflect.get(inner, name, inner);
                    if (typeof member !== 'function') {
                      return member;
                    }
                    const bound = member.bind(inner);
                    return name === 'get' || name === 'all' ? thenWriteOnce(bound, writeOnce) : bound;
                  },
                });
              };
            },
          });
          return use(interleaving);
        },
        (db) => Effect.sync(() => db.close()),
      ),
  });

const instant = (minute: number): string => new Date(Date.parse(NOW) + minute * 60_000).toISOString();

describe('queryDelegationModelTally', () => {
  test('counts every job of a model, not the newest fifty', async () => {
    const dbPath = await storeWith(Array.from({ length: 60 }, (_, index) => ({ requestedAt: instant(index) })));
    expect(await run(queryDelegationModelTally({ dbPath }))).toEqual({
      omitted: 0,
      rows: [
        {
          harness: 'claude-code',
          jobs: 60,
          lastSeenAt: instant(59),
          modelRequested: 'claude-opus-4-1',
          modelResolved: 'claude-opus-4-1-20260901',
        },
      ],
      skipped: 0,
    });
  });

  test('groups an unreported resolved model apart and orders it last; ignores jobs without a requested model', async () => {
    const dbPath = await storeWith([
      { modelResolved: null, requestedAt: instant(3) },
      { modelResolved: 'claude-opus-4-1-20260901', requestedAt: instant(1) },
      { modelResolved: 'claude-opus-4-1-20250805', requestedAt: instant(2) },
      { harness: 'codex', modelRequested: 'gpt-5.3-codex', modelResolved: 'gpt-5.3-codex', requestedAt: instant(4) },
      { modelRequested: null, modelResolved: null },
    ]);
    const tally = await run(queryDelegationModelTally({ dbPath }));
    expect(tally.rows.map((row) => [row.harness, row.modelRequested, row.modelResolved, row.jobs])).toEqual([
      ['claude-code', 'claude-opus-4-1', 'claude-opus-4-1-20250805', 1],
      ['claude-code', 'claude-opus-4-1', 'claude-opus-4-1-20260901', 1],
      ['claude-code', 'claude-opus-4-1', null, 1],
      ['codex', 'gpt-5.3-codex', 'gpt-5.3-codex', 1],
    ]);
    expect(tally.omitted).toBe(0);
  });

  test('bounds the groups and counts the rest in omitted, while the catalog tally still counts a cut-off model', async () => {
    const groups = DELEGATION_TALLY_BOUNDS.maxGroups + 1;
    const model = (index: number): string => `model-${String(index).padStart(4, '0')}`;
    const dbPath = await storeWith([
      ...Array.from({ length: groups }, (_, index) => ({ modelRequested: model(index), modelResolved: model(index) })),
      { modelRequested: model(groups - 1), modelResolved: model(groups - 1), requestedAt: instant(5) },
    ]);
    const tally = await run(queryDelegationModelTally({ dbPath }));
    expect(tally.rows).toHaveLength(DELEGATION_TALLY_BOUNDS.maxGroups);
    expect(tally.omitted).toBe(1);
    expect(tally.rows.some((row) => row.modelRequested === model(groups - 1))).toBe(false);
    expect(
      await run(
        queryDelegationCatalogTally({
          dbPath,
          entries: [{ alias: null, harnesses: ['claude-code'], nativeId: model(groups - 1) }],
        }),
      ),
    ).toEqual([{ jobs: 2, lastSeenAt: instant(5), modelResolved: model(groups - 1) }]);
  });

  test('counts a group whose harness is outside the vocabulary in skipped, never as a row', async () => {
    const dbPath = await storeWith([{}, { harness: 'retired-harness' }]);
    const tally = await run(queryDelegationModelTally({ dbPath }));
    expect(tally.rows.map((row) => row.harness)).toEqual(['claude-code']);
    expect(tally.skipped).toBe(1);
  });

  test('reads the group count and the groups from one snapshot when a job lands between them', async () => {
    const dbPath = await storeWith([{ requestedAt: instant(1) }]);
    const dispose = interleaveAfterFirstCount(dbPath, () =>
      addClone(dbPath, 'clone-late', {
        modelRequested: 'late-model',
        modelResolved: 'late-model',
        requestedAt: instant(2),
      }),
    );
    try {
      const tally = await run(queryDelegationModelTally({ dbPath }));
      expect(tally.omitted).toBe(0);
      expect(tally.rows.map((row) => row.modelRequested)).toEqual(['claude-opus-4-1']);
    } finally {
      dispose();
    }
  });

  test('a store without the delegation tables answers the typed schema-too-old', async () => {
    const dbPath = await storeWith([]);
    const db = new Database(dbPath);
    db.exec('DROP TABLE delegation_jobs');
    db.close();
    const modelError = await Effect.runPromise(Effect.flip(queryDelegationModelTally({ dbPath })));
    expect(modelError).toMatchObject({ reason: 'schema-too-old' });
    const catalogError = await Effect.runPromise(
      Effect.flip(
        queryDelegationCatalogTally({ dbPath, entries: [{ alias: null, harnesses: ['codex'], nativeId: 'x' }] }),
      ),
    );
    expect(catalogError).toMatchObject({ reason: 'schema-too-old' });
  });
});

describe('queryDelegationCatalogTally', () => {
  test('matches the native id or the alias on a listed harness with a resolved model, newest first with ties by job id', async () => {
    const dbPath = await storeWith([
      { modelRequested: 'claude-opus-4-1', modelResolved: 'claude-opus-4-1-20250805', requestedAt: instant(1) },
      { modelRequested: 'opus', modelResolved: 'claude-opus-4-1-20260901', requestedAt: instant(2) },
      // Same instant as the previous one: the higher job id is the newer, as the job list orders.
      { modelRequested: 'opus', modelResolved: 'claude-opus-4-1-20261001', requestedAt: instant(2) },
      // Not counted: no resolved model, another harness, another model.
      { modelRequested: 'opus', modelResolved: null, requestedAt: instant(9) },
      { harness: 'codex', modelRequested: 'opus', modelResolved: 'opus', requestedAt: instant(9) },
      { modelRequested: 'claude-sonnet', modelResolved: 'claude-sonnet', requestedAt: instant(9) },
    ]);
    expect(
      await run(
        queryDelegationCatalogTally({
          dbPath,
          entries: [
            { alias: 'opus', harnesses: ['claude-code'], nativeId: 'claude-opus-4-1' },
            { alias: null, harnesses: ['claude-code'], nativeId: 'claude-opus-4-1' },
            { alias: null, harnesses: ['codex'], nativeId: 'claude-opus-4-1' },
            { alias: 'opus', harnesses: [], nativeId: 'claude-opus-4-1' },
          ],
        }),
      ),
    ).toEqual([
      { jobs: 3, lastSeenAt: instant(2), modelResolved: 'claude-opus-4-1-20261001' },
      { jobs: 1, lastSeenAt: instant(1), modelResolved: 'claude-opus-4-1-20250805' },
      null,
      null,
    ]);
  });

  test('reads the count and the newest job from one snapshot when a matching job lands between them', async () => {
    const dbPath = await storeWith([{ modelResolved: 'claude-opus-4-1-20250805', requestedAt: instant(1) }]);
    const dispose = interleaveAfterFirstCount(dbPath, () =>
      addClone(dbPath, 'clone-late', {
        modelRequested: 'claude-opus-4-1',
        modelResolved: 'claude-opus-4-1-20261001',
        requestedAt: instant(2),
      }),
    );
    try {
      expect(
        await run(
          queryDelegationCatalogTally({
            dbPath,
            entries: [{ alias: null, harnesses: ['claude-code'], nativeId: 'claude-opus-4-1' }],
          }),
        ),
      ).toEqual([{ jobs: 1, lastSeenAt: instant(1), modelResolved: 'claude-opus-4-1-20250805' }]);
    } finally {
      dispose();
    }
  });

  test('refuses more entries than the config admits', async () => {
    const dbPath = await storeWith([]);
    const entries = Array.from({ length: DELEGATION_TALLY_BOUNDS.maxCatalogEntries + 1 }, (_, index) => ({
      alias: null,
      harnesses: ['codex'],
      nativeId: `m-${index}`,
    }));
    expect(await Effect.runPromise(Effect.flip(queryDelegationCatalogTally({ dbPath, entries })))).toMatchObject({
      reason: 'invalid-input',
    });
  });
});

describe('the tallies inside a read snapshot', () => {
  test('answer inside a read snapshot of the same store what they answer alone', async () => {
    const dbPath = await storeWith([{ requestedAt: instant(1) }, { requestedAt: instant(2) }]);
    const tallies = Effect.all({
      catalog: queryDelegationCatalogTally({
        dbPath,
        entries: [{ alias: null, harnesses: ['claude-code'], nativeId: 'claude-opus-4-1' }],
      }),
      model: queryDelegationModelTally({ dbPath }),
    });
    const alone = await run(tallies);
    expect(alone.model.rows).toHaveLength(1);

    expect(await run(withUsageStoreReadSnapshot(dbPath, tallies))).toEqual(alone);
  });
});
