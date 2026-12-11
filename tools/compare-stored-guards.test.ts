import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { DelegationQualification } from '@ai-usage/report-core/delegation-contracts';
import type { FocusedReportSupport } from '@ai-usage/report-core/focused-report-query';
import type { SerializedRow } from '@ai-usage/report-core/report-data';
import { actualCost, normalizeUsageRow } from '@ai-usage/report-core/usage-row';
import { REVIEW_ATTEMPT_BOUNDS } from '@ai-usage/report-core/work-attempts';
import { WORK_THREAD_BOUNDS } from '@ai-usage/report-core/work-thread';
import {
  queryCurrentServedReportRevision,
  queryCurrentServedReportRevisionBootstrap,
  queryLatestCheckoutStatusObservations,
  queryLatestJiraIssueObservations,
  queryLatestPullRequestObservations,
  queryServedReportRevisionSupport,
  queryServedRevisionData,
  querySkillObservations,
  queryWorkThreadById,
  queryWorkThreadEvents,
  queryWorkThreadLinks,
  queryWorkThreadsPage,
} from '@ai-usage/usage-store/reader';
import {
  importCheckoutStatusObservations,
  importClaudeDesktopSessions,
  importJiraIssueObservations,
  importLocalRows,
  importPullRequestObservations,
  type NewDelegationJob,
  publishServedReportRevision,
  queryClaudeDesktopSessions,
  queryClaudeDesktopTurnDeclarations,
  recordDelegationEvaluation,
  requestDelegationJob,
  requestReviewAttempt,
  transitionDelegationJob,
  updateUsageMachineLabel,
  usageStorePath,
} from '@ai-usage/usage-store/testing';
import {
  importCodexWorkObservations,
  importExecutorObservations,
  importProviderQuotaBatch,
  importSessionLaunchEvidence,
  importSkillObservations,
  recordDelegationQualification,
  recordJiraSyncState,
} from '@ai-usage/usage-store/writer';
import { Effect } from 'effect';
import { compareStoredGuards, countSkillObservations, writeParsedJson } from './compare-stored-guards';
import { countQuotaExecutorsContext } from './compare-stored-guards-quota-executors-context';
import { countWorkThreads } from './compare-stored-guards-work-threads';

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

const DELEGATION_MACHINE = 'synthetic-delegation-machine';
const DELEGATION_CHECKOUT = '/synthetic/checkout';
const DELEGATION_SCOPE = {
  base: 'first-parent',
  baseRef: null,
  baseSha: 'b'.repeat(40),
  commitCount: 1,
  headRef: 'HEAD',
  headSha: 'a'.repeat(40),
  kind: 'commit',
} as const;

const syntheticQualification = (qualificationId: string): DelegationQualification => ({
  admissibleRouteIds: [],
  appliedRules: [],
  assumptions: [],
  checkout: { admittedBy: '/synthetic', path: DELEGATION_CHECKOUT, projectLabel: 'checkout' },
  checkoutFacts: null,
  omittedRoutes: 0,
  outcome: 'no-admissible-route',
  purpose: 'delegation',
  qualificationId,
  qualifiedAt: '2026-01-01T00:00:00.000Z',
  refusal: null,
  request: { action: 'read-only-review', digest: 'd'.repeat(64), taskCategory: 'correctness' },
  routes: [],
  schemaVersion: 1,
  scope: DELEGATION_SCOPE,
  validUntil: '2026-01-01T00:10:00.000Z',
  versions: {
    catalogRevision: '0123456789abcdef',
    policyRevision: 'fedcba9876543210',
    qualifier: 'delegation-qualifier/1',
    selectorContract: 'delegation-selection/1',
  },
});

const QUALIFICATION_IDS = {
  forged: '0c1d2e3f-4a5b-4c6d-8e9f-a0b1c2d3e4f2',
  kept: '0c1d2e3f-4a5b-4c6d-8e9f-a0b1c2d3e4f1',
  versionTwo: '0c1d2e3f-4a5b-4c6d-8e9f-a0b1c2d3e4f3',
} as const;

const syntheticJob = (jobId: string, idempotencyKey: string): NewDelegationJob => ({
  accountScope: 'personal',
  action: 'read-only-review',
  checkoutPath: DELEGATION_CHECKOUT,
  context: 'personal',
  effort: null,
  executorHarness: 'claude-code',
  idempotencyKey,
  jobId,
  machineId: DELEGATION_MACHINE,
  modelRequested: null,
  poolId: `${DELEGATION_MACHINE}/claude-code/personal`,
  qualification: syntheticQualification(QUALIFICATION_IDS.kept),
  qualificationId: QUALIFICATION_IDS.kept,
  request: {
    action: 'read-only-review',
    checkout: { path: DELEGATION_CHECKOUT },
    constraints: [],
    criteria: ['Synthetic criterion'],
    objective: 'Synthetic objective',
    schemaVersion: 1,
    scope: { commit: 'HEAD', kind: 'commit' },
    taskCategory: 'correctness',
  },
  requestDigest: 'd'.repeat(64),
  requestedAt: '2026-01-01T00:00:00.000Z',
  retryOf: null,
  routeId: 'route-a',
  scope: DELEGATION_SCOPE,
  selection: {
    kind: 'choice',
    qualificationId: QUALIFICATION_IDS.kept,
    routeId: 'route-a',
    selectorVersion: 'synthetic-selector',
  },
  selectionDigest: 's'.repeat(64),
  state: 'requested',
  taskCategory: 'correctness',
});

const SYNTHETIC_REVIEW = {
  checks: ['read the patch'],
  coverage: { notReviewed: [], reviewed: 'Everything.' },
  findings: [],
  limits: [],
  summary: 'Looks correct.',
};

/**
 * A disposable store with three finished jobs (one kept, one whose stored review gains an unknown key, one
 * whose stored selection loses its kind), two evaluations of the kept job (one damaged), and three
 * qualifications (one kept, one the engine's re-check refuses, one the store's read already skips).
 */
const syntheticDelegationStore = async (): Promise<string> => {
  const dbPath = await syntheticStore(() => undefined);
  const run = <Value, Failure>(effect: Effect.Effect<Value, Failure>) => Effect.runPromise(effect);
  for (const [jobId, key] of [
    ['job-kept', 'synthetic:kept:1'],
    ['job-bad-result', 'synthetic:result:1'],
    ['job-bad-selection', 'synthetic:selection:1'],
  ] as const) {
    await run(
      requestDelegationJob({ dbPath, job: syntheticJob(jobId, key), limits: { maxAttempts: 2, maxConcurrent: 5 } }),
    );
    await run(
      transitionDelegationJob({
        at: '2026-01-01T00:05:00.000Z',
        dbPath,
        jobId,
        patch: {
          endedAt: '2026-01-01T00:05:00.000Z',
          exitCode: 0,
          result: { excerpt: null, kind: 'review', review: SYNTHETIC_REVIEW },
          state: 'finished',
        },
      }),
    );
  }
  for (const evaluationId of ['evaluation-kept', 'evaluation-damaged']) {
    await run(
      recordDelegationEvaluation({
        dbPath,
        evaluation: {
          author: 'calling-model',
          authorLabel: 'synthetic',
          checks: ['bun test'],
          evaluationId,
          jobId: 'job-kept',
          kind: 'verification',
          note: 'Synthetic note.',
          recordedAt: '2026-01-01T00:06:00.000Z',
          verdict: 'confirmed',
        },
      }),
    );
  }
  for (const qualificationId of Object.values(QUALIFICATION_IDS)) {
    await run(
      recordDelegationQualification({
        dbPath,
        machineId: DELEGATION_MACHINE,
        purpose: 'delegation',
        qualification: syntheticQualification(qualificationId),
        requestDigest: 'd'.repeat(64),
      }),
    );
  }
  const db = new Database(dbPath);
  try {
    db.query(
      "UPDATE delegation_jobs SET result_json = json_set(result_json, '$.review.extra', 1) WHERE job_id = 'job-bad-result'",
    ).run();
    db.query(
      "UPDATE delegation_jobs SET selection_json = json_remove(selection_json, '$.kind') WHERE job_id = 'job-bad-selection'",
    ).run();
    db.query("UPDATE delegation_evaluations SET checks_json = '[1]' WHERE evaluation_id = 'evaluation-damaged'").run();
    db.query(
      "UPDATE delegation_qualifications SET qualification_json = json_set(qualification_json, '$.extra', 1) WHERE qualification_id = ?",
    ).run(QUALIFICATION_IDS.forged);
    db.query(
      "UPDATE delegation_qualifications SET qualification_json = json_set(qualification_json, '$.schemaVersion', 2) WHERE qualification_id = ?",
    ).run(QUALIFICATION_IDS.versionTwo);
  } finally {
    db.close();
  }
  return dbPath;
};

const qualificationKey = (qualificationId: string): string => JSON.stringify([DELEGATION_MACHINE, qualificationId]);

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

  test('reads every stored delegation job, evaluation and qualification as the store does', async () => {
    const dbPath = await syntheticDelegationStore();

    const { delegation } = await compareStoredGuards(dbPath);

    expect(delegation.tables).toBe(true);
    expect(delegation.jobs).toEqual({
      ok: { count: 1, idsSha256: sha256('job-kept'), outputSha256: expect.any(String) },
      readFailures: {},
      rows: 3,
      skipped: { count: 0, idsSha256: sha256('') },
      unreadable: {
        count: 2,
        idsSha256: sha256(['job-bad-result', 'job-bad-selection'].join('\n')),
        // The release tuple of each refused row, as the store hands it to the release path.
        outputSha256: sha256(
          ['job-bad-result', 'job-bad-selection']
            .map((jobId) => JSON.stringify({ jobId, launchMarker: null, releasedAt: null, state: 'finished' }))
            .join('\n'),
        ),
      },
    });
    expect(delegation.evaluations).toEqual({
      jobs: 1,
      read: { count: 1, idsSha256: sha256('job-kept'), outputSha256: expect.any(String) },
      readFailures: {},
      skipped: 1,
    });
    expect(delegation.qualifications).toEqual({
      readFailures: {},
      readSkipped: { count: 1, idsSha256: sha256(qualificationKey(QUALIFICATION_IDS.versionTwo)) },
      reparsed: {
        count: 1,
        idsSha256: sha256(qualificationKey(QUALIFICATION_IDS.kept)),
        outputSha256: sha256(JSON.stringify(syntheticQualification(QUALIFICATION_IDS.kept))),
      },
      reparseRefused: { count: 1, idsSha256: sha256(qualificationKey(QUALIFICATION_IDS.forged)) },
      rows: 3,
    });
  });

  test('prints the delegation family with no job id, qualification id, machine or path', async () => {
    const dbPath = await syntheticDelegationStore();
    const result = Bun.spawnSync(['bun', path.join(import.meta.dir, 'compare-stored-guards.ts'), '--db', dbPath]);

    expect(result.exitCode).toBe(0);
    const output = result.stdout.toString();
    for (const secret of [
      'job-kept',
      'job-bad',
      'evaluation-',
      ...Object.values(QUALIFICATION_IDS),
      DELEGATION_MACHINE,
      DELEGATION_CHECKOUT,
      'synthetic',
      dbPath,
    ]) {
      expect(output).not.toContain(secret);
    }
  });

  test('counts a read that fails under its tag and reason, never its message', async () => {
    const dbPath = await syntheticDelegationStore();
    const db = new Database(dbPath);
    try {
      db.query("UPDATE delegation_jobs SET result_json = '{' WHERE job_id = 'job-kept'").run();
      db.query("UPDATE delegation_evaluations SET checks_json = '[' WHERE evaluation_id = 'evaluation-kept'").run();
      db.query("UPDATE delegation_qualifications SET qualification_json = '{' WHERE qualification_id = ?").run(
        QUALIFICATION_IDS.kept,
      );
    } finally {
      db.close();
    }

    const { delegation } = await compareStoredGuards(dbPath);

    const failures = (ids: readonly string[]) => ({ count: ids.length, idsSha256: sha256([...ids].sort().join('\n')) });
    expect(delegation.jobs.readFailures).toEqual({ 'UsageStoreError, corrupt': failures(['job-kept']) });
    expect(delegation.jobs.ok.count).toBe(0);
    expect(delegation.evaluations.readFailures).toEqual({ 'UsageStoreError, corrupt': failures(['job-kept']) });
    expect(delegation.qualifications.readFailures).toEqual({
      'UsageStoreError, corrupt': failures([qualificationKey(QUALIFICATION_IDS.kept)]),
    });
  });

  test('counts a store without the delegation tables as having none', async () => {
    const dbPath = await syntheticStore((db) => {
      db.run('DROP TABLE delegation_evaluations');
    });

    const { delegation } = await compareStoredGuards(dbPath);

    expect(delegation.tables).toBe(false);
    expect(delegation.jobs.rows).toBe(0);
    expect(delegation.qualifications.rows).toBe(0);
    expect(delegation.evaluations.jobs).toBe(0);
  });

  test('refuses anything but one --db argument', () => {
    const result = Bun.spawnSync(['bun', path.join(import.meta.dir, 'compare-stored-guards.ts'), '--database', 'x']);
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toBe('');
    expect(result.stderr.toString()).toContain('Usage: bun tools/compare-stored-guards.ts --db');
  });
});

describe('compare-stored-guards: review attempts', () => {
  const REQUESTED = '2026-10-22T10:00:00.000Z';

  const refusedAttempt = (attemptId: string, sourceSessionId: string) => ({
    attemptId,
    candidateId: 'synthetic-candidate',
    declaration: null,
    executorHarness: 'claude-code' as const,
    failureReason: 'Synthetic refusal',
    idempotencyKey: 'k'.repeat(64),
    machineId: machine.id,
    requestedAt: REQUESTED,
    state: 'refused' as const,
    target: {
      checkoutOrigin: null,
      checkoutPath: null,
      desktopSessionId: null,
      harness: 'claude',
      projectLabel: 'Synthetic project',
      sessionTitle: 'Synthetic title',
      sourceSessionId,
    },
  });

  /** A disposable store holding the given refused attempts, then `tamper` rewrites columns past the table's checks. */
  const attemptStore = async (
    attempts: readonly (readonly [attemptId: string, sourceSessionId: string])[],
    tamper: (db: Database) => void,
  ): Promise<string> => {
    const dbPath = await syntheticStore(() => undefined);
    for (const [attemptId, sourceSessionId] of attempts) {
      await Effect.runPromise(requestReviewAttempt({ attempt: refusedAttempt(attemptId, sourceSessionId), dbPath }));
    }
    const db = new Database(dbPath);
    try {
      db.run('PRAGMA ignore_check_constraints = ON');
      tamper(db);
    } finally {
      db.close();
    }
    return dbPath;
  };

  test('reads every stored attempt through the store, counting skipped, listed, failed and truncated reads', async () => {
    const crowded = Array.from(
      { length: REVIEW_ATTEMPT_BOUNDS.maxListLimit + 1 },
      (_, index) => [`attempt-crowded-${index}`, 'session-crowded'] as const,
    );
    const dbPath = await attemptStore(
      [
        ['attempt-kept', 'session-kept'],
        ['attempt-wrong-shape', 'session-wrong-shape'],
        ['attempt-wrong-state', 'session-wrong-state'],
        ['attempt-corrupt', 'session-corrupt'],
        ...crowded,
      ],
      (db) => {
        db.run(`UPDATE review_attempts SET scope_json = '{"x":1}' WHERE attempt_id = 'attempt-wrong-shape'`);
        db.run(`UPDATE review_attempts SET state = 'unknown' WHERE attempt_id = 'attempt-wrong-state'`);
        db.run(`UPDATE review_attempts SET scope_json = '{' WHERE attempt_id = 'attempt-corrupt'`);
      },
    );

    const { reviewAttempts } = await compareStoredGuards(dbPath);

    expect(reviewAttempts).toEqual({
      attempts: 1 + REVIEW_ATTEMPT_BOUNDS.maxListLimit,
      attemptsSha256: expect.any(String),
      partitions: 5,
      readFailures: { 'UsageStoreError, corrupt': 1 },
      rows: 4 + crowded.length,
      rowsInFailedReads: 1,
      rowsNotReached: 1,
      skipped: 2,
      truncatedReads: 1,
      unreadable: 1,
      unreadableSha256: sha256(
        JSON.stringify([
          {
            attemptId: 'attempt-wrong-shape',
            endedAt: null,
            executorHarness: 'claude-code',
            launchSessionId: null,
            releasedAt: null,
            state: 'refused',
          },
        ]),
      ),
    });
    const printed = JSON.stringify(reviewAttempts);
    for (const secret of ['attempt-', 'session-', 'Synthetic', machine.id, path.dirname(dbPath)]) {
      expect(printed).not.toContain(secret);
    }
  });

  test('answers the same digests for the same store, and zero counts for a store without attempts', async () => {
    const dbPath = await attemptStore([['attempt-kept', 'session-kept']], () => undefined);
    const first = (await compareStoredGuards(dbPath)).reviewAttempts;
    expect((await compareStoredGuards(dbPath)).reviewAttempts).toEqual(first);
    expect(first).toMatchObject({ attempts: 1, partitions: 1, rows: 1, skipped: 0, unreadable: 0 });

    const empty = await attemptStore([], () => undefined);
    expect((await compareStoredGuards(empty)).reviewAttempts).toEqual({
      attempts: 0,
      attemptsSha256: sha256('[]'),
      partitions: 0,
      readFailures: {},
      rows: 0,
      rowsInFailedReads: 0,
      rowsNotReached: 0,
      skipped: 0,
      truncatedReads: 0,
      unreadable: 0,
      unreadableSha256: sha256('[]'),
    });
  });
});

describe('compare-stored-guards, collection facts', () => {
  const codexObservation = (sourceSessionId: string) => ({
    format: 'codex-work-v1',
    sourceSessionId,
    originator: null,
    source: null,
    threadSource: null,
    forkedFromId: null,
    lastEventAt: '2026-10-22T10:05:00.000Z',
    latestUserMessageAt: null,
    requests: [],
    omittedRequests: 0,
    rejectedRecords: 0,
  });
  const skillObservation = (observationKey: string, tier: 'declared' | 'exposed') => ({
    argsPresent: null,
    harnessKey: 'claude',
    observationKey,
    observedAt: '2026-10-22T10:05:00.000Z',
    projectPath: null,
    resolvedPath: null,
    sessionId: 'session-1',
    skillName: 'review',
    success: null,
    tier,
  });
  const launchEdge = (launchKey: string) => ({
    childSourceSessionId: null,
    evidence: 'claude-tool-call' as const,
    kind: 'spawn' as const,
    launchKey,
    occurredAt: '2026-10-22T10:05:00.000Z',
    parentSourceSessionId: 'parent-1',
  });

  /** A store with three facts of each family; `tamper` then rewrites some of them as a damaged store would hold them. */
  const collectionFactStore = async (tamper: (db: Database) => void): Promise<string> => {
    const dbPath = await syntheticStore(() => undefined);
    const observedAt = '2026-10-22T11:00:00.000Z';
    await Effect.runPromise(
      importCodexWorkObservations({
        dbPath,
        machineId: machine.id,
        observedAt,
        observations: ['codex-a', 'codex-b', 'codex-c'].map(codexObservation),
      }),
    );
    await Effect.runPromise(
      importSkillObservations({
        dbPath,
        machineId: machine.id,
        observations: [
          skillObservation('skill-a', 'declared'),
          skillObservation('skill-b', 'declared'),
          skillObservation('skill-c', 'exposed'),
        ],
      }),
    );
    await Effect.runPromise(
      importSessionLaunchEvidence({
        dbPath,
        evidence: [
          { complete: true, edges: ['edge-a', 'edge-b', 'edge-c'].map(launchEdge), parentSourceSessionId: 'parent-1' },
        ],
        harnessKey: 'claude',
        machineId: machine.id,
        observedAt,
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

  test('reads every fact back through the store queries and counts the refused ones, by skipped counter', async () => {
    const dbPath = await collectionFactStore((db) => {
      db.run(
        "UPDATE codex_work_observations SET observation_json = json_set(observation_json, '$.extra', 1) WHERE source_session_id = 'codex-b'",
      );
      db.run("UPDATE skill_observations SET harness_key = ' ' WHERE observation_key IN ('skill-b', 'skill-c')");
      db.run("UPDATE session_launch_edges SET kind = 'fork' WHERE launch_key = 'edge-c'");
    });

    const facts = (await compareStoredGuards(dbPath)).collectionFacts;
    const noFailure = { reads: {}, rows: 0 };

    expect(facts.codexWorkObservations).toEqual({
      incompleteSessionIdsSha256: expect.any(String),
      observations: 2,
      observationsSha256: expect.any(String),
      readFailures: noFailure,
      reads: 1,
      rows: 3,
      rowsNotReached: 0,
      skipped: 1,
    });
    expect(facts.skillObservations).toEqual({
      observations: 1,
      observationsSha256: expect.any(String),
      readFailures: noFailure,
      // One partition per (machine, harness, skill, tier): the refused rows carry a harness of their own.
      reads: 3,
      refusedRows: { exposure: 1, invocation: 1, unknown: 0 },
      rows: 3,
      rowsNotReached: 0,
      skipped: 2,
      truncatedReads: 0,
    });
    expect(facts.sessionLaunchEdges).toEqual({
      coverageRows: 1,
      edgeRows: 3,
      edges: 2,
      edgesSha256: expect.any(String),
      readFailures: noFailure,
      reads: 1,
      rowsNotReached: 0,
      sessions: 1,
      sessionsSha256: expect.any(String),
      skipped: 1,
      truncatedReads: 0,
    });
  });

  test('a refused fact changes the counts and the digest of what the reads return', async () => {
    const intact = (await compareStoredGuards(await collectionFactStore(() => undefined))).collectionFacts;
    const damaged = (
      await compareStoredGuards(
        await collectionFactStore((db) => {
          db.run(
            "UPDATE codex_work_observations SET observation_json = json_set(observation_json, '$.omittedRequests', -1) WHERE source_session_id = 'codex-a'",
          );
          db.run("UPDATE session_launch_edges SET occurred_at = '2026-10-22T10:05:00Z' WHERE launch_key = 'edge-a'");
        }),
      )
    ).collectionFacts;

    expect(intact).toMatchObject({
      codexWorkObservations: { observations: 3, skipped: 0 },
      sessionLaunchEdges: { edges: 3, skipped: 0 },
      skillObservations: { observations: 3, skipped: 0 },
    });
    expect(damaged).toMatchObject({
      codexWorkObservations: { observations: 2, skipped: 1 },
      sessionLaunchEdges: { edges: 2, skipped: 1 },
      skillObservations: { observations: 3, skipped: 0 },
    });
    const digests = (facts: typeof intact) =>
      facts.codexWorkObservations === 'table-absent' || facts.sessionLaunchEdges === 'table-absent'
        ? []
        : [facts.codexWorkObservations.observationsSha256, facts.sessionLaunchEdges.edgesSha256];
    const [intactCodex, intactEdges] = digests(intact);
    const [damagedCodex, damagedEdges] = digests(damaged);
    expect(damagedCodex).not.toBe(intactCodex);
    expect(damagedEdges).not.toBe(intactEdges);
  });

  test('splits a skill partition the store read bound cuts short, so no read is truncated', async () => {
    const extra = 50_001;
    const dbPath = await collectionFactStore((db) => {
      const insert = db.query(
        `INSERT INTO skill_observations (harness_key, skill_name, tier, machine_id, session_id, observation_key,
           observed_at, project_path, resolved_path, args_present, success, first_observed_at, last_observed_at)
         VALUES ('codex', 'catalogue', 'exposed', ?, 'session-1', ?, ?, NULL, NULL, NULL, NULL, ?, ?)`,
      );
      db.transaction(() => {
        for (let index = 0; index < extra; index += 1) {
          const observedAt = new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString();
          insert.run(machine.id, `exposure-${index}`, observedAt, observedAt, observedAt);
        }
      })();
    });

    const skills = (await compareStoredGuards(dbPath)).collectionFacts.skillObservations;

    expect(skills).toMatchObject({
      observations: 3 + extra,
      readFailures: { reads: {}, rows: 0 },
      rows: 3 + extra,
      rowsNotReached: 0,
      skipped: 0,
      truncatedReads: 0,
    });
    // Two partitions read once each, and the large one split once: the whole read, then its two halves.
    expect(skills === 'table-absent' ? 0 : skills.reads).toBe(5);
  });

  test('counts a failed split read by the rows of its own instants, not by the whole partition', async () => {
    const instants = [
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:01:00.000Z',
      '2026-01-01T00:02:00.000Z',
      '2026-01-01T00:03:00.000Z',
    ] as const;
    // Six rows over four instants: two at the first and the last, one at each between.
    const rows = [instants[0], instants[0], instants[1], instants[2], instants[3], instants[3]];
    const dbPath = await collectionFactStore((db) => {
      const insert = db.query(
        `INSERT INTO skill_observations (harness_key, skill_name, tier, machine_id, session_id, observation_key,
           observed_at, project_path, resolved_path, args_present, success, first_observed_at, last_observed_at)
         VALUES ('codex', 'catalogue', 'exposed', ?, 'session-1', ?, ?, NULL, NULL, NULL, NULL, ?, ?)`,
      );
      for (const [index, observedAt] of rows.entries()) {
        insert.run(machine.id, `exposure-${index}`, observedAt, observedAt, observedAt);
      }
    });
    // A read bound of two rows cuts the six-row partition short; the read of its older half (the first two
    // instants, three rows) then fails with the store's own typed error (a read bound it refuses).
    const read: typeof querySkillObservations = (input) =>
      querySkillObservations({
        ...input,
        maximumObservations:
          input.skillName === 'catalogue' && input.from === instants[0] && input.to === instants[1] ? 0 : 2,
      });

    const skills = await countSkillObservations(dbPath, read);

    expect(skills).toMatchObject({
      observations: 3 + 3,
      readFailures: { rows: 3 },
      rows: 3 + rows.length,
      rowsNotReached: 0,
      skipped: 0,
      truncatedReads: 0,
    });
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
    // The reader decodes each stored presentation row (plan 148, packet D2): the row with an unknown key
    // is refused there, with the reader's plain `Error`, before any result parser sees the page.
    expect(Object.keys(comparison.sessions.failed)[0]).toEndWith(', Error');
    expect(comparison.sessionLookup).toMatchObject(succeeded(0));
  });

  test('prints under each single read kind the digest of that read’s own result', async () => {
    const dbPath = await servedStore();
    const first = (await compareStoredGuards(dbPath)).servedRevision;
    const second = (await compareStoredGuards(dbPath)).servedRevision;

    // The digest of one successful read: the sha256 of the line holding the sha256 of its JSON.
    const digestOf = (value: unknown): string => sha256(sha256(JSON.stringify(value)));
    const { revision } = await Effect.runPromise(queryCurrentServedReportRevision({ dbPath }));
    const scope = {
      filters: { fields: {}, harness: [], machine: [], origin: [], query: '' },
      range: { from: null, to: null },
      revision,
    };
    const expected = {
      bootstrap: digestOf(await Effect.runPromise(queryCurrentServedReportRevisionBootstrap({ dbPath }))),
      breakdown: digestOf(
        await Effect.runPromise(
          queryServedRevisionData({
            dbPath,
            kind: 'breakdown',
            request: { includeObservatory: true, query: scope },
            revision,
          }),
        ),
      ),
      overview: digestOf(
        await Effect.runPromise(
          queryServedRevisionData({
            dbPath,
            kind: 'overview',
            request: { includeAdvanced: true, query: scope, timeline: { dimension: 'model', granularity: 'week' } },
            revision,
          }),
        ),
      ),
      support: digestOf(await Effect.runPromise(queryServedReportRevisionSupport({ dbPath, revision }))),
    };
    for (const kind of ['bootstrap', 'breakdown', 'overview', 'support'] as const) {
      expect([kind, first[kind].resultsSha256]).toEqual([kind, expected[kind]]);
      expect([kind, second[kind].resultsSha256]).toEqual([kind, expected[kind]]);
    }
    // Every kind's digest is its own: no two kinds print the same one, and none is the digest of no read.
    const digests = Object.values(first)
      .filter((count) => typeof count === 'object')
      .map((count) => count.resultsSha256);
    expect(digests).toHaveLength(8);
    expect(new Set(digests).size).toBe(8);
    expect(digests).not.toContain(sha256(''));
  });

  test('counts a refused session detail anchor under the anchor read, beside the lookup that still succeeds', async () => {
    // The plain session's stored source row carries a source-control context its parser refuses: only the
    // anchor reads that row's source.
    const dbPath = await servedStore((db) => {
      db.run(
        `UPDATE served_report_rows SET source_row_json = json_set(source_row_json, '$.source.vcs', json('{"bogus":1}')) WHERE json_extract(source_row_json, '$.source.sourceSessionId') = 'alone'`,
      );
    });
    const comparison = (await compareStoredGuards(dbPath)).servedRevision;

    expect(comparison.sessions).toMatchObject(succeeded(1));
    expect(comparison.sessionDetailAnchor).toMatchObject({
      failed: { 'UsageStoreError, corrupt, Error': 1 },
      succeeded: 2,
    });
    expect(comparison.sessionLookup).toMatchObject(succeeded(3));
    expect(comparison.sessionDetailAnchor.resultsSha256).not.toBe(comparison.sessionLookup.resultsSha256);
  });

  test('names a missing current revision and reads nothing else', async () => {
    const dbPath = await syntheticStore(() => undefined);
    const comparison = (await compareStoredGuards(dbPath)).servedRevision;

    expect(comparison.current).toStartWith('UsageStoreError, ');
    expect(comparison.sessions).toEqual({ failed: {}, resultsSha256: sha256(''), succeeded: 0 });
  });
});

describe('compare-stored-guards: work threads', () => {
  const threadId = (index: number): string => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
  const childId = (thread: number, index: number): string =>
    `${String(thread).padStart(8, '0')}-0000-4000-9000-${String(index).padStart(12, '0')}`;
  const at = (minute: number): string => new Date(Date.UTC(2026, 9, 24, 9, 0) + minute * 60_000).toISOString();

  const insertThread = (db: Database, index: number, changes: Readonly<Record<string, unknown>> = {}): void => {
    const row: Record<string, unknown> = {
      created_at: at(0),
      follow_revision: 1,
      follow_state: 'following',
      last_activity_at: at(index),
      machine_id: machine.id,
      origin: 'user',
      thread_id: threadId(index),
      title: `Synthetic task ${index}`,
      updated_at: at(index),
      ...changes,
    };
    const columns = Object.keys(row);
    db.query(`INSERT INTO work_threads (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(
      ...(Object.values(row) as (string | number | null)[]),
    );
  };
  const insertLink = (
    db: Database,
    thread: number,
    index: number,
    changes: { detached?: boolean; kind?: string } = {},
  ) =>
    db
      .query(
        `INSERT INTO work_thread_links (link_id, thread_id, kind, link_key, provenance, created_at, detached_at)
         VALUES (?, ?, ?, ?, 'user', ?, ?)`,
      )
      .run(
        childId(thread, index),
        threadId(thread),
        changes.kind ?? 'jira-issue',
        `jira:default/SYN-${index}`,
        at(index),
        changes.detached === true ? at(index + 1) : null,
      );
  const insertEvent = (
    db: Database,
    thread: number,
    index: number,
    changes: Readonly<Record<string, unknown>> = {},
  ) => {
    const event = {
      acknowledgedRemainders: [],
      at: at(index),
      eventId: childId(thread, index),
      fromState: null,
      kind: 'note',
      linkKey: null,
      reason: `Synthetic note ${index}`,
      threadId: threadId(thread),
      toState: null,
      ...changes,
    };
    db.query('INSERT INTO work_thread_events (event_id, thread_id, at, event_json) VALUES (?, ?, ?, ?)').run(
      event.eventId,
      threadId(thread),
      event.at,
      JSON.stringify(event),
    );
  };

  /** A store whose Work thread tables `plant` fills, the store's CHECK constraints set aside as a damaged store's. */
  const workThreadStore = (plant: (db: Database) => void): Promise<string> =>
    syntheticStore((db) => {
      db.exec('PRAGMA ignore_check_constraints = ON');
      db.exec('PRAGMA foreign_keys = OFF');
      db.transaction(() => plant(db))();
    });

  test('reads every thread, link and event through the store, refused ones failing or skipped as the store does', async () => {
    const dbPath = await workThreadStore((db) => {
      insertThread(db, 1);
      insertThread(db, 2, { done_at: at(30), follow_state: 'done' });
      // Refused: an unknown intent fails each read of this thread, and the open tab's page that holds it.
      insertThread(db, 3, { intent: 'maybe' });
      insertThread(db, 4);
      insertLink(db, 1, 1);
      insertLink(db, 1, 2, { detached: true });
      // Refused: a link kind the store's vocabulary does not hold fails its thread's link read.
      insertLink(db, 4, 1, { kind: 'issue' });
      insertLink(db, 4, 2);
      insertEvent(db, 1, 1);
      insertEvent(db, 1, 2, { extra: 1 });
      insertEvent(db, 2, 1);
      db.query('INSERT INTO work_thread_events (event_id, thread_id, at, event_json) VALUES (?, ?, ?, ?)').run(
        childId(2, 2),
        threadId(2),
        at(2),
        '{"kind":',
      );
    });
    const count = await countWorkThreads(dbPath);
    const direct = async <A>(read: Effect.Effect<A, unknown>): Promise<A> => await Effect.runPromise(read);
    const keptThreads = await Promise.all(
      [1, 2, 4].map((index) => direct(queryWorkThreadById({ dbPath, threadId: threadId(index) }))),
    );
    expect(count.tablesPresent).toBe(true);
    expect(count.threads).toEqual({
      readFailures: { 'UsageStoreError, corrupt': 1 },
      returned: 3,
      returnedSha256: sha256(JSON.stringify(keptThreads)),
      rows: 4,
    });
    const linksOfOne = await direct(queryWorkThreadLinks({ dbPath, threadIds: [threadId(1)] }));
    expect(count.links).toEqual({
      readFailures: { 'UsageStoreError, corrupt': 1 },
      reads: 4,
      returned: 2,
      returnedSha256: sha256(JSON.stringify(linksOfOne)),
      rows: 4,
      rowsInFailedReads: 2,
      rowsNotQueryable: 0,
      rowsNotReached: 0,
      skipped: 0,
      truncatedReads: 0,
    });
    const events = await Promise.all(
      [1, 2, 3, 4].map((index) => direct(queryWorkThreadEvents({ dbPath, threadId: threadId(index) }))),
    );
    expect(count.events).toEqual({
      readFailures: {},
      reads: 4,
      returned: 2,
      returnedSha256: sha256(JSON.stringify(events.flatMap((read) => read.events))),
      rows: 4,
      rowsInFailedReads: 0,
      rowsNotQueryable: 0,
      rowsNotReached: 0,
      skipped: 2,
      truncatedReads: 0,
    });
    const donePage = await direct(
      queryWorkThreadsPage({ dbPath, query: { cursor: null, limit: 100, project: null, search: null, tab: 'done' } }),
    );
    expect(count.tabs).toEqual({
      done: { pages: 1, readFailures: {}, rows: 1, rowsSha256: sha256(JSON.stringify(donePage.rows)) },
      open: { pages: 1, readFailures: { 'UsageStoreError, corrupt': 1 }, rows: 0, rowsSha256: sha256('[]') },
    });
    const printed = JSON.stringify(await compareStoredGuards(dbPath));
    for (const secret of [
      threadId(1),
      childId(1, 1),
      'Synthetic task',
      'Synthetic note',
      'SYN-1',
      machine.id,
      dbPath,
    ]) {
      expect(printed).not.toContain(secret);
    }
  });

  test('follows the cursor of each tab, and counts a thread whose history passes the read bound as truncated', async () => {
    const dbPath = await workThreadStore((db) => {
      for (let index = 1; index <= 101; index += 1) {
        insertThread(db, index);
      }
      for (let index = 1; index <= 501; index += 1) {
        insertEvent(db, 1, index);
      }
      for (let index = 1; index <= 502; index += 1) {
        insertLink(db, 2, index, { detached: true });
      }
      insertLink(db, 2, 1000);
      // An event that names no stored thread.
      db.query('INSERT INTO work_thread_events (event_id, thread_id, at, event_json) VALUES (?, ?, ?, ?)').run(
        childId(999, 1),
        threadId(999),
        at(1),
        '{}',
      );
    });
    const count = await countWorkThreads(dbPath);
    expect(count.tabs.open).toMatchObject({ pages: 2, readFailures: {}, rows: 101 });
    expect(count.threads).toMatchObject({ readFailures: {}, returned: 101, rows: 101 });
    expect(count.events).toMatchObject({
      reads: 101,
      returned: WORK_THREAD_BOUNDS.maxEventsPerThread,
      rows: 502,
      rowsNotQueryable: 0,
      rowsNotReached: 2,
      skipped: 0,
      truncatedReads: 1,
    });
    expect(count.links).toMatchObject({
      reads: 101,
      returned: WORK_THREAD_BOUNDS.maxEventsPerThread + 1,
      rows: 503,
      rowsNotReached: 2,
      truncatedReads: 1,
    });
  });

  test('counts the links and events of a thread id the per-thread reads refuse as not queryable', async () => {
    const dbPath = await workThreadStore((db) => {
      insertThread(db, 1, { thread_id: 'synthetic-thread' });
      db.query(
        `INSERT INTO work_thread_links (link_id, thread_id, kind, link_key, provenance, created_at)
         VALUES (?, 'synthetic-thread', 'jira-issue', 'jira:default/SYN-1', 'user', ?)`,
      ).run(childId(1, 1), at(1));
      db.query(
        "INSERT INTO work_thread_events (event_id, thread_id, at, event_json) VALUES (?, 'synthetic-thread', ?, '{}')",
      ).run(childId(1, 2), at(2));
    });
    const count = await countWorkThreads(dbPath);
    // The thread itself is read by its id, and its guard refuses the id.
    expect(count.threads).toMatchObject({ readFailures: { 'UsageStoreError, corrupt': 1 }, returned: 0, rows: 1 });
    expect(count.links).toMatchObject({ reads: 0, rows: 1, rowsNotQueryable: 1, rowsNotReached: 0 });
    expect(count.events).toMatchObject({ reads: 0, rows: 1, rowsNotQueryable: 1, rowsNotReached: 0 });
  });

  test('counts an empty store as present and empty, and a store without the tables as absent', async () => {
    const empty = await countWorkThreads(await workThreadStore(() => undefined));
    expect(empty).toEqual({
      events: expect.objectContaining({ reads: 0, returned: 0, rows: 0 }),
      links: expect.objectContaining({ reads: 0, returned: 0, rows: 0 }),
      tablesPresent: true,
      tabs: {
        done: { pages: 1, readFailures: {}, rows: 0, rowsSha256: sha256('[]') },
        open: { pages: 1, readFailures: {}, rows: 0, rowsSha256: sha256('[]') },
      },
      threads: { readFailures: {}, returned: 0, returnedSha256: sha256('[]'), rows: 0 },
    });
    const absent = await countWorkThreads(
      await syntheticStore((db) => {
        db.exec('DROP TABLE work_thread_events');
      }),
    );
    expect(absent.tablesPresent).toBe(false);
    expect(absent.threads.rows).toBe(0);
    expect(absent.tabs.open.pages).toBe(0);
  });
});

const QUOTA_MACHINES = ['synthetic-quota-a', 'synthetic-quota-b'] as const;

const syntheticQuotaObservation = (machineId: string, minute: number, accountScope: string | null) => ({
  accountScope,
  machineId,
  machineLabel: null,
  observedAt: `2026-07-01T10:${String(minute).padStart(2, '0')}:00.000Z`,
  plan: 'pro',
  providerGeneratedAt: null,
  providerKey: 'codex',
  providerLabel: 'Codex',
  source: { confidence: 'authoritative' as const, key: 'codex-app-server', mode: 'poll' as const },
  state: 'ok' as const,
  windows: [
    {
      blocked: false,
      group: '5h',
      id: 'primary',
      label: '5h',
      limitSeconds: 18_000,
      remainingPercent: 100 - minute,
      resetsAt: null,
      scope: 'provider' as const,
      usedPercent: minute,
    },
  ],
});

const syntheticExecutorObservation = (machineId: string, harness: 'claude-code' | 'codex', minute: number) => ({
  authEvidence: `${harness} status exit 0`,
  authMethod: null,
  authState: 'logged-in' as const,
  binaryPath: `/synthetic/bin/${harness}`,
  harness,
  machineId,
  observedAt: `2026-07-01T10:${String(minute).padStart(2, '0')}:00.000Z`,
  outcome: 'observed' as const,
  version: '1.0.0',
});

/**
 * A served store plus five quota observations on one machine (each its own instant, distinct readings, so none
 * coalesces), two on another under an account scope, and three executor observations on two machines.
 */
const quotaExecutorStore = async (tamper: (db: Database) => void = () => undefined): Promise<string> => {
  const dbPath = await servedStore();
  await Effect.runPromise(
    importProviderQuotaBatch({
      checkpointUpdates: [],
      dbPath,
      items: [
        ...[1, 2, 3, 4, 5].map((minute) => ({
          observation: syntheticQuotaObservation(QUOTA_MACHINES[0], minute, null),
          sourceEventKey: `a-${minute}`,
        })),
        ...[6, 7].map((minute) => ({
          observation: syntheticQuotaObservation(QUOTA_MACHINES[1], minute, 'synthetic-account'),
          sourceEventKey: `b-${minute}`,
        })),
      ],
    }),
  );
  await Effect.runPromise(
    importExecutorObservations({
      dbPath,
      observations: [
        syntheticExecutorObservation('synthetic-executor-a', 'codex', 1),
        syntheticExecutorObservation('synthetic-executor-a', 'codex', 2),
        syntheticExecutorObservation('synthetic-executor-b', 'claude-code', 3),
      ],
    }),
  );
  const db = new Database(dbPath);
  try {
    db.exec('PRAGMA ignore_check_constraints = ON');
    tamper(db);
  } finally {
    db.close();
  }
  return dbPath;
};

describe('compare-stored-guards: quota, executors and served local context', () => {
  test('reads every quota, executor and local context row through the store, in reads no bound cuts', async () => {
    const dbPath = await quotaExecutorStore();
    const counts = await countQuotaExecutorsContext(dbPath, { quotaReadMaximum: 3 });

    // Five rows in one partition, two per read at most (one anchor per read): three reads; two rows in the other.
    expect(counts.quotaHistory).toMatchObject({
      partitions: 2,
      readFailures: {},
      reads: 4,
      rows: 7,
      rowsInFailedReads: 0,
      rowsNotReturned: 0,
      skipped: 0,
      truncatedReads: 0,
    });
    expect(counts.quotaLatest).toMatchObject({
      heads: 2,
      readFailures: {},
      returned: 2,
      skipped: 0,
      truncatedReads: 0,
    });
    expect(counts.executorLatest).toMatchObject({ machines: 2, readFailures: {}, reads: 2, returned: 2, skipped: 0 });
    expect(counts.executorHistory).toMatchObject({
      partitions: 2,
      readFailures: {},
      returned: 3,
      rows: 3,
      rowsNotQueryable: 0,
      skipped: 0,
    });
    expect(counts.servedLocalContext).toMatchObject({ readFailures: {}, reads: 1, returned: 1, revisions: 1 });
    expect(await countQuotaExecutorsContext(dbPath, { quotaReadMaximum: 3 })).toEqual(counts);
    expect((await compareStoredGuards(dbPath)).quotaExecutorsContext).toMatchObject({
      quotaHistory: { reads: 2, rows: 7, rowsNotReturned: 0, truncatedReads: 0 },
    });
  });

  test('a refused row changes the counts and the digests, under the policy of its read', async () => {
    const dbPath = await quotaExecutorStore();
    const before = await countQuotaExecutorsContext(dbPath, { quotaReadMaximum: 3 });
    const tamperedPath = await quotaExecutorStore((db) => {
      db.run("UPDATE provider_quota_observations SET state = 'unknown' WHERE first_observed_at = ?", [
        '2026-07-01T10:05:00.000Z',
      ]);
      db.run("UPDATE executor_observations SET auth_evidence = ' ' WHERE machine_id = 'synthetic-executor-b'");
      db.run("UPDATE served_report_local_context SET context_json = '{}', context_bytes = 2");
    });
    const after = await countQuotaExecutorsContext(tamperedPath, { quotaReadMaximum: 3 });

    // The refused quota row is the latest of its partition: skipped by its own read and by the latest read.
    expect(after.quotaHistory).toMatchObject({ readFailures: {}, rowsNotReturned: 1, skipped: 1, truncatedReads: 0 });
    expect(after.quotaHistory.digest).not.toBe(before.quotaHistory.digest);
    expect(after.quotaLatest).toMatchObject({ returned: 1, skipped: 1 });
    expect(after.executorLatest).toMatchObject({ returned: 1, skipped: 1 });
    expect(after.executorHistory).toMatchObject({ returned: 2, skipped: 1 });
    expect(after.executorHistory.digest).not.toBe(before.executorHistory.digest);
    expect(after.servedLocalContext).toMatchObject({
      readFailures: { 'UsageStoreError, corrupt, Error': 1 },
      returned: 0,
    });
  });

  test('counts the rows of a failed quota read apart from the rows no read returned', async () => {
    // Every quota read joins the window table: without it each read fails, and no row is reported as refused.
    const dbPath = await quotaExecutorStore((db) => {
      db.run('DROP TABLE provider_quota_windows');
    });
    const counts = await countQuotaExecutorsContext(dbPath, { quotaReadMaximum: 3 });
    expect(counts.quotaHistory).toMatchObject({
      reads: 4,
      returned: 0,
      rows: 7,
      rowsInFailedReads: 7,
      rowsNotReturned: 0,
    });
    expect(Object.values(counts.quotaHistory.readFailures).reduce((total, count) => total + count, 0)).toBe(4);
  });

  test('counts a quota instant holding more rows than one read returns as a truncated read', async () => {
    const dbPath = await quotaExecutorStore((db) => {
      db.run("UPDATE provider_quota_observations SET first_observed_at = '2026-07-01T10:01:00.000Z'");
    });
    const counts = await countQuotaExecutorsContext(dbPath, { quotaReadMaximum: 3 });
    expect(counts.quotaHistory.truncatedReads).toBeGreaterThan(0);
  });

  test('counts a store without these tables as having none', async () => {
    const dbPath = await syntheticStore(() => undefined);
    const db = new Database(dbPath);
    for (const table of [
      'provider_quota_latest_heads',
      'provider_quota_windows',
      'provider_quota_source_events',
      'provider_quota_observations',
      'executor_observations',
      'served_report_local_context',
    ]) {
      db.run(`DROP TABLE IF EXISTS ${table}`);
    }
    db.close();
    const counts = await countQuotaExecutorsContext(dbPath);
    expect(counts.quotaHistory).toMatchObject({ partitions: 0, reads: 0, rows: 0 });
    expect(counts.executorHistory).toMatchObject({ partitions: 0, reads: 0, rows: 0 });
    expect(counts.executorLatest).toMatchObject({ machines: 0, reads: 0 });
    expect(counts.servedLocalContext).toMatchObject({ reads: 0, revisions: 0 });
  });
});
