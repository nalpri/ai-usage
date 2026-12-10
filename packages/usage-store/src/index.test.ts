import { describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  createUsageMergeBundle,
  toSerializedMergeRow,
  type UsageMergeBundle,
  usageContentHash,
} from '@ai-usage/report-core/merge-bundle';
import type { ProviderQuotaObservation } from '@ai-usage/report-core/provider-quota';
import { MAX_SOURCE_TURNS_PER_ROW } from '@ai-usage/report-core/report-budgets';
import type { UsageMachine } from '@ai-usage/report-core/snapshot';
import type { SourceTurn, UsageRowWithOptionalSource } from '@ai-usage/report-core/types';
import { actualCost, normalizeUsageRow } from '@ai-usage/report-core/usage-row';
import { Effect } from 'effect';
import { initializeUsageStore, setUsageStoreConnectionsForTesting } from './connections';
import { queryEnrichableUsageRows, upsertRtkSavingsContributions } from './enrichment';
import { UsageStoreError } from './errors';
import {
  type ImportResult,
  importLocalRows,
  retireLocalRows,
  USAGE_ROW_FRESHNESS_HEARTBEAT_MS,
  updateUsageMachineLabel,
} from './local-rows';
import { queryUsageMachineFleet, usageStorePath } from './machine-fleet';
import { USAGE_STORE_SCHEMA_VERSION } from './migration';
import {
  confirmPeerMergeBundle,
  importPeerMergeBundle,
  type PreviewPeerMergeBundleResult,
  previewPeerMergeBundle,
} from './peer-merge';
import {
  importProviderQuotaBatch,
  queryLatestProviderQuotaObservations,
  queryProviderQuotaObservations,
  queryProviderQuotaSourceState,
} from './provider-quota-store';
import {
  exportLocalMergeBundle,
  queryLocalMergeBundle,
  queryReportRows,
  queryUsageStoreGeneration,
  queryUsageStoreGenerations,
} from './report-rows';
import { supersedeReproducedLocalRows } from './row-supersession';
import { type SupersedeHeldSourceTurnRowsResult, supersedeHeldSourceTurnRows } from './source-turn-records';
import { createTrackedSqliteDatabase, type RawSqliteDatabase, type SqliteDatabase } from './sqlite-database';

const machineA: UsageMachine = { id: 'machine-a', label: 'Machine A' };
const machineB: UsageMachine = { id: 'machine-b', label: 'Machine B' };
const CONFIRMATION_TOKEN_PATTERN = /^v1\.[0-9a-f]{64}$/;
const ROW_JSON_QUERY_PATTERN = /row_json|json_/i;
const MUTATING_PREVIEW_SQL_PATTERN = /BEGIN IMMEDIATE|CREATE TABLE|journal_mode|wal_checkpoint/i;

interface StoredFileSnapshot {
  readonly hash: string;
  readonly mode: number;
  readonly modifiedAtMilliseconds: number;
  readonly size: number;
}

const snapshotStoredFile = (filePath: string): StoredFileSnapshot => {
  const stat = lstatSync(filePath);
  return {
    hash: createHash('sha256').update(readFileSync(filePath)).digest('hex'),
    mode: stat.mode,
    modifiedAtMilliseconds: stat.mtimeMs,
    size: stat.size,
  };
};

const makeRow = (input: {
  sourceSessionId: string;
  project?: string;
  tokOut?: number;
}): UsageRowWithOptionalSource => ({
  ...normalizeUsageRow({
    calls: 1,
    cost: actualCost(null),
    date: new Date('2026-06-01T10:00:00.000Z'),
    durationMs: 1000,
    endDate: new Date('2026-06-01T10:01:00.000Z'),
    harness: 'Codex',
    model: 'gpt-5',
    name: 'Session',
    project: input.project ?? 'ai-usage',
    provider: 'OpenAI',
    tokens: { in: 10, out: input.tokOut ?? 20, cr: 0, cw: 5 },
  }),
  source: {
    harnessKey: 'codex',
    sourceSessionId: input.sourceSessionId,
  },
});

const makeBundle = (machine: UsageMachine, rows: UsageRowWithOptionalSource[]): UsageMergeBundle =>
  createUsageMergeBundle({
    generatedAt: new Date('2026-06-19T12:00:00.000Z'),
    machine,
    rows,
  });

interface BarrierChild {
  complete: () => Promise<string>;
  release: () => void;
}

type ConcurrentConfirmOutcome = { kind: 'preview-stale' } | { kind: 'success'; result: unknown };

const CONNECTIONS_MODULE_URL = new URL('./connections.ts', import.meta.url).href;
const PEER_MERGE_MODULE_URL = new URL('./peer-merge.ts', import.meta.url).href;
const REPORT_ROWS_MODULE_URL = new URL('./report-rows.ts', import.meta.url).href;
const CONFIRM_SUCCESS_PREFIX = 'result:success:';

const startBarrierChild = async (program: string): Promise<BarrierChild> => {
  const child = spawn(process.execPath, ['-e', program]);
  let errorOutput = '';
  let output = '';
  child.stderr.on('data', (chunk) => {
    errorOutput += chunk.toString();
  });
  await new Promise<void>((resolve, reject) => {
    child.stdout.on('data', (chunk) => {
      output += chunk.toString();
      if (output.includes('ready')) {
        resolve();
      }
    });
    child.once('error', reject);
    child.once('exit', (code) => {
      if (!output.includes('ready')) {
        reject(new Error(`Child exited before the barrier with code ${code}: ${errorOutput}`));
      }
    });
  });
  const completion = new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`Child exited with code ${code}: ${errorOutput}`));
      }
    });
  });
  return {
    complete: async () => {
      await completion;
      return output;
    },
    release: () => child.stdin.end('continue\\n'),
  };
};

const startCompetingImport = async (dbPath: string, bundle: UsageMergeBundle): Promise<() => Promise<void>> => {
  const child = await startBarrierChild(`
    const { Effect } = await import('effect');
    const { importPeerMergeBundle } = await import(${JSON.stringify(PEER_MERGE_MODULE_URL)});
    process.stdout.write('ready\\n');
    await new Promise((resolve) => process.stdin.once('data', resolve));
    await Effect.runPromise(importPeerMergeBundle({
      bundle: ${JSON.stringify(bundle)},
      dbPath: ${JSON.stringify(dbPath)},
      localMachineId: ${JSON.stringify(machineA.id)},
    }));
  `);
  return async () => {
    child.release();
    await child.complete();
  };
};

const parseConcurrentConfirmOutcome = (output: string): ConcurrentConfirmOutcome => {
  const resultLine = output.split('\n').find((line) => line.startsWith('result:'));
  if (resultLine === 'result:preview-stale') {
    return { kind: 'preview-stale' };
  }
  if (resultLine?.startsWith(CONFIRM_SUCCESS_PREFIX)) {
    return { kind: 'success', result: JSON.parse(resultLine.slice(CONFIRM_SUCCESS_PREFIX.length)) as unknown };
  }
  throw new Error(`Confirmation child returned no result: ${output}`);
};

const runConcurrentConfirms = async (
  dbPath: string,
  bundle: UsageMergeBundle,
  confirmationToken: string,
): Promise<ConcurrentConfirmOutcome[]> => {
  const program = `
    const { Database } = await import('bun:sqlite');
    const fs = await import('node:fs');
    const originalExec = Database.prototype.exec;
    let confirmationBarrierReached = false;
    Database.prototype.exec = function (sql, ...params) {
      if (!confirmationBarrierReached && sql.trim() === 'BEGIN IMMEDIATE') {
        confirmationBarrierReached = true;
        fs.writeSync(1, 'ready\\n');
        fs.readFileSync(0, 'utf8');
      }
      return originalExec.call(this, sql, ...params);
    };
    const { Effect } = await import('effect');
    const { confirmPeerMergeBundle } = await import(${JSON.stringify(PEER_MERGE_MODULE_URL)});
    const outcome = await Effect.runPromise(Effect.result(confirmPeerMergeBundle({
      bundle: ${JSON.stringify(bundle)},
      confirmationToken: ${JSON.stringify(confirmationToken)},
      dbPath: ${JSON.stringify(dbPath)},
      localMachineId: ${JSON.stringify(machineA.id)},
    })));
    if (outcome._tag === 'Success') {
      process.stdout.write('result:success:' + JSON.stringify(outcome.success) + '\\n');
    } else if (outcome.failure.reason === 'preview-stale') {
      process.stdout.write('result:preview-stale\\n');
    } else {
      throw outcome.failure;
    }
  `;
  const children = await Promise.all([startBarrierChild(program), startBarrierChild(program)]);
  for (const child of children) {
    child.release();
  }
  return (await Promise.all(children.map(({ complete }) => complete()))).map(parseConcurrentConfirmOutcome);
};

const previewAcrossNoGenerationMutation = async (
  dbPath: string,
  bundle: UsageMergeBundle,
  mutate: () => Promise<void>,
): Promise<PreviewPeerMergeBundleResult> => {
  const child = await startBarrierChild(`
    const { Database } = await import('bun:sqlite');
    const fs = await import('node:fs');
    const originalQuery = Database.prototype.query;
    let previewSnapshotReady = false;
    Database.prototype.query = function (sql, ...params) {
      const statement = originalQuery.call(this, sql, ...params);
      if (previewSnapshotReady || !sql.includes("WHERE key = 'generation'")) {
        return statement;
      }
      return {
        get(...getParams) {
          const result = statement.get(...getParams);
          previewSnapshotReady = true;
          fs.writeSync(1, 'ready\\n');
          fs.readFileSync(0, 'utf8');
          return result;
        },
      };
    };
    const { Effect } = await import('effect');
    const { previewPeerMergeBundle } = await import(${JSON.stringify(PEER_MERGE_MODULE_URL)});
    const preview = await Effect.runPromise(previewPeerMergeBundle({
      bundle: ${JSON.stringify(bundle)},
      dbPath: ${JSON.stringify(dbPath)},
      localMachineId: ${JSON.stringify(machineA.id)},
    }));
    process.stdout.write('result:preview:' + JSON.stringify(preview) + '\\n');
  `);
  try {
    await mutate();
  } finally {
    child.release();
  }
  const output = await child.complete();
  const prefix = 'result:preview:';
  const resultLine = output.split('\n').find((line) => line.startsWith(prefix));
  if (!resultLine) {
    throw new Error(`Preview child returned no result: ${output}`);
  }
  return JSON.parse(resultLine.slice(prefix.length)) as PreviewPeerMergeBundleResult;
};

describe('usage-store public boundary', () => {
  test('keeps RTK-owned enrichment across base re-imports, no-ops, and store reopen', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-rtk-contribution-'));
    const dbPath = usageStorePath(home);
    const base = makeRow({ sourceSessionId: 'rtk-owned' });
    await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [base] }));
    const enrichable = await Effect.runPromise(
      queryEnrichableUsageRows({
        dbPath,
        originMachineIds: [machineA.id],
        sourceAuthorities: ['local-observed'],
      }),
    );
    const rowKey = enrichable.rows[0]?.rowKey;
    if (!rowKey) {
      throw new Error('Expected an enrichable stable row key');
    }
    const contribution = {
      rtkCommandCount: 1,
      rtkInputTokens: 20,
      rtkOutputTokens: 5,
      rtkSavedTokens: 15,
    };
    expect(
      await Effect.runPromise(upsertRtkSavingsContributions({ contributions: [{ contribution, rowKey }], dbPath })),
    ).toEqual({ inserted: 1, unchanged: 0, updated: 0 });
    const enrichedGeneration = await Effect.runPromise(queryUsageStoreGeneration({ dbPath }));

    await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [base] }));
    await Effect.runPromise(
      importLocalRows({
        dbPath,
        machine: machineA,
        rows: [makeRow({ sourceSessionId: 'rtk-owned', tokOut: 99 })],
      }),
    );
    await Effect.runPromise(upsertRtkSavingsContributions({ contributions: [], dbPath }));

    const reopened = await Effect.runPromise(queryReportRows({ dbPath }));
    expect(reopened.rows[0]).toMatchObject({ rtkSavedTokens: 15, tokOut: 99 });
    expect((await Effect.runPromise(queryEnrichableUsageRows({ dbPath }))).rows[0]?.row.rtkSavedTokens).toBeUndefined();
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toBe(enrichedGeneration + 1);
  });

  test('preserves portable RTK contributions across preview, confirm, and later base imports', async () => {
    const machineAHome = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-rtk-portable-a-'));
    const machineBHome = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-rtk-portable-b-'));
    const machineADbPath = usageStorePath(machineAHome);
    const machineBDbPath = usageStorePath(machineBHome);
    const base = makeRow({ sourceSessionId: 'portable-rtk' });
    await Effect.runPromise(importLocalRows({ dbPath: machineADbPath, machine: machineA, rows: [base] }));
    const enrichable = await Effect.runPromise(queryEnrichableUsageRows({ dbPath: machineADbPath }));
    const rowKey = enrichable.rows[0]?.rowKey;
    if (!rowKey) {
      throw new Error('Expected a stable row key for the portable RTK test');
    }
    const contribution = {
      rtkCommandCount: 3,
      rtkInputTokens: 40,
      rtkOutputTokens: 11,
      rtkSavedTokens: 29,
    };
    await Effect.runPromise(
      upsertRtkSavingsContributions({
        contributions: [{ contribution, rowKey }],
        dbPath: machineADbPath,
      }),
    );
    const bundle = await Effect.runPromise(exportLocalMergeBundle({ dbPath: machineADbPath, machine: machineA }));

    await Effect.runPromise(initializeUsageStore({ dbPath: machineBDbPath }));
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath: machineBDbPath }))).toBe(0);
    const preview = await Effect.runPromise(
      previewPeerMergeBundle({ bundle, dbPath: machineBDbPath, localMachineId: machineB.id }),
    );
    const confirmed = await Effect.runPromise(
      confirmPeerMergeBundle({
        bundle,
        dbPath: machineBDbPath,
        confirmationToken: preview.confirmationToken,
        localMachineId: machineB.id,
      }),
    );
    expect(confirmed).toEqual({
      deleted: preview.deleted,
      fleetChanged: preview.fleetChanged,
      inserted: preview.inserted,
      reactivated: preview.reactivated,
      superseded: preview.superseded,
      unchanged: preview.unchanged,
      updated: preview.updated,
      warnings: preview.warnings,
    });
    expect((await Effect.runPromise(queryReportRows({ dbPath: machineBDbPath }))).rows[0]).toMatchObject(contribution);
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath: machineBDbPath }))).toBe(1);

    expect(
      await Effect.runPromise(importPeerMergeBundle({ bundle, dbPath: machineBDbPath, localMachineId: machineB.id })),
    ).toMatchObject({ inserted: 0, unchanged: 1, updated: 0 });
    const baseOnlyBundle = makeBundle(machineA, [base]);
    expect(
      await Effect.runPromise(
        importPeerMergeBundle({ bundle: baseOnlyBundle, dbPath: machineBDbPath, localMachineId: machineB.id }),
      ),
    ).toMatchObject({ inserted: 0, unchanged: 1, updated: 0 });
    expect((await Effect.runPromise(queryReportRows({ dbPath: machineBDbPath }))).rows[0]).toMatchObject(contribution);
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath: machineBDbPath }))).toBe(1);

    const changedContribution = { ...contribution, rtkCommandCount: 4, rtkSavedTokens: 35 };
    const changedBundle = makeBundle(machineA, [{ ...base, ...changedContribution }]);
    const changedPreview = await Effect.runPromise(
      previewPeerMergeBundle({ bundle: changedBundle, dbPath: machineBDbPath, localMachineId: machineB.id }),
    );
    expect(changedPreview).toMatchObject({ inserted: 0, unchanged: 1, updated: 0 });
    const changed = await Effect.runPromise(
      confirmPeerMergeBundle({
        bundle: changedBundle,
        dbPath: machineBDbPath,
        confirmationToken: changedPreview.confirmationToken,
        localMachineId: machineB.id,
      }),
    );
    expect(changed).toMatchObject({ inserted: 0, unchanged: 1, updated: 0 });
    expect((await Effect.runPromise(queryReportRows({ dbPath: machineBDbPath }))).rows[0]).toMatchObject(
      changedContribution,
    );
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath: machineBDbPath }))).toBe(2);
  });

  test('migrates legacy embedded RTK fields additively without advancing semantic generation', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-rtk-migration-'));
    const dbPath = usageStorePath(home);
    const legacy = {
      ...makeRow({ sourceSessionId: 'legacy-rtk' }),
      rtkCommandCount: 2,
      rtkInputTokens: 30,
      rtkOutputTokens: 10,
      rtkSavedTokens: 20,
    };
    await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [legacy] }));
    const serializedLegacy = toSerializedMergeRow(legacy, machineA);
    const { Database } = await import('bun:sqlite');
    const db = new Database(dbPath);
    db.query('UPDATE usage_rows SET content_hash = ?, row_json = ? WHERE row_key = ?').run(
      serializedLegacy.contentHash,
      JSON.stringify(serializedLegacy),
      serializedLegacy.rowKey,
    );
    db.query('DELETE FROM usage_row_enrichments WHERE row_key = ?').run(serializedLegacy.rowKey);
    db.query("UPDATE usage_store_metadata SET value = 0 WHERE key = 'migration.rtk-contributions-v1'").run();
    db.close();
    const generationBeforeMigration = await Effect.runPromise(queryUsageStoreGeneration({ dbPath }));
    await Effect.runPromise(initializeUsageStore({ dbPath }));

    const first = await Effect.runPromise(queryReportRows({ dbPath }));
    const second = await Effect.runPromise(queryReportRows({ dbPath }));
    expect(first.rows[0]).toMatchObject({ rtkCommandCount: 2, rtkSavedTokens: 20 });
    expect(second.rows[0]).toMatchObject({ rtkCommandCount: 2, rtkSavedTokens: 20 });
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toBe(generationBeforeMigration);
  });

  test('initializes an absent store and confirms against one opaque token', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-preview-'));
    const dbPath = usageStorePath(home);
    const bundle = createUsageMergeBundle({
      machine: machineB,
      rows: [makeRow({ sourceSessionId: 'peer-preview' })],
      generatedAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    const preview = await Effect.runPromise(previewPeerMergeBundle({ bundle, dbPath, localMachineId: machineA.id }));
    await expect(Bun.file(dbPath).exists()).resolves.toBe(true);
    expect(preview.inserted).toBe(1);
    expect(preview.confirmationToken.length).toBeGreaterThan(0);

    const confirmed = await Effect.runPromise(
      confirmPeerMergeBundle({
        bundle,
        dbPath,
        localMachineId: machineA.id,
        confirmationToken: preview.confirmationToken,
      }),
    );
    expect(confirmed.inserted).toBe(1);
    expect((await Effect.runPromise(queryReportRows({ dbPath }))).rows).toHaveLength(1);
  });

  test('previews an existing store without a mutating opener or file changes', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-preview-readonly-'));
    const dbPath = usageStorePath(home);
    await Effect.runPromise(
      importLocalRows({ dbPath, machine: machineA, rows: [makeRow({ sourceSessionId: 'preview-readonly-seed' })] }),
    );
    const bundle = makeBundle(machineB, [makeRow({ sourceSessionId: 'preview-readonly-peer' })]);
    const storeDirectory = path.dirname(dbPath);
    const entriesBefore = readdirSync(storeDirectory).sort();
    const persistedPaths = [dbPath, `${dbPath}-wal`].filter((candidatePath) =>
      readdirSync(storeDirectory).includes(path.basename(candidatePath)),
    );
    const snapshotsBefore = new Map(
      persistedPaths.map((persistedPath) => [persistedPath, snapshotStoredFile(persistedPath)]),
    );
    const { Database } = await import('bun:sqlite');
    const originalExec = Database.prototype.exec;
    const executedStatements: string[] = [];
    Database.prototype.exec = function (sql, ...bindings) {
      executedStatements.push(sql);
      return originalExec.call(this, sql, ...bindings);
    };

    try {
      const preview = await Effect.runPromise(previewPeerMergeBundle({ bundle, dbPath, localMachineId: machineA.id }));
      expect(preview.inserted).toBe(1);
    } finally {
      Database.prototype.exec = originalExec;
    }

    expect(readdirSync(storeDirectory).sort()).toEqual(entriesBefore);
    for (const persistedPath of persistedPaths) {
      const snapshotBefore = snapshotsBefore.get(persistedPath);
      if (!snapshotBefore) {
        throw new Error(`Missing pre-preview snapshot for ${path.basename(persistedPath)}`);
      }
      expect(snapshotStoredFile(persistedPath)).toEqual(snapshotBefore);
    }
    expect(executedStatements.some((statement) => MUTATING_PREVIEW_SQL_PATTERN.test(statement))).toBe(false);
  });

  test('preserves an existing WAL while allowing only SHM read coordination', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-preview-wal-'));
    const dbPath = usageStorePath(home);
    await Effect.runPromise(
      importLocalRows({ dbPath, machine: machineA, rows: [makeRow({ sourceSessionId: 'preview-wal-seed' })] }),
    );
    const { Database } = await import('bun:sqlite');
    const writer = new Database(dbPath);
    try {
      writer.exec('PRAGMA journal_mode = WAL');
      writer.query("UPDATE usage_store_metadata SET value = value + 1 WHERE key = 'generation'").run();
      const storeDirectory = path.dirname(dbPath);
      const entriesBefore = readdirSync(storeDirectory).sort();
      expect(entriesBefore).toContain(path.basename(`${dbPath}-wal`));
      expect(entriesBefore).toContain(path.basename(`${dbPath}-shm`));
      const mainBefore = snapshotStoredFile(dbPath);
      const walBefore = snapshotStoredFile(`${dbPath}-wal`);

      const preview = await Effect.runPromise(
        previewPeerMergeBundle({
          bundle: makeBundle(machineB, [makeRow({ sourceSessionId: 'preview-wal-peer' })]),
          dbPath,
          localMachineId: machineA.id,
        }),
      );

      expect(preview.inserted).toBe(1);
      expect(readdirSync(storeDirectory).sort()).toEqual(entriesBefore);
      expect(snapshotStoredFile(dbPath)).toEqual(mainBefore);
      expect(snapshotStoredFile(`${dbPath}-wal`)).toEqual(walBefore);
    } finally {
      writer.close();
    }
  });

  test('refuses a WAL preview when SQLite would need to create SHM', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-preview-missing-shm-'));
    const dbPath = usageStorePath(home);
    await Effect.runPromise(
      importLocalRows({ dbPath, machine: machineA, rows: [makeRow({ sourceSessionId: 'preview-shm-seed' })] }),
    );
    const { Database } = await import('bun:sqlite');
    const writer = new Database(dbPath);
    try {
      writer.exec('PRAGMA journal_mode = WAL');
      writer.query("UPDATE usage_store_metadata SET value = value + 1 WHERE key = 'generation'").run();
      const sharedMemoryPath = `${dbPath}-shm`;
      const heldSharedMemoryPath = `${sharedMemoryPath}.held`;
      renameSync(sharedMemoryPath, heldSharedMemoryPath);
      const entriesBefore = readdirSync(path.dirname(dbPath)).sort();

      const error = await Effect.runPromise(
        previewPeerMergeBundle({
          bundle: makeBundle(machineB, [makeRow({ sourceSessionId: 'preview-shm-peer' })]),
          dbPath,
          localMachineId: machineA.id,
        }).pipe(Effect.flip),
      );

      expect(error).toMatchObject({ operation: 'openUsageStorePreview', reason: 'preview-unavailable' });
      expect(readdirSync(path.dirname(dbPath)).sort()).toEqual(entriesBefore);
      expect(lstatSync(sharedMemoryPath, { throwIfNoEntry: false })).toBeUndefined();
    } finally {
      writer.close();
    }
  });

  test('returns preview-unavailable without changing incompatible schemas', async () => {
    for (const schemaVersion of [USAGE_STORE_SCHEMA_VERSION - 1, USAGE_STORE_SCHEMA_VERSION + 1]) {
      const home = mkdtempSync(path.join(tmpdir(), `ai-usage-store-preview-schema-${schemaVersion}-`));
      const dbPath = usageStorePath(home);
      await Effect.runPromise(initializeUsageStore({ dbPath }));
      const { Database } = await import('bun:sqlite');
      const database = new Database(dbPath);
      database.exec(`PRAGMA user_version = ${schemaVersion}`);
      database.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      database.close();
      const directoryEntries = readdirSync(path.dirname(dbPath)).sort();
      const snapshot = snapshotStoredFile(dbPath);

      const error = await Effect.runPromise(
        previewPeerMergeBundle({
          bundle: makeBundle(machineB, [makeRow({ sourceSessionId: `preview-schema-${schemaVersion}` })]),
          dbPath,
          localMachineId: machineA.id,
        }).pipe(Effect.flip),
      );

      expect(error).toMatchObject({ operation: 'openUsageStorePreview', reason: 'preview-unavailable' });
      expect(readdirSync(path.dirname(dbPath)).sort()).toEqual(directoryEntries);
      expect(snapshotStoredFile(dbPath)).toEqual(snapshot);
    }
  });

  test('returns preview-unavailable without changing a corrupt store', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-preview-corrupt-'));
    const dbPath = usageStorePath(home);
    mkdirSync(path.dirname(dbPath), { mode: 0o700, recursive: true });
    writeFileSync(dbPath, 'not a sqlite database', { mode: 0o600 });
    const directoryEntries = readdirSync(path.dirname(dbPath)).sort();
    const snapshot = snapshotStoredFile(dbPath);

    const error = await Effect.runPromise(
      previewPeerMergeBundle({
        bundle: makeBundle(machineB, [makeRow({ sourceSessionId: 'preview-corrupt' })]),
        dbPath,
        localMachineId: machineA.id,
      }).pipe(Effect.flip),
    );

    expect(error).toMatchObject({ operation: 'openUsageStorePreview', reason: 'preview-unavailable' });
    expect(readdirSync(path.dirname(dbPath)).sort()).toEqual(directoryEntries);
    expect(snapshotStoredFile(dbPath)).toEqual(snapshot);
  });

  test('returns preview-unavailable without changing corrupt current-schema metadata', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-preview-corrupt-metadata-'));
    const dbPath = usageStorePath(home);
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const { Database } = await import('bun:sqlite');
    const database = new Database(dbPath);
    database.query("DELETE FROM usage_store_metadata WHERE key = 'generation'").run();
    database.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    database.close();
    const directoryEntries = readdirSync(path.dirname(dbPath)).sort();
    const snapshot = snapshotStoredFile(dbPath);

    const error = await Effect.runPromise(
      previewPeerMergeBundle({
        bundle: makeBundle(machineB, [makeRow({ sourceSessionId: 'preview-corrupt-metadata' })]),
        dbPath,
        localMachineId: machineA.id,
      }).pipe(Effect.flip),
    );

    expect(error).toMatchObject({ operation: 'previewPeerMergeBundle', reason: 'preview-unavailable' });
    expect(readdirSync(path.dirname(dbPath)).sort()).toEqual(directoryEntries);
    expect(snapshotStoredFile(dbPath)).toEqual(snapshot);
  });

  test('keeps preview and confirmation fleet effects exact at one observation time', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-preview-fleet-parity-'));
    const dbPath = usageStorePath(home);
    const importedAt = new Date('2026-07-20T10:00:00.000Z');
    const bundle = makeBundle(machineB, [makeRow({ sourceSessionId: 'preview-fleet-parity' })]);
    await Effect.runPromise(importPeerMergeBundle({ bundle, dbPath, importedAt, localMachineId: machineA.id }));

    const preview = await Effect.runPromise(
      previewPeerMergeBundle({ bundle, dbPath, importedAt, localMachineId: machineA.id }),
    );
    const confirmed = await Effect.runPromise(
      confirmPeerMergeBundle({
        bundle,
        confirmationToken: preview.confirmationToken,
        dbPath,
        importedAt,
        localMachineId: machineA.id,
      }),
    );
    const { confirmationToken: _confirmationToken, ...previewResult } = preview;

    expect(previewResult).toMatchObject({ fleetChanged: false, unchanged: 1 });
    expect(confirmed).toEqual(previewResult);
  });

  test('keeps opaque tokens stable for unchanged state and binds them to the canonical bundle', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-token-binding-'));
    const dbPath = usageStorePath(home);
    await Effect.runPromise(
      importLocalRows({ dbPath, machine: machineA, rows: [makeRow({ sourceSessionId: 'token-seed' })] }),
    );
    const bundle = makeBundle(machineB, [makeRow({ sourceSessionId: 'token-peer' })]);
    const first = await Effect.runPromise(previewPeerMergeBundle({ bundle, dbPath, localMachineId: machineA.id }));
    const repeated = await Effect.runPromise(previewPeerMergeBundle({ bundle, dbPath, localMachineId: machineA.id }));
    const differentBundle = makeBundle(machineB, [makeRow({ sourceSessionId: 'token-other' })]);
    const different = await Effect.runPromise(
      previewPeerMergeBundle({ bundle: differentBundle, dbPath, localMachineId: machineA.id }),
    );

    expect(first.confirmationToken).toMatch(CONFIRMATION_TOKEN_PATTERN);
    expect(repeated.confirmationToken).toBe(first.confirmationToken);
    expect(different.confirmationToken).not.toBe(first.confirmationToken);
    const generationBeforeStale = await Effect.runPromise(queryUsageStoreGeneration({ dbPath }));
    const error = await Effect.runPromise(
      confirmPeerMergeBundle({
        bundle: differentBundle,
        confirmationToken: first.confirmationToken,
        dbPath,
        localMachineId: machineA.id,
      }).pipe(Effect.flip),
    );
    expect(error.reason).toBe('preview-stale');
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toBe(generationBeforeStale);
    expect((await Effect.runPromise(queryReportRows({ dbPath }))).rows).toHaveLength(1);
  });

  test('does not recreate a store removed after preview', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-confirm-removed-'));
    const dbPath = usageStorePath(home);
    const movedDbPath = `${dbPath}.previewed`;
    const bundle = makeBundle(machineB, [makeRow({ sourceSessionId: 'removed-peer' })]);
    const preview = await Effect.runPromise(previewPeerMergeBundle({ bundle, dbPath, localMachineId: machineA.id }));
    renameSync(dbPath, movedDbPath);

    const error = await Effect.runPromise(
      confirmPeerMergeBundle({
        bundle,
        confirmationToken: preview.confirmationToken,
        dbPath,
        localMachineId: machineA.id,
      }).pipe(Effect.flip),
    );

    expect(error.reason).toBe('preview-stale');
    await expect(Bun.file(dbPath).exists()).resolves.toBe(false);
    await expect(Bun.file(movedDbPath).exists()).resolves.toBe(true);
  });

  test('rejects stale schema metadata without migrating or writing the bundle', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-confirm-schema-stale-'));
    const dbPath = usageStorePath(home);
    await Effect.runPromise(
      importLocalRows({ dbPath, machine: machineA, rows: [makeRow({ sourceSessionId: 'schema-seed' })] }),
    );
    const peerRow = makeRow({ sourceSessionId: 'schema-peer' });
    const bundle = makeBundle(machineB, [peerRow]);
    const peerRowKey = toSerializedMergeRow(peerRow, machineB).rowKey;
    const preview = await Effect.runPromise(previewPeerMergeBundle({ bundle, dbPath, localMachineId: machineA.id }));
    const generationBefore = await Effect.runPromise(queryUsageStoreGeneration({ dbPath }));
    const { Database } = await import('bun:sqlite');
    const drift = new Database(dbPath);
    drift.query("UPDATE usage_store_metadata SET value = 0 WHERE key = 'migration.machine-fleet-metadata-v1'").run();
    drift.close();

    const originalQuery = Database.prototype.query;
    const schemaGateStatements: string[] = [];
    const traceSchemaGateQuery = function (this: InstanceType<typeof Database>, sql: string) {
      if (sql.includes('WHERE key IN')) {
        schemaGateStatements.push(sql);
      }
      return originalQuery.call(this, sql);
    };
    Database.prototype.query = traceSchemaGateQuery as typeof Database.prototype.query;
    let error: UsageStoreError;
    try {
      error = await Effect.runPromise(
        confirmPeerMergeBundle({
          bundle,
          confirmationToken: preview.confirmationToken,
          dbPath,
          localMachineId: machineA.id,
        }).pipe(Effect.flip),
      );
    } finally {
      Database.prototype.query = originalQuery;
    }
    expect(error.reason).toBe('preview-stale');
    expect(schemaGateStatements).toHaveLength(1);
    expect(schemaGateStatements[0]).toContain('migration.machine-fleet-metadata-v1');

    const inspection = new Database(dbPath, { readonly: true });
    const migrationValues = inspection
      .query("SELECT value FROM usage_store_metadata WHERE key LIKE 'migration.%' ORDER BY key")
      .all() as Array<{ value: number }>;
    const generation = inspection.query("SELECT value FROM usage_store_metadata WHERE key = 'generation'").get() as {
      value: number;
    };
    const peerCount = inspection
      .query('SELECT COUNT(*) AS count FROM usage_rows WHERE row_key = ?')
      .get(peerRowKey) as {
      count: number;
    };
    inspection.close();
    expect(migrationValues.map(({ value }) => value)).toEqual([0, 1, 1, 1]);
    expect(generation.value).toBe(generationBefore);
    expect(peerCount.count).toBe(0);
  });

  test('rejects owner-only permission drift without repairing or mutating the store', async () => {
    if (process.platform === 'win32') {
      return;
    }

    for (const drift of [
      { label: 'database file access', mode: 0o644, target: 'database' },
      { label: 'store directory access', mode: 0o755, target: 'directory' },
    ]) {
      const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-confirm-private-drift-'));
      const dbPath = usageStorePath(home);
      const peerRow = {
        ...makeRow({ sourceSessionId: `private-drift-${drift.label}` }),
        rtkCommandCount: 2,
        rtkInputTokens: 30,
        rtkOutputTokens: 10,
        rtkSavedTokens: 20,
      };
      const bundle = makeBundle(machineB, [peerRow]);
      const peerRowKey = toSerializedMergeRow(peerRow, machineB).rowKey;
      const preview = await Effect.runPromise(previewPeerMergeBundle({ bundle, dbPath, localMachineId: machineA.id }));
      const driftPath = drift.target === 'database' ? dbPath : path.dirname(dbPath);
      const statBeforeDrift = lstatSync(driftPath);
      if (typeof process.getuid === 'function') {
        expect(statBeforeDrift.uid).toBe(process.getuid());
      }
      chmodSync(driftPath, drift.mode);

      const error = await Effect.runPromise(
        confirmPeerMergeBundle({
          bundle,
          confirmationToken: preview.confirmationToken,
          dbPath,
          localMachineId: machineA.id,
        }).pipe(Effect.flip),
      );

      expect(error.reason).toBe('preview-stale');
      expect(lstatSync(driftPath).mode % 0o1_0000).toBe(drift.mode);
      const { Database } = await import('bun:sqlite');
      const inspection = new Database(dbPath, { readonly: true });
      const migrationValues = inspection
        .query("SELECT value FROM usage_store_metadata WHERE key LIKE 'migration.%' ORDER BY key")
        .all() as Array<{ value: number }>;
      const generation = inspection.query("SELECT value FROM usage_store_metadata WHERE key = 'generation'").get() as {
        value: number;
      };
      const peerCount = inspection
        .query('SELECT COUNT(*) AS count FROM usage_rows WHERE row_key = ?')
        .get(peerRowKey) as { count: number };
      const enrichmentCount = inspection
        .query('SELECT COUNT(*) AS count FROM usage_row_enrichments WHERE row_key = ?')
        .get(peerRowKey) as { count: number };
      inspection.close();
      expect(migrationValues.map(({ value }) => value)).toEqual([1, 1, 1, 1]);
      expect(generation.value).toBe(0);
      expect(peerCount.count).toBe(0);
      expect(enrichmentCount.count).toBe(0);
    }
  });

  test('rejects database identity replacement during confirmation before writing', async () => {
    if (process.platform === 'win32') {
      return;
    }

    for (const replacementPhase of [
      { label: 'open', sql: 'PRAGMA foreign_keys = ON' },
      { label: 'begin', sql: 'BEGIN IMMEDIATE' },
    ]) {
      const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-confirm-identity-drift-'));
      const dbPath = usageStorePath(home);
      const movedDbPath = `${dbPath}.${replacementPhase.label}.original`;
      const peerRow = {
        ...makeRow({ sourceSessionId: `identity-drift-${replacementPhase.label}` }),
        rtkCommandCount: 2,
        rtkInputTokens: 30,
        rtkOutputTokens: 10,
        rtkSavedTokens: 20,
      };
      const bundle = makeBundle(machineB, [peerRow]);
      const preview = await Effect.runPromise(previewPeerMergeBundle({ bundle, dbPath, localMachineId: machineA.id }));
      const databaseBeforeConfirmation = snapshotStoredFile(dbPath);
      const { Database } = await import('bun:sqlite');
      const originalExec = Database.prototype.exec;
      let replacementOccurred = false;
      Database.prototype.exec = function (sql, ...bindings) {
        const result = originalExec.call(this, sql, ...bindings);
        if (!(replacementOccurred || sql.trim() !== replacementPhase.sql)) {
          replacementOccurred = true;
          renameSync(dbPath, movedDbPath);
          copyFileSync(movedDbPath, dbPath);
          chmodSync(dbPath, 0o600);
        }
        return result;
      };
      const error = await (async () => {
        try {
          return await Effect.runPromise(
            confirmPeerMergeBundle({
              bundle,
              confirmationToken: preview.confirmationToken,
              dbPath,
              localMachineId: machineA.id,
            }).pipe(Effect.flip),
          );
        } finally {
          Database.prototype.exec = originalExec;
        }
      })();

      expect(replacementOccurred).toBe(true);
      expect(error.reason).toBe('preview-stale');
      for (const inspectedPath of [dbPath, movedDbPath]) {
        const snapshotAfterConfirmation = snapshotStoredFile(inspectedPath);
        expect(snapshotAfterConfirmation.hash).toBe(databaseBeforeConfirmation.hash);
        expect(snapshotAfterConfirmation.mode).toBe(databaseBeforeConfirmation.mode);
        expect(snapshotAfterConfirmation.size).toBe(databaseBeforeConfirmation.size);
      }
      expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toBe(0);
      expect((await Effect.runPromise(queryReportRows({ dbPath }))).rows).toHaveLength(0);
    }
  });

  test('binds preview counts and token to one snapshot across a no-generation write', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-preview-snapshot-'));
    const dbPath = usageStorePath(home);
    const row = makeRow({ sourceSessionId: 'snapshot-race-peer' });
    const deletedBundle = {
      ...makeBundle(machineB, []),
      rows: [toSerializedMergeRow(row, machineB, 'deleted')],
    };
    const supersededBundle = {
      ...makeBundle(machineB, []),
      rows: [toSerializedMergeRow(row, machineB, 'superseded')],
    };
    // A tombstone for a row the store never held is not stored (ADR 0089, amended): seed the
    // retired peer row through its active copy first.
    await Effect.runPromise(
      importPeerMergeBundle({ bundle: makeBundle(machineB, [row]), dbPath, localMachineId: machineA.id }),
    );
    await Effect.runPromise(importPeerMergeBundle({ bundle: deletedBundle, dbPath, localMachineId: machineA.id }));
    const seededGeneration = await Effect.runPromise(queryUsageStoreGeneration({ dbPath }));

    const preview = await previewAcrossNoGenerationMutation(dbPath, deletedBundle, async () => {
      const mutation = await Effect.runPromise(
        importPeerMergeBundle({ bundle: supersededBundle, dbPath, localMachineId: machineA.id }),
      );
      expect(mutation).toMatchObject({ superseded: 1 });
    });

    expect(preview).toMatchObject({ deleted: 0, unchanged: 1 });
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toBe(seededGeneration);
    const error = await Effect.runPromise(
      confirmPeerMergeBundle({
        bundle: deletedBundle,
        confirmationToken: preview.confirmationToken,
        dbPath,
        localMachineId: machineA.id,
      }).pipe(Effect.flip),
    );
    expect(error.reason).toBe('preview-stale');
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toBe(seededGeneration);
    expect((await Effect.runPromise(queryReportRows({ dbPath, statuses: ['deleted'] }))).rows).toHaveLength(0);
    expect((await Effect.runPromise(queryReportRows({ dbPath, statuses: ['superseded'] }))).rows).toHaveLength(1);
  });

  test('serializes two concurrent confirms from one preview with exact result parity', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-confirm-concurrent-'));
    const dbPath = usageStorePath(home);
    await Effect.runPromise(
      importLocalRows({ dbPath, machine: machineA, rows: [makeRow({ sourceSessionId: 'confirm-seed' })] }),
    );
    const bundle = makeBundle(machineB, [
      {
        ...makeRow({ sourceSessionId: 'confirm-peer' }),
        rtkCommandCount: 2,
        rtkInputTokens: 30,
        rtkOutputTokens: 10,
        rtkSavedTokens: 20,
      },
    ]);
    const preview = await Effect.runPromise(previewPeerMergeBundle({ bundle, dbPath, localMachineId: machineA.id }));
    const outcomes = await runConcurrentConfirms(dbPath, bundle, preview.confirmationToken);
    const successes = outcomes.filter((outcome) => outcome.kind === 'success');
    const { confirmationToken: _confirmationToken, ...expectedResult } = preview;

    expect(successes).toHaveLength(1);
    expect(successes[0]?.result).toEqual(expectedResult);
    expect(outcomes.filter((outcome) => outcome.kind === 'preview-stale')).toHaveLength(1);
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toBe(2);
    const stored = await Effect.runPromise(queryReportRows({ dbPath }));
    expect(stored.rows).toHaveLength(2);
    expect(stored.rows.find((row) => row.source.sourceSessionId === 'confirm-peer')).toMatchObject({
      rtkSavedTokens: 20,
    });
  });

  test('stales behind a competing import without writing previewed rows, RTK, or generation', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-confirm-race-'));
    const dbPath = usageStorePath(home);
    await Effect.runPromise(
      importLocalRows({ dbPath, machine: machineA, rows: [makeRow({ sourceSessionId: 'race-seed' })] }),
    );
    const bundle = makeBundle(machineB, [
      {
        ...makeRow({ sourceSessionId: 'race-peer' }),
        rtkCommandCount: 2,
        rtkInputTokens: 30,
        rtkOutputTokens: 10,
        rtkSavedTokens: 20,
      },
    ]);
    const preview = await Effect.runPromise(previewPeerMergeBundle({ bundle, dbPath, localMachineId: machineA.id }));
    const releaseCompetingImport = await startCompetingImport(
      dbPath,
      makeBundle(machineB, [makeRow({ sourceSessionId: 'race-competitor' })]),
    );
    await releaseCompetingImport();
    const error = await Effect.runPromise(
      confirmPeerMergeBundle({
        bundle,
        confirmationToken: preview.confirmationToken,
        dbPath,
        localMachineId: machineA.id,
      }).pipe(Effect.flip),
    );

    expect(error.reason).toBe('preview-stale');
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toBe(2);
    const stored = await Effect.runPromise(queryReportRows({ dbPath }));
    expect(stored.rows.map((row) => row.source.sourceSessionId).sort()).toEqual(['race-competitor', 'race-seed']);
    expect(stored.rows.every((row) => row.rtkSavedTokens === undefined)).toBe(true);
  });

  test('serializes two concurrent confirms after preview initializes an absent store', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-confirm-absent-concurrent-'));
    const dbPath = usageStorePath(home);
    const bundle = makeBundle(machineB, [
      {
        ...makeRow({ sourceSessionId: 'absent-confirm-peer' }),
        rtkCommandCount: 2,
        rtkInputTokens: 30,
        rtkOutputTokens: 10,
        rtkSavedTokens: 20,
      },
    ]);
    const preview = await Effect.runPromise(previewPeerMergeBundle({ bundle, dbPath, localMachineId: machineA.id }));
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toBe(0);
    const outcomes = await runConcurrentConfirms(dbPath, bundle, preview.confirmationToken);
    const successes = outcomes.filter((outcome) => outcome.kind === 'success');
    const { confirmationToken: _confirmationToken, ...expectedResult } = preview;

    expect(successes).toHaveLength(1);
    expect(successes[0]?.result).toEqual(expectedResult);
    expect(outcomes.filter((outcome) => outcome.kind === 'preview-stale')).toHaveLength(1);
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toBe(1);
    const stored = await Effect.runPromise(queryReportRows({ dbPath }));
    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0]).toMatchObject({ rtkSavedTokens: 20 });
  });

  test('stales the same race after preview initializes an absent store', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-confirm-absent-race-'));
    const dbPath = usageStorePath(home);
    const bundle = makeBundle(machineB, [
      {
        ...makeRow({ sourceSessionId: 'absent-race-peer' }),
        rtkCommandCount: 2,
        rtkInputTokens: 30,
        rtkOutputTokens: 10,
        rtkSavedTokens: 20,
      },
    ]);
    const preview = await Effect.runPromise(previewPeerMergeBundle({ bundle, dbPath, localMachineId: machineA.id }));
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toBe(0);
    const releaseCompetingImport = await startCompetingImport(
      dbPath,
      makeBundle(machineB, [makeRow({ sourceSessionId: 'absent-race-competitor' })]),
    );
    await releaseCompetingImport();
    const error = await Effect.runPromise(
      confirmPeerMergeBundle({
        bundle,
        confirmationToken: preview.confirmationToken,
        dbPath,
        localMachineId: machineA.id,
      }).pipe(Effect.flip),
    );

    expect(error.reason).toBe('preview-stale');
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toBe(1);

    const stored = await Effect.runPromise(queryReportRows({ dbPath }));
    expect(stored.rows.map((row) => row.source.sourceSessionId)).toEqual(['absent-race-competitor']);
    expect(stored.rows[0]?.rtkSavedTokens).toBeUndefined();
  });

  test('keeps portable authority opaque, blocks local collisions, and permits a genuine local upgrade', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-authority-'));
    const dbPath = usageStorePath(home);
    const sourceRow = makeRow({ sourceSessionId: 'authority-row' });
    const portableBundle = createUsageMergeBundle({ machine: machineA, rows: [sourceRow] });

    expect(
      (await Effect.runPromise(importPeerMergeBundle({ bundle: portableBundle, dbPath, localMachineId: machineB.id })))
        .inserted,
    ).toBe(1);
    const opaque = await Effect.runPromise(queryReportRows({ dbPath }));
    expect(opaque.sourceAuthorities).toEqual(['portable-opaque']);
    expect((await Effect.runPromise(exportLocalMergeBundle({ dbPath, machine: machineA }))).rows).toHaveLength(0);

    const upgraded = await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [sourceRow] }));
    expect(upgraded.updated).toBe(1);
    const local = await Effect.runPromise(queryReportRows({ dbPath }));
    expect(local.sourceAuthorities).toEqual(['local-observed']);
    expect((await Effect.runPromise(exportLocalMergeBundle({ dbPath, machine: machineA }))).rows).toHaveLength(1);

    await expect(
      Effect.runPromise(previewPeerMergeBundle({ bundle: portableBundle, dbPath, localMachineId: machineB.id })),
    ).rejects.toThrow('collides with locally observed usage');
  });

  test('keeps import results count based for UI state', () => {
    const result: ImportResult = {
      deleted: 0,
      fleetChanged: false,
      inserted: 1,
      superseded: 0,
      unchanged: 2,
      updated: 3,
      warnings: 0,
    };

    expect(result.inserted + result.updated + result.unchanged).toBe(6);
  });

  test('uses a typed public error', () => {
    const error = new UsageStoreError({
      message: 'Cannot import this machine as a peer',
      operation: 'importPeerMergeBundle',
      reason: 'self-import',
    });

    expect(error._tag).toBe('UsageStoreError');
  });

  test('imports local rows idempotently and queries active report rows', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-'));
    const dbPath = usageStorePath(home);
    const machine = { id: 'machine-a', label: 'Machine A' };
    const row = normalizeUsageRow({
      calls: 1,
      cost: actualCost(null),
      date: new Date('2026-06-01T10:00:00.000Z'),
      durationMs: 1000,
      endDate: new Date('2026-06-01T10:01:00.000Z'),
      harness: 'Codex',
      model: 'gpt-5',
      name: 'Session',
      project: 'ai-usage',
      provider: 'OpenAI',
      tokens: { in: 10, out: 20, cr: 0, cw: 5 },
    });

    const inserted = await Effect.runPromise(
      importLocalRows({
        dbPath,
        machine,
        rows: [{ ...row, source: { harnessKey: 'codex', sourceSessionId: 'session-1' } }],
      }),
    );
    const repeated = await Effect.runPromise(
      importLocalRows({
        dbPath,
        machine,
        rows: [{ ...row, source: { harnessKey: 'codex', sourceSessionId: 'session-1' } }],
      }),
    );
    const queried = await Effect.runPromise(queryReportRows({ dbPath, originMachineIds: [machine.id] }));

    expect(inserted.inserted).toBe(1);
    expect(repeated.unchanged).toBe(1);
    expect(queried.rows).toHaveLength(1);
    expect(queried.rows[0]?.source.machineId).toBe('machine-a');
  });

  test('round-trips declared origin, absence provenance, and legacy stored absence', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-origin-'));
    const dbPath = usageStorePath(home);
    const classifierParentId = '11111111-2222-4333-8444-555555555555';
    const classifier = {
      ...makeRow({ sourceSessionId: 'classifier' }),
      origin: 'classifier' as const,
      source: {
        harnessKey: 'codex',
        rootSourceSessionId: classifierParentId,
        sourceSessionId: 'classifier',
      },
    };
    const unsupported = {
      ...makeRow({ sourceSessionId: 'unsupported' }),
      harness: 'Cursor',
      originProvenance: 'origin-unsupported' as const,
    };
    await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [classifier, unsupported] }));

    const currentLegacy = toSerializedMergeRow(makeRow({ sourceSessionId: 'legacy' }), machineB);
    const { contentHash: _contentHash, origin: _origin, ...legacyContent } = currentLegacy;
    const legacyRow = { ...legacyContent, contentHash: usageContentHash(legacyContent) };
    const legacyBundle: UsageMergeBundle = { ...makeBundle(machineB, []), rows: [legacyRow] };
    await Effect.runPromise(importPeerMergeBundle({ bundle: legacyBundle, dbPath, localMachineId: machineA.id }));

    const queried = await Effect.runPromise(queryReportRows({ dbPath }));
    const rowsById = new Map(queried.rows.map((row) => [row.source.sourceSessionId, row]));

    expect(rowsById.get('classifier')?.origin).toBe('classifier');
    expect(rowsById.get('classifier')?.source.rootSourceSessionId).toBe(classifierParentId);
    expect(rowsById.get('unsupported')?.originProvenance).toBe('origin-unsupported');
    expect(rowsById.get('legacy')?.origin).toBeUndefined();
  });

  test('projects active rows into per-machine fleet freshness', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-fleet-'));
    const dbPath = usageStorePath(home);
    await Effect.runPromise(
      importLocalRows({
        dbPath,
        importedAt: new Date('2026-06-12T12:00:00.000Z'),
        machine: machineA,
        rows: [makeRow({ sourceSessionId: 'fleet-local' })],
      }),
    );
    const latestPeerRow = {
      ...makeRow({ sourceSessionId: 'fleet-peer-latest' }),
      date: new Date('2026-06-11T10:00:00.000Z'),
      endDate: new Date('2026-06-11T10:01:00.000Z'),
    };
    await Effect.runPromise(
      importPeerMergeBundle({
        bundle: makeBundle(machineB, [makeRow({ sourceSessionId: 'fleet-peer-oldest' }), latestPeerRow]),
        dbPath,
        importedAt: new Date('2026-06-15T12:00:00.000Z'),
        localMachineId: machineA.id,
      }),
    );

    const fleet = await Effect.runPromise(queryUsageMachineFleet({ dbPath }));

    expect(fleet).toEqual({
      machines: [
        {
          id: machineB.id,
          label: machineB.label,
          hasLocalObservedRows: false,
          hasPortableRows: true,
          lastSeenAt: '2026-06-15T12:00:00.000Z',
          newestSessionAt: '2026-06-11T10:01:00.000Z',
          sessionCount: 2,
        },
        {
          id: machineA.id,
          label: machineA.label,
          hasLocalObservedRows: true,
          hasPortableRows: false,
          lastSeenAt: '2026-06-12T12:00:00.000Z',
          newestSessionAt: '2026-06-01T10:01:00.000Z',
          sessionCount: 1,
        },
      ],
      omittedMachines: 0,
      skipped: 0,
    });
  });

  test('relabels every local stored row and advances report and fleet generations once', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-relabel-'));
    const dbPath = usageStorePath(home);
    await Effect.runPromise(
      importLocalRows({
        dbPath,
        importedAt: new Date('2026-06-12T12:00:00.000Z'),
        machine: machineA,
        rows: [makeRow({ sourceSessionId: 'relabel-local' })],
      }),
    );

    const relabeled = await Effect.runPromise(
      updateUsageMachineLabel({
        dbPath,
        machine: { ...machineA, label: 'Renamed Machine' },
        updatedAt: new Date('2026-06-12T12:01:00.000Z'),
      }),
    );
    const repeated = await Effect.runPromise(
      updateUsageMachineLabel({
        dbPath,
        machine: { ...machineA, label: 'Renamed Machine' },
        updatedAt: new Date('2026-06-12T12:02:00.000Z'),
      }),
    );
    const stored = await Effect.runPromise(queryReportRows({ dbPath }));
    const fleet = await Effect.runPromise(queryUsageMachineFleet({ dbPath }));

    expect(relabeled).toEqual({ changed: true, skippedRows: 0, updatedRows: 1 });
    expect(repeated).toEqual({ changed: false, skippedRows: 0, updatedRows: 0 });
    expect(stored.rows[0]?.source.machineLabel).toBe('Renamed Machine');
    expect(fleet.machines[0]?.label).toBe('Renamed Machine');
    expect(await Effect.runPromise(queryUsageStoreGenerations({ dbPath }))).toEqual({
      machineFleetGeneration: 2,
      usageStoreGeneration: 2,
    });
  });

  test('bounds machine fleet metadata with exact omissions while accounting for corrupt rows', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-fleet-bounded-'));
    const dbPath = usageStorePath(home);
    const machineC: UsageMachine = { id: 'machine-c', label: 'Machine C' };
    await Effect.runPromise(
      importLocalRows({
        dbPath,
        machine: machineA,
        rows: [makeRow({ sourceSessionId: 'fleet-bounded-local' })],
      }),
    );
    await Effect.runPromise(
      importPeerMergeBundle({
        bundle: makeBundle(machineB, [
          makeRow({ sourceSessionId: 'fleet-bounded-peer' }),
          makeRow({ sourceSessionId: 'fleet-bounded-corrupt' }),
        ]),
        dbPath,
        localMachineId: machineA.id,
      }),
    );
    await Effect.runPromise(
      importPeerMergeBundle({
        bundle: makeBundle(machineC, [makeRow({ sourceSessionId: 'fleet-bounded-omitted' })]),
        dbPath,
        localMachineId: machineA.id,
      }),
    );
    const { Database } = await import('bun:sqlite');
    const db = new Database(dbPath);
    const corruptRecord = db
      .query("SELECT row_json FROM usage_rows WHERE source_session_id = 'fleet-bounded-corrupt'")
      .get() as { row_json: string };
    const corruptRow = JSON.parse(corruptRecord.row_json) as Record<string, unknown>;
    corruptRow.durationMs = -1;
    db.query("UPDATE usage_rows SET row_json = ? WHERE source_session_id = 'fleet-bounded-corrupt'").run(
      JSON.stringify(corruptRow),
    );
    db.close();

    const fleet = await Effect.runPromise(queryUsageMachineFleet({ dbPath, maximumMachines: 2 }));

    expect(fleet).toMatchObject({
      machines: [
        { id: machineA.id, sessionCount: 1 },
        { id: machineB.id, sessionCount: 1 },
      ],
      omittedMachines: 1,
      skipped: 1,
    });
  });

  test('bounds machine labels with locale-aware Unicode ordering and an identity tie-break before LIMIT', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-fleet-order-'));
    const dbPath = usageStorePath(home);
    const machines = [
      { id: 'machine-zebra', label: 'Zebra' },
      { id: 'machine-apple-z', label: 'apple' },
      { id: 'machine-eclair', label: 'éclair' },
      { id: 'machine-apple-a', label: 'apple' },
    ];
    for (const machine of machines) {
      await Effect.runPromise(
        importLocalRows({
          dbPath,
          importedAt: new Date('2026-07-20T10:00:00.000Z'),
          machine,
          rows: [makeRow({ sourceSessionId: `fleet-order-${machine.id}` })],
        }),
      );
    }

    const fleet = await Effect.runPromise(queryUsageMachineFleet({ dbPath, maximumMachines: 3 }));
    const expected = [...machines]
      .sort((left, right) => left.label.localeCompare(right.label) || left.id.localeCompare(right.id))
      .slice(0, 3)
      .map(({ id }) => id);

    expect(fleet.machines.map(({ id }) => id)).toEqual(expected);
    expect(fleet.omittedMachines).toBe(1);
  });

  test('uses only normalized columns for the bounded machine fleet read', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-fleet-sql-'));
    const dbPath = usageStorePath(home);
    await Effect.runPromise(
      importLocalRows({
        dbPath,
        machine: machineA,
        rows: [makeRow({ sourceSessionId: 'fleet-column-only' })],
      }),
    );
    const { Database } = await import('bun:sqlite');
    const originalQuery = Database.prototype.query;
    const fleetStatements: string[] = [];
    const traceFleetQuery = function (this: InstanceType<typeof Database>, sql: string) {
      if (sql.includes('queryUsageMachineFleet')) {
        fleetStatements.push(sql);
      }
      return originalQuery.call(this, sql);
    };
    Database.prototype.query = traceFleetQuery as typeof Database.prototype.query;

    try {
      await Effect.runPromise(queryUsageMachineFleet({ dbPath, maximumMachines: 1 }));
    } finally {
      Database.prototype.query = originalQuery;
    }

    expect(fleetStatements).toHaveLength(1);
    expect(fleetStatements.join('\n')).not.toMatch(ROW_JSON_QUERY_PATTERN);
  });

  test('migrates valid and corrupt legacy rows into normalized fleet metadata', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-fleet-migration-'));
    const dbPath = usageStorePath(home);
    mkdirSync(path.dirname(dbPath), { recursive: true });
    const valid = toSerializedMergeRow(makeRow({ sourceSessionId: 'fleet-legacy-valid' }), machineA);
    const corruptBase = toSerializedMergeRow(makeRow({ sourceSessionId: 'fleet-legacy-corrupt' }), machineB);
    const corrupt = { ...corruptBase, durationMs: -1 };
    const importedAt = '2026-06-20T12:00:00.000Z';
    const { Database } = await import('bun:sqlite');
    const legacyDb = new Database(dbPath);
    legacyDb.exec(`
      CREATE TABLE usage_rows (
        origin_machine_id TEXT NOT NULL,
        harness_key TEXT NOT NULL,
        source_session_id TEXT,
        source_fingerprint TEXT NOT NULL,
        source_authority TEXT NOT NULL DEFAULT 'portable-opaque',
        row_key TEXT PRIMARY KEY,
        content_hash TEXT NOT NULL,
        row_json TEXT NOT NULL,
        status TEXT NOT NULL,
        active_date TEXT,
        project TEXT NOT NULL,
        model TEXT NOT NULL,
        token_total INTEGER NOT NULL,
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        superseded_by TEXT
      )
    `);
    const insertLegacy = legacyDb.query(`
      INSERT INTO usage_rows (
        origin_machine_id, harness_key, source_session_id, source_fingerprint, source_authority,
        row_key, content_hash, row_json, status, active_date, project, model, token_total,
        first_seen_at, last_seen_at, updated_at, superseded_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const row of [valid, corrupt]) {
      insertLegacy.run(
        row.source.machineId,
        row.source.harnessKey,
        row.source.sourceSessionId,
        row.sourceFingerprint,
        'portable-opaque',
        row.rowKey,
        row.contentHash,
        JSON.stringify(row),
        row.status,
        row.activeDate,
        row.project,
        row.model,
        row.tokenTotal,
        importedAt,
        importedAt,
        importedAt,
        null,
      );
    }
    legacyDb.close();

    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const fleet = await Effect.runPromise(queryUsageMachineFleet({ dbPath }));
    const migratedDb = new Database(dbPath, { readonly: true });
    const columns = migratedDb.query('PRAGMA table_info(usage_rows)').all() as Array<{ name: string }>;
    migratedDb.close();

    expect(fleet).toMatchObject({
      machines: [{ id: machineA.id, label: machineA.label, sessionCount: 1 }],
      omittedMachines: 0,
      skipped: 1,
    });
    expect(columns.map(({ name }) => name)).toEqual(expect.arrayContaining(['fleet_metadata_valid', 'machine_label']));
  });

  test('serializes concurrent legacy fleet metadata upgrades before inspecting columns', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-fleet-concurrent-migration-'));
    const dbPath = usageStorePath(home);
    mkdirSync(path.dirname(dbPath), { recursive: true });
    const { Database } = await import('bun:sqlite');
    const legacyDb = new Database(dbPath);
    legacyDb.exec(`
      CREATE TABLE usage_rows (
        origin_machine_id TEXT NOT NULL,
        harness_key TEXT NOT NULL,
        source_session_id TEXT,
        source_fingerprint TEXT NOT NULL,
        source_authority TEXT NOT NULL DEFAULT 'portable-opaque',
        row_key TEXT PRIMARY KEY,
        content_hash TEXT NOT NULL,
        row_json TEXT NOT NULL,
        status TEXT NOT NULL,
        active_date TEXT,
        project TEXT NOT NULL,
        model TEXT NOT NULL,
        token_total INTEGER NOT NULL,
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        superseded_by TEXT
      )
    `);
    legacyDb.close();
    const program = `
      const { Database } = await import('bun:sqlite');
      const fs = await import('node:fs');
      const originalQuery = Database.prototype.query;
      let barrierReached = false;
      Database.prototype.query = function (sql, ...params) {
        const statement = originalQuery.call(this, sql, ...params);
        if (barrierReached || !sql.includes('pragma_table_info(?)')) {
          return statement;
        }
        return {
          all(...allParams) {
            const result = statement.all(...allParams);
            if (barrierReached || allParams[0] !== 'usage_rows') {
              return result;
            }
            barrierReached = true;
            fs.writeSync(1, 'ready\\n');
            fs.readFileSync(0, 'utf8');
            return result;
          },
          finalize() {
            statement.finalize();
          },
        };
      };
      const { Effect } = await import('effect');
      const { initializeUsageStore } = await import(${JSON.stringify(CONNECTIONS_MODULE_URL)});
      await Effect.runPromise(initializeUsageStore({ dbPath: ${JSON.stringify(dbPath)} }));
    `;
    const first = await startBarrierChild(program);
    const secondPromise = startBarrierChild(program);
    const secondBeforeFirstRelease = await Promise.race([
      secondPromise.then((child) => ({ child })),
      delay(500).then(() => null),
    ]);

    first.release();
    await first.complete();
    const second = secondBeforeFirstRelease?.child ?? (await secondPromise);
    second.release();
    await second.complete();
    expect(await Effect.runPromise(queryUsageMachineFleet({ dbPath }))).toMatchObject({
      machines: [],
      omittedMachines: 0,
      skipped: 0,
    });
  });

  test('restores a tampered machine identity before validating repaired fleet metadata', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-fleet-identity-repair-'));
    const dbPath = usageStorePath(home);
    const row = makeRow({ sourceSessionId: 'fleet-identity-repair' });
    await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [row] }));
    const { Database } = await import('bun:sqlite');
    const tamperedDb = new Database(dbPath);
    tamperedDb.query("UPDATE usage_rows SET origin_machine_id = 'forged-machine'").run();
    tamperedDb.close();

    await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [row] }));
    const fleet = await Effect.runPromise(queryUsageMachineFleet({ dbPath }));

    expect(fleet).toMatchObject({
      machines: [{ id: machineA.id, label: machineA.label }],
      omittedMachines: 0,
      skipped: 0,
    });
  });

  test('excludes fleet rows whose observation timestamp is mutated outside the store boundary', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-fleet-timestamp-tamper-'));
    const dbPath = usageStorePath(home);
    await Effect.runPromise(
      importLocalRows({
        dbPath,
        machine: machineA,
        rows: [makeRow({ sourceSessionId: 'fleet-timestamp-tamper' })],
      }),
    );
    const { Database } = await import('bun:sqlite');
    const db = new Database(dbPath);
    db.query("UPDATE usage_rows SET last_seen_at = 'not-a-timestamp'").run();
    db.close();

    const fleet = await Effect.runPromise(queryUsageMachineFleet({ dbPath }));

    expect(fleet).toMatchObject({ machines: [], omittedMachines: 0, skipped: 1 });
  });

  test('does not rebuild locale ranks for a freshness-only heartbeat', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-fleet-heartbeat-order-'));
    const dbPath = usageStorePath(home);
    const row = makeRow({ sourceSessionId: 'fleet-heartbeat-order' });
    await Effect.runPromise(
      importLocalRows({
        dbPath,
        importedAt: new Date('2026-07-20T10:00:00.000Z'),
        machine: machineA,
        rows: [row],
      }),
    );
    const { Database } = await import('bun:sqlite');
    const db = new Database(dbPath);
    db.exec(`
      CREATE TRIGGER reject_fleet_order_rebuild_on_heartbeat
      BEFORE DELETE ON usage_machine_fleet_order
      BEGIN
        SELECT RAISE(ABORT, 'fleet order rebuilt');
      END
    `);
    db.close();

    const heartbeat = await Effect.runPromise(
      importLocalRows({
        dbPath,
        importedAt: new Date('2026-07-20T11:00:00.000Z'),
        machine: machineA,
        rows: [row],
      }),
    );

    expect(heartbeat).toMatchObject({ fleetChanged: true, unchanged: 1 });
    expect(await Effect.runPromise(queryUsageMachineFleet({ dbPath }))).toMatchObject({
      machines: [{ id: machineA.id, lastSeenAt: '2026-07-20T11:00:00.000Z' }],
    });
  });

  test.each(['local-observed', 'portable-opaque'] as const)(
    'records unchanged %s row freshness only when the hourly heartbeat is due',
    async (authority) => {
      const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-hourly-heartbeat-'));
      const dbPath = usageStorePath(home);
      const row = makeRow({ sourceSessionId: 'hourly-heartbeat' });
      const firstObservedAt = new Date('2026-07-20T10:00:00.000Z');
      const importAt = (importedAt: Date) =>
        Effect.runPromise(
          authority === 'local-observed'
            ? importLocalRows({ dbPath, importedAt, machine: machineA, rows: [row] })
            : importPeerMergeBundle({
                bundle: makeBundle(machineA, [row]),
                dbPath,
                importedAt,
                localMachineId: machineB.id,
              }),
        );
      await importAt(firstObservedAt);
      const { Database } = await import('bun:sqlite');
      const db = new Database(dbPath);
      try {
        const generations = db.query(`
          SELECT key, value FROM usage_store_metadata
          WHERE key IN ('generation', 'machine_fleet_generation') ORDER BY key
        `);
        const initialGenerations = generations.all();
        expect(initialGenerations).toEqual([
          { key: 'generation', value: 1 },
          { key: 'machine_fleet_generation', value: 1 },
        ]);
        db.exec(`
          CREATE TRIGGER reject_idle_usage_row_write
          BEFORE UPDATE ON usage_rows
          BEGIN
            SELECT RAISE(ABORT, 'idle usage row written');
          END;
          CREATE TRIGGER reject_idle_fleet_order_rebuild
          BEFORE DELETE ON usage_machine_fleet_order
          BEGIN
            SELECT RAISE(ABORT, 'idle fleet order rebuilt');
          END;
        `);

        const idleImport = await importAt(new Date('2026-07-20T10:59:00.000Z'));

        expect(idleImport).toMatchObject({ fleetChanged: false, unchanged: 1 });
        expect(db.query('SELECT last_seen_at FROM usage_rows').get()).toEqual({
          last_seen_at: firstObservedAt.toISOString(),
        });
        expect(generations.all()).toEqual(initialGenerations);
        db.exec('DROP TRIGGER reject_idle_usage_row_write');

        expect(USAGE_ROW_FRESHNESS_HEARTBEAT_MS).toBe(60 * 60 * 1000);
        const heartbeatAt = new Date(firstObservedAt.getTime() + USAGE_ROW_FRESHNESS_HEARTBEAT_MS);
        const heartbeat = await importAt(heartbeatAt);

        expect(heartbeat).toMatchObject({ fleetChanged: true, unchanged: 1 });
        expect(db.query('SELECT last_seen_at FROM usage_rows').get()).toEqual({
          last_seen_at: '2026-07-20T11:00:00.000Z',
        });
        expect(generations.all()).toEqual([
          { key: 'generation', value: 1 },
          { key: 'machine_fleet_generation', value: 2 },
        ]);
        expect(await Effect.runPromise(queryUsageMachineFleet({ dbPath }))).toMatchObject({
          machines: [{ id: machineA.id, lastSeenAt: heartbeatAt.toISOString() }],
        });
      } finally {
        db.close();
      }
    },
  );

  test('aligns heartbeats of rows going idle at different minutes to one fleet change per clock hour', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-aligned-heartbeat-'));
    const dbPath = usageStorePath(home);
    const sessionIds = ['a', 'b', 'c', 'd', 'e', 'f'].map((suffix) => `aligned-heartbeat-${suffix}`);
    const importAt = (importedAt: Date, changedIndex?: number) =>
      Effect.runPromise(
        importLocalRows({
          dbPath,
          importedAt,
          machine: machineA,
          rows: sessionIds.map((sourceSessionId, index) =>
            makeRow({ sourceSessionId, ...(index === changedIndex ? { tokOut: 999 } : {}) }),
          ),
        }),
      );
    const minute = 60 * 1000;
    const start = Date.parse('2026-07-20T10:00:00.000Z');
    await importAt(new Date(start));
    // Each row last changes at a different minute (10:05, 10:10, ... 10:25), staggering last_seen_at.
    for (const index of [1, 2, 3, 4, 5]) {
      await importAt(new Date(start + index * 5 * minute), index);
    }

    const fleetChangedAt: string[] = [];
    for (let at = start + 26 * minute; at <= start + 150 * minute; at += minute) {
      const result = await importAt(new Date(at), 5);
      if (result.fleetChanged) {
        fleetChangedAt.push(new Date(at).toISOString());
      }
    }

    expect(fleetChangedAt).toEqual(['2026-07-20T11:00:00.000Z', '2026-07-20T12:00:00.000Z']);
  });

  test.each(['local-observed', 'portable-opaque'] as const)(
    'keeps fleet freshness and label order current for %s semantic updates within the heartbeat window',
    async (authority) => {
      const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-heartbeat-semantic-update-'));
      const dbPath = usageStorePath(home);
      const originalMachine = { ...machineA, label: 'Original Machine A' };
      const renamedMachine = { ...machineA, label: 'Renamed Machine A' };
      const firstRow = makeRow({ sourceSessionId: 'heartbeat-semantic-first' });
      const importAt = (row: UsageRowWithOptionalSource, machine: UsageMachine, observedAt: string) => {
        const importedAt = new Date(observedAt);
        return Effect.runPromise(
          authority === 'local-observed'
            ? importLocalRows({ dbPath, importedAt, machine, rows: [row] })
            : importPeerMergeBundle({
                bundle: makeBundle(machine, [row]),
                dbPath,
                importedAt,
                localMachineId: machineB.id,
              }),
        );
      };
      await importAt(firstRow, originalMachine, '2026-07-20T10:00:00.000Z');
      await importAt(
        makeRow({ sourceSessionId: 'heartbeat-semantic-second' }),
        renamedMachine,
        '2026-07-20T10:01:00.000Z',
      );
      expect(await Effect.runPromise(queryUsageMachineFleet({ dbPath }))).toMatchObject({
        machines: [{ id: machineA.id, label: renamedMachine.label, lastSeenAt: '2026-07-20T10:01:00.000Z' }],
        omittedMachines: 0,
      });

      const updated = await importAt(
        makeRow({ sourceSessionId: 'heartbeat-semantic-first', tokOut: 21 }),
        originalMachine,
        '2026-07-20T10:02:00.000Z',
      );

      expect(await Effect.runPromise(queryUsageMachineFleet({ dbPath }))).toMatchObject({
        machines: [{ id: machineA.id, label: originalMachine.label, lastSeenAt: '2026-07-20T10:02:00.000Z' }],
        omittedMachines: 0,
        skipped: 0,
      });
      expect(updated).toMatchObject({ fleetChanged: true, updated: 1 });
      expect(await Effect.runPromise(queryUsageStoreGenerations({ dbPath }))).toEqual({
        machineFleetGeneration: 3,
        usageStoreGeneration: 3,
      });
      const { Database } = await import('bun:sqlite');
      const db = new Database(dbPath, { readonly: true });
      try {
        expect(
          db.query('SELECT origin_machine_id, machine_label, sort_rank FROM usage_machine_fleet_order').get(),
        ).toEqual({
          machine_label: originalMachine.label,
          origin_machine_id: machineA.id,
          sort_rank: 0,
        });
      } finally {
        db.close();
      }
    },
  );

  test('updates a machine label within the freshness heartbeat window', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-heartbeat-label-'));
    const dbPath = usageStorePath(home);
    const row = makeRow({ sourceSessionId: 'heartbeat-label' });
    await Effect.runPromise(
      importLocalRows({
        dbPath,
        importedAt: new Date('2026-07-20T10:00:00.000Z'),
        machine: machineA,
        rows: [row],
      }),
    );

    const renamed = await Effect.runPromise(
      importLocalRows({
        dbPath,
        importedAt: new Date('2026-07-20T10:01:00.000Z'),
        machine: { ...machineA, label: 'Renamed Machine A' },
        rows: [row],
      }),
    );

    expect(renamed).toMatchObject({ fleetChanged: true, updated: 1 });
    expect(await Effect.runPromise(queryUsageMachineFleet({ dbPath }))).toMatchObject({
      machines: [{ id: machineA.id, label: 'Renamed Machine A' }],
    });
    expect(await Effect.runPromise(queryUsageStoreGenerations({ dbPath }))).toEqual({
      machineFleetGeneration: 2,
      usageStoreGeneration: 2,
    });
  });

  test.each(['invalidated metadata', 'invalid timestamp'])(
    'repairs %s within the freshness heartbeat window',
    async (damage) => {
      const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-heartbeat-repair-'));
      const dbPath = usageStorePath(home);
      const row = makeRow({ sourceSessionId: 'heartbeat-repair' });
      await Effect.runPromise(
        importLocalRows({
          dbPath,
          importedAt: new Date('2026-07-20T10:00:00.000Z'),
          machine: machineA,
          rows: [row],
        }),
      );
      const { Database } = await import('bun:sqlite');
      const db = new Database(dbPath);
      try {
        if (damage === 'invalid timestamp') {
          db.query("UPDATE usage_rows SET last_seen_at = 'not-a-timestamp'").run();
          db.query('UPDATE usage_rows SET fleet_metadata_valid = 1, machine_label = ?').run(machineA.label);
        } else {
          db.query("UPDATE usage_rows SET fleet_metadata_valid = 0, machine_label = ''").run();
        }

        const repaired = await Effect.runPromise(
          importLocalRows({
            dbPath,
            importedAt: new Date('2026-07-20T10:01:00.000Z'),
            machine: machineA,
            rows: [row],
          }),
        );

        expect(repaired).toMatchObject({ fleetChanged: true, unchanged: 1 });
        expect(db.query('SELECT fleet_metadata_valid, machine_label, last_seen_at FROM usage_rows').get()).toEqual({
          fleet_metadata_valid: 1,
          last_seen_at: '2026-07-20T10:01:00.000Z',
          machine_label: machineA.label,
        });
        expect(await Effect.runPromise(queryUsageMachineFleet({ dbPath }))).toMatchObject({
          machines: [{ id: machineA.id, label: machineA.label, lastSeenAt: '2026-07-20T10:01:00.000Z' }],
          skipped: 0,
        });
        expect(await Effect.runPromise(queryUsageStoreGenerations({ dbPath }))).toEqual({
          machineFleetGeneration: 2,
          usageStoreGeneration: 1,
        });
      } finally {
        db.close();
      }
    },
  );

  test('does not move unchanged row freshness backwards for an earlier observation', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-heartbeat-backwards-'));
    const dbPath = usageStorePath(home);
    const row = makeRow({ sourceSessionId: 'heartbeat-backwards' });
    await Effect.runPromise(
      importLocalRows({
        dbPath,
        importedAt: new Date('2026-07-20T10:00:00.000Z'),
        machine: machineA,
        rows: [row],
      }),
    );

    const earlier = await Effect.runPromise(
      importLocalRows({
        dbPath,
        importedAt: new Date('2026-07-20T09:00:00.000Z'),
        machine: machineA,
        rows: [row],
      }),
    );

    expect(earlier).toMatchObject({ fleetChanged: false, unchanged: 1 });
    const { Database } = await import('bun:sqlite');
    const db = new Database(dbPath, { readonly: true });
    try {
      expect(db.query('SELECT last_seen_at FROM usage_rows').get()).toEqual({
        last_seen_at: '2026-07-20T10:00:00.000Z',
      });
    } finally {
      db.close();
    }
    expect(await Effect.runPromise(queryUsageStoreGenerations({ dbPath }))).toEqual({
      machineFleetGeneration: 1,
      usageStoreGeneration: 1,
    });
  });

  test('tracks semantic report and machine fleet generations independently', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-generation-'));
    const dbPath = usageStorePath(home);
    const firstObservedAt = new Date('2026-07-20T10:00:00.000Z');
    const secondObservedAt = new Date('2026-07-20T11:00:00.000Z');
    const thirdObservedAt = new Date('2026-07-20T12:00:00.000Z');

    await Effect.runPromise(initializeUsageStore({ dbPath }));
    expect(await Effect.runPromise(queryUsageStoreGenerations({ dbPath }))).toEqual({
      machineFleetGeneration: 0,
      usageStoreGeneration: 0,
    });
    await Effect.runPromise(
      importLocalRows({
        dbPath,
        importedAt: firstObservedAt,
        machine: machineA,
        rows: [makeRow({ sourceSessionId: 'generation-row' })],
      }),
    );
    expect(await Effect.runPromise(queryUsageStoreGenerations({ dbPath }))).toEqual({
      machineFleetGeneration: 1,
      usageStoreGeneration: 1,
    });
    const sameObservation = await Effect.runPromise(
      importLocalRows({
        dbPath,
        importedAt: firstObservedAt,
        machine: machineA,
        rows: [makeRow({ sourceSessionId: 'generation-row' })],
      }),
    );
    expect(sameObservation).toMatchObject({ fleetChanged: false, unchanged: 1 });
    expect(await Effect.runPromise(queryUsageStoreGenerations({ dbPath }))).toEqual({
      machineFleetGeneration: 1,
      usageStoreGeneration: 1,
    });
    const unchanged = await Effect.runPromise(
      importLocalRows({
        dbPath,
        importedAt: secondObservedAt,
        machine: machineA,
        rows: [makeRow({ sourceSessionId: 'generation-row' })],
      }),
    );
    expect(unchanged).toMatchObject({ fleetChanged: true, unchanged: 1 });
    expect(await Effect.runPromise(queryUsageStoreGenerations({ dbPath }))).toEqual({
      machineFleetGeneration: 2,
      usageStoreGeneration: 1,
    });
    await Effect.runPromise(
      importLocalRows({
        dbPath,
        importedAt: thirdObservedAt,
        machine: machineA,
        rows: [makeRow({ sourceSessionId: 'generation-row', tokOut: 21 })],
      }),
    );
    expect(await Effect.runPromise(queryUsageStoreGenerations({ dbPath }))).toEqual({
      machineFleetGeneration: 3,
      usageStoreGeneration: 2,
    });
    await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [] }));
    expect(await Effect.runPromise(queryUsageStoreGenerations({ dbPath }))).toEqual({
      machineFleetGeneration: 3,
      usageStoreGeneration: 2,
    });
  });

  test('captures generations, report rows, and bounded fleet from one SQLite snapshot', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-report-capture-snapshot-'));
    const dbPath = usageStorePath(home);
    await Effect.runPromise(
      importLocalRows({ dbPath, machine: machineA, rows: [makeRow({ sourceSessionId: 'capture-machine-a' })] }),
    );
    const child = await startBarrierChild(`
      const { Database } = await import('bun:sqlite');
      const fs = await import('node:fs');
      const originalQuery = Database.prototype.query;
      let barrierReached = false;
      Database.prototype.query = function (sql, ...params) {
        const statement = originalQuery.call(this, sql, ...params);
        if (barrierReached || !sql.includes('SELECT row_key, row_json, source_authority FROM usage_rows')) {
          return statement;
        }
        return {
          all(...allParams) {
            const result = statement.all(...allParams);
            barrierReached = true;
            fs.writeSync(1, 'ready\\n');
            fs.readFileSync(0, 'utf8');
            return result;
          },
        };
      };
      const { Effect } = await import('effect');
      const { queryStoredReportCapture } = await import(${JSON.stringify(REPORT_ROWS_MODULE_URL)});
      const capture = await Effect.runPromise(queryStoredReportCapture({
        dbPath: ${JSON.stringify(dbPath)},
        maximumMachines: 1,
      }));
      process.stdout.write('result:capture:' + JSON.stringify(capture) + '\\n');
    `);

    await Effect.runPromise(
      importLocalRows({ dbPath, machine: machineB, rows: [makeRow({ sourceSessionId: 'capture-machine-b' })] }),
    );
    child.release();
    const output = await child.complete();
    const resultLine = output.split('\n').find((line) => line.startsWith('result:capture:'));
    if (!resultLine) {
      throw new Error(`Capture child returned no result: ${output}`);
    }
    const capture = JSON.parse(resultLine.slice('result:capture:'.length)) as {
      generations: { machineFleetGeneration: number; usageStoreGeneration: number };
      machineFleet: { machines: Array<{ id: string }>; omittedMachines: number };
      reportRows: { rows: Array<{ source?: { machineId?: string } }> };
    };

    expect(capture.generations).toEqual({ machineFleetGeneration: 1, usageStoreGeneration: 1 });
    expect(capture.reportRows.rows.map((row) => row.source?.machineId)).toEqual([machineA.id]);
    expect(capture.machineFleet.machines.map(({ id }) => id)).toEqual([machineA.id]);
    expect(capture.machineFleet.omittedMachines).toBe(0);
    expect(await Effect.runPromise(queryUsageStoreGenerations({ dbPath }))).toEqual({
      machineFleetGeneration: 2,
      usageStoreGeneration: 2,
    });
  });

  test('round-trips VCS in source JSON and treats its change as semantic without changing the row key', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-vcs-'));
    const dbPath = usageStorePath(home);
    const base = makeRow({ sourceSessionId: 'vcs-row' });
    const vcs = {
      branches: [],
      headCommit: null,
      partial: false,
      pullRequests: [],
      repository: {
        host: 'github.com',
        ownerPath: 'example/project',
        provenance: 'local-derived' as const,
        webUrl: 'https://github.com/example/project',
      },
    };

    await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [base] }));
    const updated = await Effect.runPromise(
      importLocalRows({
        dbPath,
        machine: machineA,
        rows: [
          {
            ...base,
            source: { harnessKey: 'codex', sourceSessionId: 'vcs-row', vcs },
          },
        ],
      }),
    );
    const after = await Effect.runPromise(queryReportRows({ dbPath }));

    expect(updated.updated).toBe(1);
    expect(after.rows).toHaveLength(1);
    expect(after.rows[0]?.source.vcs).toEqual(vcs);
  });

  test('migrates stored pre-VCS row fingerprints and republishes them exactly once', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-pre-vcs-'));
    const dbPath = usageStorePath(home);
    const row = makeRow({ sourceSessionId: 'pre-vcs-row', project: 'Meridian' });
    await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [row] }));

    const current = toSerializedMergeRow(row, machineA);
    const legacySourceFingerprint = usageContentHash({
      activeDate: current.activeDate,
      date: current.date,
      endDate: current.endDate,
      harness: current.harness,
      model: current.model,
      models: current.models ?? [],
      name: current.name,
      project: current.project,
      provider: current.provider,
      sourcePath: current.source.sourcePath ?? current.source.artifactPath ?? null,
      tokenTotal: current.tokenTotal,
    });
    const {
      contentHash: _currentContentHash,
      sourceFingerprint: _currentSourceFingerprint,
      ...legacyContent
    } = current;
    const legacy = {
      ...legacyContent,
      sourceFingerprint: legacySourceFingerprint,
    };
    const legacyContentHash = usageContentHash(legacy);
    const { Database } = await import('bun:sqlite');
    const db = new Database(dbPath);
    db.query('UPDATE usage_rows SET source_fingerprint = ?, content_hash = ?, row_json = ? WHERE row_key = ?').run(
      legacySourceFingerprint,
      legacyContentHash,
      JSON.stringify({ ...legacy, contentHash: legacyContentHash }),
      current.rowKey,
    );
    db.query("UPDATE usage_store_metadata SET value = 0 WHERE key = 'migration.merge-row-v3-vcs'").run();
    db.close();

    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const first = await Effect.runPromise(queryReportRows({ dbPath }));
    const generationAfterMigration = await Effect.runPromise(queryUsageStoreGeneration({ dbPath }));
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const second = await Effect.runPromise(queryReportRows({ dbPath }));

    expect(first).toMatchObject({ rows: [{ project: 'Meridian' }], skipped: 0 });
    expect(second).toMatchObject({ rows: [{ project: 'Meridian' }], skipped: 0 });
    expect(generationAfterMigration).toBe(2);
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toBe(generationAfterMigration);

    const migratedDb = new Database(dbPath, { readonly: true });
    const migrated = migratedDb
      .query('SELECT source_fingerprint, content_hash, row_json FROM usage_rows WHERE row_key = ?')
      .get(current.rowKey) as { content_hash: string; row_json: string; source_fingerprint: string };
    migratedDb.close();
    expect(migrated.source_fingerprint).toBe(current.sourceFingerprint);
    expect(migrated.content_hash).toBe(current.contentHash);
    expect(JSON.parse(migrated.row_json)).toEqual(current);
  });

  test('skips invalid stored rows instead of failing the whole query', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-corrupt-'));
    const dbPath = usageStorePath(home);

    await Effect.runPromise(
      importLocalRows({
        dbPath,
        machine: machineA,
        rows: [makeRow({ sourceSessionId: 'good' }), makeRow({ sourceSessionId: 'corrupt' })],
      }),
    );

    const { Database } = await import('bun:sqlite');
    const db = new Database(dbPath);
    const record = db.query("SELECT row_json FROM usage_rows WHERE source_session_id = 'corrupt'").get() as {
      row_json: string;
    };
    const tampered = JSON.parse(record.row_json) as Record<string, unknown>;
    tampered.durationMs = -1;
    db.query("UPDATE usage_rows SET row_json = ? WHERE source_session_id = 'corrupt'").run(JSON.stringify(tampered));
    db.close();

    const queried = await Effect.runPromise(queryReportRows({ dbPath, originMachineIds: [machineA.id] }));

    expect(queried.rows).toHaveLength(1);
    expect(queried.skipped).toBe(1);
    expect(queried.rows[0]?.source.sourceSessionId).toBe('good');
  });

  test('updates rather than duplicates rows without a source session id', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-nosession-'));
    const dbPath = usageStorePath(home);
    const row = (tokOut: number): UsageRowWithOptionalSource => ({
      ...normalizeUsageRow({
        calls: 1,
        cost: actualCost(null),
        date: new Date('2026-06-01T10:00:00.000Z'),
        durationMs: 1000,
        endDate: new Date('2026-06-01T10:01:00.000Z'),
        harness: 'Cursor',
        model: 'gpt-5',
        name: 'Daily',
        project: 'ai-usage',
        provider: 'OpenAI',
        tokens: { in: 10, out: tokOut, cr: 0, cw: 5 },
      }),
      source: { harnessKey: 'cursor', sourceSessionId: null },
    });

    const first = await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [row(20)] }));
    const second = await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [row(120)] }));
    const queried = await Effect.runPromise(queryReportRows({ dbPath, originMachineIds: [machineA.id] }));

    expect(first.inserted).toBe(1);
    expect(second.inserted).toBe(0);
    expect(second.updated).toBe(1);
    expect(queried.rows).toHaveLength(1);
  });

  test('waits for a short concurrent SQLite writer before importing rows', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-busy-'));
    const dbPath = usageStorePath(home);

    await Effect.runPromise(
      importLocalRows({ dbPath, machine: machineA, rows: [makeRow({ sourceSessionId: 'seed' })] }),
    );

    const blocker = spawn(process.execPath, [
      '-e',
      `
        const { Database } = await import('bun:sqlite');
        const db = new Database(${JSON.stringify(dbPath)});
        db.exec('PRAGMA busy_timeout = 5000');
        db.exec('PRAGMA journal_mode = WAL');
        db.exec('BEGIN IMMEDIATE');
        process.stdout.write('locked\\n');
        await new Promise((resolve) => setTimeout(resolve, 100));
        db.exec('COMMIT');
        db.close();
      `,
    ]);

    await new Promise<void>((resolve, reject) => {
      let output = '';
      blocker.stdout.on('data', (chunk) => {
        output += chunk.toString();
        if (output.includes('locked')) {
          resolve();
        }
      });
      blocker.on('error', reject);
      blocker.on('exit', (code) => {
        if (!output.includes('locked')) {
          reject(new Error(`SQLite blocker exited before locking with code ${code}`));
        }
      });
    });

    try {
      const imported = await Effect.runPromise(
        importLocalRows({
          dbPath,
          machine: machineA,
          rows: [makeRow({ sourceSessionId: 'after-lock' })],
        }),
      );

      expect(imported.inserted).toBe(1);
    } finally {
      blocker.kill();
    }
  });

  test('updates a changed row with the same stable key', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-update-'));
    const dbPath = usageStorePath(home);
    const machine = { id: 'machine-a', label: 'Machine A' };
    const base = normalizeUsageRow({
      calls: 1,
      cost: actualCost(null),
      date: new Date('2026-06-01T10:00:00.000Z'),
      durationMs: 1000,
      endDate: new Date('2026-06-01T10:01:00.000Z'),
      harness: 'Codex',
      model: 'gpt-5',
      name: 'Session',
      project: 'ai-usage',
      provider: 'OpenAI',
      tokens: { in: 10, out: 20, cr: 0, cw: 5 },
    });

    await Effect.runPromise(
      importLocalRows({
        dbPath,
        machine,
        rows: [{ ...base, source: { harnessKey: 'codex', sourceSessionId: 'session-1' } }],
      }),
    );
    const updated = await Effect.runPromise(
      importLocalRows({
        dbPath,
        machine,
        rows: [{ ...base, tokOut: 25, source: { harnessKey: 'codex', sourceSessionId: 'session-1' } }],
      }),
    );
    const queried = await Effect.runPromise(queryReportRows({ dbPath, originMachineIds: [machine.id] }));

    expect(updated.updated).toBe(1);
    expect(queried.rows[0]?.tokOut).toBe(25);
  });

  test('exports this machine rows as a merge bundle', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-export-'));
    const dbPath = usageStorePath(home);

    await Effect.runPromise(
      importLocalRows({ dbPath, machine: machineA, rows: [makeRow({ sourceSessionId: 'local-1' })] }),
    );
    const bundle = await Effect.runPromise(
      exportLocalMergeBundle({
        dbPath,
        machine: machineA,
        generatedAt: new Date('2026-06-19T12:00:00.000Z'),
      }),
    );

    expect(bundle.machine).toEqual(machineA);
    expect(bundle.generatedAt).toBe('2026-06-19T12:00:00.000Z');
    expect(bundle.rows).toHaveLength(1);
    expect(bundle.rows[0]?.source.machineId).toBe(machineA.id);
  });

  test('imports peer rows alongside local rows and keeps repeated imports idempotent', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-peer-'));
    const dbPath = usageStorePath(home);

    await Effect.runPromise(
      importLocalRows({ dbPath, machine: machineA, rows: [makeRow({ sourceSessionId: 'local-1' })] }),
    );
    const inserted = await Effect.runPromise(
      importPeerMergeBundle({
        dbPath,
        localMachineId: machineA.id,
        bundle: makeBundle(machineB, [makeRow({ sourceSessionId: 'peer-1', project: 'peer-project' })]),
      }),
    );
    const repeated = await Effect.runPromise(
      importPeerMergeBundle({
        dbPath,
        localMachineId: machineA.id,
        bundle: makeBundle(machineB, [makeRow({ sourceSessionId: 'peer-1', project: 'peer-project' })]),
      }),
    );
    const queried = await Effect.runPromise(queryReportRows({ dbPath }));

    expect(inserted.inserted).toBe(1);
    expect(repeated.unchanged).toBe(1);
    expect(queried.rows.map((row) => row.source.machineId).sort()).toEqual([machineA.id, machineB.id]);
  });

  test('rejects importing a peer bundle from the local machine', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-self-'));
    const dbPath = usageStorePath(home);

    const result = await Effect.runPromise(
      Effect.result(
        importPeerMergeBundle({
          dbPath,
          localMachineId: machineA.id,
          bundle: makeBundle(machineA, [makeRow({ sourceSessionId: 'local-1' })]),
        }),
      ),
    );

    expect(result._tag).toBe('Failure');
    if (result._tag === 'Failure') {
      expect(result.failure.reason).toBe('self-import');
    }
  });

  test('rejects a peer row forged into another machine namespace before storage', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-forged-peer-'));
    const dbPath = usageStorePath(home);
    const forgedBundle: UsageMergeBundle = {
      ...makeBundle(machineB, []),
      rows: [toSerializedMergeRow(makeRow({ sourceSessionId: 'forged' }), machineA)],
    };

    const result = await Effect.runPromise(
      Effect.result(
        importPeerMergeBundle({
          dbPath,
          localMachineId: 'local-machine',
          bundle: forgedBundle,
        }),
      ),
    );

    expect(result._tag).toBe('Failure');
    if (result._tag === 'Failure') {
      expect(result.failure.reason).toBe('invalid-input');
    }
  });

  test('updates peer rows with changed content and keeps missing rows from later bundles', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-peer-update-'));
    const dbPath = usageStorePath(home);

    await Effect.runPromise(
      importPeerMergeBundle({
        dbPath,
        localMachineId: machineA.id,
        bundle: makeBundle(machineB, [
          makeRow({ sourceSessionId: 'peer-1', tokOut: 20 }),
          makeRow({ sourceSessionId: 'peer-2', tokOut: 30 }),
        ]),
      }),
    );
    const updated = await Effect.runPromise(
      importPeerMergeBundle({
        dbPath,
        localMachineId: machineA.id,
        bundle: makeBundle(machineB, [makeRow({ sourceSessionId: 'peer-1', tokOut: 25 })]),
      }),
    );
    const queried = await Effect.runPromise(queryReportRows({ dbPath, originMachineIds: [machineB.id] }));

    expect(updated.updated).toBe(1);
    expect(queried.rows).toHaveLength(2);
    expect(queried.rows.find((row) => row.source.sourceSessionId === 'peer-1')?.tokOut).toBe(25);
    expect(queried.rows.find((row) => row.source.sourceSessionId === 'peer-2')?.tokOut).toBe(30);
  });

  test('applies explicit deleted peer rows while leaving them out of active report queries', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-peer-delete-'));
    const dbPath = usageStorePath(home);
    const activeRow = makeRow({ sourceSessionId: 'peer-1' });
    const deletedRow = toSerializedMergeRow(activeRow, machineB, 'deleted');

    await Effect.runPromise(
      importPeerMergeBundle({
        dbPath,
        localMachineId: machineA.id,
        bundle: makeBundle(machineB, [activeRow]),
      }),
    );
    const deleted = await Effect.runPromise(
      importPeerMergeBundle({
        dbPath,
        localMachineId: machineA.id,
        bundle: {
          ...makeBundle(machineB, []),
          rows: [deletedRow],
        },
      }),
    );
    const active = await Effect.runPromise(queryReportRows({ dbPath, originMachineIds: [machineB.id] }));
    const tombstones = await Effect.runPromise(
      queryReportRows({ dbPath, originMachineIds: [machineB.id], statuses: ['deleted'] }),
    );

    expect(deleted.deleted).toBe(1);
    expect(active.rows).toHaveLength(0);
    expect(tombstones.rows).toHaveLength(1);
    expect(tombstones.rows[0]?.source.sourceSessionId).toBe('peer-1');
  });

  test('preserves mixed counters and states across more than two lookup batches', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-batches-'));
    const dbPath = usageStorePath(home);
    const rowCount = 1205;
    const rows = Array.from({ length: rowCount }, (_, index) =>
      makeRow({ sourceSessionId: `peer-batch-${index}`, tokOut: 20 }),
    );
    await Effect.runPromise(
      importPeerMergeBundle({
        bundle: makeBundle(machineB, rows),
        dbPath,
        localMachineId: machineA.id,
      }),
    );
    const serializedRows = rows.map((row, index) => {
      if (index % 4 === 0) {
        return toSerializedMergeRow(row, machineB, 'deleted');
      }
      if (index % 4 === 1) {
        return toSerializedMergeRow(row, machineB, 'superseded');
      }
      if (index % 4 === 2) {
        return toSerializedMergeRow({ ...row, tokOut: 99 }, machineB);
      }
      return toSerializedMergeRow(row, machineB);
    });

    const result = await Effect.runPromise(
      importPeerMergeBundle({
        bundle: { ...makeBundle(machineB, []), rows: serializedRows },
        dbPath,
        localMachineId: machineA.id,
      }),
    );
    const stored = await Effect.runPromise(queryReportRows({ dbPath, statuses: ['active', 'deleted', 'superseded'] }));

    expect(result).toEqual({
      deleted: serializedRows.filter((row) => row.status === 'deleted').length,
      fleetChanged: true,
      inserted: 0,
      // Every stored row was active: an update brings nothing back to active.
      reactivated: 0,
      superseded: serializedRows.filter((row) => row.status === 'superseded').length,
      unchanged: serializedRows.filter((row, index) => row.status === 'active' && index % 4 === 3).length,
      updated: serializedRows.filter((row, index) => row.status === 'active' && index % 4 === 2).length,
      warnings: 0,
    });
    expect(stored.rows).toHaveLength(rowCount);
  });

  test('keeps duplicate row keys sequential within one input batch', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-duplicate-batch-'));
    const dbPath = usageStorePath(home);

    const result = await Effect.runPromise(
      importLocalRows({
        dbPath,
        machine: machineA,
        rows: [
          makeRow({ sourceSessionId: 'duplicate-key', tokOut: 20 }),
          makeRow({ sourceSessionId: 'duplicate-key', tokOut: 25 }),
          makeRow({ sourceSessionId: 'duplicate-key', tokOut: 25 }),
        ],
      }),
    );
    const stored = await Effect.runPromise(queryReportRows({ dbPath }));

    expect(result).toMatchObject({ inserted: 1, unchanged: 1, updated: 1 });
    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0]?.tokOut).toBe(25);
  });

  test('keeps duplicate row keys sequential across lookup batch boundaries', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-duplicate-batches-'));
    const dbPath = usageStorePath(home);
    const rows = [makeRow({ sourceSessionId: 'cross-batch-duplicate', tokOut: 20 })];
    rows.push(
      ...Array.from({ length: 1000 }, (_, index) => makeRow({ sourceSessionId: `cross-batch-filler-${index}` })),
    );
    rows.push(makeRow({ sourceSessionId: 'cross-batch-duplicate', tokOut: 30 }));

    const result = await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows }));
    const stored = await Effect.runPromise(queryReportRows({ dbPath }));

    expect(result).toMatchObject({ inserted: 1001, updated: 1 });
    expect(stored.rows).toHaveLength(1001);
    expect(stored.rows.find((row) => row.source.sourceSessionId === 'cross-batch-duplicate')?.tokOut).toBe(30);
  });

  test('rolls back every batch after a late write failure', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-batch-rollback-'));
    const dbPath = usageStorePath(home);
    await Effect.runPromise(
      importLocalRows({ dbPath, machine: machineA, rows: [makeRow({ sourceSessionId: 'seed' })] }),
    );
    const { Database } = await import('bun:sqlite');
    const db = new Database(dbPath);
    db.exec(`
      CREATE TRIGGER reject_late_import
      BEFORE INSERT ON usage_rows
      WHEN NEW.source_session_id = 'late-failure'
      BEGIN
        SELECT RAISE(ABORT, 'late import failure');
      END;
    `);
    db.close();
    const rows = Array.from({ length: 1002 }, (_, index) =>
      makeRow({ sourceSessionId: index === 1001 ? 'late-failure' : `rollback-${index}` }),
    );
    const generationBeforeFailure = await Effect.runPromise(queryUsageStoreGeneration({ dbPath }));

    await expect(Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows }))).rejects.toThrow(
      'late import failure',
    );
    const stored = await Effect.runPromise(queryReportRows({ dbPath }));

    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toBe(generationBeforeFailure);
    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0]?.source.sourceSessionId).toBe('seed');
  });
});

const quotaObservation = (observedAt: string, usedPercent = 25): ProviderQuotaObservation => ({
  accountScope: 'account-digest',
  machineId: machineA.id,
  machineLabel: machineA.label,
  observedAt,
  plan: 'plus',
  providerGeneratedAt: null,
  providerKey: 'codex',
  providerLabel: 'Codex',
  source: { confidence: 'authoritative', key: 'codex-app-server', mode: 'poll' },
  state: 'ok',
  windows: [
    {
      blocked: false,
      group: '5h',
      id: 'codex:primary',
      label: '5h',
      limitSeconds: 18_000,
      remainingPercent: 100 - usedPercent,
      resetsAt: '2026-07-15T15:00:00.000Z',
      scope: 'provider',
      usedPercent,
    },
  ],
});

describe('provider quota storage', () => {
  test('coalesces adjacent content, retains heartbeats, and commits checkpoints atomically', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-quota-'));
    const dbPath = usageStorePath(home);

    const first = await Effect.runPromise(
      importProviderQuotaBatch({
        checkpointUpdates: [],
        dbPath,
        items: [{ observation: quotaObservation('2026-07-15T10:00:00.000Z'), sourceEventKey: 'live-1' }],
      }),
    );
    const adjacent = await Effect.runPromise(
      importProviderQuotaBatch({
        checkpointUpdates: [],
        dbPath,
        items: [{ observation: quotaObservation('2026-07-15T10:05:00.000Z'), sourceEventKey: 'live-2' }],
      }),
    );
    const repeatedEvent = await Effect.runPromise(
      importProviderQuotaBatch({
        checkpointUpdates: [],
        dbPath,
        items: [{ observation: quotaObservation('2026-07-15T10:05:00.000Z'), sourceEventKey: 'live-2' }],
      }),
    );
    const heartbeat = await Effect.runPromise(
      importProviderQuotaBatch({
        checkpointUpdates: [
          {
            cursor: { offset: 42 },
            cursorKey: 'rollout.jsonl',
            machineId: machineA.id,
            providerKey: 'codex',
            sourceKey: 'codex-rollout',
          },
        ],
        dbPath,
        items: [{ observation: quotaObservation('2026-07-15T10:31:00.000Z'), sourceEventKey: 'live-3' }],
      }),
    );

    const queried = await Effect.runPromise(
      queryProviderQuotaObservations({
        dbPath,
        from: '2026-07-15T10:10:00.000Z',
        machineId: machineA.id,
        providerKey: 'codex',
        to: '2026-07-15T11:00:00.000Z',
      }),
    );
    const checkpoint = await Effect.runPromise(
      queryProviderQuotaSourceState({
        cursorKey: 'rollout.jsonl',
        dbPath,
        machineId: machineA.id,
        providerKey: 'codex',
        sourceKey: 'codex-rollout',
      }),
    );

    expect(first).toMatchObject({ coalesced: 0, inserted: 1, unchanged: 0 });
    expect(adjacent).toMatchObject({ coalesced: 1, inserted: 0, unchanged: 0 });
    expect(repeatedEvent).toMatchObject({ coalesced: 0, inserted: 0, unchanged: 1 });
    expect(heartbeat).toMatchObject({ coalesced: 0, inserted: 1, unchanged: 0 });
    expect(queried.observations).toHaveLength(2);
    expect(queried.observations[0]?.firstObservedAt).toBe('2026-07-15T10:00:00.000Z');
    expect(queried.observations[0]?.lastObservedAt).toBe('2026-07-15T10:05:00.000Z');
    expect(queried.observations[1]?.firstObservedAt).toBe('2026-07-15T10:31:00.000Z');
    expect(checkpoint?.cursor).toEqual({ offset: 42 });
  });

  const importQuotaReading = (dbPath: string, observedAt: string, sourceEventKey: string) =>
    Effect.runPromise(
      importProviderQuotaBatch({
        checkpointUpdates: [],
        dbPath,
        items: [{ observation: quotaObservation(observedAt), sourceEventKey }],
      }),
    );

  const storedQuotaReadings = async (dbPath: string) => {
    const range = await Effect.runPromise(
      queryProviderQuotaObservations({
        dbPath,
        from: '2026-07-15T11:00:00.000Z',
        machineId: machineA.id,
        providerKey: 'codex',
        to: '2026-07-15T13:00:00.000Z',
      }),
    );
    const latest = await Effect.runPromise(
      queryLatestProviderQuotaObservations({ dbPath, machineId: machineA.id, providerKey: 'codex' }),
    );
    return { latest: latest.observations, range: range.observations };
  };

  test('a late-arriving confirmation never moves the last observation backwards', async () => {
    const dbPath = usageStorePath(mkdtempSync(path.join(tmpdir(), 'ai-usage-store-quota-late-')));

    await importQuotaReading(dbPath, '2026-07-15T12:00:00.000Z', 'rollout-a:1');
    await importQuotaReading(dbPath, '2026-07-15T12:03:00.000Z', 'rollout-a:2');
    const late = await importQuotaReading(dbPath, '2026-07-15T12:02:00.000Z', 'rollout-b:1');
    const { latest, range } = await storedQuotaReadings(dbPath);

    expect(late).toMatchObject({ coalesced: 1, inserted: 0, unchanged: 0 });
    expect(range).toHaveLength(1);
    expect(range[0]).toMatchObject({
      firstObservedAt: '2026-07-15T12:00:00.000Z',
      lastObservedAt: '2026-07-15T12:03:00.000Z',
    });
    expect(latest.map(({ lastObservedAt }) => lastObservedAt)).toEqual(['2026-07-15T12:03:00.000Z']);
    // The late reading's event is still recorded, so replaying it is a no-op rather than a re-coalesce.
    expect(await importQuotaReading(dbPath, '2026-07-15T12:02:00.000Z', 'rollout-b:1')).toMatchObject({
      coalesced: 0,
      inserted: 0,
      unchanged: 1,
    });
  });

  test('two sessions logging one reading out of order keep the later observation', async () => {
    const dbPath = usageStorePath(mkdtempSync(path.join(tmpdir(), 'ai-usage-store-quota-sessions-')));

    // Rollout files arrive in path order: session A (12:03) is imported before session B (12:02).
    await importQuotaReading(dbPath, '2026-07-15T12:03:00.000Z', 'session-a:1');
    const earlier = await importQuotaReading(dbPath, '2026-07-15T12:02:00.000Z', 'session-b:1');
    const { latest, range } = await storedQuotaReadings(dbPath);

    expect(earlier).toMatchObject({ coalesced: 1, inserted: 0, unchanged: 0 });
    expect(range).toHaveLength(1);
    expect(range[0]?.lastObservedAt).toBe('2026-07-15T12:03:00.000Z');
    expect(latest.map(({ firstObservedAt, lastObservedAt }) => ({ firstObservedAt, lastObservedAt }))).toEqual([
      { firstObservedAt: '2026-07-15T12:03:00.000Z', lastObservedAt: '2026-07-15T12:03:00.000Z' },
    ]);
  });
});

describe('targeted row retirement', () => {
  const claudeRow = (sourceSessionId: string): UsageRowWithOptionalSource => ({
    ...makeRow({ sourceSessionId }),
    harness: 'Claude',
    source: { harnessKey: 'claude', sourceSessionId },
  });

  const readStoredRow = async (dbPath: string, sourceSessionId: string) => {
    const { Database } = await import('bun:sqlite');
    const db = new Database(dbPath, { readonly: true });
    try {
      return db
        .query(
          `SELECT content_hash, row_json, status, last_seen_at, updated_at FROM usage_rows
           WHERE origin_machine_id = ? AND harness_key = 'codex' AND source_session_id = ?`,
        )
        .get(machineA.id, sourceSessionId) as {
        content_hash: string;
        last_seen_at: string;
        row_json: string;
        status: string;
        updated_at: string;
      } | null;
    } finally {
      db.close();
    }
  };

  const activeSessionIds = async (dbPath: string, originMachineIds?: string[]) =>
    (await Effect.runPromise(queryReportRows({ dbPath, ...(originMachineIds ? { originMachineIds } : {}) }))).rows
      .map((row) => row.source.sourceSessionId)
      .sort();

  test('retires only the listed active local rows of one machine and harness, then reads stay valid', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-retire-'));
    const dbPath = usageStorePath(home);
    const importedAt = new Date('2026-06-10T12:00:00.000Z');
    await Effect.runPromise(
      importLocalRows({
        dbPath,
        importedAt,
        machine: machineA,
        rows: [
          makeRow({ sourceSessionId: 'keep' }),
          makeRow({ sourceSessionId: 'retire-1' }),
          makeRow({ sourceSessionId: 'retire-2' }),
          claudeRow('claude-shared'),
        ],
      }),
    );
    await Effect.runPromise(
      importPeerMergeBundle({
        dbPath,
        localMachineId: machineA.id,
        bundle: makeBundle(machineB, [makeRow({ sourceSessionId: 'retire-1' })]),
      }),
    );
    const before = await Effect.runPromise(queryUsageStoreGenerations({ dbPath }));
    const retiredAt = new Date('2026-06-11T12:00:00.000Z');

    const result = await Effect.runPromise(
      retireLocalRows({
        dbPath,
        harnessKey: 'codex',
        machine: machineA,
        retiredAt,
        sourceSessionIds: ['retire-1', 'retire-2', 'retire-2', 'claude-shared', 'never-stored'],
      }),
    );
    const after = await Effect.runPromise(queryUsageStoreGenerations({ dbPath }));
    const active = await Effect.runPromise(queryReportRows({ dbPath }));
    const tombstones = await Effect.runPromise(
      queryReportRows({ dbPath, originMachineIds: [machineA.id], statuses: ['deleted'] }),
    );
    const stored = await readStoredRow(dbPath, 'retire-1');
    const fleet = await Effect.runPromise(queryUsageMachineFleet({ dbPath }));

    // `claude-shared` is a Claude row and `never-stored` has no row: both are unmatched, not errors.
    expect(result).toEqual({ alreadyRetired: 0, retired: 2, skipped: 0, unmatched: 2 });
    expect(after.usageStoreGeneration).toBe(before.usageStoreGeneration + 1);
    expect(after.machineFleetGeneration).toBe(before.machineFleetGeneration + 1);
    // Machine A keeps its Codex `keep` row and its Claude row; the portable copy of `retire-1` on
    // machine B is untouched.
    expect(active.skipped).toBe(0);
    expect(active.rows.map((row) => [row.source.machineId, row.source.sourceSessionId]).sort()).toEqual([
      [machineA.id, 'claude-shared'],
      [machineA.id, 'keep'],
      [machineB.id, 'retire-1'],
    ]);
    expect(tombstones.skipped).toBe(0);
    expect(tombstones.rows.map((row) => row.source.sourceSessionId).sort()).toEqual(['retire-1', 'retire-2']);
    expect(stored).not.toBeNull();
    const parsed = JSON.parse(stored?.row_json ?? '{}') as Record<string, unknown>;
    const { contentHash, ...content } = parsed;
    expect(stored?.status).toBe('deleted');
    expect(parsed.status).toBe('deleted');
    expect(contentHash).toBe(stored?.content_hash);
    expect(stored?.content_hash).toBe(usageContentHash(content));
    expect(stored?.last_seen_at).toBe(retiredAt.toISOString());
    expect(stored?.updated_at).toBe(retiredAt.toISOString());
    expect(fleet.skipped).toBe(0);
    expect(fleet.machines.find((item) => item.id === machineA.id)).toMatchObject({
      lastSeenAt: retiredAt.toISOString(),
      sessionCount: 2,
    });
  });

  test('is idempotent and never touches other machines, other harnesses or portable rows', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-retire-idempotent-'));
    const dbPath = usageStorePath(home);
    await Effect.runPromise(
      importLocalRows({
        dbPath,
        machine: machineA,
        rows: [makeRow({ sourceSessionId: 'retire-1' }), claudeRow('claude-1')],
      }),
    );
    await Effect.runPromise(
      importPeerMergeBundle({
        dbPath,
        localMachineId: machineA.id,
        bundle: makeBundle(machineB, [makeRow({ sourceSessionId: 'peer-1' })]),
      }),
    );
    const first = await Effect.runPromise(
      retireLocalRows({ dbPath, harnessKey: 'codex', machine: machineA, sourceSessionIds: ['retire-1'] }),
    );
    const generations = await Effect.runPromise(queryUsageStoreGenerations({ dbPath }));

    const second = await Effect.runPromise(
      retireLocalRows({ dbPath, harnessKey: 'codex', machine: machineA, sourceSessionIds: ['retire-1'] }),
    );
    // Same ids under another harness, another machine, and a portable row of the machine it belongs to.
    const otherHarness = await Effect.runPromise(
      retireLocalRows({ dbPath, harnessKey: 'claude', machine: machineA, sourceSessionIds: ['retire-1'] }),
    );
    const otherMachine = await Effect.runPromise(
      retireLocalRows({ dbPath, harnessKey: 'codex', machine: machineB, sourceSessionIds: ['claude-1', 'retire-1'] }),
    );
    const portable = await Effect.runPromise(
      retireLocalRows({ dbPath, harnessKey: 'codex', machine: machineB, sourceSessionIds: ['peer-1'] }),
    );
    const unchanged = await Effect.runPromise(queryUsageStoreGenerations({ dbPath }));

    expect(first).toEqual({ alreadyRetired: 0, retired: 1, skipped: 0, unmatched: 0 });
    expect(second).toEqual({ alreadyRetired: 1, retired: 0, skipped: 0, unmatched: 0 });
    expect(otherHarness).toEqual({ alreadyRetired: 0, retired: 0, skipped: 0, unmatched: 1 });
    expect(otherMachine).toEqual({ alreadyRetired: 0, retired: 0, skipped: 0, unmatched: 2 });
    expect(portable).toEqual({ alreadyRetired: 0, retired: 0, skipped: 0, unmatched: 1 });
    expect(unchanged).toEqual(generations);
    expect(await activeSessionIds(dbPath)).toEqual(['claude-1', 'peer-1']);
  });

  test('a later collection that re-emits a retired session reactivates it through the ordinary import', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-retire-reactivate-'));
    const dbPath = usageStorePath(home);
    const row = makeRow({ sourceSessionId: 'again' });
    await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [row] }));
    await Effect.runPromise(
      retireLocalRows({ dbPath, harnessKey: 'codex', machine: machineA, sourceSessionIds: ['again'] }),
    );
    const retiredGenerations = await Effect.runPromise(queryUsageStoreGenerations({ dbPath }));

    const reimported = await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [row] }));
    const reactivatedGenerations = await Effect.runPromise(queryUsageStoreGenerations({ dbPath }));
    const stored = await readStoredRow(dbPath, 'again');
    const reactivated = await activeSessionIds(dbPath, [machineA.id]);
    const repeated = await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [row] }));
    const retiredAgain = await Effect.runPromise(
      retireLocalRows({ dbPath, harnessKey: 'codex', machine: machineA, sourceSessionIds: ['again'] }),
    );

    expect(reimported).toMatchObject({ inserted: 0, updated: 1, unchanged: 0, deleted: 0 });
    expect(reactivatedGenerations.usageStoreGeneration).toBe(retiredGenerations.usageStoreGeneration + 1);
    expect(stored?.status).toBe('active');
    expect((JSON.parse(stored?.row_json ?? '{}') as { status?: unknown }).status).toBe('active');
    expect(reactivated).toEqual(['again']);
    expect(repeated).toMatchObject({ unchanged: 1, updated: 0 });
    expect(retiredAgain).toEqual({ alreadyRetired: 0, retired: 1, skipped: 0, unmatched: 0 });
  });

  test('retires an id list spanning more than two lookup batches in one transaction', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-retire-batches-'));
    const dbPath = usageStorePath(home);
    const rowCount = 1205;
    const sourceSessionIds = Array.from({ length: rowCount }, (_, index) => `bulk-${index}`);
    await Effect.runPromise(
      importLocalRows({
        dbPath,
        machine: machineA,
        rows: [
          ...sourceSessionIds.map((sourceSessionId) => makeRow({ sourceSessionId })),
          makeRow({ sourceSessionId: 'keep' }),
        ],
      }),
    );
    const before = await Effect.runPromise(queryUsageStoreGenerations({ dbPath }));

    const result = await Effect.runPromise(
      retireLocalRows({
        dbPath,
        harnessKey: 'codex',
        machine: machineA,
        sourceSessionIds: [...sourceSessionIds, 'missing-1', 'missing-2'],
      }),
    );
    const after = await Effect.runPromise(queryUsageStoreGenerations({ dbPath }));
    const tombstones = await Effect.runPromise(queryReportRows({ dbPath, statuses: ['deleted'] }));

    expect(result).toEqual({ alreadyRetired: 0, retired: rowCount, skipped: 0, unmatched: 2 });
    expect(after.usageStoreGeneration).toBe(before.usageStoreGeneration + 1);
    expect(await activeSessionIds(dbPath)).toEqual(['keep']);
    expect(tombstones.skipped).toBe(0);
    expect(tombstones.rows).toHaveLength(rowCount);
  });

  test('rejects invalid input with a typed error and does nothing for an empty id list', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-retire-invalid-'));
    const dbPath = usageStorePath(home);

    const emptyList = await Effect.runPromise(
      retireLocalRows({ dbPath, harnessKey: 'codex', machine: machineA, sourceSessionIds: [] }),
    );
    const emptyMachine = await Effect.runPromise(
      Effect.flip(
        retireLocalRows({ dbPath, harnessKey: 'codex', machine: { id: '', label: '' }, sourceSessionIds: ['x'] }),
      ),
    );
    const emptyHarness = await Effect.runPromise(
      Effect.flip(retireLocalRows({ dbPath, harnessKey: '', machine: machineA, sourceSessionIds: ['x'] })),
    );
    const emptyId = await Effect.runPromise(
      Effect.flip(retireLocalRows({ dbPath, harnessKey: 'codex', machine: machineA, sourceSessionIds: ['x', ''] })),
    );

    expect(emptyList).toEqual({ alreadyRetired: 0, retired: 0, skipped: 0, unmatched: 0 });
    expect(lstatSync(dbPath, { throwIfNoEntry: false })).toBeUndefined();
    for (const error of [emptyMachine, emptyHarness, emptyId]) {
      expect(error).toBeInstanceOf(UsageStoreError);
      expect(error.reason).toBe('invalid-input');
      expect(error.operation).toBe('retireLocalRows');
    }
  });
});

describe('usage-unavailable rows never replace stored usage', () => {
  const claudeRow = (
    sourceSessionId: string,
    degraded: { readonly turns: number } | null,
  ): UsageRowWithOptionalSource => ({
    ...normalizeUsageRow({
      calls: degraded ? 0 : 1,
      cost: actualCost(null),
      date: new Date('2026-06-01T10:00:00.000Z'),
      durationMs: 60_000,
      endDate: new Date('2026-06-01T10:01:00.000Z'),
      harness: 'Claude',
      model: degraded ? 'usage unavailable' : 'claude-sonnet-4-6',
      name: `claude ${sourceSessionId}`,
      project: 'ai-usage',
      provider: 'Claude sub',
      tokens: degraded ? { in: 0, out: 0, cr: 0, cw: 0 } : { in: 10, out: 20, cr: 0, cw: 5 },
      turns: degraded?.turns ?? 1,
      ...(degraded ? { usageUnavailable: true } : {}),
    }),
    source: { harnessKey: 'claude', sourceSessionId },
  });
  const claudeUsage = (sourceSessionId: string) => claudeRow(sourceSessionId, null);
  /** The shape the Claude prompt-history fallback emits once a transcript is gone. */
  const unavailable = (sourceSessionId: string, turns = 1) => claudeRow(sourceSessionId, { turns });
  const STORED_TOKENS = { model: 'claude-sonnet-4-6', tokCr: 0, tokCw: 5, tokIn: 10, tokOut: 20 };

  interface RawStoredRow {
    readonly fleet_metadata_valid: number;
    readonly last_seen_at: string;
    readonly row_json: string;
    readonly status: string;
    readonly token_total: number;
    readonly updated_at: string;
  }

  const readRaw = async (dbPath: string, machineId: string, sourceSessionId: string) => {
    const { Database } = await import('bun:sqlite');
    const db = new Database(dbPath, { readonly: true });
    try {
      return db
        .query(
          `SELECT fleet_metadata_valid, last_seen_at, row_json, status, token_total, updated_at FROM usage_rows
           WHERE origin_machine_id = ? AND harness_key = 'claude' AND source_session_id = ?`,
        )
        .get(machineId, sourceSessionId) as RawStoredRow | null;
    } finally {
      db.close();
    }
  };

  const writeRaw = async (dbPath: string, sql: string, ...params: string[]) => {
    const { Database } = await import('bun:sqlite');
    const db = new Database(dbPath);
    try {
      db.query(sql).run(...params);
    } finally {
      db.close();
    }
  };

  const reportRow = async (dbPath: string, sourceSessionId: string, statuses?: ('active' | 'deleted')[]) => {
    const result = await Effect.runPromise(queryReportRows({ dbPath, ...(statuses ? { statuses } : {}) }));
    if (result.skipped !== 0) {
      throw new Error(`expected every stored row to validate, ${result.skipped} skipped`);
    }
    return result.rows.find((row) => row.source.sourceSessionId === sourceSessionId);
  };

  const withHome = async (prefix: string, run: (dbPath: string) => Promise<void>) => {
    const home = mkdtempSync(path.join(tmpdir(), prefix));
    try {
      await run(usageStorePath(home));
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  };

  test('a usage-unavailable row leaves a stored row with usage untouched, generations and timestamps included', async () => {
    await withHome('ai-usage-store-unavailable-keep-', async (dbPath) => {
      const firstImport = new Date('2026-06-10T12:00:00.000Z');
      await Effect.runPromise(
        importLocalRows({ dbPath, importedAt: firstImport, machine: machineA, rows: [claudeUsage('s1')] }),
      );
      const before = await Effect.runPromise(queryUsageStoreGenerations({ dbPath }));
      const storedBefore = await readRaw(dbPath, machineA.id, 's1');

      // Hours later, so a heartbeat would be due if the row were touched.
      const result = await Effect.runPromise(
        importLocalRows({
          dbPath,
          importedAt: new Date('2026-06-10T15:30:00.000Z'),
          machine: machineA,
          rows: [unavailable('s1')],
        }),
      );
      const after = await Effect.runPromise(queryUsageStoreGenerations({ dbPath }));
      const storedAfter = await readRaw(dbPath, machineA.id, 's1');
      const row = await reportRow(dbPath, 's1');

      expect(result).toMatchObject({ deleted: 0, fleetChanged: false, inserted: 0, unchanged: 1, updated: 0 });
      expect(row).toMatchObject(STORED_TOKENS);
      expect(row?.usageUnavailable).toBeUndefined();
      expect(after).toEqual(before);
      expect(storedAfter).toEqual(storedBefore);
      expect(storedAfter?.last_seen_at).toBe(firstImport.toISOString());
      expect(storedAfter?.updated_at).toBe(firstImport.toISOString());
    });
  });

  test('a usage-unavailable row never reactivates a retired row', async () => {
    await withHome('ai-usage-store-unavailable-retired-', async (dbPath) => {
      await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [claudeUsage('s1')] }));
      await Effect.runPromise(
        retireLocalRows({ dbPath, harnessKey: 'claude', machine: machineA, sourceSessionIds: ['s1'] }),
      );
      const before = await Effect.runPromise(queryUsageStoreGenerations({ dbPath }));

      const result = await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [unavailable('s1')] }));

      expect(result).toMatchObject({ unchanged: 1, updated: 0 });
      expect(await reportRow(dbPath, 's1')).toBeUndefined();
      expect(await reportRow(dbPath, 's1', ['deleted'])).toMatchObject(STORED_TOKENS);
      expect((await readRaw(dbPath, machineA.id, 's1'))?.status).toBe('deleted');
      expect(await Effect.runPromise(queryUsageStoreGenerations({ dbPath }))).toEqual(before);
    });
  });

  test('a session the store never held still records its usage-unavailable row, then its real usage', async () => {
    await withHome('ai-usage-store-unavailable-new-', async (dbPath) => {
      const inserted = await Effect.runPromise(
        importLocalRows({ dbPath, machine: machineA, rows: [unavailable('s2', 1)] }),
      );
      const moreTurns = await Effect.runPromise(
        importLocalRows({ dbPath, machine: machineA, rows: [unavailable('s2', 3)] }),
      );
      const afterTurns = await reportRow(dbPath, 's2');
      const real = await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [claudeUsage('s2')] }));
      const row = await reportRow(dbPath, 's2');

      expect(inserted).toMatchObject({ inserted: 1 });
      expect(moreTurns).toMatchObject({ updated: 1 });
      expect(afterTurns?.turns).toBe(3);
      expect(afterTurns?.usageUnavailable).toBe(true);
      expect(real).toMatchObject({ updated: 1 });
      expect(row).toMatchObject(STORED_TOKENS);
      expect(row?.usageUnavailable).toBeUndefined();
    });
  });

  test('a peer bundle carrying a usage-unavailable row leaves the stored peer usage untouched', async () => {
    await withHome('ai-usage-store-unavailable-peer-', async (dbPath) => {
      await Effect.runPromise(
        importPeerMergeBundle({
          dbPath,
          localMachineId: machineA.id,
          bundle: makeBundle(machineB, [claudeUsage('s3')]),
        }),
      );
      const degraded = makeBundle(machineB, [unavailable('s3')]);
      const before = await Effect.runPromise(queryUsageStoreGenerations({ dbPath }));

      const preview = await Effect.runPromise(
        previewPeerMergeBundle({ bundle: degraded, dbPath, localMachineId: machineA.id }),
      );
      const result = await Effect.runPromise(
        importPeerMergeBundle({ dbPath, localMachineId: machineA.id, bundle: degraded }),
      );

      expect(preview).toMatchObject({ unchanged: 1, updated: 0 });
      expect(result).toMatchObject({ unchanged: 1, updated: 0 });
      expect((await readRaw(dbPath, machineB.id, 's3'))?.token_total).toBe(35);
      expect(await Effect.runPromise(queryUsageStoreGenerations({ dbPath }))).toEqual(before);
    });
  });

  test('a stored row awaiting fleet repair is not rewritten with the incoming usage-unavailable JSON', async () => {
    await withHome('ai-usage-store-unavailable-fleet-', async (dbPath) => {
      await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [claudeUsage('s1')] }));
      await writeRaw(
        dbPath,
        "UPDATE usage_rows SET fleet_metadata_valid = 0 WHERE harness_key = 'claude' AND source_session_id = ?",
        's1',
      );
      const before = await readRaw(dbPath, machineA.id, 's1');

      const result = await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [unavailable('s1')] }));
      const after = await readRaw(dbPath, machineA.id, 's1');

      expect(result).toMatchObject({ unchanged: 1, updated: 0 });
      expect(after).toEqual(before);
      expect(after?.fleet_metadata_valid).toBe(0);
      expect(JSON.parse(after?.row_json ?? '{}')).toMatchObject({ ...STORED_TOKENS, tokenTotal: 35 });
    });
  });

  test('a corrupt stored row neither aborts the import nor the peer preview', async () => {
    await withHome('ai-usage-store-unavailable-corrupt-', async (dbPath) => {
      await Effect.runPromise(
        importLocalRows({ dbPath, machine: machineA, rows: [claudeUsage('s4'), claudeUsage('s5')] }),
      );
      await Effect.runPromise(
        importPeerMergeBundle({
          dbPath,
          localMachineId: machineA.id,
          bundle: makeBundle(machineB, [claudeUsage('p5')]),
        }),
      );
      const corrupt = "UPDATE usage_rows SET row_json = '{' WHERE harness_key = 'claude' AND source_session_id = ?";
      await writeRaw(dbPath, corrupt, 's5');
      await writeRaw(dbPath, corrupt, 'p5');
      const s4Before = await readRaw(dbPath, machineA.id, 's4');
      const s5Before = await readRaw(dbPath, machineA.id, 's5');

      const result = await Effect.runPromise(
        importLocalRows({
          dbPath,
          machine: machineA,
          rows: [unavailable('s4'), unavailable('s5'), claudeUsage('s6')],
        }),
      );
      const preview = await Effect.runPromise(
        previewPeerMergeBundle({
          bundle: makeBundle(machineB, [unavailable('p5')]),
          dbPath,
          localMachineId: machineA.id,
        }),
      );

      expect(result).toMatchObject({ inserted: 1, unchanged: 2, updated: 0 });
      expect(await readRaw(dbPath, machineA.id, 's4')).toEqual(s4Before);
      expect(await readRaw(dbPath, machineA.id, 's5')).toEqual(s5Before);
      expect((await readRaw(dbPath, machineA.id, 's6'))?.token_total).toBe(35);
      expect(preview).toMatchObject({ inserted: 0, unchanged: 1, updated: 0 });
    });
  });

  test('an incoming retirement carrying usageUnavailable still retires the stored peer copy', async () => {
    await withHome('ai-usage-store-unavailable-retirement-', async (dbPath) => {
      await Effect.runPromise(
        importPeerMergeBundle({
          dbPath,
          localMachineId: machineA.id,
          bundle: makeBundle(machineB, [claudeUsage('s7')]),
        }),
      );
      const retirement: UsageMergeBundle = {
        ...makeBundle(machineB, []),
        rows: [toSerializedMergeRow(unavailable('s7'), machineB, 'deleted')],
      };

      const result = await Effect.runPromise(
        importPeerMergeBundle({ dbPath, localMachineId: machineA.id, bundle: retirement }),
      );

      expect(result).toMatchObject({ deleted: 1, unchanged: 0, updated: 0 });
      expect((await readRaw(dbPath, machineB.id, 's7'))?.status).toBe('deleted');
      expect(await reportRow(dbPath, 's7')).toBeUndefined();
    });
  });
});

describe('merge bundles carry retirements', () => {
  const machineC: UsageMachine = { id: 'machine-c', label: 'Machine C' };

  const withStores = async (run: (dbPaths: { a: string; b: string; c: string }) => Promise<void>) => {
    const root = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-bundle-retire-'));
    try {
      await run({
        a: usageStorePath(path.join(root, 'a')),
        b: usageStorePath(path.join(root, 'b')),
        c: usageStorePath(path.join(root, 'c')),
      });
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  };

  const bundleStatuses = (bundle: UsageMergeBundle) =>
    bundle.rows.map((row) => [row.source.sourceSessionId, row.status]).sort();

  const sessionIds = async (dbPath: string, statuses: ('active' | 'deleted' | 'superseded')[] = ['active']) => {
    const result = await Effect.runPromise(queryReportRows({ dbPath, statuses }));
    if (result.skipped !== 0) {
      throw new Error(`expected every stored row to validate, ${result.skipped} skipped`);
    }
    return result.rows.map((row) => `${row.source.machineId}:${row.source.sourceSessionId}`).sort();
  };

  const countRows = async (dbPath: string, sourceSessionId: string) => {
    const { Database } = await import('bun:sqlite');
    const db = new Database(dbPath, { readonly: true });
    try {
      return (
        db.query('SELECT COUNT(*) AS n FROM usage_rows WHERE source_session_id = ?').get(sourceSessionId) as {
          n: number;
        }
      ).n;
    } finally {
      db.close();
    }
  };

  /** Machine A holds `keep` and `retire-me`; bundle 1 has both active, bundle 2 carries the retirement. */
  const retireOnMachineA = async (dbPath: string) => {
    await Effect.runPromise(
      importLocalRows({
        dbPath,
        machine: machineA,
        rows: [makeRow({ sourceSessionId: 'keep' }), makeRow({ sourceSessionId: 'retire-me' })],
      }),
    );
    const bundle1 = await Effect.runPromise(exportLocalMergeBundle({ dbPath, machine: machineA }));
    await Effect.runPromise(
      retireLocalRows({ dbPath, harnessKey: 'codex', machine: machineA, sourceSessionIds: ['retire-me'] }),
    );
    const bundle2 = await Effect.runPromise(exportLocalMergeBundle({ dbPath, machine: machineA }));
    return { bundle1, bundle2 };
  };

  const previewAndImport = async (dbPath: string, localMachineId: string, bundle: UsageMergeBundle) => {
    const preview = await Effect.runPromise(previewPeerMergeBundle({ bundle, dbPath, localMachineId }));
    const result = await Effect.runPromise(
      confirmPeerMergeBundle({ bundle, confirmationToken: preview.confirmationToken, dbPath, localMachineId }),
    );
    return { preview, result };
  };

  test('a retirement on one machine reaches a machine that merged an earlier bundle', async () => {
    await withStores(async ({ a, b }) => {
      const { bundle1, bundle2 } = await retireOnMachineA(a);
      await Effect.runPromise(importPeerMergeBundle({ bundle: bundle1, dbPath: b, localMachineId: machineB.id }));
      expect(await sessionIds(b)).toEqual(['machine-a:keep', 'machine-a:retire-me']);

      const { preview, result } = await previewAndImport(b, machineB.id, bundle2);

      expect(bundleStatuses(bundle1)).toEqual([
        ['keep', 'active'],
        ['retire-me', 'active'],
      ]);
      expect(bundleStatuses(bundle2)).toEqual([
        ['keep', 'active'],
        ['retire-me', 'deleted'],
      ]);
      expect(preview).toMatchObject({ deleted: 1, inserted: 0, unchanged: 1, updated: 0 });
      expect(result).toMatchObject({ deleted: 1, inserted: 0, unchanged: 1, updated: 0 });
      expect(await sessionIds(b)).toEqual(['machine-a:keep']);
      expect(await sessionIds(b, ['deleted'])).toEqual(['machine-a:retire-me']);
    });
  });

  test('a machine that never held a retired row does not store its tombstone', async () => {
    await withStores(async ({ a, c }) => {
      const { bundle2 } = await retireOnMachineA(a);

      const { preview, result } = await previewAndImport(c, machineC.id, bundle2);

      expect(preview).toMatchObject({ deleted: 0, inserted: 1, unchanged: 1, updated: 0 });
      expect(result).toMatchObject({ deleted: 0, inserted: 1, unchanged: 1, updated: 0 });
      expect(await countRows(c, 'retire-me')).toBe(0);
      expect(await sessionIds(c)).toEqual(['machine-a:keep']);
    });
  });

  test('both bundle exports carry every local row of the machine with its stored status', async () => {
    await withStores(async ({ a }) => {
      await retireOnMachineA(a);
      await Effect.runPromise(updateUsageMachineLabel({ dbPath: a, machine: machineA }));

      const exported = await Effect.runPromise(exportLocalMergeBundle({ dbPath: a, machine: machineA }));
      const queried = await Effect.runPromise(queryLocalMergeBundle({ dbPath: a }));

      expect(exported.rows).toHaveLength(2);
      expect(bundleStatuses(exported)).toEqual([
        ['keep', 'active'],
        ['retire-me', 'deleted'],
      ]);
      expect(queried.rows).toEqual(exported.rows);
    });
  });

  test('a machine exports only its own local rows, never the portable rows it holds', async () => {
    await withStores(async ({ a, b }) => {
      const { bundle2 } = await retireOnMachineA(a);
      await Effect.runPromise(importPeerMergeBundle({ bundle: bundle2, dbPath: b, localMachineId: machineB.id }));
      await Effect.runPromise(
        importLocalRows({ dbPath: b, machine: machineB, rows: [makeRow({ sourceSessionId: 'b-own' })] }),
      );

      const exported = await Effect.runPromise(exportLocalMergeBundle({ dbPath: b, machine: machineB }));

      expect(exported.rows.map((row) => [row.source.machineId, row.source.sourceSessionId, row.status])).toEqual([
        [machineB.id, 'b-own', 'active'],
      ]);
    });
  });

  test('known limit: importing the older bundle after the retirement reactivates the row', async () => {
    await withStores(async ({ a, b }) => {
      const { bundle1, bundle2 } = await retireOnMachineA(a);
      await Effect.runPromise(importPeerMergeBundle({ bundle: bundle1, dbPath: b, localMachineId: machineB.id }));
      await Effect.runPromise(importPeerMergeBundle({ bundle: bundle2, dbPath: b, localMachineId: machineB.id }));

      const { preview, result } = await previewAndImport(b, machineB.id, bundle1);

      expect(preview).toMatchObject({ deleted: 0, reactivated: 1, unchanged: 1, updated: 1 });
      expect(result).toMatchObject({ deleted: 0, reactivated: 1, unchanged: 1, updated: 1 });
      expect(await sessionIds(b)).toEqual(['machine-a:keep', 'machine-a:retire-me']);
    });
  });

  test('an ordinary update of an active row is not counted as reactivated', async () => {
    await withStores(async ({ b }) => {
      const first = await Effect.runPromise(
        importPeerMergeBundle({
          bundle: makeBundle(machineA, [makeRow({ sourceSessionId: 'grow' })]),
          dbPath: b,
          localMachineId: machineB.id,
        }),
      );

      const { preview, result } = await previewAndImport(
        b,
        machineB.id,
        makeBundle(machineA, [makeRow({ sourceSessionId: 'grow', tokOut: 40 })]),
      );

      expect(first).toMatchObject({ inserted: 1, reactivated: 0 });
      expect(preview).toMatchObject({ reactivated: 0, unchanged: 0, updated: 1 });
      expect(result).toMatchObject({ reactivated: 0, unchanged: 0, updated: 1 });
    });
  });

  test('a superseded row brought back by an older bundle is counted as reactivated', async () => {
    await withStores(async ({ b, c }) => {
      const active = makeBundle(machineA, [makeRow({ sourceSessionId: 'replaced' })]);
      const superseded: UsageMergeBundle = {
        ...makeBundle(machineA, []),
        rows: [toSerializedMergeRow(makeRow({ sourceSessionId: 'replaced' }), machineA, 'superseded')],
      };
      for (const dbPath of [b, c]) {
        await Effect.runPromise(importPeerMergeBundle({ bundle: active, dbPath, localMachineId: machineB.id }));
        await Effect.runPromise(importPeerMergeBundle({ bundle: superseded, dbPath, localMachineId: machineB.id }));
      }

      const { preview, result } = await previewAndImport(b, machineB.id, active);
      const imported = await Effect.runPromise(
        importPeerMergeBundle({ bundle: active, dbPath: c, localMachineId: machineB.id }),
      );

      expect(preview).toMatchObject({ reactivated: 1, superseded: 0, updated: 1 });
      expect(result).toMatchObject({ reactivated: 1, superseded: 0, updated: 1 });
      expect(imported).toMatchObject({ reactivated: 1, superseded: 0, updated: 1 });
      expect(await sessionIds(b)).toEqual(['machine-a:replaced']);
    });
  });

  test('a bundle that repeats a row key counts a row reactivated only when the store held it retired and it ends active', async () => {
    const bundleOf = (rows: UsageMergeBundle['rows']): UsageMergeBundle => ({ ...makeBundle(machineA, []), rows });
    const active = (tokOut?: number) =>
      toSerializedMergeRow(
        makeRow({ sourceSessionId: 'twice', ...(tokOut === undefined ? {} : { tokOut }) }),
        machineA,
      );
    const deleted = toSerializedMergeRow(makeRow({ sourceSessionId: 'twice' }), machineA, 'deleted');
    await withStores(async ({ a, b, c }) => {
      for (const dbPath of [a, b, c]) {
        await Effect.runPromise(
          importPeerMergeBundle({ bundle: bundleOf([active()]), dbPath, localMachineId: machineB.id }),
        );
      }
      for (const dbPath of [b, c]) {
        await Effect.runPromise(
          importPeerMergeBundle({ bundle: bundleOf([deleted]), dbPath, localMachineId: machineB.id }),
        );
      }

      // Stored active, retired then brought back inside the same bundle: nothing was retired here before.
      const keptActive = await previewAndImport(a, machineB.id, bundleOf([deleted, active(40)]));
      // Stored retired, brought back then retired again: the row does not end active.
      const endsRetired = await previewAndImport(b, machineB.id, bundleOf([active(), deleted]));
      // Stored retired, brought back twice: one row becomes active again.
      const broughtBack = await previewAndImport(c, machineB.id, bundleOf([active(), active()]));

      for (const counts of [keptActive.preview, keptActive.result]) {
        expect(counts).toMatchObject({ deleted: 1, reactivated: 0, updated: 1 });
      }
      for (const counts of [endsRetired.preview, endsRetired.result]) {
        expect(counts).toMatchObject({ deleted: 1, reactivated: 0, updated: 1 });
      }
      for (const counts of [broughtBack.preview, broughtBack.result]) {
        expect(counts).toMatchObject({ reactivated: 1, updated: 1 });
      }
      expect(await sessionIds(a)).toEqual(['machine-a:twice']);
      expect(await sessionIds(b)).toEqual([]);
      expect(await sessionIds(c)).toEqual(['machine-a:twice']);
    });
  });
});

describe('sessionless row supersession', () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 6, 30, 10, minute));

  /** A Cursor export row: a cluster of 15-token turns between two minutes past 10:00. */
  const exportRow = (input: {
    readonly end: number;
    readonly start?: number;
    readonly tokens: number;
    readonly artifactPath?: string;
  }): UsageRowWithOptionalSource => ({
    ...normalizeUsageRow({
      calls: input.tokens / 15,
      cost: actualCost(null),
      date: at(input.start ?? 0),
      endDate: at(input.end),
      harness: 'Cursor',
      model: 'gpt-5',
      name: `Cursor export ${at(input.start ?? 0).toISOString()}`,
      provider: 'Cursor sub',
      tokens: { in: (input.tokens * 2) / 3, out: input.tokens / 3, cr: 0, cw: 0 },
      turns: input.tokens / 15,
    }),
    source: { harnessKey: 'cursor', sourceSessionId: null, artifactPath: input.artifactPath ?? '/fixture/a.csv' },
  });
  const r1 = exportRow({ end: 2, tokens: 30 });
  const r2 = exportRow({ end: 4, tokens: 45 });
  const r3 = exportRow({ end: 6, tokens: 60 });
  const keyOf = (row: UsageRowWithOptionalSource, machine: UsageMachine = machineA) =>
    toSerializedMergeRow(row, machine).rowKey;

  const supersede = (
    dbPath: string,
    pairs: { row: UsageRowWithOptionalSource; supersededBy: UsageRowWithOptionalSource }[],
    machine: UsageMachine = machineA,
  ) =>
    Effect.runPromise(
      supersedeReproducedLocalRows({
        dbPath,
        harnessKey: 'cursor',
        machine,
        pairs,
        supersededAt: new Date('2026-07-30T12:00:00.000Z'),
      }),
    );

  const readRaw = async (dbPath: string, rowKey: string) => {
    const { Database } = await import('bun:sqlite');
    const db = new Database(dbPath, { readonly: true });
    try {
      return db
        .query('SELECT content_hash, row_json, status, superseded_by, last_seen_at FROM usage_rows WHERE row_key = ?')
        .get(rowKey) as {
        content_hash: string;
        last_seen_at: string;
        row_json: string;
        status: string;
        superseded_by: string | null;
      } | null;
    } finally {
      db.close();
    }
  };

  const writeRaw = async (dbPath: string, sql: string, ...params: string[]) => {
    const { Database } = await import('bun:sqlite');
    const db = new Database(dbPath);
    try {
      db.query(sql).run(...params);
    } finally {
      db.close();
    }
  };

  const rowKeys = async (dbPath: string, statuses: ('active' | 'superseded')[] = ['active']) => {
    const result = await Effect.runPromise(queryReportRows({ dbPath, statuses }));
    if (result.skipped !== 0) {
      throw new Error(`expected every stored row to validate, ${result.skipped} skipped`);
    }
    return result.rows
      .map((row) => keyOf(row, { id: row.source.machineId ?? '', label: row.source.machineLabel ?? '' }))
      .sort();
  };

  const withStore = async (prefix: string, run: (dbPath: string) => Promise<void>) => {
    const home = mkdtempSync(path.join(tmpdir(), prefix));
    try {
      const dbPath = usageStorePath(home);
      await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [r1, r2] }));
      await run(dbPath);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  };

  test('supersedes a stored row reproduced exactly and pairs it with the row holding its turns', async () => {
    await withStore('ai-usage-store-supersede-', async (dbPath) => {
      const before = await Effect.runPromise(queryUsageStoreGenerations({ dbPath }));
      const storedBefore = await readRaw(dbPath, keyOf(r1));

      const result = await supersede(dbPath, [{ row: r1, supersededBy: r2 }]);
      const after = await Effect.runPromise(queryUsageStoreGenerations({ dbPath }));
      const stored = await readRaw(dbPath, keyOf(r1));
      const parsed = JSON.parse(stored?.row_json ?? '{}') as Record<string, unknown>;
      const { contentHash, ...content } = parsed;

      expect(result).toEqual({ skipped: 0, superseded: 1, unmatched: 0 });
      expect(stored?.status).toBe('superseded');
      expect(stored?.superseded_by).toBe(keyOf(r2));
      expect(parsed.status).toBe('superseded');
      expect(contentHash).toBe(stored?.content_hash);
      expect(stored?.content_hash).toBe(usageContentHash(content));
      expect(stored?.last_seen_at).toBe(storedBefore?.last_seen_at);
      expect(await rowKeys(dbPath)).toEqual([keyOf(r2)]);
      expect(await rowKeys(dbPath, ['superseded'])).toEqual([keyOf(r1)]);
      expect(after.usageStoreGeneration).toBe(before.usageStoreGeneration + 1);
      expect(after.machineFleetGeneration).toBe(before.machineFleetGeneration + 1);
    });
  });

  test('leaves a stored row with the same key but other content alone', async () => {
    await withStore('ai-usage-store-supersede-content-', async (dbPath) => {
      const otherTurns = exportRow({ end: 2, tokens: 15 });
      expect(keyOf(otherTurns)).toBe(keyOf(r1));

      const result = await supersede(dbPath, [{ row: otherTurns, supersededBy: r2 }]);

      expect(result).toEqual({ skipped: 0, superseded: 0, unmatched: 1 });
      expect(await rowKeys(dbPath)).toEqual([keyOf(r1), keyOf(r2)].sort());
    });
  });

  test('requires the superseding row to be stored and active', async () => {
    await withStore('ai-usage-store-supersede-target-', async (dbPath) => {
      const notStored = await supersede(dbPath, [{ row: r1, supersededBy: r3 }]);
      await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [r3] }));
      await supersede(dbPath, [{ row: r2, supersededBy: r3 }]);
      const before = await Effect.runPromise(queryUsageStoreGenerations({ dbPath }));

      const notActive = await supersede(dbPath, [{ row: r1, supersededBy: r2 }]);
      const itself = await supersede(dbPath, [{ row: r1, supersededBy: r1 }]);

      expect(notStored).toEqual({ skipped: 0, superseded: 0, unmatched: 1 });
      expect(notActive).toEqual({ skipped: 0, superseded: 0, unmatched: 1 });
      expect(itself).toEqual({ skipped: 0, superseded: 0, unmatched: 1 });
      expect(await rowKeys(dbPath)).toEqual([keyOf(r1), keyOf(r3)].sort());
      expect(await Effect.runPromise(queryUsageStoreGenerations({ dbPath }))).toEqual(before);
    });
  });

  test('never touches session rows, portable rows, other harnesses or retired rows', async () => {
    await withStore('ai-usage-store-supersede-scope-', async (dbPath) => {
      const composer = { ...r1, source: { harnessKey: 'cursor', sourceSessionId: 'composer-1' } };
      const codex = { ...r1, harness: 'Codex', source: { harnessKey: 'codex', sourceSessionId: null } };
      const codexTarget = { ...r2, harness: 'Codex', source: { harnessKey: 'codex', sourceSessionId: null } };
      const retired = exportRow({ end: 3, tokens: 30, artifactPath: '/fixture/retired.csv' });
      await Effect.runPromise(
        importLocalRows({ dbPath, machine: machineA, rows: [composer, codex, codexTarget, retired] }),
      );
      await Effect.runPromise(
        importPeerMergeBundle({ bundle: makeBundle(machineB, [r1, r2]), dbPath, localMachineId: machineA.id }),
      );
      await writeRaw(dbPath, "UPDATE usage_rows SET status = 'deleted' WHERE row_key = ?", keyOf(retired));
      const before = await Effect.runPromise(queryUsageStoreGenerations({ dbPath }));

      const local = await supersede(dbPath, [
        { row: composer, supersededBy: r2 },
        { row: codex, supersededBy: codexTarget },
        { row: retired, supersededBy: r2 },
      ]);
      const portable = await supersede(dbPath, [{ row: r1, supersededBy: r2 }], machineB);

      expect(local).toEqual({ skipped: 0, superseded: 0, unmatched: 3 });
      expect(portable).toEqual({ skipped: 0, superseded: 0, unmatched: 1 });
      expect((await readRaw(dbPath, keyOf(composer)))?.status).toBe('active');
      expect((await readRaw(dbPath, keyOf(codex)))?.status).toBe('active');
      expect((await readRaw(dbPath, keyOf(retired)))?.status).toBe('deleted');
      expect((await readRaw(dbPath, keyOf(r1, machineB)))?.status).toBe('active');
      expect(await Effect.runPromise(queryUsageStoreGenerations({ dbPath }))).toEqual(before);
    });
  });

  test('is idempotent', async () => {
    await withStore('ai-usage-store-supersede-idempotent-', async (dbPath) => {
      await supersede(dbPath, [{ row: r1, supersededBy: r2 }]);
      const before = await Effect.runPromise(queryUsageStoreGenerations({ dbPath }));
      const storedBefore = await readRaw(dbPath, keyOf(r1));

      const again = await supersede(dbPath, [{ row: r1, supersededBy: r2 }]);

      expect(again).toEqual({ skipped: 0, superseded: 0, unmatched: 1 });
      expect(await readRaw(dbPath, keyOf(r1))).toEqual(storedBefore);
      expect(await Effect.runPromise(queryUsageStoreGenerations({ dbPath }))).toEqual(before);
    });
  });

  test('a superseded row emitted again becomes active through the ordinary import', async () => {
    await withStore('ai-usage-store-supersede-reactivate-', async (dbPath) => {
      await supersede(dbPath, [{ row: r1, supersededBy: r2 }]);

      const reimported = await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [r1] }));
      const stored = await readRaw(dbPath, keyOf(r1));

      expect(reimported).toMatchObject({ inserted: 0, superseded: 0, unchanged: 0, updated: 1 });
      expect(stored?.status).toBe('active');
      expect(stored?.superseded_by).toBeNull();
      expect(await rowKeys(dbPath)).toEqual([keyOf(r1), keyOf(r2)].sort());
    });
  });

  test('counts a matched row whose stored JSON fails validation as skipped and leaves it active', async () => {
    await withStore('ai-usage-store-supersede-corrupt-', async (dbPath) => {
      await writeRaw(dbPath, "UPDATE usage_rows SET row_json = '{' WHERE row_key = ?", keyOf(r1));

      const result = await supersede(dbPath, [{ row: r1, supersededBy: r2 }]);

      expect(result).toEqual({ skipped: 1, superseded: 0, unmatched: 0 });
      expect((await readRaw(dbPath, keyOf(r1)))?.status).toBe('active');
    });
  });

  test('a supersession travels in merge bundles to a machine that merged an earlier bundle', async () => {
    await withStore('ai-usage-store-supersede-bundle-', async (dbPath) => {
      const peerHome = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-supersede-peer-'));
      try {
        const peerDbPath = usageStorePath(peerHome);
        const bundle1 = await Effect.runPromise(exportLocalMergeBundle({ dbPath, machine: machineA }));
        await Effect.runPromise(
          importPeerMergeBundle({ bundle: bundle1, dbPath: peerDbPath, localMachineId: machineB.id }),
        );
        await supersede(dbPath, [{ row: r1, supersededBy: r2 }]);
        const bundle2 = await Effect.runPromise(exportLocalMergeBundle({ dbPath, machine: machineA }));

        const preview = await Effect.runPromise(
          previewPeerMergeBundle({ bundle: bundle2, dbPath: peerDbPath, localMachineId: machineB.id }),
        );
        const imported = await Effect.runPromise(
          confirmPeerMergeBundle({
            bundle: bundle2,
            confirmationToken: preview.confirmationToken,
            dbPath: peerDbPath,
            localMachineId: machineB.id,
          }),
        );

        expect(bundle2.rows.map((row) => [row.rowKey, row.status]).sort()).toEqual(
          [
            [keyOf(r1), 'superseded'],
            [keyOf(r2), 'active'],
          ].sort(),
        );
        expect(preview).toMatchObject({ superseded: 1, unchanged: 1 });
        expect(imported).toMatchObject({ superseded: 1, unchanged: 1 });
        expect(await rowKeys(peerDbPath)).toEqual([keyOf(r2)]);
        expect(await rowKeys(peerDbPath, ['superseded'])).toEqual([keyOf(r1)]);
      } finally {
        rmSync(peerHome, { force: true, recursive: true });
      }
    });
  });
});

describe('held source turn supersession', () => {
  const at = (minute: number, ms = 0) => Date.UTC(2026, 6, 30, 10, minute, 0, ms);
  const PASS_AT = new Date('2026-07-30T12:00:00.000Z');

  /** A Cursor export turn of `tokens` (two thirds input, one third output); its key hashes a fixed label. */
  const sourceTurn = (
    minute: number,
    tokens: number,
    model = 'gpt-5',
    options: { readonly label?: string; readonly ms?: number; readonly tokIn?: number; readonly tokOut?: number } = {},
  ): SourceTurn => ({
    atMs: at(minute, options.ms),
    costActual: tokens / 1000,
    costQuota: tokens / 500,
    key: createHash('sha256')
      .update(options.label ?? `turn ${minute} ${tokens} ${model}`)
      .digest('hex')
      .slice(0, 32),
    model,
    tokCr: 0,
    tokCw: 0,
    tokIn: options.tokIn ?? (tokens * 2) / 3,
    tokOut: options.tokOut ?? tokens / 3,
  });

  /** The row a Cursor pass builds from `turns`: a sessionless export row, or a composer session row. */
  const rowOf = (
    turns: readonly SourceTurn[],
    options: { readonly artifactPath?: string | null; readonly date?: number; readonly sessionId?: string } = {},
  ): UsageRowWithOptionalSource => {
    const sorted = [...turns].sort((left, right) => left.atMs - right.atMs);
    const first = sorted[0];
    const last = sorted.at(-1);
    if (!(first && last)) {
      throw new Error('a row needs turns');
    }
    const segments = new Map<string, { model: string; tokCr: number; tokCw: number; tokIn: number; tokOut: number }>();
    for (const turn of sorted) {
      const segment = segments.get(turn.model) ?? { model: turn.model, tokCr: 0, tokCw: 0, tokIn: 0, tokOut: 0 };
      segment.tokIn += turn.tokIn;
      segment.tokOut += turn.tokOut;
      segment.tokCr += turn.tokCr;
      segment.tokCw += turn.tokCw;
      segments.set(turn.model, segment);
    }
    const models = [...segments.keys()];
    const date = new Date(options.date ?? first.atMs);
    return {
      ...normalizeUsageRow({
        calls: sorted.length,
        cost: actualCost(sorted.reduce((sum, turn) => sum + turn.costActual, 0)),
        costQuota: sorted.reduce((sum, turn) => sum + turn.costQuota, 0),
        date,
        endDate: new Date(last.atMs),
        harness: 'Cursor',
        model: models[0] ?? 'gpt-5',
        modelSegments: [...segments.values()].map((segment) => ({ ...segment, costApprox: 0, costKnown: true })),
        ...(models.length > 1 ? { models } : {}),
        name: options.sessionId ? `Composer ${options.sessionId}` : `Cursor export ${date.toISOString()}`,
        provider: 'Cursor sub',
        tokens: { cr: 0, cw: 0, in: 0, out: 0 },
        turns: sorted.length,
      }),
      source: {
        harnessKey: 'cursor',
        sourceSessionId: options.sessionId ?? null,
        ...(options.artifactPath === null ? {} : { artifactPath: options.artifactPath ?? '/fixture/a.csv' }),
      },
    };
  };

  const keyOf = (row: UsageRowWithOptionalSource, machine: UsageMachine = machineA) =>
    toSerializedMergeRow(row, machine).rowKey;
  const contentHashOf = (row: UsageRowWithOptionalSource) => toSerializedMergeRow(row, machineA).contentHash;
  const keysOf = (...turns: SourceTurn[]) => turns.map((turn) => turn.key).sort();

  const t1 = sourceTurn(0, 15);
  const t2 = sourceTurn(2, 15);
  const t3 = sourceTurn(4, 15);
  const t4 = sourceTurn(6, 15);
  const t9 = sourceTurn(50, 15);
  const exportE = rowOf([t1, t2]);
  const exportE3 = rowOf([t1, t2, t3]);
  const session = (turns: readonly SourceTurn[], sessionId = 'composer-1') => rowOf(turns, { date: at(0), sessionId });

  interface Holder {
    readonly row: UsageRowWithOptionalSource;
    readonly turns: readonly SourceTurn[];
  }

  const generations = (dbPath: string) => Effect.runPromise(queryUsageStoreGenerations({ dbPath }));

  /**
   * One declared pass: the holders' rows and `alsoEmitted` are imported first, so the result and the
   * generation deltas returned describe the decision alone; the declared pass then finds those rows unchanged.
   */
  const pass = async (
    dbPath: string,
    holders: readonly Holder[],
    options: {
      readonly alsoEmitted?: readonly UsageRowWithOptionalSource[];
      readonly keyVersion?: number;
      readonly machine?: UsageMachine;
      readonly supersededAt?: Date;
    } = {},
  ) => {
    const machine = options.machine ?? machineA;
    const emittedRows = [...holders.map((holder) => holder.row), ...(options.alsoEmitted ?? [])];
    const supersededAt = options.supersededAt ?? PASS_AT;
    await Effect.runPromise(importLocalRows({ dbPath, importedAt: supersededAt, machine, rows: emittedRows }));
    const before = await generations(dbPath);
    const { imported, ...result } = await Effect.runPromise(
      supersedeHeldSourceTurnRows({
        dbPath,
        emittedRows,
        harnessKey: 'cursor',
        heldTurns: { holders, keyVersion: options.keyVersion ?? 1, sessionLeadMs: 180_000 },
        machine,
        rows: emittedRows,
        supersededAt,
      }),
    );
    if (imported.inserted + imported.updated > 0) {
      throw new Error('the declared pass imported rows the helper had already imported');
    }
    const after = await generations(dbPath);
    return {
      fleetDelta: after.machineFleetGeneration - before.machineFleetGeneration,
      generationDelta: after.usageStoreGeneration - before.usageStoreGeneration,
      result,
    };
  };

  type DecisionCounts = Omit<SupersedeHeldSourceTurnRowsResult, 'imported'>;
  const counts = (overrides: Partial<DecisionCounts>): DecisionCounts => ({
    partiallyHeld: 0,
    reactivated: 0,
    recordsWritten: 0,
    skipped: 0,
    superseded: 0,
    supersededLegacy: 0,
    unmatched: 0,
    unverifiedHolders: 0,
    ...overrides,
  });

  const withRaw = async <Value>(dbPath: string, use: (db: import('bun:sqlite').Database) => Value) => {
    const { Database } = await import('bun:sqlite');
    const db = new Database(dbPath);
    try {
      return use(db);
    } finally {
      db.close();
    }
  };

  const readRaw = (dbPath: string, row: UsageRowWithOptionalSource, machine: UsageMachine = machineA) =>
    withRaw(
      dbPath,
      (db) =>
        db
          .query('SELECT content_hash, status, superseded_by, fleet_metadata_valid FROM usage_rows WHERE row_key = ?')
          .get(keyOf(row, machine)) as {
          content_hash: string;
          fleet_metadata_valid: number;
          status: string;
          superseded_by: string | null;
        } | null,
    );

  const readRecord = (dbPath: string, row: UsageRowWithOptionalSource) =>
    withRaw(
      dbPath,
      (db) =>
        db
          .query(
            'SELECT turn_key_version, row_content_hash, turn_count, turn_keys, recorded_at FROM usage_row_source_turns WHERE row_key = ?',
          )
          .get(keyOf(row)) as {
          recorded_at: string;
          row_content_hash: string;
          turn_count: number;
          turn_key_version: number;
          turn_keys: string;
        } | null,
    );

  const rowKeys = async (dbPath: string, statuses: ('active' | 'superseded')[] = ['active']) => {
    const result = await Effect.runPromise(queryReportRows({ dbPath, statuses }));
    if (result.skipped !== 0) {
      throw new Error(`expected every stored row to validate, ${result.skipped} skipped`);
    }
    return result.rows
      .map((row) => keyOf(row, { id: row.source.machineId ?? '', label: row.source.machineLabel ?? '' }))
      .sort();
  };

  const withStore = async (run: (dbPath: string) => Promise<void>) => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-held-turns-'));
    try {
      await run(usageStorePath(home));
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  };

  test('a recorded export row whose turns a session row now holds is superseded by it', async () => {
    await withStore(async (dbPath) => {
      const first = await pass(dbPath, [{ row: exportE, turns: [t1, t2] }]);
      const S = session([t1, t2]);
      const second = await pass(dbPath, [{ row: S, turns: [t1, t2] }]);

      expect(first.result).toEqual(counts({ recordsWritten: 1 }));
      expect(second.result).toEqual(counts({ recordsWritten: 1, superseded: 1 }));
      expect((await readRaw(dbPath, exportE))?.superseded_by).toBe(keyOf(S));
      expect(await rowKeys(dbPath)).toEqual([keyOf(S)]);
      expect(await rowKeys(dbPath, ['superseded'])).toEqual([keyOf(exportE)]);
      expect(second.generationDelta).toBe(1);
      expect(second.fleetDelta).toBe(1);
    });
  });

  test('a recorded row only partly held stays active and moves no generation', async () => {
    await withStore(async (dbPath) => {
      await pass(dbPath, [{ row: exportE, turns: [t1, t2] }]);
      const second = await pass(dbPath, [{ row: session([t1]), turns: [t1] }]);

      expect(second.result).toEqual(counts({ partiallyHeld: 1, recordsWritten: 1 }));
      expect((await readRaw(dbPath, exportE))?.status).toBe('active');
      expect(second.generationDelta).toBe(0);
    });
  });

  test('a row held by several holders names the holder of most of its turns, ties to the smallest key', async () => {
    await withStore(async (dbPath) => {
      await pass(dbPath, [{ row: exportE3, turns: [t1, t2, t3] }]);
      const S = session([t1, t2]);
      const E2 = rowOf([t3, t4]);
      const result = await pass(dbPath, [
        { row: S, turns: [t1, t2] },
        { row: E2, turns: [t3, t4] },
      ]);

      expect(result.result).toMatchObject({ superseded: 1 });
      expect((await readRaw(dbPath, exportE3))?.superseded_by).toBe(keyOf(S));
    });
    await withStore(async (dbPath) => {
      await pass(dbPath, [{ row: exportE, turns: [t1, t2] }]);
      const S = session([t1]);
      const E2 = rowOf([t2]);
      await pass(dbPath, [
        { row: S, turns: [t1] },
        { row: E2, turns: [t2] },
      ]);

      expect((await readRaw(dbPath, exportE))?.superseded_by).toBe([keyOf(S), keyOf(E2)].sort()[0]);
    });
  });

  test('a record whose row content changed is stale: the legacy rule decides, and other totals stay active', async () => {
    await withStore(async (dbPath) => {
      await pass(dbPath, [{ row: exportE, turns: [t1, t2] }]);
      const rebuilt = rowOf([sourceTurn(0, 30), sourceTurn(2, 30)]);
      expect(keyOf(rebuilt)).toBe(keyOf(exportE));
      await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [rebuilt] }));

      const second = await pass(dbPath, [{ row: session([t1, t2]), turns: [t1, t2] }]);

      expect(second.result).toEqual(counts({ recordsWritten: 1, unmatched: 1 }));
      expect((await readRaw(dbPath, exportE))?.status).toBe('active');
    });
  });

  test('a record of another key version is treated as absent: the legacy rule decides', async () => {
    await withStore(async (dbPath) => {
      await pass(dbPath, [{ row: exportE, turns: [t1, t2] }]);

      const second = await pass(dbPath, [{ row: session([t1, t2]), turns: [t1, t2] }], { keyVersion: 2 });

      expect(second.result).toEqual(counts({ recordsWritten: 2, superseded: 1, supersededLegacy: 1 }));
      expect((await readRecord(dbPath, exportE))?.turn_key_version).toBe(2);
    });
  });

  test('a legacy export row whose interval turns reproduce it exactly is superseded and recorded', async () => {
    await withStore(async (dbPath) => {
      await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [exportE] }));
      const activeHash = (await readRaw(dbPath, exportE))?.content_hash;
      const S = session([t1, t2]);

      const second = await pass(dbPath, [{ row: S, turns: [t1, t2] }]);
      const record = await readRecord(dbPath, exportE);

      expect(second.result).toEqual(counts({ recordsWritten: 2, superseded: 1, supersededLegacy: 1 }));
      expect((await readRaw(dbPath, exportE))?.superseded_by).toBe(keyOf(S));
      expect(record).toMatchObject({
        row_content_hash: activeHash,
        turn_count: 2,
        turn_key_version: 1,
        turn_keys: keysOf(t1, t2).join('\n'),
      });
      expect(activeHash).toBe(contentHashOf(exportE));
    });
  });

  const swappedA = sourceTurn(0, 15, 'gpt-5', { label: 'swap a', tokIn: 10, tokOut: 5 });
  const swappedB = sourceTurn(2, 15, 'claude-4', { label: 'swap b', tokIn: 12, tokOut: 3 });

  test.each([
    { name: 'one token count off by one', row: rowOf([{ ...t1, tokIn: t1.tokIn + 1 }, t2]) },
    { name: 'a call count off by one', row: { ...exportE, calls: 3 } },
    { name: 'costActual off by 1e-6', row: { ...exportE, costActual: (exportE.costActual ?? 0) + 1e-6 } },
    {
      name: 'a model swapped between two turns with equal totals',
      row: rowOf([
        { ...swappedA, model: 'claude-4' },
        { ...swappedB, model: 'gpt-5' },
      ]),
      held: [swappedA, swappedB],
    },
    { name: 'its first held turn 1 ms later', row: exportE, held: [sourceTurn(0, 15, 'gpt-5', { ms: 1 }), t2] },
  ])('a legacy export row with $name stays active', async ({ row, held }) => {
    await withStore(async (dbPath) => {
      await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [row] }));
      const turns = held ?? [t1, t2];

      const second = await pass(dbPath, [{ row: session(turns), turns }]);

      expect(second.result).toEqual(counts({ recordsWritten: 1, unmatched: 1 }));
      expect((await readRaw(dbPath, row))?.status).toBe('active');
    });
  });

  test('a legacy export row whose costActual differs by 1e-12 is superseded', async () => {
    await withStore(async (dbPath) => {
      const row = { ...exportE, costActual: (exportE.costActual ?? 0) + 1e-12 };
      await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [row] }));

      const second = await pass(dbPath, [{ row: session([t1, t2]), turns: [t1, t2] }]);

      expect(second.result).toMatchObject({ superseded: 1, supersededLegacy: 1 });
    });
  });

  test('a legacy export row is proved by the export-held turns of its interval when a session holds another', async () => {
    await withStore(async (dbPath) => {
      const legacy = rowOf([t1, t3]);
      await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [legacy] }));
      const E3 = rowOf([t1, t3], { artifactPath: '/fixture/b.csv' });

      const second = await pass(dbPath, [
        { row: E3, turns: [t1, t3] },
        { row: session([t2]), turns: [t2] },
      ]);

      expect(second.result).toMatchObject({ superseded: 1, supersededLegacy: 1 });
      expect((await readRaw(dbPath, legacy))?.superseded_by).toBe(keyOf(E3));
    });
  });

  test('a legacy session row built from export turns is superseded; one with database tokens never is', async () => {
    const early = sourceTurn(-2, 15);
    for (const artifactPath of ['/fixture/a.csv', null]) {
      await withStore(async (dbPath) => {
        const S0 = rowOf([early, t2], { artifactPath, date: at(0), sessionId: 'composer-0' });
        await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [S0] }));

        const second = await pass(dbPath, [{ row: rowOf([early, t2]), turns: [early, t2] }]);

        expect(second.result).toMatchObject(
          artifactPath === null ? { superseded: 0, unmatched: 1 } : { superseded: 1, supersededLegacy: 1 },
        );
        expect((await readRaw(dbPath, S0))?.status).toBe(artifactPath === null ? 'active' : 'superseded');
      });
    }
  });

  test('the turns of a holder the store does not hold as declared are not held', async () => {
    await withStore(async (dbPath) => {
      await pass(dbPath, [{ row: exportE, turns: [t1, t2] }]);
      const S = session([t1, t2]);

      const { imported: _imported, ...result } = await Effect.runPromise(
        supersedeHeldSourceTurnRows({
          dbPath,
          emittedRows: [S],
          harnessKey: 'cursor',
          heldTurns: { holders: [{ row: S, turns: [t1, t2] }], keyVersion: 1, sessionLeadMs: 180_000 },
          machine: machineA,
          rows: [],
          supersededAt: PASS_AT,
        }),
      );

      expect(result).toEqual(counts({ unmatched: 1, unverifiedHolders: 1 }));
      expect((await readRaw(dbPath, exportE))?.status).toBe('active');
    });
  });

  test('a declaration with a turn under two holders, or a holder above the bound, is refused and writes nothing', async () => {
    await withStore(async (dbPath) => {
      await pass(dbPath, [{ row: exportE, turns: [t1, t2] }]);
      const S = session([t1, t2]);
      await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [S] }));
      const snapshot = () =>
        withRaw(dbPath, (db) =>
          JSON.stringify([
            db.query('SELECT row_key, content_hash, status FROM usage_rows ORDER BY row_key').all(),
            db.query('SELECT * FROM usage_row_source_turns ORDER BY row_key').all(),
          ]),
        );
      const before = await snapshot();
      const oversized = Array.from({ length: MAX_SOURCE_TURNS_PER_ROW + 1 }, (_, index) =>
        sourceTurn(0, 15, 'gpt-5', { label: `oversized ${index}` }),
      );
      const refuse = (holders: readonly Holder[]) =>
        Effect.runPromise(
          supersedeHeldSourceTurnRows({
            dbPath,
            emittedRows: holders.map((holder) => holder.row),
            harnessKey: 'cursor',
            heldTurns: { holders, keyVersion: 1, sessionLeadMs: 180_000 },
            machine: machineA,
            rows: holders.map((holder) => holder.row),
          }).pipe(Effect.flip),
        );

      const duplicated = await refuse([
        { row: S, turns: [t1, t2] },
        { row: rowOf([t2]), turns: [t2] },
      ]);
      const tooLarge = await refuse([{ row: S, turns: oversized }]);

      expect(duplicated.reason).toBe('invalid-input');
      expect(tooLarge.reason).toBe('invalid-input');
      expect(await snapshot()).toBe(before);
    });
  });

  test('portable, other-harness, emitted, retired and superseded rows are never candidates', async () => {
    await withStore(async (dbPath) => {
      const X = rowOf([t1, t2], { artifactPath: '/fixture/x.csv' });
      const Y = rowOf([t1, t2], { artifactPath: '/fixture/y.csv' });
      const retired = rowOf([t1, t2], { artifactPath: '/fixture/retired.csv' });
      const codex = { ...exportE, harness: 'Codex', source: { harnessKey: 'codex', sourceSessionId: null } };
      await pass(dbPath, [{ row: X, turns: [t1, t2] }]);
      await pass(dbPath, [{ row: Y, turns: [t1, t2] }]);
      expect((await readRaw(dbPath, X))?.status).toBe('superseded');
      await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [codex, retired] }));
      await withRaw(dbPath, (db) =>
        db.query("UPDATE usage_rows SET status = 'deleted' WHERE row_key = ?").run(keyOf(retired)),
      );
      await Effect.runPromise(
        importPeerMergeBundle({ bundle: makeBundle(machineB, [exportE]), dbPath, localMachineId: machineA.id }),
      );

      const final = await pass(dbPath, [{ row: session([t1, t2]), turns: [t1, t2] }], { alsoEmitted: [exportE, Y] });

      expect(final.result).toEqual(counts({ recordsWritten: 1 }));
      expect((await readRaw(dbPath, exportE, machineB))?.status).toBe('active');
      expect((await readRaw(dbPath, codex))?.status).toBe('active');
      expect((await readRaw(dbPath, exportE))?.status).toBe('active');
      expect((await readRaw(dbPath, retired))?.status).toBe('deleted');
      expect((await readRaw(dbPath, X))?.status).toBe('superseded');
      expect(final.generationDelta).toBe(0);
    });
  });

  test('an identical pass writes no record, supersedes nothing and moves no generation', async () => {
    await withStore(async (dbPath) => {
      await pass(dbPath, [{ row: exportE, turns: [t1, t2] }]);
      await pass(dbPath, [{ row: session([t1, t2]), turns: [t1, t2] }]);
      const recordedAt = (await readRecord(dbPath, session([t1, t2])))?.recorded_at;

      const again = await pass(dbPath, [{ row: session([t1, t2]), turns: [t1, t2] }], {
        supersededAt: new Date('2026-07-30T13:00:00.000Z'),
      });

      expect(again.result).toEqual(counts({}));
      expect((await readRecord(dbPath, session([t1, t2])))?.recorded_at).toBe(recordedAt);
      expect(again.generationDelta).toBe(0);
      expect(again.fleetDelta).toBe(0);
    });
  });

  test('a corrupt record is skipped: its row stays active and the legacy rule is not tried', async () => {
    await withStore(async (dbPath) => {
      await pass(dbPath, [{ row: exportE, turns: [t1, t2] }]);
      await withRaw(dbPath, (db) =>
        db.query("UPDATE usage_row_source_turns SET turn_keys = 'xyz' WHERE row_key = ?").run(keyOf(exportE)),
      );

      const second = await pass(dbPath, [{ row: session([t1, t2]), turns: [t1, t2] }]);

      expect(second.result).toEqual(counts({ recordsWritten: 1, skipped: 1 }));
      expect((await readRaw(dbPath, exportE))?.status).toBe('active');
    });
  });

  test('a supersession and a reactivation travel in merge bundles; the peer keeps no pointer', async () => {
    await withStore(async (dbPath) => {
      const peerHome = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-held-turns-peer-'));
      try {
        const peerDbPath = usageStorePath(peerHome);
        const importOnPeer = async () => {
          const bundle = await Effect.runPromise(exportLocalMergeBundle({ dbPath, machine: machineA }));
          const preview = await Effect.runPromise(
            previewPeerMergeBundle({ bundle, dbPath: peerDbPath, localMachineId: machineB.id }),
          );
          const imported = await Effect.runPromise(
            confirmPeerMergeBundle({
              bundle,
              confirmationToken: preview.confirmationToken,
              dbPath: peerDbPath,
              localMachineId: machineB.id,
            }),
          );
          return { imported, preview };
        };
        await pass(dbPath, [{ row: exportE3, turns: [t1, t2, t3] }]);
        await importOnPeer();
        await pass(dbPath, [{ row: session([t1, t2, t3]), turns: [t1, t2, t3] }]);

        const superseded = await importOnPeer();

        expect(superseded.preview).toMatchObject({ superseded: 1 });
        expect(superseded.imported).toMatchObject({ superseded: 1 });
        expect(await rowKeys(peerDbPath)).toEqual([keyOf(session([t1, t2, t3]))]);
        expect((await readRaw(peerDbPath, exportE3))?.superseded_by).toBeNull();

        await pass(dbPath, [{ row: session([t1, t3]), turns: [t1, t3] }]);
        await importOnPeer();

        expect(await rowKeys(peerDbPath)).toEqual([keyOf(exportE3), keyOf(session([t1, t3]))].sort());
      } finally {
        rmSync(peerHome, { force: true, recursive: true });
      }
    });
  });

  test('ADR 0098 leaves a row with a record of the declared version to its record', async () => {
    const E2 = rowOf([t1, t2, t3], { artifactPath: '/fixture/b.csv' });
    const reproduce = (dbPath: string, sourceTurnKeyVersion?: number) =>
      Effect.runPromise(
        supersedeReproducedLocalRows({
          dbPath,
          harnessKey: 'cursor',
          machine: machineA,
          pairs: [{ row: exportE, supersededBy: E2 }],
          ...(sourceTurnKeyVersion === undefined ? {} : { sourceTurnKeyVersion }),
          supersededAt: PASS_AT,
        }),
      );
    const cases = [
      { recorded: true, version: 1, expected: { superseded: 0, unmatched: 1 } },
      { recorded: false, version: 1, expected: { superseded: 1, unmatched: 0 } },
      { recorded: true, version: 2, expected: { superseded: 1, unmatched: 0 } },
      { recorded: true, version: undefined, expected: { superseded: 1, unmatched: 0 } },
    ];
    for (const { recorded, version, expected } of cases) {
      await withStore(async (dbPath) => {
        if (recorded) {
          await pass(dbPath, [{ row: exportE, turns: [t1, t2] }]);
        } else {
          await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [exportE] }));
        }
        await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [E2] }));

        expect(await reproduce(dbPath, version)).toEqual({ skipped: 0, ...expected });
        expect((await readRaw(dbPath, exportE))?.status).toBe(expected.superseded ? 'superseded' : 'active');
      });
    }
  });

  test('a superseded row is reactivated when a narrower pass leaves one of its turns counted nowhere', async () => {
    for (const recorded of [true, false]) {
      await withStore(async (dbPath) => {
        if (recorded) {
          await pass(dbPath, [{ row: exportE3, turns: [t1, t2, t3] }]);
        } else {
          await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [exportE3] }));
        }
        const activeHash = (await readRaw(dbPath, exportE3))?.content_hash;
        const second = await pass(dbPath, [{ row: session([t1, t2, t3]), turns: [t1, t2, t3] }]);
        expect(second.result).toMatchObject({ superseded: 1, supersededLegacy: recorded ? 0 : 1 });

        const third = await pass(dbPath, [{ row: session([t1, t3]), turns: [t1, t3] }]);
        const fourth = await pass(dbPath, [{ row: session([t1, t3]), turns: [t1, t3] }]);

        expect(third.result).toEqual(counts({ reactivated: 1, recordsWritten: 1 }));
        expect(third.generationDelta).toBe(1);
        expect(await readRaw(dbPath, exportE3)).toEqual({
          content_hash: activeHash ?? '',
          fleet_metadata_valid: 1,
          status: 'active',
          superseded_by: null,
        });
        expect(fourth.result).toEqual(counts({ partiallyHeld: 1 }));
        expect(fourth.generationDelta).toBe(0);
      });
    }
  });

  test('of two superseded rows that recorded the same lost turn, only the smaller key is reactivated', async () => {
    await withStore(async (dbPath) => {
      const E3b = rowOf([t1, t2, t3], { artifactPath: '/fixture/b.csv' });
      await pass(dbPath, [{ row: exportE3, turns: [t1, t2, t3] }]);
      await pass(dbPath, [{ row: E3b, turns: [t1, t2, t3] }]);
      await pass(dbPath, [{ row: session([t1, t2, t3]), turns: [t1, t2, t3] }]);
      expect(await rowKeys(dbPath, ['superseded'])).toEqual([keyOf(exportE3), keyOf(E3b)].sort());

      const third = await pass(dbPath, [{ row: session([t1, t3]), turns: [t1, t3] }]);

      expect(third.result).toMatchObject({ reactivated: 1 });
      const smaller = [keyOf(exportE3), keyOf(E3b)].sort()[0] ?? '';
      expect((await rowKeys(dbPath)).filter((key) => key !== keyOf(session([t1, t3])))).toEqual([smaller]);
    });
  });

  test('a superseded composer that comes back without usage is reactivated when its turns count nowhere', async () => {
    await withStore(async (dbPath) => {
      const A = session([t1], 'composer-a');
      const holderE = rowOf([t1]);
      await pass(dbPath, [{ row: A, turns: [t1] }]);
      await pass(dbPath, [{ row: holderE, turns: [t1] }]);
      expect((await readRaw(dbPath, A))?.status).toBe('superseded');
      const rebuiltE = rowOf([sourceTurn(0, 30)]);
      expect(keyOf(rebuiltE)).toBe(keyOf(holderE));
      await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [rebuiltE] }));
      const unavailableA: UsageRowWithOptionalSource = {
        ...normalizeUsageRow({
          calls: 0,
          cost: actualCost(null),
          date: new Date(at(0)),
          endDate: new Date(at(1)),
          harness: 'Cursor',
          model: 'usage unavailable',
          name: 'Composer composer-a',
          provider: 'Cursor sub',
          tokens: { cr: 0, cw: 0, in: 0, out: 0 },
          turns: 1,
          usageUnavailable: true,
        }),
        source: { harnessKey: 'cursor', sourceSessionId: 'composer-a' },
      };
      expect(keyOf(unavailableA)).toBe(keyOf(A));

      const third = await pass(dbPath, [], { alsoEmitted: [unavailableA] });

      expect(third.result).toEqual(counts({ reactivated: 1, unmatched: 1 }));
      expect(await readRaw(dbPath, A)).toMatchObject({ content_hash: contentHashOf(A), status: 'active' });
    });
  });

  test('a superseded row is reactivated after the machine was renamed', async () => {
    await withStore(async (dbPath) => {
      const renamed = { id: machineA.id, label: `${machineA.label} renamed` };
      await pass(dbPath, [{ row: exportE3, turns: [t1, t2, t3] }]);
      await pass(dbPath, [{ row: session([t1, t2, t3]), turns: [t1, t2, t3] }]);
      expect((await readRaw(dbPath, exportE3))?.status).toBe('superseded');
      await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine: renamed }));

      const third = await pass(dbPath, [{ row: session([t1, t3]), turns: [t1, t3] }], { machine: renamed });

      expect(third.result).toEqual(counts({ reactivated: 1, recordsWritten: 1 }));
      expect((await readRaw(dbPath, exportE3))?.status).toBe('active');
    });
  });

  test('renaming the machine leaves a stale record stale: the legacy rule still decides its row', async () => {
    await withStore(async (dbPath) => {
      const renamed = { id: machineA.id, label: `${machineA.label} renamed` };
      await pass(dbPath, [{ row: exportE, turns: [t1, t2] }]);
      const rebuilt = rowOf([sourceTurn(0, 30), sourceTurn(2, 30)]);
      expect(keyOf(rebuilt)).toBe(keyOf(exportE));
      await Effect.runPromise(importLocalRows({ dbPath, machine: machineA, rows: [rebuilt] }));
      await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine: renamed }));

      const record = await readRecord(dbPath, exportE);
      expect(record?.row_content_hash).toBe(contentHashOf(exportE));
      expect(record?.row_content_hash).not.toBe((await readRaw(dbPath, exportE))?.content_hash);

      const second = await pass(dbPath, [{ row: session([t1, t2]), turns: [t1, t2] }], { machine: renamed });

      expect(second.result).toEqual(counts({ recordsWritten: 1, unmatched: 1 }));
      expect((await readRaw(dbPath, exportE))?.status).toBe('active');
    });
  });

  test('a superseded row stays superseded while its turns are still counted in an active row', async () => {
    await withStore(async (dbPath) => {
      await pass(dbPath, [{ row: exportE, turns: [t1, t2] }]);
      await pass(dbPath, [{ row: session([t1, t2]), turns: [t1, t2] }]);

      const third = await pass(dbPath, [{ row: rowOf([t9]), turns: [t9] }]);

      expect(third.result).toEqual(counts({ recordsWritten: 1, unmatched: 1 }));
      expect((await readRaw(dbPath, exportE))?.status).toBe('superseded');
    });
    await withStore(async (dbPath) => {
      await pass(dbPath, [{ row: exportE, turns: [t1, t2] }]);
      await pass(dbPath, [{ row: session([t1, t2]), turns: [t1, t2] }]);
      const databaseTokens = rowOf([sourceTurn(0, 99)], { artifactPath: null, date: at(0), sessionId: 'composer-1' });
      expect(keyOf(databaseTokens)).toBe(keyOf(session([t1, t2])));

      const third = await pass(dbPath, [], { alsoEmitted: [databaseTokens] });
      // The composer leaves the database; Cursor never retires its row, so its measure still counts.
      const fourth = await pass(dbPath, []);

      expect((await readRaw(dbPath, exportE))?.status).toBe('superseded');
      expect((await readRaw(dbPath, databaseTokens))?.status).toBe('active');
      expect(fourth.result).toEqual(counts({ unmatched: 1 }));
      expect(fourth.generationDelta).toBe(0);
      // The import that rewrote the composer already moved its record, in its own transaction.
      expect(third.result).toEqual(counts({}));
      expect((await readRecord(dbPath, databaseTokens))?.row_content_hash).toBe(contentHashOf(databaseTokens));
    });
  });

  const activeTokens = (dbPath: string) =>
    withRaw(
      dbPath,
      (db) =>
        (
          db.query("SELECT COALESCE(SUM(token_total), 0) AS total FROM usage_rows WHERE status = 'active'").get() as {
            total: number;
          }
        ).total,
    );

  /** One declared pass as the engine runs it: the import of the emitted rows and the decision, one store operation. */
  const declaredPass = (
    dbPath: string,
    holders: readonly Holder[],
    alsoEmitted: readonly UsageRowWithOptionalSource[] = [],
  ) => {
    const rows = [...holders.map((holder) => holder.row), ...alsoEmitted];
    return supersedeHeldSourceTurnRows({
      dbPath,
      emittedRows: rows,
      harnessKey: 'cursor',
      heldTurns: { holders, keyVersion: 1, sessionLeadMs: 180_000 },
      machine: machineA,
      rows,
      supersededAt: PASS_AT,
    });
  };

  /** Every row, status and record the store holds, `recorded_at` left out. */
  const storeState = (dbPath: string) =>
    withRaw(dbPath, (db) =>
      JSON.stringify([
        db
          .query('SELECT row_key, content_hash, status, superseded_by, row_json FROM usage_rows ORDER BY row_key')
          .all(),
        db
          .query(
            'SELECT row_key, turn_key_version, row_content_hash, turn_keys, coverage_only FROM usage_row_source_turns ORDER BY row_key',
          )
          .all(),
      ]),
    );

  /** C's database measure: no export artifact, `tokens` tokens. */
  const databaseMeasure = (tokens: number) =>
    rowOf([sourceTurn(0, tokens, 'gpt-5', { label: 'database measure' })], {
      artifactPath: null,
      date: at(0),
      sessionId: 'composer-1',
    });

  for (const { first, name, rebuilt } of [
    { first: [t1, t2], name: 'the export narrows to one of its two turns', rebuilt: [t2] },
    { first: [t1], name: 'the export is replaced by another turn', rebuilt: [sourceTurn(2, 30)] },
  ]) {
    test(`a declared pass that fails inside its transaction leaves the store as it was (${name})`, async () => {
      await withStore(async (dbPath) => {
        const firstTokens = first.length * 15;
        await Effect.runPromise(declaredPass(dbPath, [{ row: rowOf(first), turns: first }]));
        await Effect.runPromise(declaredPass(dbPath, [{ row: session(first), turns: first }]));
        expect((await readRaw(dbPath, rowOf(first)))?.status).toBe('superseded');
        const before = await storeState(dbPath);
        // The pass that rebuilds C from other turns fails once its rows are written: the store refuses the record.
        await withRaw(dbPath, (db) =>
          db.exec(`
            CREATE TRIGGER refuse_source_turn_records BEFORE INSERT ON usage_row_source_turns
            BEGIN
              SELECT RAISE(ABORT, 'source turn record refused');
            END;
          `),
        );

        const failure = await Effect.runPromise(
          declaredPass(dbPath, [{ row: session(rebuilt), turns: rebuilt }]).pipe(Effect.flip),
        );
        await withRaw(dbPath, (db) => db.exec('DROP TRIGGER refuse_source_turn_records'));

        expect(failure.reason).toBe('storage-failure');
        expect(await storeState(dbPath)).toBe(before);
        expect(await activeTokens(dbPath)).toBe(firstTokens);

        // The next pass cannot read the export: C falls back to its database measure, which keeps the turns
        // its replaced content held counted, and the superseded export row stays superseded.
        await Effect.runPromise(
          importLocalRows({ dbPath, importedAt: PASS_AT, machine: machineA, rows: [databaseMeasure(99)] }),
        );

        expect((await readRaw(dbPath, rowOf(first)))?.status).toBe('superseded');
        expect(await readRecord(dbPath, databaseMeasure(99))).toMatchObject({
          row_content_hash: contentHashOf(databaseMeasure(99)),
          turn_keys: keysOf(...first).join('\n'),
        });
        expect(await activeTokens(dbPath)).toBe(99);
      });
    });
  }

  /**
   * C goes over the holder bound and the collector leaves it out of the declaration (expressed here as a row
   * emitted without being declared): its stored record names the content it had, so it is stale and proves
   * nothing, and the superseded export row whose turns it recorded is reactivated next to it.
   */
  const leaveComposerUndeclared = async (dbPath: string) => {
    const exportE12 = rowOf([t1, t2]);
    await Effect.runPromise(declaredPass(dbPath, [{ row: exportE12, turns: [t1, t2] }]));
    await Effect.runPromise(declaredPass(dbPath, [{ row: session([t1, t2]), turns: [t1, t2] }]));
    const supersededBefore = (await readRaw(dbPath, exportE12))?.status === 'superseded';
    const undeclared = session([t1, t2, t3]);
    const third = await Effect.runPromise(declaredPass(dbPath, [], [undeclared]));
    return { exportE12, supersededBefore, third, undeclared };
  };

  test('a composer left out of the declaration brings back the export row of its recorded turns: a duplicate, never a loss', async () => {
    await withStore(async (dbPath) => {
      const { exportE12, supersededBefore, third, undeclared } = await leaveComposerUndeclared(dbPath);

      expect(supersededBefore).toBe(true);

      expect(third).toMatchObject({ reactivated: 1, superseded: 0 });
      // 75 = C's 45 (three turns) and the reactivated export row's 30 (two of them): nothing counts nowhere.
      expect(await activeTokens(dbPath)).toBe(75);

      const fourth = await Effect.runPromise(declaredPass(dbPath, [], [undeclared]));

      expect(fourth).toMatchObject({ reactivated: 0, superseded: 0, unmatched: 1 });
      expect((await readRaw(dbPath, exportE12))?.status).toBe('active');
      expect(await activeTokens(dbPath)).toBe(75);
    });
  });

  test("a stale record does not move to a composer's database measure", async () => {
    await withStore(async (dbPath) => {
      expect((await leaveComposerUndeclared(dbPath)).supersededBefore).toBe(true);

      // The export cannot be read: C falls back to its database measure. Its record named content the import
      // did not replace (C held two turns, then three), so it stays as it was and keeps nothing counted.
      await Effect.runPromise(
        importLocalRows({ dbPath, importedAt: PASS_AT, machine: machineA, rows: [databaseMeasure(99)] }),
      );

      expect(await readRecord(dbPath, databaseMeasure(99))).toMatchObject({
        row_content_hash: contentHashOf(session([t1, t2])),
      });
      const next = await Effect.runPromise(declaredPass(dbPath, [], [databaseMeasure(99)]));
      expect(next).toMatchObject({ reactivated: 0, superseded: 0, unmatched: 1 });
      expect(await activeTokens(dbPath)).toBe(129);
    });
  });

  let current: import('bun:sqlite').Database | null = null;
  /** Refuses the commit of the store operation under way: its transaction fails after every statement ran. */
  let refuseCommit = false;
  const route = <A>(_dbPath: string, use: (db: SqliteDatabase) => Effect.Effect<A, UsageStoreError>) => {
    if (current === null) {
      throw new Error('no sequence store is open');
    }
    const tracked = createTrackedSqliteDatabase(current as unknown as RawSqliteDatabase);
    const db: SqliteDatabase = {
      clearStatements: () => tracked.clearStatements(),
      close: (throwOnError) => tracked.close(throwOnError),
      exec: (sql) => {
        if (refuseCommit && sql === 'COMMIT') {
          throw new Error('the commit was refused');
        }
        return tracked.exec(sql);
      },
      get inTransaction() {
        return tracked.inTransaction;
      },
      query: (sql) => tracked.query(sql),
    };
    return use(db).pipe(Effect.ensuring(Effect.sync(() => tracked.clearStatements())));
  };

  /**
   * One import may hold several rows for one key. What it does to that key's source turn record is what
   * importing the same rows one at a time, in the same order, does: every sequence of one to three rewrites of
   * C, each a database measure or an export-backed row, from C stored with a valid record that decides on its
   * export-backed content, a valid record that decides on a database measure, or a valid coverage-only record.
   */
  describe('several rewrites of one composer in one import', () => {
    const rewrites = {
      'database measure 77': databaseMeasure(77),
      'database measure 99': databaseMeasure(99),
      'export-backed T1': session([t1]),
      'export-backed T2': session([t2]),
    } as const;
    type RewriteName = keyof typeof rewrites;
    const names = Object.keys(rewrites) as RewriteName[];
    const sequences: RewriteName[][] = [];
    const extend = (prefix: RewriteName[]) => {
      if (prefix.length > 0) {
        sequences.push(prefix);
      }
      if (prefix.length < 3) {
        for (const name of names) {
          extend([...prefix, name]);
        }
      }
    };
    extend([]);

    /** C's row and record, `recorded_at` left out. */
    const composerState = (db: import('bun:sqlite').Database) => ({
      record: db
        .query(
          'SELECT row_key, turn_key_version, row_content_hash, turn_count, turn_keys, coverage_only FROM usage_row_source_turns WHERE row_key = ?',
        )
        .get(keyOf(session([t1, t2]))),
      row: db
        .query('SELECT row_key, content_hash, status, superseded_by, row_json FROM usage_rows WHERE row_key = ?')
        .get(keyOf(session([t1, t2]))),
    });

    // Every case runs on in-memory copies of a store built once: what the table pins is the rows and records
    // the store holds after the import, and a store file per case only added migrations and a disk sync at
    // every connection close, which is where the cases stalled.
    const REWRITES_DB_PATH = '/fixture/held-source-turn-rewrites.sqlite';
    /**
     * The shared route, then the check that the operation committed: a copy is never closed between
     * operations, so an operation left inside its transaction would otherwise be read on its own connection,
     * where a file store's close would have rolled it back.
     */
    const committedRoute = <A>(dbPath: string, use: (db: SqliteDatabase) => Effect.Effect<A, UsageStoreError>) =>
      route(dbPath, use).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            if (current?.inTransaction !== false) {
              throw new Error('a store operation ended inside its transaction');
            }
          }),
        ),
      );
    /** Runs `use` on a copy of `image` that the store's reader and writer of `REWRITES_DB_PATH` reach. */
    const onCopy = async <Value>(image: Uint8Array, use: (db: import('bun:sqlite').Database) => Promise<Value>) => {
      const { Database } = await import('bun:sqlite');
      const copy = Database.deserialize(image);
      copy.exec('PRAGMA foreign_keys = ON');
      current = copy;
      const dispose = setUsageStoreConnectionsForTesting(REWRITES_DB_PATH, {
        withUsageStoreReader: committedRoute,
        withUsageStoreWriter: committedRoute,
      });
      try {
        return await use(copy);
      } finally {
        dispose();
        current = null;
        copy.close();
      }
    };

    const measuredTurn = sourceTurn(0, 77, 'gpt-5', { label: 'database measure' });
    const storeDecidingExportRecord = (dbPath: string) =>
      Effect.runPromise(declaredPass(dbPath, [{ row: session([t1, t2]), turns: [t1, t2] }]));
    /** The valid records C may be stored with: `prepare` stores C with it, `expected` is the record it leaves. */
    const starts = {
      'a coverage-only record on a database measure': {
        expected: {
          coverage_only: 1,
          row_content_hash: contentHashOf(databaseMeasure(77)),
          turn_keys: keysOf(t1, t2).join('\n'),
        },
        prepare: async (dbPath: string) => {
          await storeDecidingExportRecord(dbPath);
          await Effect.runPromise(
            importLocalRows({ dbPath, importedAt: PASS_AT, machine: machineA, rows: [databaseMeasure(77)] }),
          );
        },
      },
      'a deciding record on a database measure': {
        expected: {
          coverage_only: 0,
          row_content_hash: contentHashOf(databaseMeasure(77)),
          turn_keys: keysOf(measuredTurn).join('\n'),
        },
        prepare: async (dbPath: string) => {
          await Effect.runPromise(declaredPass(dbPath, [{ row: databaseMeasure(77), turns: [measuredTurn] }]));
        },
      },
      'a deciding record on export-backed content': {
        expected: {
          coverage_only: 0,
          row_content_hash: contentHashOf(session([t1, t2])),
          turn_keys: keysOf(t1, t2).join('\n'),
        },
        prepare: storeDecidingExportRecord,
      },
    } as const;
    type StartName = keyof typeof starts;
    const startNames = Object.keys(starts) as StartName[];

    /** Each start's store image: one real store migrated once, then each start prepared on a copy of it. */
    const buildStartImages = async () => {
      const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-held-turn-rewrites-'));
      const { Database } = await import('bun:sqlite');
      try {
        const realPath = usageStorePath(home);
        await Effect.runPromise(initializeUsageStore({ dbPath: realPath }));
        // A WAL image cannot be written in memory: the disposable copy goes back to a rollback journal first.
        const initial = new Database(realPath);
        let migrated: Uint8Array;
        try {
          initial.exec('PRAGMA journal_mode = DELETE');
          migrated = initial.serialize();
        } finally {
          initial.close();
        }
        const images = new Map<StartName, Uint8Array>();
        for (const startName of startNames) {
          images.set(
            startName,
            await onCopy(migrated, async (db) => {
              await starts[startName].prepare(REWRITES_DB_PATH);
              return db.serialize();
            }),
          );
        }
        return images;
      } finally {
        rmSync(home, { force: true, recursive: true });
      }
    };
    // Built by the first case that needs it, not in a hook: the file's `bun:test` import has no `beforeAll`.
    let startImages: Promise<Map<StartName, Uint8Array>> | undefined;
    const startImage = async (startName: StartName) => {
      startImages ??= buildStartImages();
      const image = (await startImages).get(startName);
      if (image === undefined) {
        throw new Error(`no store image for the start ${startName}`);
      }
      return image;
    };

    test('every rewrite is a row of C', () => {
      for (const rewrite of Object.values(rewrites)) {
        expect(keyOf(rewrite)).toBe(keyOf(session([t1, t2])));
      }
    });

    test.each(
      startNames.flatMap((startName) =>
        sequences.map((sequence) => [startName, sequence.join(', '), sequence] as const),
      ),
    )('from %s, one import of %s equals one import per row', async (startName, _label, sequence) => {
      const start = starts[startName];
      const image = await startImage(startName);
      const rows = sequence.map((name) => rewrites[name]);
      const startRecords: unknown[] = [];
      const dbPath = REWRITES_DB_PATH;
      let together: ReturnType<typeof composerState> | undefined;
      await onCopy(image, async (db) => {
        startRecords.push(composerState(db).record);
        await Effect.runPromise(importLocalRows({ dbPath, importedAt: PASS_AT, machine: machineA, rows }));
        together = composerState(db);
      });
      let oneAtATime: ReturnType<typeof composerState> | undefined;
      await onCopy(image, async (db) => {
        startRecords.push(composerState(db).record);
        for (const row of rows) {
          await Effect.runPromise(importLocalRows({ dbPath, importedAt: PASS_AT, machine: machineA, rows: [row] }));
        }
        oneAtATime = composerState(db);
      });

      for (const record of startRecords) {
        expect(record).toMatchObject(start.expected);
      }
      expect(oneAtATime?.record).not.toBeNull();
      expect(together).toEqual(oneAtATime);
    });
  });

  test('a composer whose turn moved to another composer is superseded although its import kept it', async () => {
    await withStore(async (dbPath) => {
      const first = session([t1], 'composer-a');
      const closer = session([t1], 'composer-b');
      await pass(dbPath, [{ row: first, turns: [t1] }]);
      const unavailableFirst: UsageRowWithOptionalSource = {
        ...normalizeUsageRow({
          calls: 0,
          cost: actualCost(null),
          date: new Date(at(0)),
          endDate: new Date(at(1)),
          harness: 'Cursor',
          model: 'usage unavailable',
          name: 'Composer composer-a',
          provider: 'Cursor sub',
          tokens: { cr: 0, cw: 0, in: 0, out: 0 },
          turns: 1,
          usageUnavailable: true,
        }),
        source: { harnessKey: 'cursor', sourceSessionId: 'composer-a' },
      };
      expect(keyOf(unavailableFirst)).toBe(keyOf(first));

      // A closer composer takes the turn; the first comes back without usage, and the import keeps its stored form.
      const second = await pass(dbPath, [{ row: closer, turns: [t1] }], { alsoEmitted: [unavailableFirst] });

      expect(second.result).toEqual(counts({ recordsWritten: 1, superseded: 1 }));
      expect(await readRaw(dbPath, first)).toMatchObject({ status: 'superseded', superseded_by: keyOf(closer) });
      expect(await activeTokens(dbPath)).toBe(15);

      const third = await pass(dbPath, [{ row: closer, turns: [t1] }], { alsoEmitted: [unavailableFirst] });
      expect(third.result).toEqual(counts({}));
      expect(await activeTokens(dbPath)).toBe(15);

      // The closer composer leaves the database; Cursor never retires its row, so the turn stays counted there.
      const fourth = await pass(dbPath, [], { alsoEmitted: [unavailableFirst] });
      expect(fourth.result).toEqual(counts({ unmatched: 1 }));
      expect((await readRaw(dbPath, first))?.status).toBe('superseded');
      expect(await activeTokens(dbPath)).toBe(15);
    });
  });

  /**
   * Every pass sequence over one composer C and two of its export turns, T1 then T2 (ADR 0100). Each distinct
   * store state is expanded once with every step until no new state appears, so every sequence of any length
   * is a path of the explored graph, and every invariant is checked after every step. A pass reads an export
   * that holds both turns, only T2 (the export narrowed), neither, fails to read, or is not configured; C is
   * in the Cursor database, gone, or there with its usage unavailable. C's database measure counts T1 and T2
   * and, in one world, one request U that no export holds. A pass with a declaration is one store operation,
   * as the engine runs it, and may fail inside that operation's transaction (its commit is refused): the store
   * must then be exactly as it was. The machine is renamed at most once.
   *
   * Where the model departs from "every request ever collected": a request counts while the latest content
   * stored under some key measures it. When the export narrows to T2 while C is in the database, the
   * collector itself rebuilds C from T2 alone, so T1 leaves C's row by the export's authority; T1 still
   * counts when an export row holding it was ever stored. Likewise U counts while C's latest stored content is
   * its database measure. A database measure is never decided (the store cannot split it), so a turn it
   * counts may also count in an export row: that is ADR 0100's residual, and it covers the world where the
   * measure is exactly T1 and T2. The model's database measure always counts C's turns: a world where
   * Cursor's database tokens miss one is the risk ADR 0100 accepts, and it is not pinned here.
   */
  describe('every pass sequence of one composer and two export turns', () => {
    type ExportState = 'both' | 'fails' | 'lacks' | 'none' | 'second';
    type ComposerState = 'gone' | 'in' | 'unavailable';
    interface PassStep {
      readonly composer: ComposerState;
      readonly export: ExportState;
      readonly failing?: true;
      readonly kind: 'pass';
    }
    type Step = PassStep | { readonly kind: 'rename' };
    /** What the import last stored under C's key: the content the collector built, not its status. */
    type Content = 'both' | 'database' | 'second' | 'unavailable';
    type RowName = 'composer' | 'exportBoth' | 'exportSecond';
    type Request = 'T1' | 'T2' | 'U';
    type Status = 'active' | 'superseded';
    interface Model {
      readonly composer?: Content;
      /** Whether each export row was ever stored; its content never changes. */
      readonly exportBoth?: true;
      readonly exportSecond?: true;
      readonly renamed: boolean;
    }
    interface Observed {
      /** Each stored row's `source_fingerprint`: its content, whatever its status or machine label. */
      readonly fingerprints: Partial<Record<RowName, string>>;
      readonly key: string;
      readonly statuses: Partial<Record<RowName, Status>>;
    }
    interface Node {
      readonly model: Model;
      readonly observed: Observed;
      readonly path: readonly string[];
      readonly snapshot: Uint8Array;
    }

    const ROWS: readonly RowName[] = ['composer', 'exportBoth', 'exportSecond'];
    const T1 = sourceTurn(1, 15);
    const T2 = sourceTurn(3, 15);
    const BOTH_TURNS = [T1, T2];
    const SECOND_TURN = [T2];
    const U_TOKENS = 30;
    const composerBoth = session(BOTH_TURNS);
    const composerSecond = session(SECOND_TURN);
    const exportBoth = rowOf(BOTH_TURNS);
    const exportSecond = rowOf(SECOND_TURN);
    const databaseC = (tokens: number) =>
      rowOf([sourceTurn(1, tokens, 'gpt-5', { label: 'database measure' })], {
        artifactPath: null,
        date: at(0),
        sessionId: 'composer-1',
      });
    const unavailableC: UsageRowWithOptionalSource = {
      ...normalizeUsageRow({
        calls: 0,
        cost: actualCost(null),
        date: new Date(at(0)),
        endDate: new Date(at(1)),
        harness: 'Cursor',
        model: 'usage unavailable',
        name: 'Composer composer-1',
        provider: 'Cursor sub',
        tokens: { cr: 0, cw: 0, in: 0, out: 0 },
        turns: 1,
        usageUnavailable: true,
      }),
      source: { harnessKey: 'cursor', sourceSessionId: 'composer-1' },
    };
    const ROW_KEYS: Record<RowName, string> = {
      composer: keyOf(composerBoth),
      exportBoth: keyOf(exportBoth),
      exportSecond: keyOf(exportSecond),
    };
    const renamedMachine: UsageMachine = { id: machineA.id, label: `${machineA.label} renamed` };
    const SEQUENCE_DB_PATH = '/fixture/held-source-turn-sequences.sqlite';

    const isDeclared = (exportState: ExportState) =>
      exportState === 'both' || exportState === 'second' || exportState === 'lacks';

    // A failed export read and an unconfigured export give the store the same input: database rows only, no
    // declaration. Both stay in the steps so the sequences read as the operator would see them. An export that
    // holds turns merges them into C whatever C's database usage is, so an export holding turns with C's usage
    // unavailable is the same pass as with C in the database and is left out.
    const passSteps: readonly PassStep[] = (['both', 'second', 'lacks', 'fails', 'none'] as const).flatMap(
      (exportState) =>
        (['in', 'gone', 'unavailable'] as const)
          .filter((composer) => !(composer === 'unavailable' && (exportState === 'both' || exportState === 'second')))
          .flatMap((composer) => {
            const step = { composer, export: exportState, kind: 'pass' as const };
            // Only a pass with a declaration runs a store transaction that can fail without its import.
            return isDeclared(exportState) ? [step, { ...step, failing: true as const }] : [step];
          }),
    );
    const labelOf = (step: Step) =>
      step.kind === 'rename'
        ? 'rename'
        : `export ${step.export}, C ${step.composer}${step.failing ? ', its transaction fails' : ''}`;

    /** What the collector builds for C in one pass: nothing when C left the database. */
    const composerContentOf = (step: PassStep): Content | undefined => {
      if (step.composer === 'gone') {
        return;
      }
      if (step.export === 'both' || step.export === 'second') {
        return step.export;
      }
      return step.composer === 'in' ? 'database' : 'unavailable';
    };
    /** The export row the collector builds: only when no composer window claims the turns. */
    const exportRowOf = (step: PassStep): 'exportBoth' | 'exportSecond' | undefined => {
      if (step.composer !== 'gone') {
        return;
      }
      if (step.export === 'both') {
        return 'exportBoth';
      }
      return step.export === 'second' ? 'exportSecond' : undefined;
    };
    const heldOf = (step: PassStep): readonly Request[] => {
      if (step.export === 'both') {
        return ['T1', 'T2'];
      }
      return step.export === 'second' ? ['T2'] : [];
    };

    /** The rows the collector emits for one pass, and its declaration. */
    const passInput = (step: PassStep, databaseTokens: number) => {
      const holders: Holder[] = [];
      const rows: UsageRowWithOptionalSource[] = [];
      const exportRow = exportRowOf(step);
      if (exportRow !== undefined) {
        const row = exportRow === 'exportBoth' ? exportBoth : exportSecond;
        rows.push(row);
        holders.push({ row, turns: exportRow === 'exportBoth' ? BOTH_TURNS : SECOND_TURN });
      }
      const composerContent = composerContentOf(step);
      if (composerContent === 'both' || composerContent === 'second') {
        const row = composerContent === 'both' ? composerBoth : composerSecond;
        rows.push(row);
        holders.push({ row, turns: composerContent === 'both' ? BOTH_TURNS : SECOND_TURN });
      } else if (composerContent !== undefined) {
        rows.push(composerContent === 'database' ? databaseC(databaseTokens) : unavailableC);
      }
      return { declared: isDeclared(step.export), holders, rows };
    };

    const NOTHING_WRITTEN: Record<RowName, boolean> = { composer: false, exportBoth: false, exportSecond: false };

    /** The import's half of the reference model: what each key stores, and which rows the import made active. */
    const importModel = (model: Model, step: PassStep): { model: Model; written: Record<RowName, boolean> } => {
      if (step.failing) {
        return { model, written: NOTHING_WRITTEN };
      }
      const incoming = composerContentOf(step);
      // An incoming usage-unavailable row never replaces stored usage (ADR 0089).
      const kept = incoming === 'unavailable' && model.composer !== undefined && model.composer !== 'unavailable';
      const exportRow = exportRowOf(step);
      return {
        model: {
          ...model,
          ...(incoming === undefined || kept ? {} : { composer: incoming }),
          ...(exportRow === 'exportBoth' ? { exportBoth: true as const } : {}),
          ...(exportRow === 'exportSecond' ? { exportSecond: true as const } : {}),
        },
        written: {
          composer: incoming !== undefined && !kept,
          exportBoth: exportRow === 'exportBoth',
          exportSecond: exportRow === 'exportSecond',
        },
      };
    };

    const observe = (db: import('bun:sqlite').Database): Observed => {
      const rows = db
        .query(
          'SELECT row_key, status, content_hash, source_fingerprint, superseded_by, token_total FROM usage_rows ORDER BY row_key',
        )
        .all() as { row_key: string; source_fingerprint: string; status: Status }[];
      const records = (
        db.query('SELECT * FROM usage_row_source_turns ORDER BY row_key').all() as Record<string, unknown>[]
      ).map(({ recorded_at: _recordedAt, ...record }) => record);
      const fingerprints: Partial<Record<RowName, string>> = {};
      const statuses: Partial<Record<RowName, Status>> = {};
      for (const name of ROWS) {
        const stored = rows.find((row) => row.row_key === ROW_KEYS[name]);
        if (stored !== undefined) {
          fingerprints[name] = stored.source_fingerprint;
          statuses[name] = stored.status;
        }
      }
      return { fingerprints, key: JSON.stringify([rows, records]), statuses };
    };

    /** One declared pass, as the engine runs it; `refuse` makes its store transaction fail at the commit. */
    const runDeclaredPass = async (
      input: { readonly holders: readonly Holder[]; readonly rows: readonly UsageRowWithOptionalSource[] },
      machine: UsageMachine,
      refuse: boolean,
    ) => {
      refuseCommit = refuse;
      try {
        const exit = await Effect.runPromiseExit(
          supersedeHeldSourceTurnRows({
            dbPath: SEQUENCE_DB_PATH,
            emittedRows: input.rows,
            harnessKey: 'cursor',
            heldTurns: { holders: input.holders, keyVersion: 1, sessionLeadMs: 180_000 },
            machine,
            rows: input.rows,
            supersededAt: PASS_AT,
          }),
        );
        if ((exit._tag === 'Failure') !== refuse) {
          throw new Error(`the declared pass ended with ${exit._tag}`);
        }
      } finally {
        refuseCommit = false;
      }
    };

    const applyStep = async (step: Step, model: Model, databaseTokens: number) => {
      const machine = model.renamed ? renamedMachine : machineA;
      if (step.kind === 'rename') {
        await Effect.runPromise(updateUsageMachineLabel({ dbPath: SEQUENCE_DB_PATH, machine: renamedMachine }));
        return;
      }
      const { declared, holders, rows } = passInput(step, databaseTokens);
      if (declared) {
        await runDeclaredPass({ holders, rows }, machine, step.failing === true);
      } else if (rows.length > 0) {
        await Effect.runPromise(importLocalRows({ dbPath: SEQUENCE_DB_PATH, machine, rows }));
      }
    };

    /** The content the model expects under each key, as a `source_fingerprint`; `undefined` when none is stored. */
    const expectedFingerprint = (row: RowName, model: Model, databaseTokens: number): string | undefined => {
      const fingerprintOf = (stored: UsageRowWithOptionalSource) =>
        toSerializedMergeRow(stored, machineA).sourceFingerprint;
      if (row === 'exportBoth') {
        return model.exportBoth ? fingerprintOf(exportBoth) : undefined;
      }
      if (row === 'exportSecond') {
        return model.exportSecond ? fingerprintOf(exportSecond) : undefined;
      }
      const contents: Record<Content, UsageRowWithOptionalSource> = {
        both: composerBoth,
        database: databaseC(databaseTokens),
        second: composerSecond,
        unavailable: unavailableC,
      };
      return model.composer === undefined ? undefined : fingerprintOf(contents[model.composer]);
    };

    /**
     * The invariants, checked after one step from `before`. Requests: C holding both turns counts T1 and T2, C
     * holding T2 counts T2, C's database measure counts T1 and T2 (and U in the first world), each export row
     * counts the turns it holds, an unavailable row counts nothing. The requests are read from the model, so
     * every row's stored content is first checked against the content the model expects.
     */
    const violationsOf = (
      step: Step,
      before: Observed,
      after: Observed,
      model: Model,
      written: Record<RowName, boolean>,
      databaseTokens: number,
    ) => {
      const composerMeasures: Record<Content, readonly Request[]> = {
        both: ['T1', 'T2'],
        database: databaseTokens > 30 ? ['T1', 'T2', 'U'] : ['T1', 'T2'],
        second: ['T2'],
        unavailable: [],
      };
      const measured = (row: RowName): readonly Request[] => {
        if (row === 'exportBoth') {
          return model.exportBoth ? ['T1', 'T2'] : [];
        }
        if (row === 'exportSecond') {
          return model.exportSecond ? ['T2'] : [];
        }
        return model.composer === undefined ? [] : composerMeasures[model.composer];
      };
      const active = ROWS.filter((row) => after.statuses[row] === 'active');
      const collected = [...new Set(ROWS.flatMap(measured))];
      const measurersOf = (request: Request) => active.filter((row) => measured(row).includes(request));
      const isDatabase = (row: RowName) => row === 'composer' && model.composer === 'database';
      // A row the store keeps by rule: a database measure, or the only active row that counts one of its requests.
      const pinned = (row: RowName) =>
        isDatabase(row) || measured(row).some((request) => measurersOf(request).length === 1);
      const violations: string[] = [];
      if (step.kind === 'pass' && step.failing && after.key !== before.key) {
        violations.push('a failed pass changed the store');
      }
      for (const row of ROWS) {
        if (after.fingerprints[row] !== expectedFingerprint(row, model, databaseTokens)) {
          violations.push(`stored content: ${row} does not hold what the model expects`);
        }
      }
      for (const request of collected) {
        const measurers = measurersOf(request);
        if (measurers.length === 0) {
          violations.push(`no loss: ${request} counts in no active row`);
        }
        if (measurers.length > 1 && !measurers.some(pinned)) {
          violations.push(`no provable duplicate: ${request} counts in ${measurers.join(' and ')}`);
        }
      }
      if (isDatabase('composer') && after.statuses.composer === 'superseded') {
        violations.push('a database measure was superseded');
      }
      for (const row of ROWS) {
        const others = active.filter((other) => other !== row);
        const countedElsewhere = measured(row).every((request) =>
          others.some((other) => measured(other).includes(request)),
        );
        if (
          before.statuses[row] === 'superseded' &&
          after.statuses[row] === 'active' &&
          !written[row] &&
          countedElsewhere
        ) {
          violations.push(`a superseded row was reactivated while other active rows count its requests: ${row}`);
        }
      }
      const undeclared = step.kind === 'rename' || !isDeclared(step.export);
      const decided = ROWS.some((row) => after.statuses[row] !== (written[row] ? 'active' : before.statuses[row]));
      if (undeclared && decided) {
        violations.push('a step without a declaration superseded or reactivated a row');
      }
      if (step.kind === 'pass' && !step.failing && !undeclared) {
        const held = heldOf(step);
        const provedHeld = active.filter(
          (row) =>
            !(written[row] || isDatabase(row)) &&
            measured(row).length > 0 &&
            measured(row).every((request) => held.includes(request)),
        );
        if (provedHeld.length > 0) {
          violations.push(`a row whose turns this pass holds elsewhere stayed active: ${provedHeld.join(', ')}`);
        }
      }
      const duplicated = collected.filter((request) => measurersOf(request).length > 1);
      return {
        databaseResidual: duplicated.some((request) => measurersOf(request).some(isDatabase)),
        partialResidual: duplicated.some((request) =>
          measurersOf(request).some((row) => !isDatabase(row) && pinned(row)),
        ),
        violations,
      };
    };

    const explore = async (databaseTokens: number) => {
      const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-store-held-turn-sequences-'));
      const { Database } = await import('bun:sqlite');
      const dispose = setUsageStoreConnectionsForTesting(SEQUENCE_DB_PATH, {
        withUsageStoreReader: route,
        withUsageStoreWriter: route,
      });
      try {
        const realPath = usageStorePath(home);
        await Effect.runPromise(initializeUsageStore({ dbPath: realPath }));
        // A WAL image cannot be written in memory: the disposable copy goes back to a rollback journal first.
        const initial = new Database(realPath);
        initial.exec('PRAGMA journal_mode = DELETE');
        const snapshot = initial.serialize();
        const start: Node = { model: { renamed: false }, observed: observe(initial), path: [], snapshot };
        initial.close();
        const queue: Node[] = [start];
        const seen = new Set<string>();
        const firstViolations = new Map<string, readonly string[]>();
        let databaseResidualStates = 0;
        let partialResidualStates = 0;
        let transitions = 0;
        // The queue grows while it is walked: every state found is expanded in turn.
        for (const node of queue) {
          const steps: readonly Step[] =
            node.model.renamed || node.path.length === 0 ? passSteps : [...passSteps, { kind: 'rename' }];
          for (const step of steps) {
            transitions++;
            current = Database.deserialize(node.snapshot);
            current.exec('PRAGMA foreign_keys = ON');
            const { model, written } =
              step.kind === 'rename'
                ? { model: { ...node.model, renamed: true }, written: NOTHING_WRITTEN }
                : importModel(node.model, step);
            await applyStep(step, node.model, databaseTokens);
            const observed = observe(current);
            const stepPath = [...node.path, labelOf(step)];
            const { databaseResidual, partialResidual, violations } = violationsOf(
              step,
              node.observed,
              observed,
              model,
              written,
              databaseTokens,
            );
            for (const violation of violations) {
              const invariant = violation.split(':')[0] ?? violation;
              if (!firstViolations.has(invariant)) {
                firstViolations.set(invariant, [violation, ...stepPath]);
              }
            }
            const stateKey = JSON.stringify([model, observed.key]);
            if (!seen.has(stateKey)) {
              seen.add(stateKey);
              databaseResidualStates += databaseResidual ? 1 : 0;
              partialResidualStates += partialResidual ? 1 : 0;
              queue.push({ model, observed, path: stepPath, snapshot: current.serialize() });
            }
            current.close();
            current = null;
          }
        }
        return {
          databaseResidualStates,
          depth: Math.max(...queue.map((node) => node.path.length)),
          partialResidualStates,
          states: queue.length,
          transitions,
          violations: [...firstViolations.values()],
        };
      } finally {
        dispose();
        rmSync(home, { force: true, recursive: true });
      }
    };

    test("the invariant check reads each row's content from the store, not from the model", () => {
      // C is stored holding T2 only, while the model expects C holding both turns after a pass that emitted them.
      // Read from the model alone, T1 would still count in C.
      const step: PassStep = { composer: 'in', export: 'both', kind: 'pass' };
      const stale: Observed = {
        fingerprints: { composer: toSerializedMergeRow(composerSecond, machineA).sourceFingerprint },
        key: 'stale',
        statuses: { composer: 'active' },
      };
      const model: Model = { composer: 'both', renamed: false };

      const written = { ...NOTHING_WRITTEN, composer: true };

      const { violations } = violationsOf(step, stale, stale, model, written, 30 + U_TOKENS);

      expect(violations).toContain('stored content: composer does not hold what the model expects');
    });

    test.each([
      { databaseTokens: 30 + U_TOKENS, world: 'C measures T1, T2 and U' },
      { databaseTokens: 30, world: 'C measures exactly T1 and T2' },
    ])(
      'no sequence loses a request or counts one twice outside the residuals ($world)',
      async ({ databaseTokens }) => {
        expect(new Set(Object.values(ROW_KEYS)).size).toBe(ROWS.length);
        const explored = await explore(databaseTokens);
        expect(explored.violations).toEqual([]);
        // Both residuals ADR 0100 states are reached: a database measure next to an export row holding its
        // turns, and a row kept for a turn only it counts next to the row that holds its other turn.
        expect(explored.databaseResidualStates).toBeGreaterThan(0);
        expect(explored.partialResidualStates).toBeGreaterThan(0);
        // The narrowing findings need four passes to show; the graph is deeper than that.
        expect(explored.depth).toBeGreaterThanOrEqual(4);
      },
      120_000,
    );
  });
});
