import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  MAX_SESSION_LAUNCH_EDGES,
  type SessionLaunchEdge,
  type SessionLaunchEvidence,
} from '@ai-usage/report-core/session-lineage';
import { Effect } from 'effect';
import { setUsageStoreConnectionsForTesting } from './connections';
import { querySessionLaunchEdges, queryUsageStoreGenerations, withUsageStoreReadSnapshot } from './reader';
import type { SqliteDatabase } from './sqlite-database';
import { importSessionLaunchEvidence, initializeUsageStore } from './writer';

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

const MACHINE = 'machine-launch-edges';
const OBSERVED_AT = '2026-12-06T09:00:00.000Z';

const createStore = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'usage-store-launch-edges-'));
  temporaryRoots.push(root);
  const dbPath = path.join(root, 'usage-store.sqlite');
  await Effect.runPromise(initializeUsageStore({ dbPath }));
  return dbPath;
};

const edge = (overrides: Partial<SessionLaunchEdge> = {}): SessionLaunchEdge => ({
  childSourceSessionId: 'agent-a1',
  evidence: 'claude-tool-call',
  kind: 'spawn',
  launchKey: 'toolu-1',
  occurredAt: '2026-12-01T10:00:10.000Z',
  parentSourceSessionId: 'parent',
  ...overrides,
});

const evidenceOf = (edges: SessionLaunchEdge[], complete = true, parent = 'parent'): SessionLaunchEvidence => ({
  complete,
  edges,
  parentSourceSessionId: parent,
});

const importEvidence = (dbPath: string, evidence: readonly unknown[], observedAt = OBSERVED_AT) =>
  Effect.runPromise(
    importSessionLaunchEvidence({ dbPath, evidence, harnessKey: 'claude', machineId: MACHINE, observedAt }),
  );

const query = (dbPath: string, parentSourceSessionIds: readonly string[] = ['parent']) =>
  Effect.runPromise(
    querySessionLaunchEdges({ dbPath, harnessKey: 'claude', machineId: MACHINE, parentSourceSessionIds }),
  );

const generations = (dbPath: string) => Effect.runPromise(queryUsageStoreGenerations({ dbPath }));

describe('session launch edges', () => {
  test('an import then a query round-trips the edges and the coverage', async () => {
    const dbPath = await createStore();
    const edges = [edge(), edge({ childSourceSessionId: null, kind: 'message', launchKey: 'toolu-2' })];

    expect(await importEvidence(dbPath, [evidenceOf(edges)])).toEqual({
      inserted: 3,
      rejected: 0,
      unchanged: 0,
      updated: 0,
    });
    expect(await query(dbPath)).toEqual({
      edges,
      sessions: [{ complete: true, firstObservedAt: OBSERVED_AT, parentSourceSessionId: 'parent' }],
      skipped: 0,
      truncated: false,
    });
  });

  test('neither the first import of new edges nor a re-import moves the store generations', async () => {
    const dbPath = await createStore();
    const before = await generations(dbPath);

    await importEvidence(dbPath, [evidenceOf([edge()])]);
    expect(await generations(dbPath)).toEqual(before);
    expect(await importEvidence(dbPath, [evidenceOf([edge()])], '2026-12-06T10:00:00.000Z')).toEqual({
      inserted: 0,
      rejected: 0,
      unchanged: 2,
      updated: 0,
    });
    expect(await generations(dbPath)).toEqual(before);
    expect((await query(dbPath)).sessions[0]?.firstObservedAt).toBe(OBSERVED_AT);
  });

  test('a later capture that no longer shows an edge leaves it stored', async () => {
    const dbPath = await createStore();
    await importEvidence(dbPath, [evidenceOf([edge(), edge({ launchKey: 'toolu-2' })])]);

    await importEvidence(dbPath, [evidenceOf([edge({ launchKey: 'toolu-2' })])]);

    expect((await query(dbPath)).edges.map((item) => item.launchKey)).toEqual(['toolu-1', 'toolu-2']);
  });

  test('a later partial capture turns the coverage partial, keeps every edge and never forgets a known child', async () => {
    const dbPath = await createStore();
    await importEvidence(dbPath, [evidenceOf([edge(), edge({ launchKey: 'toolu-2' })])]);

    expect(await importEvidence(dbPath, [evidenceOf([edge({ childSourceSessionId: null })], false)])).toEqual({
      inserted: 0,
      rejected: 0,
      unchanged: 1,
      updated: 1,
    });

    const read = await query(dbPath);
    expect(read.sessions).toEqual([{ complete: false, firstObservedAt: OBSERVED_AT, parentSourceSessionId: 'parent' }]);
    expect(read.edges).toEqual([edge(), edge({ launchKey: 'toolu-2' })]);
  });

  test('a later capture fills a child the earlier one did not know', async () => {
    const dbPath = await createStore();
    await importEvidence(dbPath, [evidenceOf([edge({ childSourceSessionId: null })], false)]);

    await importEvidence(dbPath, [evidenceOf([edge()])]);

    const read = await query(dbPath);
    expect(read.edges).toEqual([edge()]);
    expect(read.sessions[0]?.complete).toBe(true);
  });

  test('a parent never imported has no coverage row, which is not a parent that launched nothing', async () => {
    const dbPath = await createStore();
    await importEvidence(dbPath, [evidenceOf([], true, 'launched-nothing')]);

    expect(await query(dbPath, ['never-imported', 'launched-nothing'])).toEqual({
      edges: [],
      sessions: [{ complete: true, firstObservedAt: OBSERVED_AT, parentSourceSessionId: 'launched-nothing' }],
      skipped: 0,
      truncated: false,
    });
  });

  test('keeps machines and harnesses apart', async () => {
    const dbPath = await createStore();
    await importEvidence(dbPath, [evidenceOf([edge()])]);

    expect(
      await Effect.runPromise(
        querySessionLaunchEdges({
          dbPath,
          harnessKey: 'claude',
          machineId: 'another-machine',
          parentSourceSessionIds: ['parent'],
        }),
      ),
    ).toEqual({ edges: [], sessions: [], skipped: 0, truncated: false });
    expect(
      await Effect.runPromise(
        querySessionLaunchEdges({
          dbPath,
          harnessKey: 'codex',
          machineId: MACHINE,
          parentSourceSessionIds: ['parent'],
        }),
      ),
    ).toEqual({ edges: [], sessions: [], skipped: 0, truncated: false });
  });

  test('a stored row of an unknown kind is counted as skipped, not thrown', async () => {
    const dbPath = await createStore();
    await importEvidence(dbPath, [evidenceOf([edge(), edge({ launchKey: 'toolu-2' })])]);
    const db = new Database(dbPath);
    try {
      db.query("UPDATE session_launch_edges SET kind = 'fork' WHERE launch_key = 'toolu-2'").run();
    } finally {
      db.close();
    }

    const read = await query(dbPath);
    expect(read.edges).toEqual([edge()]);
    expect(read.skipped).toBe(1);
  });

  test('evidence that does not validate is counted as rejected and writes nothing', async () => {
    const dbPath = await createStore();

    expect(
      await importEvidence(dbPath, [
        { ...evidenceOf([edge()]), label: 'Review the loader' },
        evidenceOf([edge({ parentSourceSessionId: 'other' })]),
      ]),
    ).toEqual({ inserted: 0, rejected: 2, unchanged: 0, updated: 0 });
    expect((await query(dbPath, ['parent', 'other'])).sessions).toEqual([]);
  });

  test('two launch keys that differ only by a lone surrogate are refused, never merged into one stored edge', async () => {
    const dbPath = await createStore();
    const edges = [edge({ launchKey: 'toolu-\uD800' }), edge({ launchKey: 'toolu-\uD801', kind: 'message' })];

    expect(await importEvidence(dbPath, [evidenceOf(edges)])).toEqual({
      inserted: 0,
      rejected: 1,
      unchanged: 0,
      updated: 0,
    });
    expect(await query(dbPath)).toEqual({ edges: [], sessions: [], skipped: 0, truncated: false });
  });

  test('a machine or parent id that is not well-formed UTF-16 fails with a typed invalid-input', async () => {
    const dbPath = await createStore();
    const write = await Effect.runPromise(
      Effect.flip(
        importSessionLaunchEvidence({
          dbPath,
          evidence: [evidenceOf([edge()])],
          harnessKey: 'claude',
          machineId: 'machine-\uD800',
          observedAt: OBSERVED_AT,
        }),
      ),
    );
    expect(write.reason).toBe('invalid-input');
    for (const [machineId, parentSourceSessionIds] of [
      ['machine-\uD801', ['parent']],
      [MACHINE, ['parent-\uDC00']],
    ] as const) {
      const read = await Effect.runPromise(
        Effect.flip(querySessionLaunchEdges({ dbPath, harnessKey: 'claude', machineId, parentSourceSessionIds })),
      );
      expect(read.reason).toBe('invalid-input');
    }
    expect(await query(dbPath)).toEqual({ edges: [], sessions: [], skipped: 0, truncated: false });
  });

  test('bounds the read per requested parent: one parent over the bound never hides another', async () => {
    const dbPath = await createStore();
    const manyEdges = (from: number, count: number) =>
      Array.from({ length: count }, (_, index) =>
        edge({ launchKey: `toolu-${String(from + index).padStart(5, '0')}`, parentSourceSessionId: 'alpha' }),
      );
    // Imports never delete, so two captures leave one parent with more than one capture's bound.
    await importEvidence(dbPath, [evidenceOf(manyEdges(0, MAX_SESSION_LAUNCH_EDGES), true, 'alpha')]);
    await importEvidence(dbPath, [evidenceOf(manyEdges(MAX_SESSION_LAUNCH_EDGES, 1), true, 'alpha')]);
    await importEvidence(dbPath, [evidenceOf([edge({ parentSourceSessionId: 'beta' })], true, 'beta')]);

    const read = await query(dbPath, ['alpha', 'beta']);
    expect(read.edges.filter(({ parentSourceSessionId }) => parentSourceSessionId === 'alpha')).toEqual(
      manyEdges(0, MAX_SESSION_LAUNCH_EDGES),
    );
    expect(read.edges.filter(({ parentSourceSessionId }) => parentSourceSessionId === 'beta')).toEqual([
      edge({ parentSourceSessionId: 'beta' }),
    ]);
    expect(read.truncated).toBe(true);
    expect((await query(dbPath, ['beta'])).truncated).toBe(false);
  });

  test('more than 512 parent ids, or an over-bound import, fail with a typed invalid-input', async () => {
    const dbPath = await createStore();
    const ids = Array.from({ length: 513 }, (_, index) => `parent-${index}`);

    const read = await Effect.runPromise(
      Effect.flip(
        querySessionLaunchEdges({ dbPath, harnessKey: 'claude', machineId: MACHINE, parentSourceSessionIds: ids }),
      ),
    );
    expect(read.reason).toBe('invalid-input');
    const write = await Effect.runPromise(
      Effect.flip(
        importSessionLaunchEvidence({
          dbPath,
          evidence: ids.map((id) => evidenceOf([], true, id)),
          harnessKey: 'claude',
          machineId: MACHINE,
          observedAt: OBSERVED_AT,
        }),
      ),
    );
    expect(write.reason).toBe('invalid-input');
  });

  test('a store without the family answers schema-too-old', async () => {
    const dbPath = await createStore();
    const db = new Database(dbPath);
    try {
      db.exec('DROP TABLE session_launch_edges; DROP TABLE session_launch_edge_sessions;');
    } finally {
      db.close();
    }

    const error = await Effect.runPromise(
      Effect.flip(
        querySessionLaunchEdges({
          dbPath,
          harnessKey: 'claude',
          machineId: MACHINE,
          parentSourceSessionIds: ['parent'],
        }),
      ),
    );
    expect(error.reason).toBe('schema-too-old');
  });
});

test('a stored launch edge is re-read as the guard judges it, a refused edge counted in skipped', async () => {
  const dbPath = await createStore();
  const keys = ['k1-kept', 'k2-message', 'k3-kind', 'k4-evidence', 'k5-instant', 'k6-blank-child', 'k7-control'];
  await importEvidence(dbPath, [
    evidenceOf(keys.map((launchKey, index) => edge({ launchKey, occurredAt: `2026-12-01T10:00:1${index}.000Z` }))),
  ]);
  const db = new Database(dbPath, { create: false, readwrite: true });
  const update = (assignment: string, launchKey: string, value: string | null) =>
    db.query(`UPDATE session_launch_edges SET ${assignment} = ? WHERE launch_key = ?`).run(value, launchKey);
  update('kind', 'k2-message', 'message');
  update('child_source_session_id', 'k2-message', null);
  update('kind', 'k3-kind', 'fork');
  update('evidence', 'k4-evidence', 'codex-tool-call');
  update('occurred_at', 'k5-instant', '2026-12-01T10:00:14Z');
  update('child_source_session_id', 'k6-blank-child', '   ');
  update('launch_key', 'k7-control', 'k7\u0007control');
  db.close(true);

  expect(await query(dbPath)).toEqual({
    edges: [
      edge({ launchKey: 'k1-kept', occurredAt: '2026-12-01T10:00:10.000Z' }),
      edge({
        childSourceSessionId: null,
        kind: 'message',
        launchKey: 'k2-message',
        occurredAt: '2026-12-01T10:00:11.000Z',
      }),
    ],
    sessions: [{ complete: true, firstObservedAt: OBSERVED_AT, parentSourceSessionId: 'parent' }],
    skipped: 5,
    truncated: false,
  });
});

/**
 * Routes the store's reader for `dbPath` through a read-only connection on which another connection commits
 * `write` right after the first statement whose SQL contains `marker` has read: a write landing between
 * two statements of one read.
 */
const writeBetweenStatements = (dbPath: string, marker: string, write: () => void): (() => void) =>
  setUsageStoreConnectionsForTesting(dbPath, {
    withUsageStoreReader: (_path, use) =>
      Effect.acquireUseRelease(
        Effect.sync(() => new Database(dbPath, { readonly: true })),
        (raw) => {
          let pending = true;
          const afterRead = <Result>(sql: string, result: Result): Result => {
            if (pending && sql.includes(marker)) {
              pending = false;
              write();
            }
            return result;
          };
          const reader: SqliteDatabase = {
            clearStatements: () => raw.clearQueryCache(),
            close: (throwOnError) => raw.close(throwOnError),
            exec: (sql) => raw.exec(sql),
            get inTransaction() {
              return raw.inTransaction;
            },
            query: (sql) => {
              const statement = raw.query(sql);
              const bindings = (params: unknown[]): SQLQueryBindings[] => params as SQLQueryBindings[];
              return {
                all: (...params) => afterRead(sql, statement.all(...bindings(params))),
                finalize: () => statement.finalize(),
                get: (...params) => afterRead(sql, statement.get(...bindings(params))),
                iterate: (...params) => statement.iterate(...bindings(params)),
                run: (...params) => statement.run(...bindings(params)),
              };
            },
          };
          return use(reader);
        },
        (raw) => Effect.sync(() => raw.close()),
      ),
  });

describe('session launch edges and the store transactions', () => {
  test('an import SQLite already rolled back fails with that failure as its cause, and its coverage row is gone', async () => {
    const dbPath = await createStore();
    const raw = new Database(dbPath, { create: false, readwrite: true });
    raw.exec(`CREATE TRIGGER refuse_launch_edge BEFORE INSERT ON session_launch_edges BEGIN
        SELECT RAISE(ROLLBACK, 'the store refused the launch edge');
      END`);
    raw.close();

    const failure = await Effect.runPromise(
      Effect.flip(
        importSessionLaunchEvidence({
          dbPath,
          evidence: [evidenceOf([edge()])],
          harnessKey: 'claude',
          machineId: MACHINE,
          observedAt: OBSERVED_AT,
        }),
      ),
    );
    expect(failure.reason).toBe('storage-failure');
    expect(failure.message).toContain('the store refused the launch edge');
    expect(failure.message).not.toContain('no transaction is active');
    expect(await query(dbPath)).toEqual({ edges: [], sessions: [], skipped: 0, truncated: false });
  });

  test('the edge read inside a read snapshot of the same store answers what it answers alone', async () => {
    const dbPath = await createStore();
    await importEvidence(dbPath, [evidenceOf([edge()])]);
    const alone = await query(dbPath);
    expect(alone.edges).toHaveLength(1);

    const inSnapshot = await Effect.runPromise(
      withUsageStoreReadSnapshot(
        dbPath,
        querySessionLaunchEdges({
          dbPath,
          harnessKey: 'claude',
          machineId: MACHINE,
          parentSourceSessionIds: ['parent'],
        }),
      ),
    );
    expect(inSnapshot).toEqual(alone);
  });

  test('reads the coverage and the edges from one snapshot when a write lands between them', async () => {
    const dbPath = await createStore();
    await importEvidence(dbPath, [evidenceOf([edge()])]);
    const dispose = writeBetweenStatements(dbPath, 'FROM session_launch_edge_sessions', () => {
      const writer = new Database(dbPath, { create: false, readwrite: true });
      try {
        writer.exec('DELETE FROM session_launch_edges');
      } finally {
        writer.close();
      }
    });
    try {
      expect((await query(dbPath)).edges).toHaveLength(1);
    } finally {
      dispose();
    }
  });
});
