import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { actualCost, normalizeUsageRow } from '@ai-usage/report-core/usage-row';
import {
  queryLatestCheckoutStatusObservations,
  queryLatestJiraIssueObservations,
  queryLatestPullRequestObservations,
} from '@ai-usage/usage-store/reader';
import {
  importCheckoutStatusObservations,
  importClaudeDesktopSessions,
  importJiraIssueObservations,
  importLocalRows,
  importPullRequestObservations,
  queryClaudeDesktopSessions,
  queryClaudeDesktopTurnDeclarations,
  usageStorePath,
} from '@ai-usage/usage-store/testing';
import { recordJiraSyncState } from '@ai-usage/usage-store/writer';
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

describe('compare-stored-guards: work facts', () => {
  const at = (minute: number): string => `2026-10-22T10:${String(minute).padStart(2, '0')}:00.000Z`;
  const pullRequest = (number: number) => ({
    host: 'github.com',
    machineId: machine.id,
    number,
    observedAt: at(1),
    outcome: 'observed',
    repository: 'fixture/project',
    title: `Synthetic pull request ${number}`,
  });
  const checkout = (checkoutPath: string) => ({
    checkoutPath,
    machineId: machine.id,
    observedAt: at(2),
    outcome: 'missing',
  });
  const jiraIssue = (key: string) => ({ key, machineId: machine.id, observedAt: at(3), outcome: 'observed' });
  const desktopSession = (desktopSessionId: string) => ({
    accountDirectory: 'account',
    archived: false,
    cliSessionId: `cli-${desktopSessionId}`,
    createdAt: at(0),
    cwd: '/synthetic/project',
    desktopSessionId,
    fileModifiedAt: at(4),
    filePath: `${desktopSessionId}.json`,
    format: 'claude-desktop-session-v1',
    lastActivityAt: at(4),
    machineId: machine.id,
    observedAt: at(5),
    organizationDirectory: 'organization',
    title: `Synthetic session ${desktopSessionId}`,
    titleSource: 'auto',
    turnSummary: {
      detail: 'Synthetic detail',
      needsAction: null,
      status: 'completed',
      summarizesUuid: desktopSessionId,
    },
  });

  const inBatches = (items: readonly unknown[] = []): unknown[][] =>
    Array.from({ length: Math.ceil(items.length / 500) }, (_, index) => items.slice(index * 500, index * 500 + 500));

  /** A store holding the given work facts; `tamper` then rewrites columns as a damaged store would hold them. */
  const workFactStore = async (
    facts: {
      readonly checkouts?: readonly unknown[];
      readonly issues?: readonly unknown[];
      readonly pullRequests?: readonly unknown[];
      readonly sessions?: readonly unknown[];
    },
    tamper: (db: Database) => void = () => undefined,
  ): Promise<string> => {
    const dbPath = await syntheticStore(() => undefined);
    // The imports take at most 500 observations a batch.
    for (const batch of inBatches(facts.pullRequests)) {
      await Effect.runPromise(importPullRequestObservations({ dbPath, observations: batch }));
    }
    for (const batch of inBatches(facts.checkouts)) {
      await Effect.runPromise(importCheckoutStatusObservations({ dbPath, observations: batch }));
    }
    for (const batch of inBatches(facts.issues)) {
      await Effect.runPromise(importJiraIssueObservations({ dbPath, observations: batch }));
    }
    for (const batch of inBatches(facts.sessions)) {
      await Effect.runPromise(
        importClaudeDesktopSessions({
          collectedAt: new Date(at(6)),
          completeness: {
            filesParsed: batch.length,
            filesSeen: batch.length,
            rejected: 0,
            truncated: false,
            unsupported: 0,
          },
          dbPath,
          machineId: machine.id,
          observations: batch,
        }),
      );
    }
    const db = new Database(dbPath);
    try {
      tamper(db);
    } finally {
      db.close();
    }
    return dbPath;
  };

  test('counts what each work fact reader returns, refused rows in skipped, every row reached by one read', async () => {
    const dbPath = await workFactStore(
      {
        checkouts: [checkout('/synthetic/kept'), checkout('/synthetic/refused')],
        issues: [jiraIssue('SYN-1'), jiraIssue('SYN-2')],
        pullRequests: [pullRequest(1), pullRequest(2)],
        sessions: [desktopSession('local_kept'), desktopSession('local_refused')],
      },
      (db) => {
        db.run("UPDATE pull_request_observations SET outcome = 'bogus' WHERE number = 2");
        db.run("UPDATE checkout_status_observations SET outcome = 'bogus' WHERE checkout_path = '/synthetic/refused'");
        db.run(`UPDATE jira_issue_observations SET comments_json = '[{"id":"1"}]' WHERE issue_key = 'SYN-2'`);
        db.run("UPDATE claude_desktop_sessions SET title_source = 'bogus' WHERE desktop_session_id = 'local_refused'");
        db.run(
          "UPDATE claude_desktop_turn_declarations SET status_category = 'bogus' WHERE desktop_session_id = 'local_refused'",
        );
      },
    );
    await Effect.runPromise(
      recordJiraSyncState({
        dbPath,
        machineId: machine.id,
        state: { checkedThrough: at(7), fullScanAt: at(7), knownKeys: ['SYN-1'], pendingKeys: [] },
      }),
    );
    const writable = new Database(dbPath);
    writable
      .query('INSERT INTO jira_sync_state (machine_id, state_json) VALUES (?, ?)')
      .run('other-machine', '{"broken":true}');
    writable.close();

    const facts = (await compareStoredGuards(dbPath)).workFacts;

    const latest = (items: unknown) => ({
      identities: 2,
      identitiesInFailedReads: 0,
      identitiesNotQueryable: 0,
      items: 1,
      itemsSha256: sha256(JSON.stringify(items)),
      readFailures: {},
      reads: 1,
      skipped: 1,
      tablePresent: true,
      truncatedReads: 0,
    });
    const pullRequests = await Effect.runPromise(queryLatestPullRequestObservations({ dbPath }));
    expect(facts.pullRequests).toEqual(latest(pullRequests.items));
    const checkouts = await Effect.runPromise(queryLatestCheckoutStatusObservations({ dbPath }));
    expect(facts.checkoutStatus).toEqual(latest(checkouts.items));
    const issues = await Effect.runPromise(queryLatestJiraIssueObservations({ dbPath }));
    expect(facts.jiraIssues).toEqual(latest(issues.items));
    const rows = (returned: unknown) => ({
      readFailures: {},
      reads: 1,
      returned: 1,
      returnedSha256: sha256(JSON.stringify(returned)),
      rows: 2,
      rowsInFailedReads: 0,
      rowsNotQueryable: 0,
      rowsNotReached: 0,
      skipped: 1,
      tablePresent: true,
      truncatedReads: 0,
    });
    const sessions = await Effect.runPromise(queryClaudeDesktopSessions({ dbPath }));
    expect(facts.claudeDesktopSessions).toEqual(rows(sessions.observations));
    const declarations = await Effect.runPromise(
      queryClaudeDesktopTurnDeclarations({ dbPath, desktopSessionIds: ['local_kept', 'local_refused'] }),
    );
    expect(facts.claudeDesktopTurnDeclarations).toEqual(rows(declarations.declarations));
    expect(facts.jiraSyncStates).toEqual({
      absent: 0,
      present: 1,
      presentSha256: sha256(
        JSON.stringify([{ checkedThrough: at(7), fullScanAt: at(7), knownKeys: ['SYN-1'], pendingKeys: [] }]),
      ),
      readFailures: {},
      rows: 2,
      tablePresent: true,
      unreadable: 1,
    });
    const printed = JSON.stringify(facts);
    for (const secret of ['Synthetic', 'synthetic', 'SYN-', 'local_', machine.id, dbPath]) {
      expect(printed).not.toContain(secret);
    }
  });

  test('reads a machine holding more than one read returns in batches, none of them truncated', async () => {
    const many = Array.from({ length: 501 }, (_, index) => index + 1);
    const dbPath = await workFactStore({
      checkouts: many.map((index) => checkout(`/synthetic/${index}`)),
      issues: many.map((index) => jiraIssue(`SYN-${index}`)),
      pullRequests: many.map((index) => pullRequest(index)),
      sessions: many.map((index) => desktopSession(`local_${index}`)),
    });

    const facts = (await compareStoredGuards(dbPath)).workFacts;

    for (const family of [facts.pullRequests, facts.checkoutStatus, facts.jiraIssues]) {
      expect(family).toMatchObject({ identities: 501, items: 501, reads: 2, skipped: 0, truncatedReads: 0 });
    }
    for (const family of [facts.claudeDesktopSessions, facts.claudeDesktopTurnDeclarations]) {
      expect(family).toMatchObject({
        reads: 2,
        returned: 501,
        rows: 501,
        rowsNotReached: 0,
        skipped: 0,
        truncatedReads: 0,
      });
    }
  });

  test('counts an empty store as present and empty, and a store without the tables as absent', async () => {
    const dbPath = await syntheticStore(() => undefined);
    const empty = (await compareStoredGuards(dbPath)).workFacts;
    expect(empty.pullRequests).toMatchObject({ identities: 0, items: 0, reads: 0, tablePresent: true });
    expect(empty.claudeDesktopSessions).toMatchObject({ reads: 0, rows: 0, tablePresent: true });
    expect(empty.jiraSyncStates).toMatchObject({ rows: 0, tablePresent: true });

    const db = new Database(dbPath);
    db.run('DROP TABLE jira_sync_state');
    db.close();
    expect((await compareStoredGuards(dbPath)).workFacts.jiraSyncStates).toEqual({
      absent: 0,
      present: 0,
      presentSha256: sha256('[]'),
      readFailures: {},
      rows: 0,
      tablePresent: false,
      unreadable: 0,
    });
  });
});
