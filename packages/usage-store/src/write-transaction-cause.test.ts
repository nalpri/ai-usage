// Usage-store writes whose module has no test file of its own: when SQLite has already rolled the write
// transaction back by itself (here a trigger's `RAISE(ROLLBACK)`), the store error names that failure, never
// "cannot rollback - no transaction is active", and the writes the transaction made before it are gone.
import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ProviderQuotaObservation } from '@ai-usage/report-core/provider-quota';
import type { UsageMachine } from '@ai-usage/report-core/snapshot';
import type { UsageRowWithOptionalSource } from '@ai-usage/report-core/types';
import { actualCost, normalizeUsageRow } from '@ai-usage/report-core/usage-row';
import { Effect } from 'effect';
import type { UsageStoreError } from './errors';
import { write } from './work-thread-rows';
import {
  importLocalRows,
  importProviderQuotaBatch,
  initializeUsageStore,
  queryEnrichableUsageRows,
  recordProviderQuotaSourceAttempt,
  supersedeHeldSourceTurnRows,
  supersedeReproducedLocalRows,
  upsertRtkSavingsContributions,
  withUsageStoreUnit,
} from './writer';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

const machine: UsageMachine = { id: 'machine-a', label: 'Machine A' };

const createStore = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'usage-store-write-cause-'));
  roots.push(root);
  const dbPath = path.join(root, 'usage-store.sqlite');
  await Effect.runPromise(initializeUsageStore({ dbPath }));
  return dbPath;
};

const onStore = (dbPath: string, sql: string): void => {
  const raw = new Database(dbPath, { create: false, readwrite: true });
  try {
    raw.exec(sql);
  } finally {
    raw.close();
  }
};

const readStore = (dbPath: string, sql: string): unknown[] => {
  const raw = new Database(dbPath, { readonly: true });
  try {
    return raw.query(sql).all();
  } finally {
    raw.close();
  }
};

const refusal = (name: string, event: string, sentence: string, when = ''): string =>
  `CREATE TRIGGER ${name} BEFORE ${event} ${when} BEGIN SELECT RAISE(ROLLBACK, '${sentence}'); END`;

const failureOf = <Value>(effect: Effect.Effect<Value, UsageStoreError>): Promise<UsageStoreError> =>
  Effect.runPromise(Effect.flip(effect));

/** A sessionless Cursor export row ending `end` minutes past 10:00. */
const cursorRow = (end: number, sourceSessionId: string | null = null): UsageRowWithOptionalSource => ({
  ...normalizeUsageRow({
    calls: 2,
    cost: actualCost(null),
    date: new Date(Date.UTC(2026, 6, 30, 10, end - 2)),
    endDate: new Date(Date.UTC(2026, 6, 30, 10, end)),
    harness: 'Cursor',
    model: 'gpt-5',
    name: `Cursor export ${end}`,
    provider: 'Cursor sub',
    tokens: { cr: 0, cw: 0, in: 20, out: 10 },
    turns: 2,
  }),
  source: { artifactPath: '/fixture/a.csv', harnessKey: 'cursor', sourceSessionId },
});

const quotaObservation = (index: number): ProviderQuotaObservation => ({
  accountScope: `account-${index}`,
  machineId: machine.id,
  machineLabel: machine.label,
  observedAt: `2026-07-15T0${index}:00:00.000Z`,
  plan: 'plus',
  providerGeneratedAt: null,
  providerKey: 'codex',
  providerLabel: 'Codex',
  source: { confidence: 'authoritative', key: `source-${index}`, mode: 'poll' },
  state: 'ok',
  windows: [
    {
      blocked: false,
      group: '5h',
      id: 'codex:primary',
      label: '5h',
      limitSeconds: 18_000,
      remainingPercent: 100 - index,
      resetsAt: '2026-07-15T15:00:00.000Z',
      scope: 'provider',
      usedPercent: index,
    },
  ],
});

describe('a usage-store write SQLite already rolled back fails with that failure as its cause', () => {
  test('RTK savings contributions, and the contribution written first is gone', async () => {
    const dbPath = await createStore();
    await Effect.runPromise(
      importLocalRows({ dbPath, machine, rows: [cursorRow(2, 'first'), cursorRow(4, 'second')] }),
    );
    const rowKeys = (await Effect.runPromise(queryEnrichableUsageRows({ dbPath }))).rows.map(({ rowKey }) => rowKey);
    expect(rowKeys).toHaveLength(2);
    onStore(
      dbPath,
      refusal(
        'refuse_second_contribution',
        'INSERT ON usage_row_enrichments',
        'the store refused the second contribution',
        `WHEN NEW.row_key = '${rowKeys[1]}'`,
      ),
    );

    const failure = await failureOf(
      upsertRtkSavingsContributions({
        contributions: rowKeys.map((rowKey) => ({
          contribution: { rtkCommandCount: 3, rtkInputTokens: 120, rtkOutputTokens: 40, rtkSavedTokens: 80 },
          rowKey,
        })),
        dbPath,
      }),
    );
    expect(failure.reason).toBe('storage-failure');
    expect(failure.message).toContain('the store refused the second contribution');
    expect(failure.message).not.toContain('no transaction is active');
    expect(readStore(dbPath, 'SELECT row_key FROM usage_row_enrichments')).toEqual([]);
  });

  test('a provider quota batch, and the observation written first is gone', async () => {
    const dbPath = await createStore();
    onStore(
      dbPath,
      refusal(
        'refuse_second_quota',
        'INSERT ON provider_quota_observations',
        'the store refused the second quota observation',
        "WHEN NEW.account_scope = 'account-2'",
      ),
    );

    const failure = await failureOf(
      importProviderQuotaBatch({
        checkpointUpdates: [],
        dbPath,
        items: [1, 2].map((index) => ({ observation: quotaObservation(index), sourceEventKey: `event-${index}` })),
      }),
    );
    expect(failure.reason).toBe('storage-failure');
    expect(failure.message).toContain('the store refused the second quota observation');
    expect(failure.message).not.toContain('no transaction is active');
    expect(readStore(dbPath, 'SELECT id FROM provider_quota_observations')).toEqual([]);
  });

  test('a provider quota source attempt', async () => {
    const dbPath = await createStore();
    onStore(
      dbPath,
      refusal('refuse_source_attempt', 'INSERT ON provider_quota_source_state', 'the store refused the source attempt'),
    );

    const failure = await failureOf(
      recordProviderQuotaSourceAttempt({
        attemptedAt: new Date('2026-07-15T12:00:00.000Z'),
        cursorKey: 'cursor',
        dbPath,
        machineId: machine.id,
        providerKey: 'codex',
        sourceKey: 'source-1',
        succeeded: true,
      }),
    );
    expect(failure.reason).toBe('storage-failure');
    expect(failure.message).toContain('the store refused the source attempt');
    expect(failure.message).not.toContain('no transaction is active');
    expect(readStore(dbPath, 'SELECT cursor_key FROM provider_quota_source_state')).toEqual([]);
  });

  test('a reproduced-row supersession, and the rows it superseded first stay active', async () => {
    const dbPath = await createStore();
    const [reproduced, alsoReproduced, holder] = [cursorRow(2), cursorRow(6), cursorRow(4)];
    await Effect.runPromise(importLocalRows({ dbPath, machine, rows: [reproduced, alsoReproduced, holder] }));
    // Refused at the generation step, which runs after both pairs were superseded in the same transaction.
    onStore(
      dbPath,
      refusal(
        'refuse_supersession',
        'UPDATE ON usage_store_metadata',
        'the store refused the supersession',
        "WHEN NEW.key = 'generation'",
      ),
    );

    const failure = await failureOf(
      supersedeReproducedLocalRows({
        dbPath,
        harnessKey: 'cursor',
        machine,
        pairs: [
          { row: reproduced, supersededBy: holder },
          { row: alsoReproduced, supersededBy: holder },
        ],
      }),
    );
    expect(failure.reason).toBe('storage-failure');
    expect(failure.message).toContain('the store refused the supersession');
    expect(failure.message).not.toContain('no transaction is active');
    expect(readStore(dbPath, 'SELECT status FROM usage_rows')).toEqual([
      { status: 'active' },
      { status: 'active' },
      { status: 'active' },
    ]);
  });

  test('a declared source-turn pass, and the row it imported first is gone', async () => {
    const dbPath = await createStore();
    onStore(
      dbPath,
      refusal(
        'refuse_second_pass_row',
        'INSERT ON usage_rows',
        'the store refused the second row of the pass',
        "WHEN NEW.source_session_id = 'second'",
      ),
    );
    const rows = [cursorRow(2, 'first'), cursorRow(4, 'second')];

    const failure = await failureOf(
      supersedeHeldSourceTurnRows({
        dbPath,
        emittedRows: rows,
        harnessKey: 'cursor',
        heldTurns: { holders: [], keyVersion: 1, sessionLeadMs: 180_000 },
        machine,
        rows,
      }),
    );
    expect(failure.reason).toBe('storage-failure');
    expect(failure.message).toContain('the store refused the second row of the pass');
    expect(failure.message).not.toContain('no transaction is active');
    expect(readStore(dbPath, 'SELECT row_key FROM usage_rows')).toEqual([]);
  });
});

describe('a Work thread write SQLite already rolled back', () => {
  const PROBE = 'CREATE TABLE write_probe (step TEXT NOT NULL)';
  const insertStep = (step: string) => (db: { query: (sql: string) => { run: (...params: unknown[]) => unknown } }) =>
    db.query('INSERT INTO write_probe (step) VALUES (?)').run(step);
  const refuseSecond = refusal(
    'refuse_probe',
    'INSERT ON write_probe',
    'the store refused the second step',
    "WHEN NEW.step = 'second'",
  );

  test('fails with that failure as its cause, and the step it wrote first is gone', async () => {
    const dbPath = await createStore();
    onStore(dbPath, `${PROBE}; ${refuseSecond}`);

    const failure = await failureOf(
      write(dbPath, 'probeWrite', (db) => {
        insertStep('first')(db);
        insertStep('second')(db);
      }),
    );
    expect(failure.reason).toBe('storage-failure');
    expect(failure.message).toContain('the store refused the second step');
    expect(failure.message).not.toContain('no transaction is active');
    expect(readStore(dbPath, 'SELECT step FROM write_probe')).toEqual([]);
  });

  test('in a write unit fails with that cause, and the unit runs its next write', async () => {
    const dbPath = await createStore();
    onStore(dbPath, `${PROBE}; ${refuseSecond}`);

    const failure = await Effect.runPromise(
      withUsageStoreUnit(dbPath, (unit) =>
        Effect.gen(function* () {
          const refused = yield* Effect.flip(
            write(unit, 'refusedStep', (db) => {
              insertStep('first')(db);
              insertStep('second')(db);
            }),
          );
          yield* write(unit, 'nextStep', insertStep('next'));
          return refused;
        }),
      ),
    );
    expect(failure.reason).toBe('storage-failure');
    expect(failure.message).toContain('the store refused the second step');
    expect(failure.message).not.toContain('no transaction is active');
    expect(readStore(dbPath, 'SELECT step FROM write_probe')).toEqual([{ step: 'next' }]);
  });
});
