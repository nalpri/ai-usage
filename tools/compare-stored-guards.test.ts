import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FocusedReportSupport } from '@ai-usage/report-core/focused-report-query';
import type { SerializedRow } from '@ai-usage/report-core/report-data';
import { actualCost, normalizeUsageRow } from '@ai-usage/report-core/usage-row';
import {
  importLocalRows,
  publishServedReportRevision,
  updateUsageMachineLabel,
  usageStorePath,
} from '@ai-usage/usage-store/testing';
import { Effect } from 'effect';
import { compareStoredGuards, writeParsedJson } from './compare-stored-guards';

const machine = { id: 'synthetic-machine', label: 'Synthetic machine' };
const homes: string[] = [];

const syntheticRow = (sourceSessionId: string) => ({
  ...normalizeUsageRow({
    calls: 1,
    cost: actualCost(null),
    date: new Date('2026-01-01T00:00:00.000Z'),
    endDate: null,
    harness: 'Claude Code',
    model: 'synthetic-model',
    name: `Synthetic ${sourceSessionId}`,
    provider: 'Anthropic',
    tokens: { cr: 0, cw: 0, in: 1, out: 2 },
  }),
  source: { harnessKey: 'claude', sourceSessionId },
});

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** A disposable store with three synthetic rows; `tamper` rewrites stored JSON as a damaged store would hold it. */
const syntheticStore = async (tamper: (db: Database) => void): Promise<string> => {
  const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-compare-stored-guards-'));
  chmodSync(home, 0o700);
  homes.push(home);
  const dbPath = usageStorePath(home);
  await Effect.runPromise(
    importLocalRows({
      dbPath,
      machine,
      rows: [syntheticRow('kept'), syntheticRow('extra-key'), syntheticRow('broken')],
    }),
  );
  const db = new Database(dbPath);
  try {
    tamper(db);
  } finally {
    db.close();
  }
  return dbPath;
};

const rowKeyOf = (db: Database, sourceSessionId: string): string => {
  const row = db
    .query<{ row_key: string }, [string]>(
      "SELECT row_key FROM usage_rows WHERE json_extract(row_json, '$.source.sourceSessionId') = ?",
    )
    .get(sourceSessionId);
  if (row === null) {
    throw new Error(`no synthetic row ${sourceSessionId}`);
  }
  return row.row_key;
};

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

describe('compare-stored-guards', () => {
  test('counts accepted and rejected stored rows and digests the rejected keys', async () => {
    const rejectedKeys: string[] = [];
    const dbPath = await syntheticStore((db) => {
      const extraKey = rowKeyOf(db, 'extra-key');
      const broken = rowKeyOf(db, 'broken');
      rejectedKeys.push(extraKey, broken);
      db.query("UPDATE usage_rows SET row_json = json_set(row_json, '$.unknownField', 1) WHERE row_key = ?").run(
        extraKey,
      );
      db.query("UPDATE usage_rows SET row_json = json_set(row_json, '$.tokIn', -1) WHERE row_key = ?").run(broken);
    });

    const comparison = await compareStoredGuards(dbPath);
    const rejected = { accepted: 1, rejected: 2, rejectedRowKeysSha256: sha256(rejectedKeys.sort().join('\n')) };

    expect(comparison.usageRows.census).toEqual({
      legacyV2Migration: { accepted: 0, rejected: 3, rejectedRowKeysSha256: expect.any(String) },
      mergeRow: rejected,
      notJson: 0,
      rows: 3,
      snapshotRow: rejected,
      snapshotRowNotProbed: { rowKeysSha256: sha256(''), rows: 0 },
    });
    expect(comparison.usageRows.reportRows).toEqual({ rows: 1, rowsSha256: expect.any(String), skipped: 2 });
    expect(comparison.usageRows.reportRowsEveryStatus).toEqual(comparison.usageRows.reportRows);
  });

  test('prints the same JSON for the same store, with no row content, key or path', async () => {
    let keptKey = '';
    const dbPath = await syntheticStore((db) => {
      keptKey = rowKeyOf(db, 'kept');
    });
    const run = () => {
      const result = Bun.spawnSync(['bun', path.join(import.meta.dir, 'compare-stored-guards.ts'), '--db', dbPath]);
      expect(result.exitCode).toBe(0);
      return result.stdout.toString();
    };

    const first = run();
    expect(run()).toBe(first);
    expect(JSON.parse(first).usageRows.census.mergeRow).toEqual({
      accepted: 3,
      rejected: 0,
      rejectedRowKeysSha256: sha256(''),
    });
    for (const secret of [keptKey, 'Synthetic', 'synthetic-machine', dbPath, path.dirname(dbPath)]) {
      expect(first).not.toContain(secret);
    }
  });

  test('sets aside the rows a snapshot envelope cannot carry as stored, instead of probing a rewritten copy', async () => {
    const notProbedKeys: string[] = [];
    const dbPath = await syntheticStore((db) => {
      const overflow = rowKeyOf(db, 'extra-key');
      const oversized = rowKeyOf(db, 'broken');
      notProbedKeys.push(overflow, oversized);
      // 1e400 parses as Infinity, which JSON.stringify would write back as null.
      db.query(
        'UPDATE usage_rows SET row_json = replace(row_json, \'"costActual":null\', \'"costActual":1e400\') WHERE row_key = ?',
      ).run(overflow);
      // A machine label past half the snapshot limit: copied into the envelope's machine, the text would pass it.
      db.query("UPDATE usage_rows SET row_json = json_set(row_json, '$.source.machineLabel', ?) WHERE row_key = ?").run(
        'm'.repeat(33 * 1024 * 1024),
        oversized,
      );
    });
    const stored = new Database(dbPath, { readonly: true });
    try {
      const overflowText = stored
        .query<{ row_json: string }, [string]>('SELECT row_json FROM usage_rows WHERE row_key = ?')
        .get(notProbedKeys[0] ?? '');
      expect(overflowText?.row_json).toContain('"costActual":1e400');
    } finally {
      stored.close();
    }

    const census = (await compareStoredGuards(dbPath)).usageRows.census;

    expect(census.snapshotRow).toEqual({ accepted: 1, rejected: 0, rejectedRowKeysSha256: sha256('') });
    expect(census.snapshotRowNotProbed).toEqual({ rows: 2, rowKeysSha256: sha256(notProbedKeys.sort().join('\n')) });
    expect(census.rows).toBe(3);
  });

  test('writes a parsed JSON value as JSON.stringify does', () => {
    const texts = [
      JSON.stringify(syntheticRow('kept')),
      '{"b":1,"a":[],"2":{},"10":"x","__proto__":{"k":null},"esc":"\\"\\\\\\n\\u2028é\\ud83d\\ude00","n":[1e21,-1.5,0,5e-7,true,false]}',
      '[[[{}]],"",[]]',
      '"text"',
      '12',
      'null',
    ];
    for (const text of texts) {
      const value: unknown = JSON.parse(text);
      expect(writeParsedJson(value)).toBe(JSON.stringify(value));
    }
    expect(() => writeParsedJson({ missing: undefined })).toThrow(TypeError);
  });

  test('stops writing once the text passes the given length, and writes a wide value whole under it', () => {
    const wide: Record<string, number> = {};
    for (let index = 0; index < 50_000; index += 1) {
      wide[`k${index}`] = index;
    }
    const text = JSON.stringify(wide);

    expect(writeParsedJson(wide, text.length)).toBe(text);
    expect(writeParsedJson(wide, text.length - 1)).toBeUndefined();
    expect(writeParsedJson([wide, wide], text.length)).toBeUndefined();
    expect(writeParsedJson('x'.repeat(10), 11)).toBeUndefined();
    expect(writeParsedJson('x'.repeat(10), 12)).toBe(`"${'x'.repeat(10)}"`);
  });

  test('finishes on a stored row nested deeper than the call stack, with an outcome for every row', async () => {
    let deepKey = '';
    const depth = 100_000;
    const dbPath = await syntheticStore((db) => {
      deepKey = rowKeyOf(db, 'extra-key');
      // JSON.parse accepts this nesting; a scan that recurses once per level overflows the stack on it.
      db.query(
        'UPDATE usage_rows SET row_json = replace(row_json, \'"costActual":null\', \'"costActual":null,"deep":\' || ? || ?) WHERE row_key = ?',
      ).run('['.repeat(depth), ']'.repeat(depth), deepKey);
    });

    const stored = new Database(dbPath, { readonly: true });
    try {
      const deepText = stored
        .query<{ row_json: string }, [string]>('SELECT row_json FROM usage_rows WHERE row_key = ?')
        .get(deepKey)?.row_json;
      // The iterative writer gives back the stored text itself: JSON.stringify overflows on this value.
      expect(deepText).toContain('['.repeat(depth));
      expect(writeParsedJson(JSON.parse(deepText ?? 'null'))).toBe(deepText);
    } finally {
      stored.close();
    }
    const mixedDeepText = `${'{"k":['.repeat(depth / 2)}"leaf",1.5,null${']}'.repeat(depth / 2)}`;
    expect(writeParsedJson(JSON.parse(mixedDeepText))).toBe(mixedDeepText);

    const census = (await compareStoredGuards(dbPath)).usageRows.census;

    expect(census.rows).toBe(3);
    expect(census.notJson).toBe(0);
    const rejectedDeep = { accepted: 2, rejected: 1, rejectedRowKeysSha256: sha256(deepKey) };
    expect(census.mergeRow).toEqual(rejectedDeep);
    // The row is carried unchanged however deep it nests, so both guards judge it: neither accepts the extra key.
    expect(census.snapshotRow).toEqual(rejectedDeep);
    expect(census.snapshotRowNotProbed).toEqual({ rowKeysSha256: sha256(''), rows: 0 });
  });

  test('sets aside a deep row whose envelope passes the snapshot byte limit, and still finishes', async () => {
    let deepOversizedKey = '';
    const depth = 2000;
    const dbPath = await syntheticStore((db) => {
      deepOversizedKey = rowKeyOf(db, 'extra-key');
      // A machine label past half the snapshot limit, then a nesting deeper than the tool hands to JSON.stringify.
      db.query("UPDATE usage_rows SET row_json = json_set(row_json, '$.source.machineLabel', ?) WHERE row_key = ?").run(
        'm'.repeat(33 * 1024 * 1024),
        deepOversizedKey,
      );
      db.query(
        'UPDATE usage_rows SET row_json = replace(row_json, \'"costActual":null\', \'"costActual":null,"deep":\' || ? || ?) WHERE row_key = ?',
      ).run('['.repeat(depth), ']'.repeat(depth), deepOversizedKey);
    });

    const census = (await compareStoredGuards(dbPath)).usageRows.census;

    expect(census.rows).toBe(3);
    expect(census.snapshotRowNotProbed).toEqual({ rowKeysSha256: sha256(deepOversizedKey), rows: 1 });
    expect(census.snapshotRow).toEqual({ accepted: 2, rejected: 0, rejectedRowKeysSha256: sha256('') });
  });

  test('probes a row whose only unwritable number sits in a merge key the snapshot row drops', async () => {
    const dbPath = await syntheticStore((db) => {
      const overflowInMergeKey = rowKeyOf(db, 'extra-key');
      // The four merge keys are removed before the snapshot row is built, so this overflow never reaches it.
      db.query(
        'UPDATE usage_rows SET row_json = replace(row_json, \'"status":"active"\', \'"status":1e400\') WHERE row_key = ?',
      ).run(overflowInMergeKey);
    });
    const stored = new Database(dbPath, { readonly: true });
    try {
      const texts = stored.query<{ row_json: string }, []>('SELECT row_json FROM usage_rows').all();
      expect(texts.filter((text) => text.row_json.includes('"status":1e400'))).toHaveLength(1);
    } finally {
      stored.close();
    }

    const census = (await compareStoredGuards(dbPath)).usageRows.census;

    expect(census.snapshotRowNotProbed).toEqual({ rowKeysSha256: sha256(''), rows: 0 });
    expect(census.snapshotRow).toEqual({ accepted: 3, rejected: 0, rejectedRowKeysSha256: sha256('') });
  });

  test('reports a failure by its tag and reason, never by a message that carries the store path', async () => {
    const dbPath = await syntheticStore((db) => {
      db.run('PRAGMA user_version = 999');
    });
    const result = Bun.spawnSync(['bun', path.join(import.meta.dir, 'compare-stored-guards.ts'), '--db', dbPath]);

    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toBe('');
    const stderr = result.stderr.toString();
    expect(stderr).toBe('compare-stored-guards: failed (UsageStoreError, schema-too-new)\n');
    expect(stderr).not.toContain(path.dirname(dbPath));
  });

  test('refuses anything but one --db argument', () => {
    const result = Bun.spawnSync(['bun', path.join(import.meta.dir, 'compare-stored-guards.ts'), '--database', 'x']);
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toBe('');
    expect(result.stderr.toString()).toContain('Usage: bun tools/compare-stored-guards.ts --db');
  });
});

const servedRow = (sourceSessionId: string, rootSourceSessionId: string, minute: number): SerializedRow => ({
  activeDate: `2026-10-20T08:${String(minute).padStart(2, '0')}:00.000Z`,
  calls: 1,
  costActual: 0.1,
  costApprox: 0.1,
  costKnown: true,
  costQuota: 0,
  date: `2026-10-20T08:${String(minute).padStart(2, '0')}:00.000Z`,
  durationMs: 1000,
  endDate: `2026-10-20T08:${String(minute).padStart(2, '0')}:00.000Z`,
  freshTokens: 30,
  harness: 'Claude Code',
  lineDelta: 0,
  linesAdded: 0,
  linesDeleted: 0,
  model: 'synthetic-model',
  name: `Served ${sourceSessionId}`,
  project: 'synthetic-project',
  provider: 'Anthropic',
  sessionLabel: `Served ${sourceSessionId}`,
  source: {
    harnessKey: 'claude',
    machineId: machine.id,
    machineLabel: machine.label,
    rootSourceSessionId,
    sourceSessionId,
  },
  tokCr: 0,
  tokCw: 0,
  tokIn: 10,
  tokOut: 20,
  tokenTotal: 30,
  tools: 0,
  turns: 1,
});

const servedSupport: FocusedReportSupport = {
  analytics: {
    averageDurationMs: null,
    byHarness: [],
    byModel: [],
    byProvider: [],
    costPer100Lines: null,
    durationMs: 0,
    durationRows: 0,
    lineCount: 0,
    linesA: 0,
    linesD: 0,
    meanCost: 0,
    medianCost: 0,
    pricedCount: 0,
    recentSessions: 0,
    sessionCount: 3,
    tools: 0,
    totalCost: 0,
    turns: 0,
    unpricedCount: 0,
  },
  filters: { limit: null, minTokens: 0, project: null, since: null, sort: 'date' },
  generatedAt: '2026-10-21T21:10:00.000Z',
  omittedRows: 0,
  timeZone: 'UTC',
};

/**
 * A disposable store with a published served revision: one campaign of two sessions and one plain session,
 * then `extraRows`.
 */
const servedStore = async (
  tamper: (db: Database) => void = () => undefined,
  extraRows: readonly SerializedRow[] = [],
): Promise<string> => {
  const dbPath = await syntheticStore(() => undefined);
  await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine }));
  await Effect.runPromise(
    publishServedReportRevision({
      assemble: () => ({
        configFingerprint: 'c'.repeat(64),
        generatedAt: servedSupport.generatedAt,
        projectAliases: [],
        projectGroupConfigs: [],
        rows: [
          servedRow('root', 'root', 1),
          servedRow('child', 'root', 2),
          servedRow('alone', 'alone', 3),
          ...extraRows,
        ],
        sourceAuthorities: Array.from({ length: 3 + extraRows.length }, () => 'local-observed' as const),
        support: servedSupport,
      }),
      dbPath,
      now: Date.now(),
      revision: 'revision-served',
      ttlMs: 300_000,
    }),
  );
  const db = new Database(dbPath);
  try {
    tamper(db);
  } finally {
    db.close();
  }
  return dbPath;
};

const succeeded = (count: number) => ({ failed: {}, succeeded: count });

describe('compare-stored-guards served revision family', () => {
  test('reads every page, campaign, anchor and lookup of the current revision and digests the results', async () => {
    const dbPath = await servedStore();
    const first = (await compareStoredGuards(dbPath)).servedRevision;
    const second = (await compareStoredGuards(dbPath)).servedRevision;

    expect(first.current).toBe('present');
    expect(first.sessions).toMatchObject(succeeded(1));
    expect(first.campaignChildren).toMatchObject(succeeded(1));
    // Three distinct rows: the campaign (its root's identity) and the plain session on the page, and the
    // campaign's other member among its children.
    expect(first.sessionDetailAnchor).toMatchObject(succeeded(3));
    expect(first.sessionLookup).toMatchObject(succeeded(3));
    for (const kind of ['bootstrap', 'breakdown', 'overview', 'support'] as const) {
      expect([kind, first[kind]]).toMatchObject([kind, succeeded(1)]);
    }
    expect(second).toEqual(first);
    const text = JSON.stringify(first);
    for (const secret of ['root', 'child', 'alone', 'synthetic', 'session-row-v1', path.dirname(dbPath)]) {
      expect([secret, text.includes(secret)]).toEqual([secret, false]);
    }
  });

  test('follows the cursor of every page of the sessions and of each campaign’s children', async () => {
    // A third member, so the campaign's children (its members beside the root) span two pages too.
    const dbPath = await servedStore(undefined, [servedRow('second', 'root', 4)]);
    const paged = (await compareStoredGuards(dbPath, { servedPageSize: 1 })).servedRevision;
    const whole = (await compareStoredGuards(dbPath)).servedRevision;

    // One row a page: the campaign and the plain session make two pages of sessions, the campaign's two
    // other members two pages of children; a whole page holds each.
    expect(paged.sessions).toMatchObject(succeeded(2));
    expect(paged.campaignChildren).toMatchObject(succeeded(2));
    expect(whole.sessions).toMatchObject(succeeded(1));
    expect(whole.campaignChildren).toMatchObject(succeeded(1));
    // Every row is met, whatever page it was on: the root, its two other members and the plain session.
    expect(paged.sessionDetailAnchor).toMatchObject(succeeded(4));
    expect(paged.sessionDetailAnchor).toEqual(whole.sessionDetailAnchor);
    expect(paged.sessionLookup).toEqual(whole.sessionLookup);
    const text = JSON.stringify(paged);
    for (const secret of ['root', 'child', 'alone', 'synthetic', 'session-row-v1', path.dirname(dbPath)]) {
      expect([secret, text.includes(secret)]).toEqual([secret, false]);
    }
  });

  test('counts a served read that a parser refuses by its error tag, reason and cause class', async () => {
    const dbPath = await servedStore((db) => {
      db.run(
        "UPDATE served_report_rows SET row_json = json_set(row_json, '$.unknownField', 1) WHERE json_extract(row_json, '$.source.sourceSessionId') = 'alone'",
      );
    });
    const comparison = (await compareStoredGuards(dbPath)).servedRevision;

    expect(comparison.current).toBe('present');
    expect(comparison.sessions.succeeded).toBe(0);
    expect(Object.values(comparison.sessions.failed)).toEqual([1]);
    expect(Object.keys(comparison.sessions.failed)[0]).toStartWith('UsageStoreError, ');
    expect(Object.keys(comparison.sessions.failed)[0]).toEndWith(', SessionQueryValidationError');
    expect(comparison.sessionLookup).toMatchObject(succeeded(0));
  });

  test('names a missing current revision and reads nothing else', async () => {
    const dbPath = await syntheticStore(() => undefined);
    const comparison = (await compareStoredGuards(dbPath)).servedRevision;

    expect(comparison.current).toStartWith('UsageStoreError, ');
    expect(comparison.sessions).toEqual({ failed: {}, resultsSha256: sha256(''), succeeded: 0 });
  });
});
