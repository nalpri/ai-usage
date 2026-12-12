import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { canonicalInstantFromDate } from '@ai-usage/report-core/canonical-instant';
import { type CodexWorkObservation, parseCodexWorkObservation } from '@ai-usage/report-core/codex-work-observation';
import { Effect } from 'effect';
import { codexWorkSchemaSql } from './codex-work-schema';
import {
  importCodexWorkObservations,
  MAX_CODEX_WORK_SESSION_FILTER,
  queryCodexWorkObservations,
} from './codex-work-store';
import { setUsageStoreConnectionsForTesting } from './connections';

const connectionDisposers: Array<() => void> = [];

afterEach(() => {
  for (const dispose of connectionDisposers.splice(0)) {
    dispose();
  }
});

const at = (minute: number) =>
  canonicalInstantFromDate(new Date(`2026-10-22T10:${String(minute).padStart(2, '0')}:00.000Z`));
const observation = (): CodexWorkObservation => ({
  format: 'codex-work-v1',
  sourceSessionId: 'session',
  originator: 'Codex Desktop',
  source: 'vscode',
  threadSource: 'user',
  forkedFromId: null,
  lastEventAt: at(5),
  latestUserMessageAt: at(4),
  omittedRequests: 0,
  rejectedRecords: 0,
  requests: [
    {
      callId: 'q1',
      tool: 'request_user_input_async',
      askedAt: at(1),
      acknowledgedAt: at(2),
      rejectedAt: null,
      questions: [{ id: null, text: 'Quel seuil retenir ?', textTruncated: false, answeredAt: null }],
    },
  ],
});

const fixture = () => {
  const db = new Database(':memory:');
  db.exec(codexWorkSchemaSql);
  connectionDisposers.push(
    setUsageStoreConnectionsForTesting(':memory:', {
      withUsageStoreWriter: (_path, use) => {
        db.exec('PRAGMA query_only = OFF');
        return use(db as unknown as Parameters<typeof use>[0]);
      },
      withUsageStoreReader: (_path, use) => {
        db.exec('PRAGMA query_only = ON');
        return use(db as unknown as Parameters<typeof use>[0]);
      },
    }),
  );
  return { db, importCodexWorkObservations, queryCodexWorkObservations };
};

describe('local Codex request evidence', () => {
  test('a legacy store missing the local evidence table fails with schema-too-old', async () => {
    const store = fixture();
    try {
      store.db.exec('DROP TABLE codex_work_observations');
      const result = await Effect.runPromise(
        Effect.result(
          store.queryCodexWorkObservations({ dbPath: ':memory:', machineId: 'a', sourceSessionIds: ['session'] }),
        ),
      );
      expect(result._tag === 'Failure' ? result.failure.reason : null).toBe('schema-too-old');
    } finally {
      store.db.close();
    }
  });
  test('strict contract refuses impossible answers, duplicates, excess bounds and unknown fields', () => {
    const base = observation();
    expect(parseCodexWorkObservation(base)).toEqual(base);
    expect(parseCodexWorkObservation({ ...base, unknown: true })).toBeNull();
    expect(
      parseCodexWorkObservation({ ...base, requests: Array.from({ length: 17 }, () => base.requests[0]) }),
    ).toBeNull();
    expect(parseCodexWorkObservation({ ...base, requests: [base.requests[0], base.requests[0]] })).toBeNull();
    expect(
      parseCodexWorkObservation({
        ...base,
        requests: [{ ...base.requests[0], questions: [{ ...base.requests[0]?.questions[0], id: 'invented-id' }] }],
      }),
    ).toBeNull();
    expect(
      parseCodexWorkObservation({
        ...base,
        requests: [{ ...base.requests[0], questions: [{ ...base.requests[0]?.questions[0], answeredAt: at(3) }] }],
      }),
    ).toBeNull();
  });

  test('reimport is idempotent, newer empty evidence clears old requests, and machines stay isolated', async () => {
    const store = fixture();
    try {
      const input = { dbPath: ':memory:', machineId: 'a', observedAt: at(10), observations: [observation()] };
      expect(await Effect.runPromise(store.importCodexWorkObservations(input))).toEqual({
        changed: 1,
        unchanged: 0,
        rejected: 0,
      });
      expect(await Effect.runPromise(store.importCodexWorkObservations(input))).toEqual({
        changed: 0,
        unchanged: 1,
        rejected: 0,
      });
      expect(
        (
          await Effect.runPromise(
            store.queryCodexWorkObservations({ dbPath: ':memory:', machineId: 'b', sourceSessionIds: ['session'] }),
          )
        ).observations,
      ).toEqual([]);
      expect(
        (
          await Effect.runPromise(
            store.queryCodexWorkObservations({ dbPath: ':memory:', machineId: 'a', sourceSessionIds: ['session'] }),
          )
        ).observations[0]?.requests,
      ).toHaveLength(1);
      await Effect.runPromise(
        store.importCodexWorkObservations({
          ...input,
          observations: [{ ...observation(), lastEventAt: at(6), requests: [] }],
        }),
      );
      await Effect.runPromise(store.importCodexWorkObservations(input));
      expect(
        (
          await Effect.runPromise(
            store.queryCodexWorkObservations({ dbPath: ':memory:', machineId: 'a', sourceSessionIds: ['session'] }),
          )
        ).observations[0]?.requests,
      ).toEqual([]);
    } finally {
      store.db.close();
    }
  });

  test('bad records are counted, corrupt stored data is visible, and identity reads are bounded', async () => {
    const store = fixture();
    try {
      const input = { dbPath: ':memory:', machineId: 'a', observedAt: at(10), observations: [observation(), {}] };
      expect((await Effect.runPromise(store.importCodexWorkObservations(input))).rejected).toBe(1);
      store.db.exec("UPDATE codex_work_observations SET observation_json = '{}'");
      expect(
        await Effect.runPromise(
          store.queryCodexWorkObservations({ dbPath: ':memory:', machineId: 'a', sourceSessionIds: ['session'] }),
        ),
      ).toEqual({ observations: [], skipped: 1, incompleteSessionIds: ['session'] });
      const failed = await Effect.runPromise(
        Effect.result(
          store.queryCodexWorkObservations({
            dbPath: ':memory:',
            machineId: 'a',
            sourceSessionIds: Array.from({ length: MAX_CODEX_WORK_SESSION_FILTER + 1 }, () => 'session'),
          }),
        ),
      );
      expect(failed._tag).toBe('Failure');
    } finally {
      store.db.close();
    }
  });
});

test('collection membership invalidates missing sessions without deleting their historical requests', async () => {
  const store = fixture();
  const base = { dbPath: ':memory:', machineId: 'a', observedAt: at(10) };
  const read = () =>
    Effect.runPromise(store.queryCodexWorkObservations({ ...base, sourceSessionIds: ['session', 'missing'] }));
  const phase = (id: string, step: 'start' | 'observations' | 'complete', observations: readonly unknown[] = []) =>
    Effect.runPromise(store.importCodexWorkObservations({ ...base, observations, collection: { id, phase: step } }));
  try {
    await Effect.runPromise(store.importCodexWorkObservations({ ...base, observations: [observation()] }));
    expect((await read()).incompleteSessionIds).toEqual(['session', 'missing']);
    await phase('first', 'start');
    await phase('first', 'observations', [observation()]);
    expect((await read()).incompleteSessionIds).toEqual(['session', 'missing']);
    await phase('first', 'complete');
    expect((await read()).incompleteSessionIds).toEqual(['missing']);
    const historical = (await read()).observations;
    // Same wall-clock time: membership, not lastEventAt/observedAt, identifies the current pass.
    await phase('second', 'start');
    await phase('second', 'complete');
    expect((await read()).incompleteSessionIds).toEqual(['session', 'missing']);
    expect((await read()).observations).toEqual(historical);
    await phase('third', 'start');
    await phase('third', 'observations', [observation()]);
    await phase('third', 'complete');
    expect((await read()).incompleteSessionIds).toEqual(['missing']);
    expect((await read()).observations).toEqual(historical);
  } finally {
    store.db.close();
  }
});

test('an interrupted collection, late completion and older import cannot establish complete coverage', async () => {
  const store = fixture();
  const base = { dbPath: ':memory:', machineId: 'a', observedAt: at(10) };
  const phase = (id: string, step: 'start' | 'observations' | 'complete', observations: readonly unknown[] = []) =>
    Effect.runPromise(store.importCodexWorkObservations({ ...base, observations, collection: { id, phase: step } }));
  const read = () => Effect.runPromise(store.queryCodexWorkObservations({ ...base, sourceSessionIds: ['session'] }));
  try {
    await phase('first', 'start');
    await phase('first', 'observations', [observation()]);
    await phase('first', 'complete');
    await phase('second', 'start');
    await phase('first', 'observations', [observation()]);
    await phase('first', 'complete');
    expect((await read()).incompleteSessionIds).toEqual(['session']);
    await phase('second', 'observations', [{ ...observation(), lastEventAt: at(4) }]);
    await phase('second', 'complete');
    expect((await read()).incompleteSessionIds).toEqual(['session']);
    expect((await read()).observations[0]?.requests).toHaveLength(1);
  } finally {
    store.db.close();
  }
});

test('read-only legacy stores without coverage preserve evidence and report unknown without migration', async () => {
  const store = fixture();
  const base = { dbPath: ':memory:', machineId: 'a', observedAt: at(10) };
  try {
    await Effect.runPromise(store.importCodexWorkObservations({ ...base, observations: [observation()] }));
    store.db.exec('DROP TABLE codex_work_collection_coverage');
    const read = await Effect.runPromise(store.queryCodexWorkObservations({ ...base, sourceSessionIds: ['session'] }));
    expect(read.incompleteSessionIds).toEqual(['session']);
    expect(read.observations[0]?.requests).toHaveLength(1);
    expect(
      store.db.query("SELECT name FROM sqlite_master WHERE name='codex_work_collection_coverage'").get(),
    ).toBeNull();
  } finally {
    store.db.close();
  }
});

test('a stored observation is re-read as the guard judges it: refused rows are counted, accepted ones normalized', async () => {
  const store = fixture();
  try {
    const stored = (sourceSessionId: string, value: unknown, observedAt = at(30)) =>
      store.db
        .query(`INSERT INTO codex_work_observations
          (machine_id, source_session_id, observed_at, last_event_at, content_hash, observation_json)
          VALUES ('a', ?, ?, ?, 'hash', ?)`)
        .run(sourceSessionId, observedAt, at(5), typeof value === 'string' ? value : JSON.stringify(value));
    const base = observation();
    const request = base.requests[0];
    if (request === undefined) {
      throw new Error('the fixture has one request');
    }
    stored('kept', { ...base, sourceSessionId: 'kept' });
    stored('respelled', {
      ...base,
      sourceSessionId: 'respelled',
      lastEventAt: '2026-10-22T10:05:00Z',
      requests: [{ ...request, askedAt: '2026-10-22T12:01:00+02:00' }],
    });
    stored('padded', { ...base, sourceSessionId: 'padded', originator: '  Codex Desktop  ' });
    stored('extra-key', { ...base, sourceSessionId: 'extra-key', extra: 1 });
    stored('nested-extra-key', {
      ...base,
      sourceSessionId: 'nested-extra-key',
      requests: [{ ...request, questions: [{ ...request.questions[0], extra: 1 }] }],
    });
    stored('unsafe-count', { ...base, sourceSessionId: 'unsafe-count', omittedRequests: 2 ** 53 });
    stored('bad-instant', { ...base, sourceSessionId: 'bad-instant', lastEventAt: 'not an instant' });
    stored('other-session', { ...base, sourceSessionId: 'someone-else' });
    stored('after-observed', { ...base, sourceSessionId: 'after-observed' }, at(4));
    stored('not-json', '{not json');

    const ids = [
      'kept',
      'respelled',
      'padded',
      'extra-key',
      'nested-extra-key',
      'unsafe-count',
      'bad-instant',
      'other-session',
      'after-observed',
      'not-json',
    ];
    const result = await Effect.runPromise(
      store.queryCodexWorkObservations({ dbPath: ':memory:', machineId: 'a', sourceSessionIds: ids }),
    );

    expect(result.skipped).toBe(7);
    expect(result.observations).toEqual([
      { ...base, sourceSessionId: 'kept', machineId: 'a', observedAt: at(30) },
      { ...base, sourceSessionId: 'padded', originator: '  Codex Desktop  ', machineId: 'a', observedAt: at(30) },
      {
        ...base,
        sourceSessionId: 'respelled',
        requests: [{ ...request, askedAt: at(1) }],
        machineId: 'a',
        observedAt: at(30),
      },
    ]);
  } finally {
    store.db.close();
  }
});

test('an import SQLite already rolled back fails with that failure as its cause, and the coverage row it wrote first is gone', async () => {
  const store = fixture();
  const base = { dbPath: ':memory:', machineId: 'a', observedAt: at(10) };
  try {
    await Effect.runPromise(
      store.importCodexWorkObservations({ ...base, collection: { id: 'c1', phase: 'start' }, observations: [] }),
    );
    store.db.exec(`CREATE TRIGGER refuse_codex_observation BEFORE INSERT ON codex_work_observations BEGIN
        SELECT RAISE(ROLLBACK, 'the store refused the Codex work observation');
      END`);

    const failure = await Effect.runPromise(
      Effect.flip(
        store.importCodexWorkObservations({
          ...base,
          collection: { id: 'c1', phase: 'observations' },
          observations: [observation()],
        }),
      ),
    );
    expect(failure.reason).toBe('storage-failure');
    expect(failure.message).toContain('the store refused the Codex work observation');
    expect(failure.message).not.toContain('no transaction is active');
    expect(store.db.query('SELECT source_session_id FROM codex_work_collection_coverage ORDER BY 1').all()).toEqual([
      { source_session_id: '' },
    ]);
    expect(store.db.inTransaction).toBe(false);
  } finally {
    store.db.close();
  }
});
