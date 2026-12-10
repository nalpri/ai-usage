import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FocusedReportSupport } from '@ai-usage/report-core/focused-report-query';
import type { SerializedRow } from '@ai-usage/report-core/report-data';
import {
  REVIEW_ATTEMPT_BOUNDS,
  type ReviewAttempt,
  type ReviewAttemptTarget,
  type UnreadableReviewAttempt,
} from '@ai-usage/report-core/work-attempts';
import { parseClaudeDesktopSessionObservation } from '@ai-usage/report-core/work-attention';
import type { ExecutorDeclaration } from '@ai-usage/report-core/work-executors';
import { Effect } from 'effect';
import type { UsageStoreError } from './errors';
import { queryReviewAttempts, queryReviewTargetResolution, USAGE_STORE_SCHEMA_VERSION } from './reader';
import type { NewReviewAttempt, RequestReviewAttemptResult } from './review-attempt-store';
import {
  importClaudeDesktopSessions,
  initializeUsageStore,
  markReviewAttemptsLost,
  publishServedReportRevision,
  releaseReviewAttemptReservation,
  requestReviewAttempt,
  transitionReviewAttempt,
  updateUsageMachineLabel,
} from './writer';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

const MACHINE = 'machine-attempts';
const NOW = '2026-10-22T10:00:00.000Z';
const LATER = '2026-10-22T10:00:15.000Z';
const declaration: ExecutorDeclaration = {
  accountScope: 'personal',
  authorization: 'allowed',
  capabilities: ['read-only-review'],
  declaredAt: '2026-10-21T08:00:00.000Z',
  effort: null,
  harness: 'claude-code',
  machineId: MACHINE,
  model: null,
  quality: 'review-capable',
  subscription: 'verified',
  targets: [{ kind: 'any-local-session' }],
};
const target: ReviewAttemptTarget = {
  checkoutOrigin: 'desktop-cwd',
  checkoutPath: '/home/fixture/work/project',
  desktopSessionId: 'local_one',
  harness: 'claude',
  projectLabel: 'project',
  sessionTitle: 'Fixture: desktop session',
  sourceSessionId: 'cli-1',
};
const POOL = 'declared:["machine-attempts","claude-code","personal"]';
type RequestedReviewAttempt = Extract<NewReviewAttempt, { readonly state: 'requested' }>;
type RefusedReviewAttempt = Extract<NewReviewAttempt, { readonly state: 'refused' }>;
/** A wide pool: these tests are about identities and transitions, not the shared limit. */
const RESERVATION: RequestedReviewAttempt['reservation'] = {
  baseSha: 'b'.repeat(40),
  headSha: 'a'.repeat(40),
  maxConcurrent: 8,
  poolId: POOL,
};
/** A reservation of another revision of the same checkout, so several rows can be live at once. */
const reservationOf = (headDigit: string): RequestedReviewAttempt['reservation'] => ({
  ...RESERVATION,
  headSha: headDigit.repeat(40),
});
const newAttempt = (overrides: Partial<RequestedReviewAttempt> = {}): RequestedReviewAttempt => ({
  candidateId: POOL,
  declaration,
  executorHarness: 'claude-code',
  idempotencyKey: 'k'.repeat(64),
  machineId: MACHINE,
  requestedAt: NOW,
  reservation: RESERVATION,
  state: 'requested',
  target,
  ...overrides,
});
const newRefusal = (overrides: Partial<RefusedReviewAttempt> = {}): RefusedReviewAttempt => ({
  candidateId: POOL,
  declaration: null,
  executorHarness: 'claude-code',
  idempotencyKey: 'k'.repeat(64),
  machineId: MACHINE,
  requestedAt: NOW,
  state: 'refused',
  target,
  ...overrides,
});

const createStore = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'usage-store-review-attempts-'));
  roots.push(root);
  const dbPath = path.join(root, 'usage-store.sqlite');
  await Effect.runPromise(initializeUsageStore({ dbPath }));
  return dbPath;
};

const run = <Value>(effect: Effect.Effect<Value, UsageStoreError>): Promise<Value> => Effect.runPromise(effect);

/** The row an insert or a reuse answered with; a reservation refusal is a failure of the test, not a row. */
const attemptOf = (result: RequestReviewAttemptResult): ReviewAttempt => {
  if (result.kind === 'inserted' || result.kind === 'reused') {
    return result.attempt;
  }
  throw new Error(`expected an attempt row, got ${result.kind}: ${result.message}`);
};

describe('review attempt store', () => {
  test('persists the native turn and separate stop observations without releasing a running attempt', async () => {
    const dbPath = await createStore();
    const created = await run(requestReviewAttempt({ dbPath, attempt: newAttempt({ executorHarness: 'codex' }) }));
    const attemptId = attemptOf(created).attemptId;
    await run(
      transitionReviewAttempt({
        dbPath,
        attemptId,
        at: LATER,
        patch: {
          state: 'running',
          nativeSessionId: 'native-thread',
          nativeTurnId: 'native-turn',
          stopRequestedAt: LATER,
        },
      }),
    );
    const running = await run(queryReviewAttempts({ dbPath, reserving: true }));
    expect(running.attempts[0]).toMatchObject({
      attemptId,
      state: 'running',
      nativeSessionId: 'native-thread',
      nativeTurnId: 'native-turn',
      stopRequestedAt: LATER,
      stopConfirmedAt: null,
    });
    const duplicate = await run(requestReviewAttempt({ dbPath, attempt: newAttempt({ executorHarness: 'codex' }) }));
    expect(duplicate.kind).toBe('reused');
    expect(attemptOf(duplicate).attemptId).toBe(attemptId);
    await run(
      transitionReviewAttempt({
        dbPath,
        attemptId,
        at: '2026-10-22T10:00:30.000Z',
        patch: {
          state: 'failed',
          stopConfirmedAt: '2026-10-22T10:00:30.000Z',
          resultExcerpt: 'Partial review retained',
          resultKind: 'error',
        },
      }),
    );
    const ended = await run(queryReviewAttempts({ dbPath }));
    expect(ended.attempts[0]).toMatchObject({
      stopRequestedAt: LATER,
      stopConfirmedAt: '2026-10-22T10:00:30.000Z',
      resultExcerpt: 'Partial review retained',
    });
    expect((await run(queryReviewAttempts({ dbPath, reserving: true }))).attempts).toHaveLength(0);
  });

  test('upgrades legacy review attempts with unknown stop evidence while retaining the reservation', async () => {
    const dbPath = await createStore();
    const created = await run(requestReviewAttempt({ dbPath, attempt: newAttempt() }));
    const db = new Database(dbPath);
    try {
      for (const column of ['native_turn_id', 'stop_requested_at', 'stop_confirmed_at']) {
        db.exec(`ALTER TABLE review_attempts DROP COLUMN ${column}`);
      }
    } finally {
      db.close();
    }
    const readBeforeUpgrade = await Effect.runPromiseExit(queryReviewAttempts({ dbPath }));
    expect(readBeforeUpgrade._tag).toBe('Failure');
    await run(initializeUsageStore({ dbPath }));
    const upgraded = await run(queryReviewAttempts({ dbPath, reserving: true }));
    expect(upgraded.attempts[0]).toMatchObject({
      attemptId: attemptOf(created).attemptId,
      nativeTurnId: null,
      stopRequestedAt: null,
      stopConfirmedAt: null,
    });
  });

  test('creates the additive table on open without touching user_version', async () => {
    const dbPath = await createStore();
    const db = new Database(dbPath, { readonly: true });
    try {
      expect(
        db.query("SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'review_attempts'").get(),
      ).toEqual({
        name: 'review_attempts',
      });
      expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: USAGE_STORE_SCHEMA_VERSION });
      const indexes = db
        .query("SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'review_attempts'")
        .all() as { name: string }[];
      expect(
        indexes
          .map(({ name }) => name)
          .filter((name) => !name.startsWith('sqlite_autoindex'))
          .sort(),
      ).toEqual(['idx_review_attempts_reserved_identity', 'idx_review_attempts_target']);
      const columns = (db.query('PRAGMA table_info(review_attempts)').all() as { name: string }[]).map(
        ({ name }) => name,
      );
      expect(columns).toEqual(
        expect.arrayContaining([
          'launch_session_id',
          'released_at',
          'release_evidence',
          'scope_json',
          'guarantee_json',
          'base_sha',
          'head_sha',
        ]),
      );
    } finally {
      db.close();
    }
  });

  test('upgrades a table created by the first version: adds the columns, releases its lost rows by name, swaps the index', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-store-review-attempts-legacy-'));
    roots.push(root);
    const dbPath = path.join(root, 'usage-store.sqlite');
    await run(initializeUsageStore({ dbPath }));
    // Rebuild the table exactly as the first version created it, with two lost rows on one key
    // (the earlier rule allowed that) and one live row.
    const legacy = new Database(dbPath);
    try {
      legacy.exec(`
        DROP TABLE review_attempts;
        CREATE TABLE review_attempts (
          attempt_id TEXT PRIMARY KEY, machine_id TEXT NOT NULL, idempotency_key TEXT NOT NULL,
          action TEXT NOT NULL CHECK (action IN ('read-only-review')), target_harness TEXT NOT NULL,
          source_session_id TEXT NOT NULL, desktop_session_id TEXT, checkout_path TEXT,
          checkout_origin TEXT CHECK (checkout_origin IS NULL OR checkout_origin IN ('desktop-worktree', 'desktop-cwd', 'served-session')),
          project_label TEXT, session_title TEXT, candidate_id TEXT NOT NULL,
          executor_harness TEXT NOT NULL CHECK (executor_harness IN ('claude-code', 'codex')), declaration_json TEXT,
          state TEXT NOT NULL CHECK (state IN ('requested', 'starting', 'running', 'finished', 'failed', 'refused', 'lost')),
          requested_at TEXT NOT NULL, started_at TEXT, ended_at TEXT, updated_at TEXT NOT NULL, native_session_id TEXT,
          pid INTEGER, exit_code INTEGER,
          result_kind TEXT CHECK (result_kind IS NULL OR result_kind IN ('review', 'error', 'timeout')),
          result_excerpt TEXT, num_turns INTEGER, duration_ms INTEGER, validations_json TEXT NOT NULL DEFAULT '[]',
          acceptance TEXT NOT NULL DEFAULT 'pending' CHECK (acceptance IN ('pending', 'accepted', 'rejected')),
          failure_reason TEXT
        );
        CREATE INDEX idx_review_attempts_target ON review_attempts(machine_id, target_harness, source_session_id, requested_at DESC);
        CREATE UNIQUE INDEX idx_review_attempts_live_identity ON review_attempts(idempotency_key) WHERE state IN ('requested', 'starting', 'running');
      `);
      const insert = legacy.query(`
        INSERT INTO review_attempts (attempt_id, machine_id, idempotency_key, action, target_harness, source_session_id,
          candidate_id, executor_harness, state, requested_at, ended_at, updated_at)
        VALUES (?, '${MACHINE}', ?, 'read-only-review', 'claude', 'cli-1', 'candidate', 'claude-code', ?, ?, ?, ?)
      `);
      insert.run('lost-1', 'k'.repeat(64), 'lost', NOW, LATER, LATER);
      insert.run('lost-2', 'k'.repeat(64), 'lost', LATER, '2026-10-22T10:01:00.000Z', '2026-10-22T10:01:00.000Z');
      insert.run('live-1', 'k'.repeat(64), 'running', '2026-10-22T10:02:00.000Z', null, '2026-10-22T10:02:00.000Z');
    } finally {
      legacy.close();
    }
    await run(initializeUsageStore({ dbPath }));
    // Idempotent: a second open changes nothing.
    await run(initializeUsageStore({ dbPath }));
    const db = new Database(dbPath, { readonly: true });
    try {
      const indexes = (
        db.query("SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'review_attempts'").all() as {
          name: string;
        }[]
      ).map(({ name }) => name);
      expect(indexes).toContain('idx_review_attempts_reserved_identity');
      expect(indexes).not.toContain('idx_review_attempts_live_identity');
    } finally {
      db.close();
    }
    const byId = new Map((await run(queryReviewAttempts({ dbPath }))).attempts.map((row) => [row.attemptId, row]));
    expect(byId.get('lost-1')).toMatchObject({ releaseEvidence: 'recorded-before-reservations', releasedAt: LATER });
    expect(byId.get('lost-2')).toMatchObject({
      releaseEvidence: 'recorded-before-reservations',
      releasedAt: '2026-10-22T10:01:00.000Z',
    });
    expect(byId.get('live-1')).toMatchObject({
      launchSessionId: null,
      releasedAt: null,
      scope: null,
      state: 'running',
    });
  });

  test('rebuilds a table whose release evidence predates the operator declaration, keeping every row (ADR 0055)', async () => {
    const dbPath = await createStore();
    // The table as the reservation version created it: its release_evidence check names three values.
    const previous = new Database(dbPath);
    try {
      previous.exec(`
        DROP TABLE review_attempts;
        CREATE TABLE review_attempts (
          attempt_id TEXT PRIMARY KEY, machine_id TEXT NOT NULL, idempotency_key TEXT NOT NULL,
          action TEXT NOT NULL CHECK (action IN ('read-only-review')), target_harness TEXT NOT NULL,
          source_session_id TEXT NOT NULL, desktop_session_id TEXT, checkout_path TEXT,
          checkout_origin TEXT CHECK (checkout_origin IS NULL OR checkout_origin IN ('desktop-worktree', 'desktop-cwd', 'served-session')),
          project_label TEXT, session_title TEXT, candidate_id TEXT NOT NULL,
          executor_harness TEXT NOT NULL CHECK (executor_harness IN ('claude-code', 'codex')), declaration_json TEXT,
          state TEXT NOT NULL CHECK (state IN ('requested', 'starting', 'running', 'finished', 'failed', 'refused', 'lost')),
          requested_at TEXT NOT NULL, started_at TEXT, ended_at TEXT, updated_at TEXT NOT NULL, native_session_id TEXT,
          pid INTEGER, exit_code INTEGER,
          result_kind TEXT CHECK (result_kind IS NULL OR result_kind IN ('review', 'error', 'timeout')),
          result_excerpt TEXT, num_turns INTEGER, duration_ms INTEGER, validations_json TEXT NOT NULL DEFAULT '[]',
          acceptance TEXT NOT NULL DEFAULT 'pending' CHECK (acceptance IN ('pending', 'accepted', 'rejected')),
          failure_reason TEXT, launch_session_id TEXT, released_at TEXT,
          release_evidence TEXT CHECK (release_evidence IS NULL OR release_evidence IN ('process-absent', 'outcome-recorded-late', 'recorded-before-reservations')),
          scope_json TEXT, guarantee_json TEXT
        );
        CREATE INDEX idx_review_attempts_target ON review_attempts(machine_id, target_harness, source_session_id, requested_at DESC);
        CREATE UNIQUE INDEX idx_review_attempts_reserved_identity ON review_attempts(idempotency_key)
          WHERE (state IN ('requested', 'starting', 'running') OR (state = 'lost' AND released_at IS NULL));
      `);
      previous
        .query(`
          INSERT INTO review_attempts (attempt_id, machine_id, idempotency_key, action, target_harness, source_session_id,
            candidate_id, executor_harness, state, requested_at, ended_at, updated_at, failure_reason)
          VALUES ('legacy-lost', '${MACHINE}', ?, 'read-only-review', 'claude', 'cli-1', 'candidate', 'claude-code',
            'lost', ?, ?, ?, 'engine restarted while running')
        `)
        .run('k'.repeat(64), NOW, LATER, LATER);
    } finally {
      previous.close();
    }
    await run(initializeUsageStore({ dbPath }));
    await run(initializeUsageStore({ dbPath }));
    const [held] = (await run(queryReviewAttempts({ dbPath }))).attempts;
    expect(held).toMatchObject({ attemptId: 'legacy-lost', launchSessionId: null, releasedAt: null, state: 'lost' });

    const declaredAt = '2026-10-22T11:00:00.000Z';
    const released = await run(
      releaseReviewAttemptReservation({
        at: declaredAt,
        attemptId: 'legacy-lost',
        dbPath,
        evidence: 'operator-declared-ended',
      }),
    );
    expect(released.applied).toBe(true);
    const [after] = (await run(queryReviewAttempts({ dbPath }))).attempts;
    expect(after).toMatchObject({
      failureReason: 'engine restarted while running',
      releaseEvidence: 'operator-declared-ended',
      releasedAt: declaredAt,
      state: 'lost',
    });
    // The identity is free again: a new request opens a new attempt instead of reusing the lost one.
    const next = await run(requestReviewAttempt({ attempt: newAttempt({ attemptId: 'after-release' }), dbPath }));
    expect(next).toMatchObject({ attempt: { attemptId: 'after-release' }, reused: false });
    const db = new Database(dbPath, { readonly: true });
    try {
      const indexes = (
        db.query("SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'review_attempts'").all() as {
          name: string;
        }[]
      ).map(({ name }) => name);
      expect(indexes.sort()).toEqual([
        'idx_review_attempts_reserved_identity',
        'idx_review_attempts_target',
        'sqlite_autoindex_review_attempts_1',
      ]);
    } finally {
      db.close();
    }
  });

  test('adds the frozen-revision columns to a table from the operator-release version, idempotently, with every row unchanged (PR #73 F1)', async () => {
    const dbPath = await createStore();
    const previous = new Database(dbPath);
    const dump = (database: Database): unknown[] =>
      database
        .query(
          'SELECT attempt_id, machine_id, idempotency_key, state, requested_at, ended_at, updated_at, released_at, release_evidence, scope_json, declaration_json, failure_reason FROM review_attempts ORDER BY attempt_id',
        )
        .all();
    let before: unknown[];
    try {
      // The table as the operator-release version left it: every column but base_sha and head_sha.
      previous.exec(`
        DROP TABLE review_attempts;
        CREATE TABLE review_attempts (
          attempt_id TEXT PRIMARY KEY, machine_id TEXT NOT NULL, idempotency_key TEXT NOT NULL,
          action TEXT NOT NULL CHECK (action IN ('read-only-review')), target_harness TEXT NOT NULL,
          source_session_id TEXT NOT NULL, desktop_session_id TEXT, checkout_path TEXT,
          checkout_origin TEXT CHECK (checkout_origin IS NULL OR checkout_origin IN ('desktop-worktree', 'desktop-cwd', 'served-session')),
          project_label TEXT, session_title TEXT, candidate_id TEXT NOT NULL,
          executor_harness TEXT NOT NULL CHECK (executor_harness IN ('claude-code', 'codex')), declaration_json TEXT,
          state TEXT NOT NULL CHECK (state IN ('requested', 'starting', 'running', 'finished', 'failed', 'refused', 'lost')),
          requested_at TEXT NOT NULL, started_at TEXT, ended_at TEXT, updated_at TEXT NOT NULL, native_session_id TEXT,
          pid INTEGER, exit_code INTEGER,
          result_kind TEXT CHECK (result_kind IS NULL OR result_kind IN ('review', 'error', 'timeout')),
          result_excerpt TEXT, num_turns INTEGER, duration_ms INTEGER, validations_json TEXT NOT NULL DEFAULT '[]',
          acceptance TEXT NOT NULL DEFAULT 'pending' CHECK (acceptance IN ('pending', 'accepted', 'rejected')),
          failure_reason TEXT, launch_session_id TEXT, released_at TEXT,
          release_evidence TEXT CHECK (release_evidence IS NULL OR release_evidence IN ('process-absent', 'outcome-recorded-late', 'recorded-before-reservations', 'operator-declared-ended')),
          scope_json TEXT, guarantee_json TEXT
        );
        CREATE INDEX idx_review_attempts_target ON review_attempts(machine_id, target_harness, source_session_id, requested_at DESC);
        CREATE UNIQUE INDEX idx_review_attempts_reserved_identity ON review_attempts(idempotency_key)
          WHERE (state IN ('requested', 'starting', 'running') OR (state = 'lost' AND released_at IS NULL));
      `);
      const insert = previous.query(`
        INSERT INTO review_attempts (attempt_id, machine_id, idempotency_key, action, target_harness, source_session_id,
          checkout_path, checkout_origin, candidate_id, executor_harness, declaration_json, state, requested_at,
          ended_at, updated_at, released_at, release_evidence, scope_json, failure_reason)
        VALUES (?, '${MACHINE}', ?, 'read-only-review', 'claude', 'cli-1', '/home/fixture/work/project', 'desktop-cwd',
          'candidate', 'claude-code', ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      insert.run(
        'done-1',
        'a'.repeat(64),
        JSON.stringify(declaration),
        'finished',
        NOW,
        LATER,
        LATER,
        null,
        null,
        JSON.stringify({ baseSha: 'b'.repeat(40), headSha: 'a'.repeat(40) }),
        null,
      );
      insert.run('lost-held', 'b'.repeat(64), null, 'lost', NOW, LATER, LATER, null, null, null, 'engine restarted');
      insert.run(
        'live-1',
        'c'.repeat(64),
        JSON.stringify(declaration),
        'running',
        LATER,
        null,
        LATER,
        null,
        null,
        null,
        null,
      );
      before = dump(previous);
    } finally {
      previous.close();
    }
    await run(initializeUsageStore({ dbPath }));
    // Idempotent: a second open finds the columns and changes nothing.
    await run(initializeUsageStore({ dbPath }));
    const db = new Database(dbPath, { readonly: true });
    try {
      const columns = (db.query('PRAGMA table_info(review_attempts)').all() as { name: string }[]).map(
        ({ name }) => name,
      );
      expect(columns).toEqual(expect.arrayContaining(['base_sha', 'head_sha']));
      expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: USAGE_STORE_SCHEMA_VERSION });
      // Every row is as it was; the new columns read as unknown, never invented.
      expect(dump(db)).toEqual(before);
      expect(db.query('SELECT attempt_id, base_sha, head_sha FROM review_attempts ORDER BY attempt_id').all()).toEqual([
        { attempt_id: 'done-1', base_sha: null, head_sha: null },
        { attempt_id: 'live-1', base_sha: null, head_sha: null },
        { attempt_id: 'lost-held', base_sha: null, head_sha: null },
      ]);
      const indexes = (
        db.query("SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'review_attempts'").all() as {
          name: string;
        }[]
      ).map(({ name }) => name);
      expect(indexes.sort()).toEqual([
        'idx_review_attempts_reserved_identity',
        'idx_review_attempts_target',
        'sqlite_autoindex_review_attempts_1',
      ]);
    } finally {
      db.close();
    }
    // The lost row still holds its reservation (never released at migration), the finished one does not.
    const reserving = await run(queryReviewAttempts({ dbPath, reserving: true }));
    expect(reserving.attempts.map(({ attemptId }) => attemptId).sort()).toEqual(['live-1', 'lost-held']);
  });

  test('a store whose review attempts predate the reservation columns reads as not upgraded yet, typed', async () => {
    const dbPath = await createStore();
    const db = new Database(dbPath);
    try {
      db.exec(`
        DROP TABLE review_attempts;
        CREATE TABLE review_attempts (
          attempt_id TEXT PRIMARY KEY, machine_id TEXT NOT NULL, idempotency_key TEXT NOT NULL, action TEXT NOT NULL,
          target_harness TEXT NOT NULL, source_session_id TEXT NOT NULL, desktop_session_id TEXT, checkout_path TEXT,
          checkout_origin TEXT, project_label TEXT, session_title TEXT, candidate_id TEXT NOT NULL,
          executor_harness TEXT NOT NULL, declaration_json TEXT, state TEXT NOT NULL, requested_at TEXT NOT NULL,
          started_at TEXT, ended_at TEXT, updated_at TEXT NOT NULL, native_session_id TEXT, pid INTEGER, exit_code INTEGER,
          result_kind TEXT, result_excerpt TEXT, num_turns INTEGER, duration_ms INTEGER,
          validations_json TEXT NOT NULL DEFAULT '[]', acceptance TEXT NOT NULL DEFAULT 'pending', failure_reason TEXT
        );
      `);
    } finally {
      db.close();
    }
    const error = await Effect.runPromise(Effect.flip(queryReviewAttempts({ dbPath })));
    expect(error).toMatchObject({ reason: 'schema-too-old' });
    expect(error.message).toContain('next engine start');
  });

  test('inserts one live attempt per identity and returns the existing one to a second request', async () => {
    const dbPath = await createStore();
    const first = await run(requestReviewAttempt({ attempt: newAttempt({ attemptId: 'attempt-1' }), dbPath }));
    expect(first).toMatchObject({
      attempt: { attemptId: 'attempt-1', state: 'requested', acceptance: 'pending' },
      reused: false,
    });
    expect(attemptOf(first).declaration).toEqual(declaration);
    expect(attemptOf(first).validations).toEqual([]);

    const second = await run(requestReviewAttempt({ attempt: newAttempt({ attemptId: 'attempt-2' }), dbPath }));
    expect(second).toMatchObject({ attempt: { attemptId: 'attempt-1' }, reused: true });

    // A refusal is recorded beside the live attempt and never blocks or reuses it.
    const refused = await run(
      requestReviewAttempt({
        attempt: newRefusal({
          attemptId: 'attempt-3',
          declaration,
          failureReason: 'target-not-allowed: add routing.reviewTargets for /x',
        }),
        dbPath,
      }),
    );
    expect(refused).toMatchObject({ attempt: { attemptId: 'attempt-3', state: 'refused' }, reused: false });

    // Once the live attempt ends, the identity is free again.
    await run(
      transitionReviewAttempt({
        at: LATER,
        attemptId: 'attempt-1',
        dbPath,
        patch: { endedAt: LATER, exitCode: 0, resultExcerpt: 'Findings', resultKind: 'review', state: 'finished' },
      }),
    );
    const third = await run(requestReviewAttempt({ attempt: newAttempt({ attemptId: 'attempt-4' }), dbPath }));
    expect(third).toMatchObject({ attempt: { attemptId: 'attempt-4', state: 'requested' }, reused: false });

    const listed = await run(queryReviewAttempts({ dbPath, target: { harness: 'claude', sourceSessionId: 'cli-1' } }));
    expect(listed.attempts.map(({ attemptId }) => attemptId)).toEqual(['attempt-4', 'attempt-3', 'attempt-1']);
    expect(listed).toMatchObject({ skipped: 0, truncated: false });
  });

  test('refuses a requested row without a valid reservation, typed, and inserts nothing', async () => {
    const dbPath = await createStore();
    // The type forbids these; the runtime check is what a caller outside the engine's admitted path meets.
    const cases: readonly (readonly [label: string, reservation: unknown])[] = [
      ['missing', undefined],
      ['not an object', 'declared:pool'],
      ['short head sha', { ...RESERVATION, headSha: 'abc' }],
      ['uppercase base sha', { ...RESERVATION, baseSha: 'B'.repeat(40) }],
      ['zero concurrency', { ...RESERVATION, maxConcurrent: 0 }],
      ['fractional concurrency', { ...RESERVATION, maxConcurrent: 1.5 }],
      ['empty pool', { ...RESERVATION, poolId: '' }],
    ];
    for (const [label, reservation] of cases) {
      const attempt = { ...newAttempt({ attemptId: `invalid-${label}` }), reservation } as unknown as NewReviewAttempt;
      const error = await Effect.runPromise(Effect.flip(requestReviewAttempt({ attempt, dbPath })));
      expect([label, error]).toMatchObject([
        label,
        { _tag: 'UsageStoreError', operation: 'requestReviewAttempt', reason: 'invalid-input' },
      ]);
      expect(error.message).toContain('reservation');
    }
    // A requested row without the checkout its revision belongs to cannot reserve a revision either.
    const noCheckout = newAttempt({ attemptId: 'invalid-checkout', target: { ...target, checkoutPath: null } });
    const checkoutError = await Effect.runPromise(Effect.flip(requestReviewAttempt({ attempt: noCheckout, dbPath })));
    expect(checkoutError).toMatchObject({ operation: 'requestReviewAttempt', reason: 'invalid-input' });
    expect(checkoutError.message).toContain('checkout');
    expect((await run(queryReviewAttempts({ dbPath }))).attempts).toEqual([]);

    // A refusal reserves nothing and needs none; a valid reservation inserts.
    const refused = await run(
      requestReviewAttempt({
        attempt: newRefusal({ attemptId: 'refused-1', failureReason: 'policy-refused: x' }),
        dbPath,
      }),
    );
    expect(refused).toMatchObject({ attempt: { attemptId: 'refused-1', state: 'refused' }, kind: 'inserted' });
    const inserted = await run(requestReviewAttempt({ attempt: newAttempt({ attemptId: 'valid-1' }), dbPath }));
    expect(inserted).toMatchObject({ attempt: { attemptId: 'valid-1', state: 'requested' }, kind: 'inserted' });
  });

  test('guards transitions by state and bounds the written text', async () => {
    const dbPath = await createStore();
    await run(requestReviewAttempt({ attempt: newAttempt({ attemptId: 'attempt-1' }), dbPath }));
    expect(
      await run(
        transitionReviewAttempt({
          at: LATER,
          attemptId: 'attempt-1',
          dbPath,
          patch: { pid: 4242, startedAt: LATER, state: 'starting' },
        }),
      ),
    ).toEqual({ applied: true });
    expect(
      await run(
        transitionReviewAttempt({
          at: LATER,
          attemptId: 'attempt-1',
          dbPath,
          patch: { nativeSessionId: 'native-1', state: 'running' },
        }),
      ),
    ).toEqual({ applied: true });
    // A step out of `requested` is refused once the harness reported `running`: no step back.
    expect(
      await run(
        transitionReviewAttempt({
          at: LATER,
          attemptId: 'attempt-1',
          dbPath,
          fromStates: ['requested'],
          patch: { pid: 4243, state: 'starting' },
        }),
      ),
    ).toEqual({ applied: false });
    // A heartbeat is an empty patch from a live state.
    expect(
      await run(transitionReviewAttempt({ at: '2026-10-22T10:00:30.000Z', attemptId: 'attempt-1', dbPath, patch: {} })),
    ).toEqual({
      applied: true,
    });
    expect(
      await run(
        transitionReviewAttempt({
          at: '2026-10-22T10:01:00.000Z',
          attemptId: 'attempt-1',
          dbPath,
          patch: {
            durationMs: 45_000,
            endedAt: '2026-10-22T10:01:00.000Z',
            exitCode: 1,
            failureReason: 'f'.repeat(2000),
            numTurns: 8,
            resultExcerpt: 'e'.repeat(10_000),
            resultKind: 'error',
            state: 'failed',
          },
        }),
      ),
    ).toEqual({ applied: true });
    // Late writes from the finished process cannot resurrect the row.
    expect(
      await run(transitionReviewAttempt({ at: '2026-10-22T10:02:00.000Z', attemptId: 'attempt-1', dbPath, patch: {} })),
    ).toEqual({
      applied: false,
    });
    expect(
      await run(
        transitionReviewAttempt({
          at: '2026-10-22T10:02:00.000Z',
          attemptId: 'attempt-1',
          dbPath,
          patch: { state: 'running' },
        }),
      ),
    ).toEqual({ applied: false });
    expect(await run(transitionReviewAttempt({ at: LATER, attemptId: 'missing', dbPath, patch: {} }))).toEqual({
      applied: false,
    });

    const [attempt] = (await run(queryReviewAttempts({ dbPath }))).attempts;
    expect(attempt).toMatchObject({
      durationMs: 45_000,
      exitCode: 1,
      nativeSessionId: 'native-1',
      numTurns: 8,
      pid: 4242,
      resultKind: 'error',
      startedAt: LATER,
      state: 'failed',
      updatedAt: '2026-10-22T10:01:00.000Z',
    });
    expect(attempt?.resultExcerpt?.length).toBe(REVIEW_ATTEMPT_BOUNDS.maxExcerpt);
    expect(attempt?.failureReason?.length).toBe(REVIEW_ATTEMPT_BOUNDS.maxFailureReason);
  });

  test('refuses a target state the transition table does not reach from the row, leaving the row unchanged', async () => {
    const dbPath = await createStore();
    await run(requestReviewAttempt({ attempt: newAttempt({ attemptId: 'attempt-1' }), dbPath }));
    await run(
      transitionReviewAttempt({ at: LATER, attemptId: 'attempt-1', dbPath, patch: { pid: 77, state: 'running' } }),
    );
    const storedRow = () => {
      const db = new Database(dbPath, { readonly: true });
      try {
        return db.query('SELECT * FROM review_attempts WHERE attempt_id = ?').get('attempt-1');
      } finally {
        db.close();
      }
    };
    const before = storedRow();
    // A running attempt never steps back to `starting` or `requested`, and only insertion writes `refused`.
    for (const state of ['requested', 'starting', 'refused'] as const) {
      expect(
        await run(transitionReviewAttempt({ at: LATER, attemptId: 'attempt-1', dbPath, patch: { pid: 99, state } })),
      ).toEqual({ applied: false });
    }
    expect(storedRow()).toEqual(before);
    // The runtime's `running` write may land on a row already running, as before.
    expect(
      await run(transitionReviewAttempt({ at: LATER, attemptId: 'attempt-1', dbPath, patch: { state: 'running' } })),
    ).toEqual({ applied: true });
    // An explicit `fromStates` may only narrow the states the table lets reach the target.
    const widened = await Effect.runPromise(
      Effect.flip(
        transitionReviewAttempt({
          at: LATER,
          attemptId: 'attempt-1',
          dbPath,
          fromStates: ['requested', 'running'],
          patch: { state: 'starting' },
        }),
      ),
    );
    expect(widened).toMatchObject({ operation: 'transitionReviewAttempt', reason: 'invalid-input' });
    expect((await run(queryReviewAttempts({ dbPath }))).attempts[0]).toMatchObject({ pid: 77, state: 'running' });
  });

  test('marks every live attempt of the machine lost with a bounded reason and leaves the rest alone', async () => {
    const dbPath = await createStore();
    // Distinct identities on distinct revisions of the checkout: each row is live beside the others.
    await run(
      requestReviewAttempt({
        attempt: newAttempt({
          attemptId: 'requested-1',
          idempotencyKey: 'a'.repeat(64),
          reservation: reservationOf('1'),
        }),
        dbPath,
      }),
    );
    await run(
      requestReviewAttempt({
        attempt: newAttempt({
          attemptId: 'running-1',
          idempotencyKey: 'b'.repeat(64),
          reservation: reservationOf('2'),
        }),
        dbPath,
      }),
    );
    await run(
      transitionReviewAttempt({ at: LATER, attemptId: 'running-1', dbPath, patch: { pid: 77, state: 'running' } }),
    );
    await run(
      requestReviewAttempt({
        attempt: newAttempt({ attemptId: 'done-1', idempotencyKey: 'c'.repeat(64), reservation: reservationOf('3') }),
        dbPath,
      }),
    );
    await run(
      transitionReviewAttempt({ at: LATER, attemptId: 'done-1', dbPath, patch: { state: 'finished', endedAt: LATER } }),
    );
    await run(
      requestReviewAttempt({
        attempt: newAttempt({ attemptId: 'other-machine', idempotencyKey: 'd'.repeat(64), machineId: 'elsewhere' }),
        dbPath,
      }),
    );

    const lost = await run(
      markReviewAttemptsLost({
        at: '2026-10-22T11:00:00.000Z',
        dbPath,
        machineId: MACHINE,
        reason: ({ pid, state }) => `engine restarted while ${state}${pid === null ? '' : ` (pid ${pid})`}`,
      }),
    );
    expect([...lost.lost].sort()).toEqual(['requested-1', 'running-1']);
    const all = await run(queryReviewAttempts({ dbPath }));
    const byId = new Map(all.attempts.map((attempt) => [attempt.attemptId, attempt]));
    expect(byId.get('running-1')).toMatchObject({
      endedAt: '2026-10-22T11:00:00.000Z',
      failureReason: 'engine restarted while running (pid 77)',
      state: 'lost',
    });
    expect(byId.get('requested-1')?.state).toBe('lost');
    expect(byId.get('done-1')?.state).toBe('finished');
    expect(byId.get('other-machine')?.state).toBe('requested');
    expect((await run(queryReviewAttempts({ dbPath, states: ['lost'] }))).attempts).toHaveLength(2);
    expect((await run(queryReviewAttempts({ dbPath, machineId: 'elsewhere' }))).attempts).toHaveLength(1);
  });

  test('a lost attempt keeps its reservation until it is released with evidence; heartbeats never release it', async () => {
    const dbPath = await createStore();
    const launchSessionId = '6f1c1d4e-2b3a-4c5d-8e9f-0a1b2c3d4e5f';
    const requested = await run(
      requestReviewAttempt({ attempt: newAttempt({ attemptId: 'attempt-1', launchSessionId }), dbPath }),
    );
    expect(attemptOf(requested)).toMatchObject({ launchSessionId, releasedAt: null, state: 'requested' });
    await run(
      transitionReviewAttempt({ at: LATER, attemptId: 'attempt-1', dbPath, patch: { pid: 4242, state: 'running' } }),
    );
    await run(markReviewAttemptsLost({ at: LATER, dbPath, machineId: MACHINE, reason: () => 'engine restarted' }));

    // The same identity is still reserved: a second request returns the lost row and inserts nothing.
    const blocked = await run(requestReviewAttempt({ attempt: newAttempt({ attemptId: 'attempt-2' }), dbPath }));
    expect(blocked).toMatchObject({ attempt: { attemptId: 'attempt-1', state: 'lost' }, reused: true });
    // The unique index enforces it below the code path too.
    const raw = new Database(dbPath);
    try {
      expect(() =>
        raw
          .query(`
            INSERT INTO review_attempts (attempt_id, machine_id, idempotency_key, action, target_harness,
              source_session_id, candidate_id, executor_harness, state, requested_at, updated_at)
            VALUES ('twin', '${MACHINE}', '${'k'.repeat(64)}', 'read-only-review', 'claude', 'cli-1', 'c', 'claude-code', 'requested', '${NOW}', '${NOW}')
          `)
          .run(),
      ).toThrow('UNIQUE');
    } finally {
      raw.close();
    }
    // A late heartbeat from the old process's engine is not applied and releases nothing.
    expect(
      await run(transitionReviewAttempt({ at: '2026-10-22T10:00:30.000Z', attemptId: 'attempt-1', dbPath, patch: {} })),
    ).toEqual({ applied: false });
    expect(
      (await run(queryReviewAttempts({ dbPath, reserving: true }))).attempts.map(({ attemptId }) => attemptId),
    ).toEqual(['attempt-1']);
    // Release only from `lost`, never from another state.
    expect(
      await run(
        releaseReviewAttemptReservation({
          at: LATER,
          attemptId: 'missing',
          dbPath,
          evidence: 'process-absent',
        }),
      ),
    ).toEqual({ applied: false });

    // A late outcome from the launching engine is recorded on the lost row and releases it; the
    // first evidence stands when a second release arrives.
    expect(
      await run(
        releaseReviewAttemptReservation({
          at: '2026-10-22T10:01:00.000Z',
          attemptId: 'attempt-1',
          dbPath,
          evidence: 'outcome-recorded-late',
          outcome: {
            durationMs: 50_000,
            exitCode: 0,
            nativeSessionId: launchSessionId,
            numTurns: 3,
            resultExcerpt: 'Finding 1: late.',
            resultKind: 'review',
          },
        }),
      ),
    ).toEqual({
      applied: true,
      recorded: true,
      releaseEvidence: 'outcome-recorded-late',
      releasedAt: '2026-10-22T10:01:00.000Z',
    });
    await run(
      releaseReviewAttemptReservation({
        at: '2026-10-22T10:02:00.000Z',
        attemptId: 'attempt-1',
        dbPath,
        evidence: 'process-absent',
      }),
    );
    const [lost] = (await run(queryReviewAttempts({ dbPath, states: ['lost'] }))).attempts;
    expect(lost).toMatchObject({
      exitCode: 0,
      failureReason: 'engine restarted',
      releaseEvidence: 'outcome-recorded-late',
      releasedAt: '2026-10-22T10:01:00.000Z',
      resultExcerpt: 'Finding 1: late.',
      state: 'lost',
    });
    expect((await run(queryReviewAttempts({ dbPath, reserving: true }))).attempts).toEqual([]);
    const free = await run(requestReviewAttempt({ attempt: newAttempt({ attemptId: 'attempt-3' }), dbPath }));
    expect(free).toMatchObject({ attempt: { attemptId: 'attempt-3', state: 'requested' }, reused: false });
  });

  test('two concurrent requests on one identity insert one attempt, whichever connection wins', async () => {
    const dbPath = await createStore();
    const results = await Promise.all([
      run(requestReviewAttempt({ attempt: newAttempt({ attemptId: 'client-a' }), dbPath })),
      run(requestReviewAttempt({ attempt: newAttempt({ attemptId: 'client-b' }), dbPath })),
    ]);
    expect(results.filter((result) => result.kind === 'inserted')).toHaveLength(1);
    expect(new Set(results.map((result) => attemptOf(result).attemptId)).size).toBe(1);
    expect((await run(queryReviewAttempts({ dbPath }))).attempts).toHaveLength(1);
  });

  test('records the reviewed scope and the harness guarantee with the launch and reads them back', async () => {
    const dbPath = await createStore();
    await run(requestReviewAttempt({ attempt: newAttempt({ attemptId: 'attempt-1' }), dbPath }));
    const scope = {
      base: 'empty-tree' as const,
      baseSha: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
      fileCount: 1,
      files: [
        {
          additions: 1,
          coverage: 'complete' as const,
          deletions: 0,
          path: 'a.txt',
          previousPath: null,
          status: 'added' as const,
        },
      ],
      headSha: 'a'.repeat(40),
      includedBytes: 80,
      includedLines: 6,
      kind: 'commit' as const,
      parentCount: 0,
      patchBytes: 80,
      patchLines: 6,
      patchSha256: 'e'.repeat(64),
      repositoryPrefix: '',
      subject: 'first',
      truncated: false,
      workingTreeDirty: false,
    };
    const guarantee = {
      cliVersion: '2.1.306',
      effort: null,
      model: 'opus',
      managedSettings: 'absent' as const,
      safeMode: true,
      settingSources: [],
      tools: ['Read', 'Grep', 'Glob'] as const,
    };
    await run(
      transitionReviewAttempt({
        at: LATER,
        attemptId: 'attempt-1',
        dbPath,
        patch: { guarantee, pid: 99, scope, state: 'starting' },
      }),
    );
    const [attempt] = (await run(queryReviewAttempts({ dbPath }))).attempts;
    expect(attempt).toMatchObject({ guarantee, scope, state: 'starting' });
    // A scope that no longer re-validates hides the row rather than serving it.
    const raw = new Database(dbPath);
    try {
      raw.query(`UPDATE review_attempts SET scope_json = '{"kind":"pull-request"}'`).run();
    } finally {
      raw.close();
    }
    expect(await run(queryReviewAttempts({ dbPath }))).toMatchObject({ attempts: [], skipped: 1 });
  });

  test('bounds the list, reports truncation and counts rows that no longer re-validate', async () => {
    const dbPath = await createStore();
    for (let index = 0; index < 4; index++) {
      await run(
        requestReviewAttempt({
          attempt: newAttempt({
            attemptId: `attempt-${index}`,
            idempotencyKey: String(index).repeat(64),
            requestedAt: `2026-10-22T10:0${index}:00.000Z`,
            reservation: reservationOf(String(index)),
          }),
          dbPath,
        }),
      );
    }
    const page = await run(queryReviewAttempts({ dbPath, limit: 2 }));
    expect(page.attempts.map(({ attemptId }) => attemptId)).toEqual(['attempt-3', 'attempt-2']);
    expect(page.truncated).toBe(true);
    await expect(run(queryReviewAttempts({ dbPath, limit: 0 }))).rejects.toThrow();
    await expect(run(queryReviewAttempts({ dbPath, limit: REVIEW_ATTEMPT_BOUNDS.maxListLimit + 1 }))).rejects.toThrow();

    const db = new Database(dbPath);
    try {
      db.query("UPDATE review_attempts SET requested_at = 'yesterday' WHERE attempt_id = 'attempt-0'").run();
    } finally {
      db.close();
    }
    const revalidated = await run(queryReviewAttempts({ dbPath }));
    expect(revalidated.attempts.map(({ attemptId }) => attemptId)).toEqual(['attempt-3', 'attempt-2', 'attempt-1']);
    expect(revalidated.skipped).toBe(1);
  });

  test('resolves the target from the Desktop session and the served Session at the current revision', async () => {
    const dbPath = await createStore();
    const machine = { id: MACHINE, label: 'Attempt Machine' };
    await run(updateUsageMachineLabel({ dbPath, machine }));
    const desktopInput = {
      accountDirectory: 'account-a',
      archived: false,
      branch: null,
      cliSessionId: 'cli-1',
      completedTurns: 1,
      createdAt: '2026-10-19T08:00:00.000Z',
      cwd: '/home/fixture/work/project',
      declaredPullRequests: [],
      desktopSessionId: 'local_one',
      effort: null,
      fileModifiedAt: '2026-10-20T09:00:00.000Z',
      filePath: '.config/Claude/claude-code-sessions/account-a/org-a/local_one.json',
      format: 'claude-desktop-session-v1',
      lastActivityAt: '2026-10-20T09:00:00.000Z',
      lastTurnReport: null,
      machineId: MACHINE,
      model: null,
      observedAt: '2026-10-20T09:05:00.000Z',
      openSuggestions: [],
      organizationDirectory: 'org-a',
      originCwd: null,
      priorCliSessionIds: [],
      resolvedSuggestions: {},
      sideSessionNotes: [],
      sourceBranch: null,
      spawnedFrom: null,
      title: 'Fixture: desktop session',
      titleSource: 'auto',
      turnSummary: null,
      unsupportedReason: null,
      worktreePath: '/home/fixture/work/project/.claude/worktrees/w1',
      wrapUpDescription: null,
      writtenBranches: [],
    };
    const desktop = parseClaudeDesktopSessionObservation(desktopInput);
    // Another Desktop session of the same machine, on another transcript.
    const otherDesktop = parseClaudeDesktopSessionObservation({
      ...desktopInput,
      cliSessionId: 'cli-2',
      desktopSessionId: 'local_two',
      filePath: '.config/Claude/claude-code-sessions/account-a/org-a/local_two.json',
      title: 'Fixture: another desktop session',
      worktreePath: null,
    });
    if (desktop === null || otherDesktop === null) {
      throw new Error('fixture must parse');
    }
    await run(
      importClaudeDesktopSessions({
        completeness: { filesParsed: 2, filesSeen: 2, rejected: 0, truncated: false, unsupported: 0 },
        dbPath,
        machineId: MACHINE,
        observations: [desktop, otherDesktop],
      }),
    );
    const beforeRevision = await run(
      queryReviewTargetResolution({ dbPath, harness: 'claude', machineId: MACHINE, sourceSessionId: 'cli-1' }),
    );
    expect(beforeRevision).toEqual({
      desktop: {
        cwd: '/home/fixture/work/project',
        desktopSessionId: 'local_one',
        title: 'Fixture: desktop session',
        worktreePath: '/home/fixture/work/project/.claude/worktrees/w1',
      },
      session: null,
    });

    const servedRow: SerializedRow = {
      activeDate: '2026-10-20T08:01:00.000Z',
      calls: 1,
      costActual: 0.1,
      costApprox: 0.1,
      costKnown: true,
      costQuota: 0,
      date: '2026-10-20T08:00:00.000Z',
      durationMs: 1000,
      endDate: '2026-10-20T08:01:00.000Z',
      freshTokens: 30,
      harness: 'Claude Code',
      lineDelta: 0,
      linesAdded: 0,
      linesDeleted: 0,
      model: 'claude-fixture',
      name: 'Served session',
      project: 'project',
      provider: 'Claude sub',
      sessionLabel: 'Served session',
      source: {
        harnessKey: 'claude',
        machineId: MACHINE,
        machineLabel: machine.label,
        rootSourceSessionId: 'cli-1',
        sourcePath: '/home/fixture/work/project',
        sourceSessionId: 'cli-1',
      },
      tokCr: 0,
      tokCw: 0,
      tokIn: 10,
      tokOut: 20,
      tokenTotal: 30,
      tools: 0,
      turns: 1,
    };
    const support: FocusedReportSupport = {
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
        sessionCount: 1,
        tools: 0,
        totalCost: 0,
        turns: 0,
        unpricedCount: 0,
      },
      filters: { limit: null, minTokens: 0, project: null, since: null, sort: 'date' },
      generatedAt: '2026-10-20T09:10:00.000Z',
      machineFreshness: {
        kind: 'available',
        machines: [{ id: MACHINE, label: machine.label, lastSeenAt: '2026-10-20T09:10:00.000Z' }],
        observedAt: '2026-10-20T09:10:00.000Z',
        omittedMachines: 0,
        skippedRows: 0,
      },
      omittedRows: 0,
      timeZone: 'UTC',
    };
    await run(
      publishServedReportRevision({
        assemble: () => ({
          configFingerprint: 'c'.repeat(64),
          generatedAt: support.generatedAt,
          projectAliases: [],
          projectGroupConfigs: [],
          rows: [servedRow],
          sourceAuthorities: ['local-observed'],
          support,
        }),
        dbPath,
        now: 1000,
        revision: 'revision-attempts',
        ttlMs: 300_000,
      }),
    );
    const resolved = await run(
      queryReviewTargetResolution({ dbPath, harness: 'claude', machineId: MACHINE, sourceSessionId: 'cli-1' }),
    );
    expect(resolved.session).toEqual({
      name: 'Served session',
      projectLabel: 'project',
      sourcePath: '/home/fixture/work/project',
    });
    // A named Desktop session must be the one that declared this transcript: another session's
    // id resolves no Desktop checkout, whatever it names.
    const named = (desktopSessionId: string, sourceSessionId = 'cli-1') =>
      run(
        queryReviewTargetResolution({
          dbPath,
          desktopSessionId,
          harness: 'claude',
          machineId: MACHINE,
          sourceSessionId,
        }),
      );
    expect((await named('local_one')).desktop?.desktopSessionId).toBe('local_one');
    expect((await named('local_two')).desktop).toBeNull();
    expect((await named('local_two')).session?.name).toBe('Served session');
    expect((await named('local_two', 'cli-2')).desktop?.desktopSessionId).toBe('local_two');
    // Another harness never joins the Desktop registry, even when a desktop id is named; an
    // unknown session resolves to nothing.
    expect(
      await run(
        queryReviewTargetResolution({ dbPath, harness: 'codex', machineId: MACHINE, sourceSessionId: 'cli-1' }),
      ),
    ).toEqual({ desktop: null, session: null });
    expect(
      await run(
        queryReviewTargetResolution({
          dbPath,
          desktopSessionId: 'local_one',
          harness: 'codex',
          machineId: MACHINE,
          sourceSessionId: 'other',
        }),
      ),
    ).toEqual({ desktop: null, session: null });
  });
});

describe('a stored review attempt JSON column that no longer parses', () => {
  // Lost-worker recovery finds live attempts only through this read: a skipped row would hold its target for good.
  test('fails the attempt read as corrupt, naming the column, instead of reading the column as absent', async () => {
    const dbPath = await createStore();
    const attemptId = attemptOf(await run(requestReviewAttempt({ dbPath, attempt: newAttempt() }))).attemptId;
    await run(transitionReviewAttempt({ dbPath, attemptId, at: LATER, patch: { state: 'running' } }));
    const raw = new Database(dbPath);
    raw.query("UPDATE review_attempts SET scope_json = '{' WHERE attempt_id = ?").run(attemptId);
    raw.close();

    const failure = await Effect.runPromise(Effect.flip(queryReviewAttempts({ dbPath, reserving: true })));
    expect(failure.reason).toBe('corrupt');
    expect(failure.message).toContain('review_attempts.scope_json');
  });

  test('fails the read the same way for a stored declaration', async () => {
    const dbPath = await createStore();
    const attemptId = attemptOf(await run(requestReviewAttempt({ dbPath, attempt: newAttempt() }))).attemptId;
    const raw = new Database(dbPath);
    raw.query("UPDATE review_attempts SET declaration_json = '[' WHERE attempt_id = ?").run(attemptId);
    raw.close();

    const failure = await Effect.runPromise(Effect.flip(queryReviewAttempts({ dbPath })));
    expect(failure).toMatchObject({ reason: 'corrupt' });
    expect(failure.message).toContain('review_attempts.declaration_json');
  });
});

describe('a stored review attempt that decodes but fails its shape check', () => {
  const SESSION = '3a7b1c2d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
  const RELEASED = '2026-12-06T09:00:00.000Z';

  /** A running attempt whose scope JSON is valid JSON of the wrong shape, then the planted plain columns. */
  const plantUnreadableAttempt = async (assignments: readonly string[], values: readonly string[]): Promise<string> => {
    const dbPath = await createStore();
    await run(
      requestReviewAttempt({ attempt: newAttempt({ attemptId: 'attempt-1', launchSessionId: SESSION }), dbPath }),
    );
    await run(transitionReviewAttempt({ at: LATER, attemptId: 'attempt-1', dbPath, patch: { state: 'running' } }));
    const raw = new Database(dbPath);
    try {
      raw.exec('PRAGMA ignore_check_constraints = ON');
      raw
        .query(
          `UPDATE review_attempts SET ${['scope_json = \'{"x":1}\'', ...assignments].join(', ')} WHERE attempt_id = ?`,
        )
        .run(...values, 'attempt-1');
    } finally {
      raw.close();
    }
    return dbPath;
  };

  test('is counted in skipped and listed with the plain columns its release needs', async () => {
    const dbPath = await plantUnreadableAttempt([], []);
    expect(await run(queryReviewAttempts({ dbPath, machineId: MACHINE }))).toEqual({
      attempts: [],
      skipped: 1,
      truncated: false,
      unreadable: [
        {
          attemptId: 'attempt-1',
          endedAt: null,
          executorHarness: 'claude-code',
          launchSessionId: SESSION,
          releasedAt: null,
          state: 'running',
        },
      ],
    });
    // The reserving filter reaches it too: it still holds its target.
    expect((await run(queryReviewAttempts({ dbPath, reserving: true }))).unreadable).toHaveLength(1);
  });

  const listed = (fields: Partial<UnreadableReviewAttempt>): UnreadableReviewAttempt => ({
    attemptId: 'attempt-1',
    endedAt: null,
    executorHarness: 'claude-code',
    launchSessionId: SESSION,
    releasedAt: null,
    state: 'running',
    ...fields,
  });
  const cases: readonly {
    readonly assignments: readonly string[];
    readonly expected: UnreadableReviewAttempt | null;
    readonly name: string;
    readonly values: readonly string[];
  }[] = [
    {
      assignments: ['ended_at = ?'],
      expected: listed({ endedAt: null }),
      name: 'U+0001 inside the end instant',
      values: ['2026-12-06T09:\u000100:00.000Z'],
    },
    {
      assignments: ['ended_at = ?'],
      expected: listed({ endedAt: null }),
      name: 'an end instant that is no instant',
      values: ['yesterday'],
    },
    {
      assignments: ['ended_at = ?'],
      expected: listed({ endedAt: '2026-12-06T09:00:00.000Z' }),
      name: 'a non-canonical end instant',
      values: ['2026-12-06T10:00:00+01:00'],
    },
    { assignments: ['attempt_id = ?'], expected: null, name: 'U+0001 inside the id', values: ['attempt-\u00011'] },
    {
      assignments: ['attempt_id = ?'],
      expected: null,
      name: 'an id one character over its bound',
      values: ['a'.repeat(REVIEW_ATTEMPT_BOUNDS.maxId + 1)],
    },
    {
      assignments: ['launch_session_id = ?'],
      expected: listed({ launchSessionId: null }),
      name: 'U+0001 inside the launch session id',
      values: [`${SESSION.slice(0, 35)}\u0001`],
    },
    {
      assignments: ['launch_session_id = ?'],
      expected: listed({ launchSessionId: null }),
      name: 'a 37-character launch session id',
      values: [`${SESSION}0`],
    },
    {
      assignments: ['executor_harness = ?'],
      expected: listed({ executorHarness: null, launchSessionId: null }),
      name: 'a harness outside the list beside a valid launch session id',
      values: ['unknown'],
    },
    { assignments: ['state = ?'], expected: null, name: 'a state outside the list', values: ['unknown'] },
    {
      assignments: ["state = 'lost'", 'released_at = ?'],
      expected: null,
      name: 'an invalid release instant on a lost row',
      values: ['not a time'],
    },
    {
      assignments: ['released_at = ?'],
      expected: null,
      name: 'a valid release instant on a running row',
      values: [RELEASED],
    },
    {
      assignments: ["state = 'lost'", 'released_at = ?'],
      expected: listed({ releasedAt: RELEASED, state: 'lost' }),
      name: 'a valid release instant on a lost row',
      values: [RELEASED],
    },
  ];
  for (const entry of cases) {
    test(`with ${entry.name}: ${entry.expected === null ? 'left out' : 'listed'} and counted in skipped`, async () => {
      const dbPath = await plantUnreadableAttempt(entry.assignments, entry.values);
      expect(await run(queryReviewAttempts({ dbPath, machineId: MACHINE }))).toEqual({
        attempts: [],
        skipped: 1,
        truncated: false,
        unreadable: entry.expected === null ? [] : [entry.expected],
      });
    });
  }

  describe('a release leaves a complete release pair: a complete stored pair stands, an incomplete one is completed', () => {
    const EARLIER = '2026-10-22T11:00:00.000Z';
    interface StoredRelease {
      readonly releasedAt: string | null;
      readonly releaseEvidence: string | null;
      readonly state: string;
      readonly updatedAt: string;
    }
    const readStored = (dbPath: string): StoredRelease => {
      const raw = new Database(dbPath, { readonly: true });
      try {
        return raw
          .query(
            `SELECT state, released_at AS releasedAt, release_evidence AS releaseEvidence, updated_at AS updatedAt
               FROM review_attempts WHERE attempt_id = 'attempt-1'`,
          )
          .get() as StoredRelease;
      } finally {
        raw.close();
      }
    };
    const DECLARED = 'operator-declared-ended';
    const cells: readonly {
      readonly after: Omit<StoredRelease, 'state'> & { readonly read: 'parsed' | 'unreadable' };
      readonly applied: boolean;
      readonly before: 'parsed' | 'unreadable';
      readonly name: string;
      readonly planted: { readonly releaseEvidence: string | null; readonly releasedAt: string | null };
      readonly state: 'lost' | 'running';
    }[] = [
      {
        after: { read: 'parsed', releaseEvidence: DECLARED, releasedAt: RELEASED, updatedAt: RELEASED },
        applied: true,
        before: 'parsed',
        name: 'no instant and no evidence: both written',
        planted: { releaseEvidence: null, releasedAt: null },
        state: 'lost',
      },
      {
        after: { read: 'parsed', releaseEvidence: DECLARED, releasedAt: RELEASED, updatedAt: RELEASED },
        applied: true,
        before: 'unreadable',
        name: 'an evidence without instant: replaced by this release with its instant',
        planted: { releaseEvidence: 'process-absent', releasedAt: null },
        state: 'lost',
      },
      {
        after: { read: 'parsed', releaseEvidence: DECLARED, releasedAt: EARLIER, updatedAt: RELEASED },
        applied: true,
        before: 'unreadable',
        name: 'an instant without evidence: the instant stands and receives this evidence',
        planted: { releaseEvidence: null, releasedAt: EARLIER },
        state: 'lost',
      },
      {
        after: { read: 'parsed', releaseEvidence: 'outcome-recorded-late', releasedAt: EARLIER, updatedAt: RELEASED },
        applied: true,
        before: 'parsed',
        name: 'a complete pair: never rewritten',
        planted: { releaseEvidence: 'outcome-recorded-late', releasedAt: EARLIER },
        state: 'lost',
      },
      {
        after: { read: 'parsed', releaseEvidence: null, releasedAt: null, updatedAt: LATER },
        applied: false,
        before: 'parsed',
        name: 'a running row: not touched',
        planted: { releaseEvidence: null, releasedAt: null },
        state: 'running',
      },
    ];
    for (const cell of cells) {
      test(cell.name, async () => {
        const dbPath = await createStore();
        await run(
          requestReviewAttempt({ attempt: newAttempt({ attemptId: 'attempt-1', launchSessionId: SESSION }), dbPath }),
        );
        await run(transitionReviewAttempt({ at: LATER, attemptId: 'attempt-1', dbPath, patch: { state: 'running' } }));
        if (cell.state === 'lost') {
          await run(
            markReviewAttemptsLost({ at: LATER, dbPath, machineId: MACHINE, reason: () => 'engine restarted' }),
          );
          const raw = new Database(dbPath);
          try {
            raw
              .query(
                'UPDATE review_attempts SET released_at = ?, release_evidence = ?, updated_at = ? WHERE attempt_id = ?',
              )
              .run(cell.planted.releasedAt, cell.planted.releaseEvidence, LATER, 'attempt-1');
          } finally {
            raw.close();
          }
        }
        // Parsed: the one row, with its own release fields. Unreadable: listed by its plain columns, not skipped by
        // every list (the engine could not release a row in that state).
        const expectRead = async (
          expected: 'parsed' | 'unreadable',
          pair: { readonly releaseEvidence: string | null; readonly releasedAt: string | null },
        ) => {
          const result = await run(queryReviewAttempts({ dbPath, machineId: MACHINE }));
          if (expected === 'parsed') {
            expect(result).toMatchObject({
              attempts: [{ attemptId: 'attempt-1', ...pair, state: cell.state }],
              skipped: 0,
              unreadable: [],
            });
          } else {
            expect(result).toEqual({
              attempts: [],
              skipped: 1,
              truncated: false,
              unreadable: [listed({ endedAt: LATER, releasedAt: pair.releasedAt, state: 'lost' })],
            });
          }
        };
        await expectRead(cell.before, cell.planted);

        expect(
          await run(
            releaseReviewAttemptReservation({ at: RELEASED, attemptId: 'attempt-1', dbPath, evidence: DECLARED }),
          ),
        ).toEqual(
          cell.applied
            ? {
                applied: true,
                // Recorded unless a complete pair stood; the answer is the pair the row holds after the write.
                recorded: cell.planted.releasedAt === null || cell.planted.releaseEvidence === null,
                releaseEvidence: cell.after.releaseEvidence,
                releasedAt: cell.after.releasedAt,
              }
            : { applied: false },
        );
        const { read, ...stored } = cell.after;
        expect(readStored(dbPath)).toEqual({ ...stored, state: cell.state });
        await expectRead(read, { releaseEvidence: stored.releaseEvidence, releasedAt: stored.releasedAt });
      });
    }
  });
});

describe('a review store answer names what the store holds', () => {
  const SESSION = '3a7b1c2d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
  const UNREADABLE_SCOPE = 'scope_json = \'{"x":1}\'';

  const rawWrite = (dbPath: string, sql: string, ...values: string[]): void => {
    const raw = new Database(dbPath);
    try {
      raw.query(sql).run(...values);
    } finally {
      raw.close();
    }
  };
  const storedIds = (dbPath: string): string[] => {
    const raw = new Database(dbPath, { readonly: true });
    try {
      return (
        raw.query('SELECT attempt_id FROM review_attempts ORDER BY attempt_id').all() as { attempt_id: string }[]
      ).map((row) => row.attempt_id);
    } finally {
      raw.close();
    }
  };

  describe('requestReviewAttempt', () => {
    test('an insert whose row cannot be read back fails with the contract error as its cause and leaves no row', async () => {
      const dbPath = await createStore();
      // The row is spoiled inside the insert's own transaction, so the readback refuses it.
      rawWrite(
        dbPath,
        `CREATE TRIGGER spoil_inserted_attempt AFTER INSERT ON review_attempts BEGIN
           UPDATE review_attempts SET ${UNREADABLE_SCOPE} WHERE attempt_id = NEW.attempt_id;
         END`,
      );
      const failure = await Effect.runPromise(
        Effect.flip(requestReviewAttempt({ attempt: newAttempt({ attemptId: 'attempt-spoiled' }), dbPath })),
      );
      expect(failure.reason).toBe('storage-failure');
      expect(failure.message).toContain(
        'Review attempt attempt-spoiled does not satisfy its own contract after insert',
      );
      expect(failure.message).not.toContain('no transaction is active');
      expect(storedIds(dbPath)).toEqual([]);
    });

    test('a store failure after which SQLite already rolled back fails with that failure as its cause', async () => {
      // This pins the cause only. A launch writes a single statement in its transaction, so this seam cannot show an
      // earlier write undone: the helper's own test in sqlite-database.test.ts does.
      const dbPath = await createStore();
      rawWrite(
        dbPath,
        `CREATE TRIGGER refuse_attempt BEFORE INSERT ON review_attempts BEGIN
           SELECT RAISE(ROLLBACK, 'the store refused the attempt row');
         END`,
      );
      const failure = await Effect.runPromise(
        Effect.flip(requestReviewAttempt({ attempt: newAttempt({ attemptId: 'attempt-refused' }), dbPath })),
      );
      expect(failure.reason).toBe('storage-failure');
      expect(failure.message).toContain('the store refused the attempt row');
      expect(failure.message).not.toContain('no transaction is active');
    });

    test('a launch whose identity matches a reserving row the store cannot read is refused naming that row, and inserts nothing', async () => {
      const dbPath = await createStore();
      await run(
        requestReviewAttempt({ attempt: newAttempt({ attemptId: 'attempt-held', launchSessionId: SESSION }), dbPath }),
      );
      rawWrite(dbPath, `UPDATE review_attempts SET ${UNREADABLE_SCOPE} WHERE attempt_id = 'attempt-held'`);

      const answer = await run(requestReviewAttempt({ attempt: newAttempt({ attemptId: 'attempt-second' }), dbPath }));
      expect(answer).toMatchObject({
        holder: { family: 'review-attempt', id: 'attempt-held', state: 'requested' },
        kind: 'target-reserved',
        message: expect.stringContaining('review attempt attempt-held (requested) already reserves this review'),
      });
      expect(storedIds(dbPath)).toEqual(['attempt-held']);
    });

    test('a launch whose identity matches a reserving row whose JSON does not decode is refused naming that row', async () => {
      const dbPath = await createStore();
      await run(
        requestReviewAttempt({ attempt: newAttempt({ attemptId: 'attempt-held', launchSessionId: SESSION }), dbPath }),
      );
      rawWrite(dbPath, "UPDATE review_attempts SET scope_json = 'not json' WHERE attempt_id = 'attempt-held'");

      const answer = await run(requestReviewAttempt({ attempt: newAttempt({ attemptId: 'attempt-second' }), dbPath }));
      expect(answer).toMatchObject({
        holder: { family: 'review-attempt', id: 'attempt-held', state: 'requested' },
        kind: 'target-reserved',
        message: expect.stringContaining('review attempt attempt-held (requested)'),
      });
      expect(storedIds(dbPath)).toEqual(['attempt-held']);
    });

    test('the same identity at another revision is refused with the identity named, not the revision', async () => {
      const dbPath = await createStore();
      await run(requestReviewAttempt({ attempt: newAttempt({ attemptId: 'attempt-held' }), dbPath }));
      rawWrite(dbPath, `UPDATE review_attempts SET ${UNREADABLE_SCOPE} WHERE attempt_id = 'attempt-held'`);

      const answer = await run(
        requestReviewAttempt({
          attempt: newAttempt({ attemptId: 'attempt-second', reservation: reservationOf('c') }),
          dbPath,
        }),
      );
      expect(answer).toMatchObject({ holder: { id: 'attempt-held' }, kind: 'target-reserved' });
      expect(answer.kind === 'target-reserved' ? answer.message : '').toContain(
        'review attempt attempt-held (requested) already holds this review identity',
      );
      expect(answer.kind === 'target-reserved' ? answer.message : '').not.toContain('frozen revision)');
      expect(storedIds(dbPath)).toEqual(['attempt-held']);
    });

    test('a same-identity row that is no holder of the machine fails as corrupt, naming the row', async () => {
      const dbPath = await createStore();
      await run(
        requestReviewAttempt({
          attempt: newAttempt({ attemptId: 'attempt-elsewhere', machineId: 'machine-other' }),
          dbPath,
        }),
      );
      rawWrite(dbPath, `UPDATE review_attempts SET ${UNREADABLE_SCOPE} WHERE attempt_id = 'attempt-elsewhere'`);

      const failure = await Effect.runPromise(
        Effect.flip(requestReviewAttempt({ attempt: newAttempt({ attemptId: 'attempt-second' }), dbPath })),
      );
      expect(failure.reason).toBe('corrupt');
      expect(failure.message).toContain('attempt-elsewhere');
      expect(failure.message).not.toContain('no transaction is active');
      expect(storedIds(dbPath)).toEqual(['attempt-elsewhere']);
    });
  });

  /** A lost, unreleased attempt at `NOW`: the row that holds the target's reservation. */
  const plantHeldAttempt = async (dbPath: string, attemptId = 'attempt-held'): Promise<void> => {
    await run(requestReviewAttempt({ attempt: newAttempt({ attemptId, launchSessionId: SESSION }), dbPath }));
    await run(transitionReviewAttempt({ at: LATER, attemptId, dbPath, patch: { state: 'running' } }));
    await run(markReviewAttemptsLost({ at: LATER, dbPath, machineId: MACHINE, reason: () => 'engine restarted' }));
  };

  describe('queryReviewAttempts', () => {
    /** `count` refusals on the held row's target, each newer than the held row, newest last. */
    const plantRefusals = async (dbPath: string, count: number): Promise<string[]> => {
      const ids: string[] = [];
      for (let index = 0; index < count; index++) {
        const attemptId = `refused-${String(index).padStart(2, '0')}`;
        await run(
          requestReviewAttempt({
            attempt: newRefusal({
              attemptId,
              failureReason: 'target-reserved: held',
              requestedAt: `2026-10-22T10:01:${String(index).padStart(2, '0')}.000Z`,
            }),
            dbPath,
          }),
        );
        ids.push(attemptId);
      }
      return ids;
    };
    const ofTarget = { harness: target.harness, sourceSessionId: target.sourceSessionId };

    test('a held attempt stays listed however many newer refusals follow it, within the limit', async () => {
      const dbPath = await createStore();
      await plantHeldAttempt(dbPath);
      const refusals = await plantRefusals(dbPath, 25);

      const listed = await run(queryReviewAttempts({ dbPath, limit: 20, target: ofTarget }));
      // The 19 newest refusals, newest first, then the held row in its place in the order.
      expect(listed.attempts.map((attempt) => attempt.attemptId)).toEqual([
        ...refusals.toReversed().slice(0, 19),
        'attempt-held',
      ]);
      expect(listed).toMatchObject({ skipped: 0, truncated: true, unreadable: [] });
    });

    test('a held attempt the store cannot read stays listed among the unreadable rows, within the limit', async () => {
      const dbPath = await createStore();
      await plantHeldAttempt(dbPath);
      rawWrite(dbPath, `UPDATE review_attempts SET ${UNREADABLE_SCOPE} WHERE attempt_id = 'attempt-held'`);
      const refusals = await plantRefusals(dbPath, 25);

      const listed = await run(queryReviewAttempts({ dbPath, limit: 20, target: ofTarget }));
      expect(listed.attempts.map((attempt) => attempt.attemptId)).toEqual(refusals.toReversed().slice(0, 19));
      expect(listed.unreadable.map((row) => row.attemptId)).toEqual(['attempt-held']);
      expect(listed).toMatchObject({ skipped: 1, truncated: true });
    });

    test('without a reserving row the list is the newest page, as before', async () => {
      const dbPath = await createStore();
      const refusals = await plantRefusals(dbPath, 25);

      const listed = await run(queryReviewAttempts({ dbPath, limit: 20, target: ofTarget }));
      expect(listed.attempts.map((attempt) => attempt.attemptId)).toEqual(refusals.toReversed().slice(0, 20));
      expect(listed).toMatchObject({ skipped: 0, truncated: true, unreadable: [] });
    });
  });

  describe('releaseReviewAttemptReservation', () => {
    const SETTLED_AT = '2026-10-22T10:01:00.000Z';
    const DECLARED_AT = '2026-10-22T10:02:00.000Z';

    test('the answer is the pair the row holds: an earlier complete pair stands and is answered as not recorded by this write', async () => {
      const dbPath = await createStore();
      await plantHeldAttempt(dbPath);

      expect(
        await run(
          releaseReviewAttemptReservation({
            at: SETTLED_AT,
            attemptId: 'attempt-held',
            dbPath,
            evidence: 'process-absent',
          }),
        ),
      ).toEqual({ applied: true, recorded: true, releaseEvidence: 'process-absent', releasedAt: SETTLED_AT });
      expect(
        await run(
          releaseReviewAttemptReservation({
            at: DECLARED_AT,
            attemptId: 'attempt-held',
            dbPath,
            evidence: 'operator-declared-ended',
          }),
        ),
      ).toEqual({ applied: true, recorded: false, releaseEvidence: 'process-absent', releasedAt: SETTLED_AT });
    });

    test('a stored instant without evidence is completed by this write and answered with the stored instant', async () => {
      const dbPath = await createStore();
      await plantHeldAttempt(dbPath);
      rawWrite(
        dbPath,
        `UPDATE review_attempts SET released_at = ?, release_evidence = NULL WHERE attempt_id = 'attempt-held'`,
        SETTLED_AT,
      );

      expect(
        await run(
          releaseReviewAttemptReservation({
            at: DECLARED_AT,
            attemptId: 'attempt-held',
            dbPath,
            evidence: 'operator-declared-ended',
          }),
        ),
      ).toEqual({ applied: true, recorded: true, releaseEvidence: 'operator-declared-ended', releasedAt: SETTLED_AT });
    });
  });
});

describe('stored review attempt columns read through the converted guards (plan 148 packet E2)', () => {
  const SESSION = '3a7b1c2d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
  const scopeJson = {
    base: 'range-base',
    baseSha: 'b'.repeat(40),
    fileCount: 2,
    files: [
      { additions: 2, coverage: 'partial', deletions: 1, path: 'src/a.ts', previousPath: null, status: 'modified' },
      { additions: 0, coverage: 'binary', deletions: 0, path: 'b.bin', previousPath: 'a.bin', status: 'copied' },
    ],
    headSha: 'a'.repeat(40),
    includedBytes: 40,
    includedLines: 3,
    kind: 'range',
    parentCount: 1,
    patchBytes: 90,
    patchLines: 7,
    patchSha256: 'e'.repeat(64),
    repositoryPrefix: 'packages/a/',
    subject: null,
    truncated: true,
    workingTreeDirty: true,
  };
  const codexGuaranteeJson = {
    accountFingerprint: 'f'.repeat(16),
    approvalPolicy: 'never',
    cliVersion: '0.163.0',
    effort: null,
    externalTools: 'disabled',
    kind: 'codex-app-server',
    managedPolicy: 'inherited',
    model: 'gpt-model',
    networkAccess: false,
    sandbox: 'read-only',
  };

  /** A running attempt, then the planted columns, written past the table's checks as a damaged row would be. */
  const plant = async (assignments: Readonly<Record<string, unknown>>): Promise<string> => {
    const dbPath = await createStore();
    await run(
      requestReviewAttempt({ attempt: newAttempt({ attemptId: 'attempt-1', launchSessionId: SESSION }), dbPath }),
    );
    await run(transitionReviewAttempt({ at: LATER, attemptId: 'attempt-1', dbPath, patch: { state: 'running' } }));
    const names = Object.keys(assignments);
    if (names.length > 0) {
      const raw = new Database(dbPath);
      try {
        raw.exec('PRAGMA ignore_check_constraints = ON');
        raw
          .query(`UPDATE review_attempts SET ${names.map((name) => `${name} = ?`).join(', ')} WHERE attempt_id = ?`)
          .run(...(Object.values(assignments) as never[]), 'attempt-1');
      } finally {
        raw.close();
      }
    }
    return dbPath;
  };

  const tuple = (fields: Partial<UnreadableReviewAttempt> = {}): UnreadableReviewAttempt => ({
    attemptId: 'attempt-1',
    endedAt: null,
    executorHarness: 'claude-code',
    launchSessionId: SESSION,
    releasedAt: null,
    state: 'running',
    ...fields,
  });

  test('a codex guarantee and a frozen range read back as stored', async () => {
    const dbPath = await plant({
      executor_harness: 'codex',
      guarantee_json: JSON.stringify(codexGuaranteeJson),
      scope_json: JSON.stringify(scopeJson),
    });
    const read = await run(queryReviewAttempts({ dbPath }));
    expect(read).toMatchObject({ skipped: 0, truncated: false, unreadable: [] });
    expect(read.attempts[0]?.guarantee).toStrictEqual<unknown>(codexGuaranteeJson);
    expect(read.attempts[0]?.scope).toStrictEqual<unknown>(scopeJson);
  });

  const accepted: readonly {
    readonly assignments: Readonly<Record<string, unknown>>;
    readonly expected: Partial<ReviewAttempt>;
    readonly name: string;
  }[] = [
    { assignments: { declaration_json: null }, expected: { declaration: null }, name: 'no stored declaration' },
    {
      assignments: { declaration_json: '{"harness":"cursor"}' },
      expected: { declaration: null },
      name: 'a stored declaration the executor parser refuses',
    },
    {
      assignments: { requested_at: '2026-10-22T12:00:00+02:00' },
      expected: { requestedAt: NOW },
      name: 'a request instant with an offset',
    },
    {
      assignments: { checkout_path: '/home/fixture//work/project/' },
      expected: { target },
      name: 'a checkout path with doubled and trailing slashes',
    },
    {
      assignments: { exit_code: -1, validations_json: '["ran tests"]' },
      expected: { exitCode: -1, validations: ['ran tests'] },
      name: 'a negative exit code and one validation',
    },
  ];
  for (const entry of accepted) {
    test(`${entry.name}: read, normalized as before`, async () => {
      const dbPath = await plant(entry.assignments);
      const read = await run(queryReviewAttempts({ dbPath }));
      expect(read).toMatchObject({ attempts: [entry.expected], skipped: 0, unreadable: [] });
    });
  }

  const refused: readonly {
    readonly assignments: Readonly<Record<string, unknown>>;
    readonly expected: UnreadableReviewAttempt;
    readonly name: string;
  }[] = [
    {
      assignments: { guarantee_json: JSON.stringify({ ...codexGuaranteeJson, networkAccess: true }) },
      expected: tuple(),
      name: 'a codex guarantee with network access',
    },
    {
      assignments: {
        guarantee_json: JSON.stringify({
          cliVersion: '2.1.306',
          effort: null,
          managedSettings: 'absent',
          model: null,
          safeMode: true,
          settingSources: [],
          tools: ['Read', 'Bash'],
        }),
      },
      expected: tuple(),
      name: 'a claude guarantee with a write tool',
    },
    {
      assignments: {
        scope_json: JSON.stringify({
          ...scopeJson,
          fileCount: REVIEW_ATTEMPT_BOUNDS.maxScopeFiles + 1,
          files: Array.from({ length: REVIEW_ATTEMPT_BOUNDS.maxScopeFiles + 1 }, () => scopeJson.files[0]),
        }),
      },
      expected: tuple(),
      name: 'a scope listing one file over its bound',
    },
    {
      assignments: { scope_json: JSON.stringify({ ...scopeJson, files: [{ ...scopeJson.files[0], extra: 1 }] }) },
      expected: tuple(),
      name: 'a scope file with an unknown key',
    },
    {
      assignments: { scope_json: JSON.stringify({ ...scopeJson, truncated: false }) },
      expected: tuple(),
      name: 'a scope whose truncation does not match its counts',
    },
    {
      assignments: { scope_json: JSON.stringify({ ...scopeJson, repositoryPrefix: 'packages/../' }) },
      expected: tuple(),
      name: 'a scope whose repository prefix climbs out',
    },
    {
      assignments: {
        validations_json: JSON.stringify(Array.from({ length: REVIEW_ATTEMPT_BOUNDS.maxValidations + 1 }, () => 'x')),
      },
      expected: tuple(),
      name: 'validations over their bound',
    },
    { assignments: { validations_json: '{"0":"a"}' }, expected: tuple(), name: 'validations stored as an object' },
    { assignments: { checkout_origin: null }, expected: tuple(), name: 'a checkout path without its origin' },
    {
      assignments: { project_label: 'x'.repeat(REVIEW_ATTEMPT_BOUNDS.maxText + 1) },
      expected: tuple(),
      name: 'a project label over its bound',
    },
    { assignments: { pid: -1 }, expected: tuple(), name: 'a negative pid' },
    {
      assignments: { ended_at: LATER, release_evidence: 'process-absent', state: 'lost' },
      expected: tuple({ endedAt: LATER, state: 'lost' }),
      name: 'a release evidence without its instant on a lost row',
    },
  ];
  for (const entry of refused) {
    test(`${entry.name}: counted in skipped and listed with the same tuple`, async () => {
      const dbPath = await plant(entry.assignments);
      expect(await run(queryReviewAttempts({ dbPath, machineId: MACHINE }))).toEqual({
        attempts: [],
        skipped: 1,
        truncated: false,
        unreadable: [entry.expected],
      });
    });
  }
});

describe('marking review attempts lost after SQLite already rolled back', () => {
  test('fails with that failure as its cause, and the attempt marked lost first keeps its state', async () => {
    const dbPath = await createStore();
    await run(requestReviewAttempt({ attempt: newAttempt({ attemptId: 'attempt-live' }), dbPath }));
    await run(
      requestReviewAttempt({
        attempt: newAttempt({
          attemptId: 'attempt-later',
          idempotencyKey: 'b'.repeat(64),
          requestedAt: LATER,
          reservation: reservationOf('2'),
        }),
        dbPath,
      }),
    );
    const raw = new Database(dbPath, { create: false, readwrite: true });
    raw.exec(`CREATE TRIGGER refuse_lost BEFORE UPDATE ON review_attempts
        WHEN NEW.state = 'lost' AND OLD.attempt_id = 'attempt-later' BEGIN
        SELECT RAISE(ROLLBACK, 'the store refused to mark the attempt lost');
      END`);
    raw.close();

    const failure = await Effect.runPromise(
      Effect.flip(markReviewAttemptsLost({ at: LATER, dbPath, machineId: MACHINE, reason: () => 'engine restarted' })),
    );
    expect(failure.reason).toBe('storage-failure');
    expect(failure.message).toContain('the store refused to mark the attempt lost');
    expect(failure.message).not.toContain('no transaction is active');
    const stored = await run(queryReviewAttempts({ dbPath }));
    expect(
      stored.attempts
        .map(({ attemptId, state }) => ({ attemptId, state }))
        .sort((a, b) => a.attemptId.localeCompare(b.attemptId)),
    ).toEqual([
      { attemptId: 'attempt-later', state: 'requested' },
      { attemptId: 'attempt-live', state: 'requested' },
    ]);
  });
});
