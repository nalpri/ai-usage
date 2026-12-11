import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type CanonicalInstant, parseCanonicalInstant } from '@ai-usage/report-core/canonical-instant';
import type {
  CheckoutStatusObservation,
  JiraIssueObservation,
  PullRequestObservation,
} from '@ai-usage/report-core/work-attention';
import { WORK_ATTENTION_BOUNDS } from '@ai-usage/report-core/work-attention';
import { Effect } from 'effect';
import {
  queryLatestCheckoutStatusObservations,
  queryLatestJiraIssueObservations,
  queryLatestPullRequestObservations,
  queryWorkFactRunStates,
  type UsageStoreError,
} from './reader';
import { queryUsageStoreGeneration } from './report-rows';
import { migrateWorkFactSchema } from './work-fact-schema';
import { MAX_WORK_FACT_QUERY_LIMIT, MAX_WORK_THREAD_CHECKOUT_KEYS, MAX_WORK_THREAD_FACT_KEYS } from './work-fact-store';
import {
  importCheckoutStatusObservations,
  importJiraIssueObservations,
  importPullRequestObservations,
  initializeUsageStore,
  queryJiraSyncState,
  recordJiraSyncState,
  recordWorkFactRun,
  withUsageStoreUnit,
} from './writer';

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

const createStore = async (name: string): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), `usage-store-work-facts-${name}-`));
  temporaryRoots.push(root);
  const dbPath = path.join(root, 'usage-store.sqlite');
  await Effect.runPromise(initializeUsageStore({ dbPath }));
  return dbPath;
};

const at = (minute: number): CanonicalInstant =>
  parseCanonicalInstant(`2026-10-21T20:${String(minute).padStart(2, '0')}:00.000Z`);

const pullRequest = (overrides: Partial<PullRequestObservation> = {}): PullRequestObservation =>
  ({
    accountLabel: null,
    baseRef: 'main',
    checksRollup: 'success',
    closedAt: null,
    createdAt: null,
    discoveryRole: null,
    draft: false,
    headRef: 'feat/work-view',
    host: 'github.com',
    machineId: 'machine-a',
    mergeable: null,
    mergeStateStatus: null,
    mergedAt: null,
    number: 66,
    observedAt: at(0),
    outcome: 'observed',
    outcomeMessage: null,
    repository: 'fixture/project',
    reviewDecision: 'REVIEW_REQUIRED',
    state: 'OPEN',
    title: 'Add the Work view',
    unresolvedReviewThreads: null,
    updatedAt: parseCanonicalInstant('2026-10-21T18:30:00.000Z'),
    url: 'https://github.com/fixture/project/pull/66',
    ...overrides,
  }) as PullRequestObservation;

const failedPullRequest = (minute: number, overrides: Partial<PullRequestObservation> = {}): PullRequestObservation =>
  pullRequest({
    baseRef: null,
    checksRollup: null,
    draft: null,
    headRef: null,
    mergedAt: null,
    observedAt: at(minute),
    outcome: 'network',
    outcomeMessage: 'gh exited 1 without output (network failure or not found)',
    reviewDecision: null,
    state: null,
    title: null,
    updatedAt: null,
    url: null,
    ...overrides,
  });

const checkout = (overrides: Partial<CheckoutStatusObservation> = {}): CheckoutStatusObservation =>
  ({
    ahead: 1,
    behind: 0,
    branch: 'feat/work-view',
    checkoutPath: '/home/alex/projects/example',
    dirty: true,
    headSha: 'a'.repeat(40),
    lastCommitAt: parseCanonicalInstant('2026-10-20T10:00:00.000Z'),
    machineId: 'machine-a',
    modifiedCount: 2,
    observedAt: at(0),
    outcome: 'observed',
    stagedCount: 1,
    untrackedCount: 3,
    upstream: 'origin/feat/work-view',
    ...overrides,
  }) as CheckoutStatusObservation;

const failedCheckout = (
  minute: number,
  overrides: Partial<CheckoutStatusObservation> = {},
): CheckoutStatusObservation =>
  checkout({
    ahead: null,
    behind: null,
    branch: null,
    dirty: null,
    headSha: null,
    lastCommitAt: null,
    modifiedCount: null,
    observedAt: at(minute),
    outcome: 'timeout',
    stagedCount: null,
    untrackedCount: null,
    upstream: null,
    ...overrides,
  });

const rowCount = (dbPath: string, table: string): number => {
  const db = new Database(dbPath, { readonly: true });
  try {
    return (db.query(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count;
  } finally {
    db.close();
  }
};

const failureReason = async (effect: Effect.Effect<unknown, UsageStoreError>): Promise<string | undefined> => {
  const result = await Effect.runPromise(Effect.result(effect));
  return result._tag === 'Failure' ? result.failure.reason : undefined;
};

describe('work fact store: pull request observations', () => {
  test('upgrades the previous PR table additively, keeps every old row and reads absent facts without writing', async () => {
    const dbPath = await createStore('previous-pr-schema');
    const previous = new Database(dbPath);
    // The complete table definition from the pre-R2 schema, independent of the current schema helper.
    previous.exec(`
      DROP TABLE pull_request_observations;
      CREATE TABLE pull_request_observations (
        id INTEGER PRIMARY KEY,
        machine_id TEXT NOT NULL, host TEXT NOT NULL, repository TEXT NOT NULL,
        number INTEGER NOT NULL CHECK (number > 0), observed_at TEXT NOT NULL, outcome TEXT NOT NULL,
        outcome_message TEXT, account_label TEXT, state TEXT, draft INTEGER CHECK (draft IN (0, 1)),
        review_decision TEXT, merged_at TEXT, updated_at TEXT, title TEXT, url TEXT,
        head_ref TEXT, base_ref TEXT, checks_rollup TEXT, discovery_role TEXT, mergeable TEXT, merge_state_status TEXT
      );
      CREATE UNIQUE INDEX idx_pull_request_observations_identity
        ON pull_request_observations(machine_id, host, repository, number, observed_at DESC);
    `);
    for (const number of [11, 12]) {
      previous
        .query(`INSERT INTO pull_request_observations
        (id, machine_id, host, repository, number, observed_at, outcome, title, state, discovery_role)
        VALUES (?, 'machine-a', 'github.com', 'demo/migration', ?, ?, 'observed', ?, 'OPEN', 'author')`)
        .run(number, number, at(0), `Historical PR ${number}`);
    }
    const oldRows = previous.query('SELECT * FROM pull_request_observations ORDER BY id').all() as Record<
      string,
      unknown
    >[];
    previous.close();

    const legacyRead = await Effect.runPromise(queryLatestPullRequestObservations({ dbPath }));
    expect(legacyRead.items).toHaveLength(2);
    expect(legacyRead.skipped).toBe(0);
    for (const { latestObserved } of legacyRead.items) {
      expect(latestObserved).toMatchObject({ closedAt: null, createdAt: null, unresolvedReviewThreads: null });
    }
    const beforeUpgrade = new Database(dbPath, { readonly: true });
    expect(beforeUpgrade.query('PRAGMA table_info(pull_request_observations)').all()).toHaveLength(22);
    beforeUpgrade.close();

    // The engine's normal writer open owns the migration transaction.
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const upgraded = new Database(dbPath);
    expect(upgraded.query('SELECT * FROM pull_request_observations ORDER BY id').all()).toEqual(
      oldRows.map((row) => ({
        ...row,
        closed_at: null,
        created_at: null,
        cross_repository: null,
        history: null,
        unresolved_review_threads: null,
      })),
    );
    const columns = upgraded.query('PRAGMA table_info(pull_request_observations)').all() as {
      name: string;
      type: string;
      notnull: number;
    }[];
    expect(
      columns
        .filter(({ name }) => ['created_at', 'closed_at', 'unresolved_review_threads'].includes(name))
        .map(({ name, type, notnull }) => ({ name, type, notnull })),
    ).toEqual([
      { name: 'created_at', type: 'TEXT', notnull: 0 },
      { name: 'closed_at', type: 'TEXT', notnull: 0 },
      { name: 'unresolved_review_threads', type: 'INTEGER', notnull: 0 },
    ]);
    expect(migrateWorkFactSchema(upgraded as unknown as Parameters<typeof migrateWorkFactSchema>[0])).toBe(false);
    expect(upgraded.query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    upgraded.close();
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    expect(rowCount(dbPath, 'pull_request_observations')).toBe(2);
    expect(await Effect.runPromise(queryLatestPullRequestObservations({ dbPath }))).toEqual(legacyRead);
  });

  test('round-trips opened and closed dates and unresolved thread counts including zero', async () => {
    const dbPath = await createStore('pr-lifecycle');
    const observations = [
      pullRequest({ number: 31, createdAt: at(0), observedAt: at(1), unresolvedReviewThreads: 2 }),
      pullRequest({ number: 32, createdAt: at(0), observedAt: at(1), unresolvedReviewThreads: 0 }),
      pullRequest({
        number: 33,
        createdAt: at(0),
        closedAt: at(1),
        mergedAt: at(1),
        observedAt: at(2),
        state: 'MERGED',
      }),
    ];
    await Effect.runPromise(importPullRequestObservations({ dbPath, observations }));
    const actual = await Effect.runPromise(queryLatestPullRequestObservations({ dbPath }));
    expect(
      actual.items
        .map(({ latestObserved }) => latestObserved)
        .sort((left, right) => (left?.number ?? 0) - (right?.number ?? 0)),
    ).toEqual(observations);
    const db = new Database(dbPath, { readonly: true });
    expect(
      db
        .query('SELECT created_at, closed_at, unresolved_review_threads FROM pull_request_observations ORDER BY number')
        .all(),
    ).toEqual([
      { created_at: at(0), closed_at: null, unresolved_review_threads: 2 },
      { created_at: at(0), closed_at: null, unresolved_review_threads: 0 },
      { created_at: at(0), closed_at: at(1), unresolved_review_threads: null },
    ]);
    db.close();
  });

  test('round-trips a status history and keeps an unread one absent', async () => {
    const dbPath = await createStore('pr-history');
    const history = {
      complete: true,
      items: [
        { actor: 'reviewer', at: at(1), kind: 'changes-requested' as const },
        { actor: null, at: at(2), kind: 'approved' as const },
      ],
    };
    const observations = [
      pullRequest({ number: 41, observedAt: at(3), history }),
      pullRequest({ number: 42, observedAt: at(3) }),
    ];
    await Effect.runPromise(importPullRequestObservations({ dbPath, observations }));
    const actual = await Effect.runPromise(queryLatestPullRequestObservations({ dbPath }));
    expect(
      actual.items
        .map(({ latestObserved }) => latestObserved)
        .sort((left, right) => (left?.number ?? 0) - (right?.number ?? 0)),
    ).toEqual(observations);
    const db = new Database(dbPath);
    expect(
      db.query('SELECT number, history IS NULL AS unread FROM pull_request_observations ORDER BY number').all(),
    ).toEqual([
      { number: 41, unread: 0 },
      { number: 42, unread: 1 },
    ]);
    // A column that no longer parses fails re-validation: the row is reported skipped, never read as no history.
    db.query("UPDATE pull_request_observations SET history = '{broken' WHERE number = 41").run();
    db.close();
    const corrupted = await Effect.runPromise(queryLatestPullRequestObservations({ dbPath }));
    expect(corrupted.skipped).toBe(1);
    expect(corrupted.items.map(({ latest }) => latest.number)).toEqual([42]);
  });

  test('reads legacy columns without migration and adds nullable columns on the next import', async () => {
    const dbPath = await createStore('legacy-discovery');
    await Effect.runPromise(importPullRequestObservations({ dbPath, observations: [pullRequest()] }));
    const legacy = new Database(dbPath);
    for (const column of ['discovery_role', 'mergeable', 'merge_state_status']) {
      legacy.exec(`ALTER TABLE pull_request_observations DROP COLUMN ${column}`);
    }
    legacy.close();
    const before = await Effect.runPromise(queryLatestPullRequestObservations({ dbPath }));
    expect(before.items[0]?.latestObserved).toEqual(pullRequest());
    const observed = pullRequest({
      discoveryRole: 'author',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'BEHIND',
      observedAt: at(1),
    });
    await Effect.runPromise(importPullRequestObservations({ dbPath, observations: [observed] }));
    expect((await Effect.runPromise(queryLatestPullRequestObservations({ dbPath }))).items[0]?.latestObserved).toEqual(
      observed,
    );
    const migrated = new Database(dbPath);
    expect(
      migrated
        .query(
          'SELECT discovery_role, mergeable, merge_state_status FROM pull_request_observations ORDER BY observed_at DESC LIMIT 1',
        )
        .get(),
    ).toEqual({ discovery_role: 'author', mergeable: 'MERGEABLE', merge_state_status: 'BEHIND' });
    expect(migrateWorkFactSchema(migrated as unknown as Parameters<typeof migrateWorkFactSchema>[0])).toBe(false);
    migrated.close();
  });

  test('keeps the latest observation and the latest successful one apart, and re-imports idempotently', async () => {
    const dbPath = await createStore('pull-requests');
    const generationBefore = await Effect.runPromise(queryUsageStoreGeneration({ dbPath }));
    const batch = [pullRequest(), failedPullRequest(5)];
    expect(await Effect.runPromise(importPullRequestObservations({ dbPath, observations: batch }))).toEqual({
      inserted: 2,
      pruned: 0,
      rejected: 0,
      unchanged: 0,
    });
    expect(await Effect.runPromise(importPullRequestObservations({ dbPath, observations: batch }))).toEqual({
      inserted: 0,
      pruned: 0,
      rejected: 0,
      unchanged: 2,
    });
    const latest = await Effect.runPromise(queryLatestPullRequestObservations({ dbPath }));
    expect(latest).toEqual({
      items: [{ latest: failedPullRequest(5), latestObserved: pullRequest() }],
      skipped: 0,
      truncated: false,
    });
    // Facts live outside the served revision: nothing here moves the store generation.
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toBe(generationBefore);
  });

  test('retains five rows per pull request plus the newest successful one through a failure streak', async () => {
    const dbPath = await createStore('retention');
    await Effect.runPromise(importPullRequestObservations({ dbPath, observations: [pullRequest()] }));
    const failures = [1, 2, 3, 4, 5, 6, 7].map((minute) => failedPullRequest(minute));
    const result = await Effect.runPromise(importPullRequestObservations({ dbPath, observations: failures }));
    expect(result).toMatchObject({ inserted: 7, pruned: 2 });
    expect(rowCount(dbPath, 'pull_request_observations')).toBe(6);
    const latest = await Effect.runPromise(queryLatestPullRequestObservations({ dbPath }));
    expect(latest.items).toEqual([{ latest: failedPullRequest(7), latestObserved: pullRequest() }]);
  });

  test('counts rejected rows on import and skipped rows on read instead of dropping them silently', async () => {
    const dbPath = await createStore('validation');
    expect(
      await Effect.runPromise(
        importPullRequestObservations({ dbPath, observations: [pullRequest(), { number: 'sixty-six' }, null] }),
      ),
    ).toMatchObject({ inserted: 1, rejected: 2 });
    const db = new Database(dbPath);
    db.query(
      `INSERT INTO pull_request_observations (machine_id, host, repository, number, observed_at, outcome)
       VALUES ('machine-a', 'github.com', 'fixture/other', 9, ?, 'bogus-outcome')`,
    ).run(at(9));
    db.close();
    const latest = await Effect.runPromise(queryLatestPullRequestObservations({ dbPath }));
    expect(latest.skipped).toBe(1);
    expect(latest.items.map(({ latest: { number } }) => number)).toEqual([66]);
  });

  test('filters by machine and by explicit links, orders by recency and reports truncation', async () => {
    const dbPath = await createStore('filters');
    await Effect.runPromise(
      importPullRequestObservations({
        dbPath,
        observations: [
          pullRequest({ number: 1, observedAt: at(1), url: 'https://github.com/fixture/project/pull/1' }),
          pullRequest({ number: 2, observedAt: at(3), url: 'https://github.com/fixture/project/pull/2' }),
          pullRequest({ number: 3, observedAt: at(2), url: 'https://github.com/fixture/project/pull/3' }),
          pullRequest({
            machineId: 'machine-b',
            number: 1,
            observedAt: at(4),
            url: 'https://github.com/fixture/project/pull/1',
          }),
          pullRequest({
            number: 1,
            observedAt: at(5),
            repository: 'other/project',
            url: 'https://github.com/other/project/pull/1',
          }),
        ],
      }),
    );
    const bounded = await Effect.runPromise(
      queryLatestPullRequestObservations({ dbPath, limit: 2, machineId: 'machine-a' }),
    );
    expect(bounded.truncated).toBe(true);
    expect(bounded.items.map(({ latest }) => [latest.repository, latest.number])).toEqual([
      ['other/project', 1],
      ['fixture/project', 2],
    ]);
    const linked = await Effect.runPromise(
      queryLatestPullRequestObservations({
        dbPath,
        links: [{ host: 'github.com', number: 1, repository: 'fixture/project' }],
      }),
    );
    // The same number on another repository is never confused with this one; both machines report.
    expect(linked.items.map(({ latest }) => [latest.machineId, latest.repository, latest.number])).toEqual([
      ['machine-b', 'fixture/project', 1],
      ['machine-a', 'fixture/project', 1],
    ]);
    expect(await failureReason(queryLatestPullRequestObservations({ dbPath, limit: 501 }))).toBe('invalid-input');
    expect(await failureReason(queryLatestPullRequestObservations({ dbPath, limit: 0 }))).toBe('invalid-input');
    expect(
      await failureReason(
        importPullRequestObservations({ dbPath, observations: Array.from({ length: 501 }, () => pullRequest()) }),
      ),
    ).toBe('invalid-input');
  });
});

describe('work fact store: pull request observations in a write unit', () => {
  test('imports through a write unit, and refuses a unit that already closed', async () => {
    const dbPath = await createStore('pr-unit');
    const { imported, unit } = await Effect.runPromise(
      withUsageStoreUnit(dbPath, (store) =>
        Effect.map(importPullRequestObservations({ store, observations: [pullRequest()] }), (result) => ({
          imported: result,
          unit: store,
        })),
      ),
    );
    expect(imported).toEqual({ inserted: 1, pruned: 0, rejected: 0, unchanged: 0 });
    const stored = await Effect.runPromise(queryLatestPullRequestObservations({ dbPath }));
    expect(stored.items.map(({ latest }) => latest.number)).toEqual([66]);
    expect(await failureReason(importPullRequestObservations({ store: unit, observations: [pullRequest()] }))).toBe(
      'invalid-input',
    );
  });
});

describe('work fact store: checkout status observations', () => {
  test('round-trips observations and keeps the last successful look beside a failure', async () => {
    const dbPath = await createStore('checkouts');
    const other = checkout({ checkoutPath: '/home/alex/projects/other', dirty: false, modifiedCount: 0 });
    expect(
      await Effect.runPromise(
        importCheckoutStatusObservations({ dbPath, observations: [checkout(), failedCheckout(2), other, 'nope'] }),
      ),
    ).toEqual({ inserted: 3, pruned: 0, rejected: 1, unchanged: 0 });
    const all = await Effect.runPromise(queryLatestCheckoutStatusObservations({ dbPath }));
    expect(all.items).toEqual([
      { countsChangedAt: null, latest: failedCheckout(2), latestObserved: checkout() },
      { countsChangedAt: null, latest: other, latestObserved: other },
    ]);
    const filtered = await Effect.runPromise(
      queryLatestCheckoutStatusObservations({ dbPath, paths: ['/home/alex/projects/other'] }),
    );
    expect(filtered.items).toEqual([{ countsChangedAt: null, latest: other, latestObserved: other }]);
    expect(filtered.skipped).toBe(0);
  });

  test('retains five rows per checkout plus the newest successful one', async () => {
    const dbPath = await createStore('checkout-retention');
    await Effect.runPromise(importCheckoutStatusObservations({ dbPath, observations: [checkout()] }));
    await Effect.runPromise(
      importCheckoutStatusObservations({
        dbPath,
        observations: [1, 2, 3, 4, 5, 6].map((minute) => failedCheckout(minute)),
      }),
    );
    expect(rowCount(dbPath, 'checkout_status_observations')).toBe(6);
    const latest = await Effect.runPromise(queryLatestCheckoutStatusObservations({ dbPath }));
    expect(latest.items).toEqual([{ countsChangedAt: null, latest: failedCheckout(6), latestObserved: checkout() }]);
    await Effect.runPromise(
      importCheckoutStatusObservations({ dbPath, observations: [checkout({ observedAt: at(7) })] }),
    );
    expect(rowCount(dbPath, 'checkout_status_observations')).toBe(5);
  });

  test('count activity requires a proven change and survives polls, failures, retention and late imports', async () => {
    const dbPath = await createStore('checkout-activity');
    const read = async () =>
      (await Effect.runPromise(queryLatestCheckoutStatusObservations({ dbPath, machineId: 'machine-a' }))).items[0]
        ?.countsChangedAt;
    await Effect.runPromise(importCheckoutStatusObservations({ dbPath, observations: [checkout()] }));
    expect(await read()).toBeNull();
    await Effect.runPromise(
      importCheckoutStatusObservations({ dbPath, observations: [checkout({ observedAt: at(1) })] }),
    );
    expect(await read()).toBeNull();
    // A shuffled batch is compared by observation time, never import order.
    await Effect.runPromise(
      importCheckoutStatusObservations({
        dbPath,
        observations: [
          checkout({ observedAt: at(4), modifiedCount: 8 }),
          checkout({ observedAt: at(2), modifiedCount: 8 }),
          failedCheckout(3),
          checkout({ machineId: 'machine-b', observedAt: at(5), modifiedCount: 99 }),
        ],
      }),
    );
    expect(await read()).toBe(at(2));
    for (let minute = 5; minute < 13; minute++) {
      await Effect.runPromise(
        importCheckoutStatusObservations({
          dbPath,
          observations: [checkout({ observedAt: at(minute), modifiedCount: 8 })],
        }),
      );
    }
    expect(await read()).toBe(at(2));
    await Effect.runPromise(
      importCheckoutStatusObservations({ dbPath, observations: [failedCheckout(13), failedCheckout(14)] }),
    );
    expect(await read()).toBe(at(2));
    await Effect.runPromise(
      importCheckoutStatusObservations({ dbPath, observations: [checkout({ observedAt: at(15), modifiedCount: 9 })] }),
    );
    expect(await read()).toBe(at(15));
    // Late history does not stamp the current poll time onto an already proven change.
    await Effect.runPromise(
      importCheckoutStatusObservations({ dbPath, observations: [checkout({ observedAt: at(14), modifiedCount: 8 })] }),
    );
    expect(await read()).toBe(at(15));
  });

  test('backfilled evidence moves a proven count change earlier without losing a retained baseline', async () => {
    const dbPath = await createStore('checkout-activity-backfill');
    const read = async () =>
      (await Effect.runPromise(queryLatestCheckoutStatusObservations({ dbPath }))).items[0]?.countsChangedAt;
    await Effect.runPromise(
      importCheckoutStatusObservations({
        dbPath,
        observations: [
          checkout({ observedAt: at(10), modifiedCount: 0 }),
          checkout({ observedAt: at(12), modifiedCount: 1 }),
        ],
      }),
    );
    expect(await read()).toBe(at(12));
    await Effect.runPromise(
      importCheckoutStatusObservations({ dbPath, observations: [checkout({ observedAt: at(11), modifiedCount: 1 })] }),
    );
    expect(await read()).toBe(at(11));
    await Effect.runPromise(
      importCheckoutStatusObservations({
        dbPath,
        observations: [13, 14, 15, 16, 17, 18].map((minute) => failedCheckout(minute)),
      }),
    );
    // Only one success survives; its predecessor and the actual change observation have been pruned.
    expect(rowCount(dbPath, 'checkout_status_observations')).toBe(6);
    expect(await read()).toBe(at(11));
    await Effect.runPromise(
      importCheckoutStatusObservations({ dbPath, observations: [checkout({ observedAt: at(19), modifiedCount: 1 })] }),
    );
    expect(await read()).toBe(at(11));
    await Effect.runPromise(
      importCheckoutStatusObservations({ dbPath, observations: [checkout({ observedAt: at(20), modifiedCount: 2 })] }),
    );
    expect(await read()).toBe(at(20));
    await Effect.runPromise(
      importCheckoutStatusObservations({
        dbPath,
        observations: [21, 22, 23, 24, 25, 26].map((minute) => failedCheckout(minute)),
      }),
    );
    // A sole retained success may itself be the observation where the counts changed.
    expect(await read()).toBe(at(20));
    await Effect.runPromise(
      importCheckoutStatusObservations({ dbPath, observations: [checkout({ observedAt: at(27), modifiedCount: 2 })] }),
    );
    expect(await read()).toBe(at(20));
  });

  test('backfilled observations before retained history preserve its proven change checkpoint', async () => {
    const dbPath = await createStore('checkout-activity-retained-backfill');
    const read = async () =>
      (await Effect.runPromise(queryLatestCheckoutStatusObservations({ dbPath }))).items[0]?.countsChangedAt;
    await Effect.runPromise(
      importCheckoutStatusObservations({
        dbPath,
        observations: [
          checkout({ observedAt: at(10), modifiedCount: 0 }),
          checkout({ observedAt: at(12), modifiedCount: 1 }),
        ],
      }),
    );
    await Effect.runPromise(
      importCheckoutStatusObservations({ dbPath, observations: [checkout({ observedAt: at(11), modifiedCount: 1 })] }),
    );
    await Effect.runPromise(
      importCheckoutStatusObservations({
        dbPath,
        observations: [13, 14, 15, 16, 17, 18, 19, 20].map((minute) =>
          checkout({ observedAt: at(minute), modifiedCount: 1 }),
        ),
      }),
    );
    expect(await read()).toBe(at(11));
    await Effect.runPromise(
      importCheckoutStatusObservations({ dbPath, observations: [checkout({ observedAt: at(10), modifiedCount: 0 })] }),
    );
    expect(await read()).toBe(at(11));
  });

  test('unknown counts cannot establish change and legacy readers remain read-only before migration', async () => {
    const dbPath = await createStore('checkout-legacy-activity');
    await Effect.runPromise(
      importCheckoutStatusObservations({
        dbPath,
        observations: [checkout({ modifiedCount: null }), checkout({ observedAt: at(1), modifiedCount: 8 })],
      }),
    );
    expect(
      (await Effect.runPromise(queryLatestCheckoutStatusObservations({ dbPath }))).items[0]?.countsChangedAt,
    ).toBeNull();
    const legacy = new Database(dbPath);
    legacy.exec('ALTER TABLE checkout_status_observations DROP COLUMN counts_changed_at');
    legacy.exec('ALTER TABLE work_fact_run_state DROP COLUMN outcome_code');
    legacy.close();
    expect(
      (await Effect.runPromise(queryLatestCheckoutStatusObservations({ dbPath }))).items[0]?.countsChangedAt,
    ).toBeNull();
    expect((await Effect.runPromise(queryWorkFactRunStates({ dbPath }))).runs).toEqual([]);
    const before = new Database(dbPath, { readonly: true });
    expect(
      before
        .query('PRAGMA table_info(checkout_status_observations)')
        .all()
        .some(
          (column) =>
            typeof column === 'object' && column !== null && 'name' in column && column.name === 'counts_changed_at',
        ),
    ).toBe(false);
    before.close();
    await Effect.runPromise(
      importCheckoutStatusObservations({ dbPath, observations: [checkout({ observedAt: at(2), modifiedCount: 9 })] }),
    );
    expect((await Effect.runPromise(queryLatestCheckoutStatusObservations({ dbPath }))).items[0]?.countsChangedAt).toBe(
      at(2),
    );
  });
});

describe('work fact store: run state', () => {
  test('persists and clears a typed discovery authentication outcome without parsing messages', async () => {
    const dbPath = await createStore('typed-outcome');
    const input = {
      dbPath,
      machineId: 'machine-a',
      sourceId: 'github.pull-requests' as const,
      ranAt: at(0),
      disabled: false,
      failed: 1,
      observed: 0,
      message: 'fixture',
      outcomeCode: 'unauthenticated' as const,
    };
    expect(await Effect.runPromise(recordWorkFactRun(input))).toEqual({ changed: true });
    expect(await Effect.runPromise(recordWorkFactRun(input))).toEqual({ changed: false });
    expect((await Effect.runPromise(queryWorkFactRunStates({ dbPath }))).runs[0]?.outcomeCode).toBe('unauthenticated');
    expect(await Effect.runPromise(recordWorkFactRun({ ...input, outcomeCode: null }))).toEqual({ changed: true });
    expect((await Effect.runPromise(queryWorkFactRunStates({ dbPath }))).runs[0]?.outcomeCode).toBeNull();
    expect(await failureReason(recordWorkFactRun({ ...input, outcomeCode: 'arbitrary' as 'unauthenticated' }))).toBe(
      'invalid-input',
    );
    const corrupt = new Database(dbPath);
    corrupt.exec('PRAGMA ignore_check_constraints = ON');
    corrupt.exec("UPDATE work_fact_run_state SET outcome_code = 'arbitrary'");
    corrupt.close();
    expect(await Effect.runPromise(queryWorkFactRunStates({ dbPath }))).toEqual({ runs: [], skipped: 1 });
  });

  test('records one row per source, reports change, and validates the input', async () => {
    const dbPath = await createStore('runs');
    const run = {
      dbPath,
      disabled: false,
      failed: 1,
      machineId: 'machine-a',
      message: null,
      observed: 3,
      ranAt: new Date(at(0)),
      sourceId: 'checkouts.status' as const,
    };
    expect(await Effect.runPromise(recordWorkFactRun(run))).toEqual({ changed: true });
    expect(await Effect.runPromise(recordWorkFactRun(run))).toEqual({ changed: false });
    expect(
      await Effect.runPromise(
        recordWorkFactRun({
          ...run,
          disabled: true,
          failed: 0,
          message: 'github.enabled is false in the local config',
          observed: 0,
          sourceId: 'github.pull-requests',
        }),
      ),
    ).toEqual({ changed: true });
    expect(await Effect.runPromise(queryWorkFactRunStates({ dbPath }))).toEqual({
      runs: [
        {
          disabled: false,
          failed: 1,
          machineId: 'machine-a',
          message: null,
          observed: 3,
          outcomeCode: null,
          ranAt: at(0),
          sourceId: 'checkouts.status',
        },
        {
          disabled: true,
          failed: 0,
          machineId: 'machine-a',
          message: 'github.enabled is false in the local config',
          observed: 0,
          outcomeCode: null,
          ranAt: at(0),
          sourceId: 'github.pull-requests',
        },
      ],
      skipped: 0,
    });
    expect(
      await failureReason(recordWorkFactRun({ ...run, sourceId: 'claude.sessions' as unknown as 'checkouts.status' })),
    ).toBe('invalid-input');
    expect(await failureReason(recordWorkFactRun({ ...run, failed: -1 }))).toBe('invalid-input');
  });
});

const jiraIssue = (overrides: Partial<JiraIssueObservation> = {}): JiraIssueObservation =>
  ({
    assigneeLabel: 'Alex',
    commentCount: 2,
    comments: [
      { authorLabel: 'Sam', createdAt: parseCanonicalInstant('2026-10-21T18:30:00.000Z'), excerpt: 'Second.', id: '2' },
      { authorLabel: 'Sam', createdAt: parseCanonicalInstant('2026-10-20T08:00:00.000Z'), excerpt: 'First.', id: '1' },
    ],
    key: 'XYZ-2090',
    machineId: 'machine-a',
    observedAt: at(0),
    outcome: 'observed',
    outcomeMessage: null,
    parentKey: 'XYZ-2000',
    sprint: 'Sprint 42',
    status: 'In Progress',
    statusCategory: 'in-progress',
    summary: 'Promo badge',
    updatedAt: parseCanonicalInstant('2026-10-21T18:30:00.000Z'),
    ...overrides,
  }) as JiraIssueObservation;

const failedJiraIssue = (minute: number, overrides: Partial<JiraIssueObservation> = {}): JiraIssueObservation =>
  jiraIssue({
    assigneeLabel: null,
    commentCount: null,
    comments: [],
    observedAt: at(minute),
    outcome: 'unauthenticated',
    outcomeMessage: 'Jira rejected the credentials (HTTP 401); sign in to Jira (acli jira auth login)',
    parentKey: null,
    sprint: null,
    status: null,
    statusCategory: null,
    summary: null,
    updatedAt: null,
    ...overrides,
  });

describe('work fact store: run state in a write unit', () => {
  test('records a run through a write unit, and refuses a unit that already closed', async () => {
    const dbPath = await createStore('run-unit');
    const run = {
      disabled: false,
      failed: 0,
      machineId: 'machine-a',
      message: null,
      observed: 2,
      ranAt: at(0),
      sourceId: 'github.pull-requests' as const,
    };
    const { recorded, unit } = await Effect.runPromise(
      withUsageStoreUnit(dbPath, (store) =>
        Effect.map(recordWorkFactRun({ ...run, store }), (result) => ({ recorded: result, unit: store })),
      ),
    );
    expect(recorded).toEqual({ changed: true });
    expect((await Effect.runPromise(queryWorkFactRunStates({ dbPath }))).runs).toMatchObject([
      { observed: 2, sourceId: 'github.pull-requests' },
    ]);
    expect(await failureReason(recordWorkFactRun({ ...run, store: unit }))).toBe('invalid-input');
  });
});

describe('work fact store: Jira issue observations', () => {
  test('stores the comments as JSON, re-validates on read, and keeps the last success beside a failure', async () => {
    const dbPath = await createStore('jira');
    expect(
      await Effect.runPromise(
        importJiraIssueObservations({
          dbPath,
          observations: [
            jiraIssue(),
            jiraIssue(), // same identity and instant: unchanged
            jiraIssue({ key: 'XYZ-2091', machineId: 'machine-b', observedAt: at(1) }),
            { ...jiraIssue(), key: 'xyz-2090' }, // not an issue key: rejected
            { ...jiraIssue(), comments: [{ authorLabel: 'sam@example.com', createdAt: at(0), excerpt: '', id: '9' }] },
          ],
        }),
      ),
    ).toEqual({ inserted: 2, pruned: 0, rejected: 2, unchanged: 1 });
    expect(
      await Effect.runPromise(importJiraIssueObservations({ dbPath, observations: [failedJiraIssue(5)] })),
    ).toEqual({ inserted: 1, pruned: 0, rejected: 0, unchanged: 0 });

    const all = await Effect.runPromise(queryLatestJiraIssueObservations({ dbPath }));
    expect(all.skipped).toBe(0);
    expect(all.truncated).toBe(false);
    expect(
      all.items.map(({ latest, latestObserved }) => [latest.key, latest.outcome, latestObserved?.observedAt]),
    ).toEqual([
      ['XYZ-2090', 'unauthenticated', at(0)],
      ['XYZ-2091', 'observed', at(1)],
    ]);
    expect(all.items[0]?.latestObserved).toEqual(jiraIssue());
    expect(all.items[0]?.latest).toEqual(failedJiraIssue(5));

    const filtered = await Effect.runPromise(
      queryLatestJiraIssueObservations({ dbPath, keys: ['XYZ-2091', 'XYZ-9'], machineId: 'machine-b' }),
    );
    expect(filtered.items.map(({ latest }) => latest.key)).toEqual(['XYZ-2091']);
    expect((await Effect.runPromise(queryLatestJiraIssueObservations({ dbPath, keys: ['XYZ-9'] }))).items).toEqual([]);
    const invalid = await Effect.runPromise(
      Effect.flip(queryLatestJiraIssueObservations({ dbPath, keys: ['not a key'] })),
    );
    expect((invalid as UsageStoreError).reason).toBe('invalid-input');
  });

  test('retains five rows per issue plus the newest success, and skips a row whose comments no longer parse', async () => {
    const dbPath = await createStore('jira-retention');
    await Effect.runPromise(importJiraIssueObservations({ dbPath, observations: [jiraIssue()] }));
    const failures = Array.from({ length: 6 }, (_value, index) => failedJiraIssue(index + 1));
    const result = await Effect.runPromise(importJiraIssueObservations({ dbPath, observations: failures }));
    expect(result.inserted).toBe(6);
    expect(result.pruned).toBe(1);
    expect(rowCount(dbPath, 'jira_issue_observations')).toBe(6);
    const latest = await Effect.runPromise(queryLatestJiraIssueObservations({ dbPath }));
    expect(latest.items[0]?.latest.observedAt).toBe(at(6));
    expect(latest.items[0]?.latestObserved?.observedAt).toBe(at(0));

    const db = new Database(dbPath);
    db.run("UPDATE jira_issue_observations SET comments_json = '{not json' WHERE observed_at = ?", [at(0)]);
    db.close();
    const degraded = await Effect.runPromise(queryLatestJiraIssueObservations({ dbPath }));
    expect(degraded.skipped).toBe(1);
    expect(degraded.items[0]?.latestObserved).toBeNull();
  });

  test('records a jira.issues run state beside the other producers', async () => {
    const dbPath = await createStore('jira-run');
    expect(
      await Effect.runPromise(
        recordWorkFactRun({
          dbPath,
          disabled: true,
          failed: 0,
          machineId: 'machine-a',
          message: 'acli not installed',
          observed: 0,
          ranAt: new Date(at(0)),
          sourceId: 'jira.issues',
        }),
      ),
    ).toEqual({ changed: true });
    expect((await Effect.runPromise(queryWorkFactRunStates({ dbPath }))).runs).toEqual([
      {
        disabled: true,
        failed: 0,
        machineId: 'machine-a',
        message: 'acli not installed',
        observed: 0,
        outcomeCode: null,
        ranAt: at(0),
        sourceId: 'jira.issues',
      },
    ]);
  });
});

describe('work fact store: exact page batches', () => {
  test('joins mixed-case PR history to normalized keys while isolating machines and numbers', async () => {
    const dbPath = await createStore('page-pr-casing');
    const success = pullRequest({ host: 'GitHub.COM', repository: 'Fixture/Project', observedAt: at(2) });
    const failure = failedPullRequest(3, { repository: 'FIXTURE/project' });
    const second = pullRequest({ machineId: 'machine-b', number: 7, observedAt: at(1) });
    await Effect.runPromise(
      importPullRequestObservations({
        dbPath,
        observations: [
          pullRequest(),
          success,
          failure,
          second,
          pullRequest({ machineId: 'machine-b', observedAt: at(5) }),
          pullRequest({ number: 7, observedAt: at(5) }),
          pullRequest({ host: 'other.example', observedAt: at(5) }),
        ],
      }),
    );
    const result = await Effect.runPromise(
      queryLatestPullRequestObservations({
        dbPath,
        batch: [
          { host: 'github.com', repository: 'fixture/project', number: 66, machineId: 'machine-a' },
          { host: 'GITHUB.COM', repository: 'fixture/PROJECT', number: 7, machineId: 'machine-b' },
        ],
      }),
    );
    expect(result).toEqual({
      items: [
        { latest: failure, latestObserved: success },
        { latest: second, latestObserved: second },
      ],
      skipped: 0,
      truncated: false,
    });
  });

  test('batches Jira and checkout identities without mixing same-key histories across machines', async () => {
    const dbPath = await createStore('page-machine-isolation');
    const secondCheckout = checkout({ machineId: 'machine-b', checkoutPath: '/other', observedAt: at(1) });
    await Effect.runPromise(
      importCheckoutStatusObservations({
        dbPath,
        observations: [
          checkout(),
          failedCheckout(3),
          secondCheckout,
          checkout({ machineId: 'machine-b', observedAt: at(5) }),
          checkout({ checkoutPath: '/other', observedAt: at(5) }),
        ],
      }),
    );
    expect(
      await Effect.runPromise(
        queryLatestCheckoutStatusObservations({
          dbPath,
          batch: [checkout(), secondCheckout],
        }),
      ),
    ).toEqual({
      items: [
        { countsChangedAt: null, latest: failedCheckout(3), latestObserved: checkout() },
        { countsChangedAt: null, latest: secondCheckout, latestObserved: secondCheckout },
      ],
      skipped: 0,
      truncated: false,
    });
    const secondJira = jiraIssue({ machineId: 'machine-b', key: 'XYZ-7', observedAt: at(1) });
    await Effect.runPromise(
      importJiraIssueObservations({
        dbPath,
        observations: [
          jiraIssue(),
          failedJiraIssue(3),
          secondJira,
          jiraIssue({ machineId: 'machine-b', observedAt: at(5) }),
          jiraIssue({ key: 'XYZ-7', observedAt: at(5) }),
        ],
      }),
    );
    expect(
      await Effect.runPromise(queryLatestJiraIssueObservations({ dbPath, batch: [jiraIssue(), secondJira] })),
    ).toEqual({
      items: [
        { latest: failedJiraIssue(3), latestObserved: jiraIssue() },
        { latest: secondJira, latestObserved: secondJira },
      ],
      skipped: 0,
      truncated: false,
    });
  });

  test('empty page batches read no unscoped observations', async () => {
    const dbPath = await createStore('page-empty');
    await Effect.runPromise(importPullRequestObservations({ dbPath, observations: [pullRequest()] }));
    await Effect.runPromise(importJiraIssueObservations({ dbPath, observations: [jiraIssue()] }));
    await Effect.runPromise(importCheckoutStatusObservations({ dbPath, observations: [checkout()] }));
    for (const result of await Promise.all([
      Effect.runPromise(queryLatestPullRequestObservations({ dbPath, batch: [] })),
      Effect.runPromise(queryLatestJiraIssueObservations({ dbPath, batch: [] })),
      Effect.runPromise(queryLatestCheckoutStatusObservations({ dbPath, batch: [] })),
    ])) {
      expect(result).toEqual({ items: [], skipped: 0, truncated: false });
    }
  });

  test('returns more than 500 exact identities without the generic query ceiling or SQL expression limit', async () => {
    const dbPath = await createStore('page-large');
    const pullRequests = Array.from({ length: 501 }, (_, index) => pullRequest({ number: index + 1 }));
    const jiraIssues = Array.from({ length: 501 }, (_, index) => jiraIssue({ key: `XYZ-${index + 1}` }));
    const checkouts = Array.from({ length: 501 }, (_, index) => checkout({ checkoutPath: `/checkout/${index}` }));
    for (let start = 0; start < 501; start += 500) {
      await Effect.runPromise(
        importPullRequestObservations({ dbPath, observations: pullRequests.slice(start, start + 500) }),
      );
      await Effect.runPromise(
        importJiraIssueObservations({ dbPath, observations: jiraIssues.slice(start, start + 500) }),
      );
      await Effect.runPromise(
        importCheckoutStatusObservations({ dbPath, observations: checkouts.slice(start, start + 500) }),
      );
    }
    for (const result of await Promise.all([
      Effect.runPromise(queryLatestPullRequestObservations({ dbPath, batch: pullRequests })),
      Effect.runPromise(queryLatestJiraIssueObservations({ dbPath, batch: jiraIssues })),
      Effect.runPromise(queryLatestCheckoutStatusObservations({ dbPath, batch: checkouts })),
    ])) {
      expect(result.items).toHaveLength(501);
      expect(result.skipped).toBe(0);
      expect(result.truncated).toBe(false);
    }
    const duplicateKeys = Array.from({ length: MAX_WORK_THREAD_FACT_KEYS }, () => pullRequest());
    expect(
      (await Effect.runPromise(queryLatestPullRequestObservations({ dbPath, batch: duplicateKeys }))).items,
    ).toHaveLength(1);
    const generic = await Effect.runPromise(queryLatestJiraIssueObservations({ dbPath, limit: 500 }));
    expect(generic.items).toHaveLength(500);
    expect(generic.truncated).toBe(true);
  });

  test('rejects oversized or invalid exact batches and preserves the generic ceiling', async () => {
    const dbPath = await createStore('page-bounds');
    for (const effect of [
      queryLatestPullRequestObservations({
        dbPath,
        batch: Array.from({ length: MAX_WORK_THREAD_FACT_KEYS + 1 }, () => pullRequest()),
      }),
      queryLatestJiraIssueObservations({
        dbPath,
        batch: Array.from({ length: MAX_WORK_THREAD_FACT_KEYS + 1 }, () => jiraIssue()),
      }),
      queryLatestCheckoutStatusObservations({
        dbPath,
        batch: Array.from({ length: MAX_WORK_THREAD_CHECKOUT_KEYS + 1 }, () => ({
          machineId: 'machine-a',
          checkoutPath: '/checkout',
        })),
      }),
      queryLatestPullRequestObservations({ dbPath, batch: [pullRequest({ machineId: '' })] }),
      queryLatestPullRequestObservations({ dbPath, batch: [pullRequest({ number: 0 })] }),
      queryLatestJiraIssueObservations({ dbPath, batch: [{ machineId: 'machine-a', key: 'bad-key' }] }),
      queryLatestCheckoutStatusObservations({ dbPath, batch: [{ machineId: 'machine-a', checkoutPath: '' }] }),
      queryLatestPullRequestObservations({ dbPath, limit: 501 }),
      queryLatestJiraIssueObservations({ dbPath, limit: 501 }),
      queryLatestCheckoutStatusObservations({ dbPath, limit: 501 }),
    ]) {
      expect(await failureReason(effect)).toBe('invalid-input');
    }
  });

  test('reports invalid stored observations in an exact batch', async () => {
    const dbPath = await createStore('page-invalid-history');
    await Effect.runPromise(importJiraIssueObservations({ dbPath, observations: [jiraIssue()] }));
    const db = new Database(dbPath);
    db.exec("UPDATE jira_issue_observations SET comments_json = 'invalid-json'");
    db.close();
    expect(await Effect.runPromise(queryLatestJiraIssueObservations({ dbPath, batch: [jiraIssue()] }))).toEqual({
      items: [],
      skipped: 1,
      truncated: false,
    });
  });
});

test('Jira browser URL survives storage without fabricating links for old observations', async () => {
  const dbPath = await createStore('jira-url');
  const observation = jiraIssue({ url: 'https://jira.example.test/browse/XYZ-2090' });
  await Effect.runPromise(importJiraIssueObservations({ dbPath, observations: [observation] }));
  const result = await Effect.runPromise(queryLatestJiraIssueObservations({ dbPath }));
  expect(result.items[0]?.latest.url).toBe(observation.url);
});

test('a handed-off status verdict survives storage and is absent unless recorded', async () => {
  const dbPath = await createStore('jira-handed-off');
  const observation = { ...jiraIssue(), status: 'To Review (IT)', handedOff: true as const };
  await Effect.runPromise(importJiraIssueObservations({ dbPath, observations: [observation] }));
  expect((await Effect.runPromise(queryLatestJiraIssueObservations({ dbPath }))).items[0]?.latest).toEqual(observation);
  const plain = await createStore('jira-not-handed-off');
  await Effect.runPromise(importJiraIssueObservations({ dbPath: plain, observations: [jiraIssue()] }));
  expect((await Effect.runPromise(queryLatestJiraIssueObservations({ dbPath: plain }))).items[0]?.latest).toEqual(
    jiraIssue(),
  );
});

test('old Jira observations remain readable without a URL; only the writer adds the nullable column', async () => {
  const dbPath = await createStore('jira-legacy-url');
  await Effect.runPromise(importJiraIssueObservations({ dbPath, observations: [jiraIssue()] }));
  const db = new Database(dbPath);
  try {
    db.exec('ALTER TABLE jira_issue_observations DROP COLUMN url');
    db.exec('ALTER TABLE jira_issue_observations DROP COLUMN handed_off');
    expect((await Effect.runPromise(queryLatestJiraIssueObservations({ dbPath }))).items[0]?.latest).toEqual(
      jiraIssue(),
    );
    expect(
      (db.query('PRAGMA table_info(jira_issue_observations)').all() as { name: string }[]).some(
        (column) => column.name === 'url',
      ),
    ).toBe(false);
    expect(migrateWorkFactSchema(db as unknown as Parameters<typeof migrateWorkFactSchema>[0])).toBe(true);
    expect(migrateWorkFactSchema(db as unknown as Parameters<typeof migrateWorkFactSchema>[0])).toBe(false);
    expect((await Effect.runPromise(queryLatestJiraIssueObservations({ dbPath }))).items[0]?.latest).toEqual(
      jiraIssue(),
    );
  } finally {
    db.close();
  }
});

test('Jira sync cursor and pending details survive reopening without advancing report generation', async () => {
  const dbPath = await createStore('jira-sync');
  const query = { dbPath, machineId: 'machine-a' };
  expect(await Effect.runPromise(queryJiraSyncState(query))).toEqual({ kind: 'absent' });
  const generation = await Effect.runPromise(queryUsageStoreGeneration({ dbPath }));
  const state = {
    checkedThrough: at(1),
    fullScanAt: at(0),
    pendingKeys: ['DEMO-12', 'DEMO-13'],
    knownKeys: ['DEMO-12', 'DEMO-13'],
  };
  await Effect.runPromise(recordJiraSyncState({ ...query, state }));
  await Effect.runPromise(initializeUsageStore({ dbPath }));
  expect(await Effect.runPromise(queryJiraSyncState(query))).toEqual({ kind: 'present', state });
  expect(await Effect.runPromise(queryJiraSyncState({ ...query, machineId: 'other' }))).toEqual({ kind: 'absent' });
  expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toEqual(generation);
  const bad = await Effect.runPromise(
    Effect.result(recordJiraSyncState({ ...query, state: { ...state, pendingKeys: ['--invalid'] } })),
  );
  expect(bad._tag).toBe('Failure');
  expect(await Effect.runPromise(queryJiraSyncState(query))).toEqual({ kind: 'present', state });
});

test('a Jira checkpoint that no longer decodes reads as unreadable, never as a failed read or an absent one', async () => {
  const dbPath = await createStore('jira-sync-unreadable');
  const query = { dbPath, machineId: 'machine-a' };
  const state = { checkedThrough: at(1), fullScanAt: at(0), pendingKeys: ['DEMO-12'], knownKeys: ['DEMO-12'] };
  await Effect.runPromise(recordJiraSyncState({ ...query, state }));
  for (const stored of ['{', JSON.stringify({ ...state, pendingKeys: ['--invalid'] })]) {
    const db = new Database(dbPath);
    db.query('UPDATE jira_sync_state SET state_json = ? WHERE machine_id = ?').run(stored, 'machine-a');
    db.close();
    expect(await Effect.runPromise(queryJiraSyncState(query))).toEqual({ kind: 'unreadable' });
  }
  // The next record replaces the unreadable row.
  await Effect.runPromise(recordJiraSyncState({ ...query, state }));
  expect(await Effect.runPromise(queryJiraSyncState(query))).toEqual({ kind: 'present', state });
});

test('an existing schema-5 store gains only the Jira checkpoint table and retains its facts', async () => {
  const dbPath = await createStore('jira-sync-upgrade');
  await Effect.runPromise(importJiraIssueObservations({ dbPath, observations: [jiraIssue()] }));
  const before = await Effect.runPromise(queryLatestJiraIssueObservations({ dbPath }));
  const db = new Database(dbPath);
  db.exec('DROP TABLE jira_sync_state');
  db.close();
  // A query-only open validates the served schema too, without requiring this engine-only table.
  expect(await Effect.runPromise(queryLatestJiraIssueObservations({ dbPath }))).toEqual(before);
  expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toBeGreaterThanOrEqual(0);
  await Effect.runPromise(initializeUsageStore({ dbPath }));
  expect(await Effect.runPromise(queryJiraSyncState({ dbPath, machineId: 'machine-a' }))).toEqual({ kind: 'absent' });
  expect(await Effect.runPromise(queryLatestJiraIssueObservations({ dbPath }))).toEqual(before);
});

describe('work fact store: stored guards (characterization recorded on d147103e)', () => {
  const syncState = {
    checkedThrough: '2026-10-22T10:05:00.000Z',
    fullScanAt: '2026-10-22T09:00:00.000Z',
    knownKeys: ['DEMO-12', 'DEMO-13'],
    pendingKeys: ['DEMO-12'],
  };
  const keys = (count: number): string[] => Array.from({ length: count }, (_, index) => `DEMO-${index + 1}`);
  const withHole = (values: readonly unknown[], index: number): unknown[] => {
    const copy = [...values];
    delete copy[index];
    return copy;
  };
  const KEY_LISTS: readonly (readonly [string, unknown])[] = [
    ['empty', []],
    ['at its bound', keys(MAX_WORK_FACT_QUERY_LIMIT)],
    ['over its bound', keys(MAX_WORK_FACT_QUERY_LIMIT + 1)],
    ['with a duplicate', ['DEMO-1', 'DEMO-1']],
    ['unordered', ['DEMO-9', 'DEMO-1']],
    ['with a lower-case key', ['demo-1']],
    ['with number zero', ['DEMO-0']],
    ['with a leading zero', ['DEMO-01']],
    ['with a one-letter project', ['D-1']],
    ['with a key at the short text bound', [`D${'E'.repeat(WORK_ATTENTION_BOUNDS.maxShortText - 3)}-1`]],
    ['with a key over the short text bound', [`D${'E'.repeat(WORK_ATTENTION_BOUNDS.maxShortText - 2)}-1`]],
    ['with a number', [12]],
    ['with null', [null]],
    ['as a text', 'DEMO-1'],
    ['as an object', { 0: 'DEMO-1' }],
    ['null', null],
  ];
  /** Values only an in-process caller can pass: JSON never holds a hole or an `undefined` entry. */
  const IN_PROCESS_KEY_LISTS: readonly (readonly [string, unknown])[] = [
    ['with a hole', withHole(['DEMO-1', 'DEMO-2', 'DEMO-3'], 1)],
    ['with two holes', withHole(withHole(['DEMO-1', 'DEMO-2', 'DEMO-3'], 1), 2)],
    ['with only a hole', withHole(['DEMO-1'], 0)],
    ['with an undefined entry', ['DEMO-1', undefined]],
  ];
  const INSTANTS: readonly (readonly [string, unknown])[] = [
    ['without milliseconds', '2026-10-22T10:05:00Z'],
    ['with an offset', '2026-10-22T12:05:00+02:00'],
    ['a date only', '2026-10-22'],
    ['unreadable', 'not an instant'],
    ['empty', ''],
    ['a number of milliseconds', 1_761_127_500_000],
    ['null', null],
  ];
  const without = (key: string): Record<string, unknown> =>
    Object.fromEntries(Object.entries(syncState).filter(([candidate]) => candidate !== key));
  const stateCases = (): (readonly [string, unknown])[] => [
    ['the state', syncState],
    ['an extra key', { ...syncState, extra: 1 }],
    ['an extra object key', { ...syncState, nested: { deep: true } }],
    ['keys in reverse order', Object.fromEntries(Object.entries(syncState).reverse())],
    ...Object.keys(syncState).map((key): readonly [string, unknown] => [`${key} removed`, without(key)]),
    ...(['checkedThrough', 'fullScanAt'] as const).flatMap((key) =>
      INSTANTS.map(([label, value]): readonly [string, unknown] => [`${key} ${label}`, { ...syncState, [key]: value }]),
    ),
    ...(['knownKeys', 'pendingKeys'] as const).flatMap((key) =>
      KEY_LISTS.map(([label, value]): readonly [string, unknown] => [
        `${key} ${label}`,
        { ...syncState, [key]: value },
      ]),
    ),
    ['an array', [syncState]],
    ['a text', 'state'],
    ['null', null],
  ];
  const inProcessCases = (): (readonly [string, unknown])[] => [
    ['an extra key set to undefined', { ...syncState, extra: undefined }],
    ...(['knownKeys', 'pendingKeys'] as const).flatMap((key) =>
      IN_PROCESS_KEY_LISTS.map(([label, value]): readonly [string, unknown] => [
        `${key} ${label}`,
        { ...syncState, [key]: value },
      ]),
    ),
  ];

  test('a stored Jira checkpoint reads back whole or as unreadable, by its recorded verdict', async () => {
    const dbPath = await createStore('jira-sync-characterization');
    const query = { dbPath, machineId: 'machine-a' };
    const read: Record<string, string> = {};
    for (const [name, value] of [
      ...stateCases(),
      ['an own __proto__ key', JSON.parse(`{"__proto__":{},${JSON.stringify(syncState).slice(1)}`)] as const,
    ]) {
      const db = new Database(dbPath);
      db.query(
        'INSERT INTO jira_sync_state (machine_id, state_json) VALUES (?, ?) ON CONFLICT(machine_id) DO UPDATE SET state_json = excluded.state_json',
      ).run('machine-a', JSON.stringify(value));
      db.close();
      const result = await Effect.runPromise(queryJiraSyncState(query));
      // A present state is the stored value itself, never a rebuilt copy.
      read[name] =
        result.kind === 'present'
          ? `present${JSON.stringify(result.state) === JSON.stringify(value) ? '' : ' (changed)'}`
          : result.kind;
    }
    expect(read).toStrictEqual(JIRA_SYNC_STATE_READS);
  });

  test('a Jira checkpoint is recorded or refused as invalid input, by its recorded verdict', async () => {
    const dbPath = await createStore('jira-sync-record-characterization');
    const recorded: Record<string, string> = {};
    for (const [name, value] of [...stateCases(), ...inProcessCases()]) {
      const reason = await failureReason(
        recordJiraSyncState({
          dbPath,
          machineId: 'machine-a',
          state: value as Parameters<typeof recordJiraSyncState>[0]['state'],
        }),
      );
      recorded[name] = reason ?? 'recorded';
    }
    expect(recorded).toStrictEqual(JIRA_SYNC_STATE_RECORDS);
  });

  test('a stored fact row the guard refuses is counted in skipped beside the rows it accepts', async () => {
    const dbPath = await createStore('stored-guard-skips');
    const other = { repository: 'fixture/other', number: 9 };
    await Effect.runPromise(
      importPullRequestObservations({ dbPath, observations: [pullRequest(), pullRequest(other)] }),
    );
    await Effect.runPromise(
      importCheckoutStatusObservations({
        dbPath,
        observations: [checkout(), checkout({ checkoutPath: '/home/alex/projects/other' })],
      }),
    );
    await Effect.runPromise(
      importJiraIssueObservations({ dbPath, observations: [jiraIssue(), jiraIssue({ key: 'XYZ-1' })] }),
    );
    const db = new Database(dbPath);
    db.exec(
      `UPDATE pull_request_observations SET title = '${'x'.repeat(WORK_ATTENTION_BOUNDS.maxShortText + 1)}' WHERE number = 9`,
    );
    db.exec("UPDATE checkout_status_observations SET outcome = 'bogus' WHERE checkout_path LIKE '%/other'");
    db.exec('UPDATE jira_issue_observations SET comments_json = \'[{"id":"1"}]\' WHERE issue_key = \'XYZ-1\'');
    db.close();
    const pullRequests = await Effect.runPromise(queryLatestPullRequestObservations({ dbPath }));
    expect({ numbers: pullRequests.items.map(({ latest }) => latest.number), skipped: pullRequests.skipped }).toEqual({
      numbers: [66],
      skipped: 1,
    });
    const checkouts = await Effect.runPromise(queryLatestCheckoutStatusObservations({ dbPath }));
    expect({ paths: checkouts.items.map(({ latest }) => latest.checkoutPath), skipped: checkouts.skipped }).toEqual({
      paths: ['/home/alex/projects/example'],
      skipped: 1,
    });
    const issues = await Effect.runPromise(queryLatestJiraIssueObservations({ dbPath }));
    expect({ keys: issues.items.map(({ latest }) => latest.key), skipped: issues.skipped }).toEqual({
      keys: ['XYZ-2090'],
      skipped: 1,
    });
  });
});

const JIRA_SYNC_STATE_READS: Record<string, string> = {
  'the state': 'present',
  'an extra key': 'present',
  'an extra object key': 'present',
  'keys in reverse order': 'present',
  'checkedThrough removed': 'unreadable',
  'fullScanAt removed': 'unreadable',
  'knownKeys removed': 'unreadable',
  'pendingKeys removed': 'unreadable',
  'checkedThrough without milliseconds': 'present',
  'checkedThrough with an offset': 'present',
  'checkedThrough a date only': 'present',
  'checkedThrough unreadable': 'unreadable',
  'checkedThrough empty': 'unreadable',
  'checkedThrough a number of milliseconds': 'unreadable',
  'checkedThrough null': 'unreadable',
  'fullScanAt without milliseconds': 'present',
  'fullScanAt with an offset': 'present',
  'fullScanAt a date only': 'present',
  'fullScanAt unreadable': 'unreadable',
  'fullScanAt empty': 'unreadable',
  'fullScanAt a number of milliseconds': 'unreadable',
  'fullScanAt null': 'unreadable',
  'knownKeys empty': 'present',
  'knownKeys at its bound': 'present',
  'knownKeys over its bound': 'unreadable',
  'knownKeys with a duplicate': 'unreadable',
  'knownKeys unordered': 'present',
  'knownKeys with a lower-case key': 'unreadable',
  'knownKeys with number zero': 'unreadable',
  'knownKeys with a leading zero': 'present',
  'knownKeys with a one-letter project': 'unreadable',
  'knownKeys with a key at the short text bound': 'present',
  'knownKeys with a key over the short text bound': 'unreadable',
  'knownKeys with a number': 'unreadable',
  'knownKeys with null': 'unreadable',
  'knownKeys as a text': 'unreadable',
  'knownKeys as an object': 'unreadable',
  'knownKeys null': 'unreadable',
  'pendingKeys empty': 'present',
  'pendingKeys at its bound': 'present',
  'pendingKeys over its bound': 'unreadable',
  'pendingKeys with a duplicate': 'unreadable',
  'pendingKeys unordered': 'present',
  'pendingKeys with a lower-case key': 'unreadable',
  'pendingKeys with number zero': 'unreadable',
  'pendingKeys with a leading zero': 'present',
  'pendingKeys with a one-letter project': 'unreadable',
  'pendingKeys with a key at the short text bound': 'present',
  'pendingKeys with a key over the short text bound': 'unreadable',
  'pendingKeys with a number': 'unreadable',
  'pendingKeys with null': 'unreadable',
  'pendingKeys as a text': 'unreadable',
  'pendingKeys as an object': 'unreadable',
  'pendingKeys null': 'unreadable',
  'an array': 'unreadable',
  'a text': 'unreadable',
  null: 'unreadable',
  'an own __proto__ key': 'present',
};
const JIRA_SYNC_STATE_RECORDS: Record<string, string> = {
  'the state': 'recorded',
  'an extra key': 'recorded',
  'an extra object key': 'recorded',
  'keys in reverse order': 'recorded',
  'checkedThrough removed': 'invalid-input',
  'fullScanAt removed': 'invalid-input',
  'knownKeys removed': 'invalid-input',
  'pendingKeys removed': 'invalid-input',
  'checkedThrough without milliseconds': 'recorded',
  'checkedThrough with an offset': 'recorded',
  'checkedThrough a date only': 'recorded',
  'checkedThrough unreadable': 'invalid-input',
  'checkedThrough empty': 'invalid-input',
  'checkedThrough a number of milliseconds': 'invalid-input',
  'checkedThrough null': 'invalid-input',
  'fullScanAt without milliseconds': 'recorded',
  'fullScanAt with an offset': 'recorded',
  'fullScanAt a date only': 'recorded',
  'fullScanAt unreadable': 'invalid-input',
  'fullScanAt empty': 'invalid-input',
  'fullScanAt a number of milliseconds': 'invalid-input',
  'fullScanAt null': 'invalid-input',
  'knownKeys empty': 'recorded',
  'knownKeys at its bound': 'recorded',
  'knownKeys over its bound': 'invalid-input',
  'knownKeys with a duplicate': 'invalid-input',
  'knownKeys unordered': 'recorded',
  'knownKeys with a lower-case key': 'invalid-input',
  'knownKeys with number zero': 'invalid-input',
  'knownKeys with a leading zero': 'recorded',
  'knownKeys with a one-letter project': 'invalid-input',
  'knownKeys with a key at the short text bound': 'recorded',
  'knownKeys with a key over the short text bound': 'invalid-input',
  'knownKeys with a number': 'invalid-input',
  'knownKeys with null': 'invalid-input',
  'knownKeys as a text': 'invalid-input',
  'knownKeys as an object': 'invalid-input',
  'knownKeys null': 'invalid-input',
  'pendingKeys empty': 'recorded',
  'pendingKeys at its bound': 'recorded',
  'pendingKeys over its bound': 'invalid-input',
  'pendingKeys with a duplicate': 'invalid-input',
  'pendingKeys unordered': 'recorded',
  'pendingKeys with a lower-case key': 'invalid-input',
  'pendingKeys with number zero': 'invalid-input',
  'pendingKeys with a leading zero': 'recorded',
  'pendingKeys with a one-letter project': 'invalid-input',
  'pendingKeys with a key at the short text bound': 'recorded',
  'pendingKeys with a key over the short text bound': 'invalid-input',
  'pendingKeys with a number': 'invalid-input',
  'pendingKeys with null': 'invalid-input',
  'pendingKeys as a text': 'invalid-input',
  'pendingKeys as an object': 'invalid-input',
  'pendingKeys null': 'invalid-input',
  'an array': 'invalid-input',
  'a text': 'invalid-input',
  null: 'invalid-input',
  'an extra key set to undefined': 'recorded',
  'knownKeys with a hole': 'recorded',
  'knownKeys with two holes': 'invalid-input',
  'knownKeys with only a hole': 'recorded',
  'knownKeys with an undefined entry': 'invalid-input',
  'pendingKeys with a hole': 'recorded',
  'pendingKeys with two holes': 'invalid-input',
  'pendingKeys with only a hole': 'recorded',
  'pendingKeys with an undefined entry': 'invalid-input',
};

describe('a work fact import SQLite already rolled back', () => {
  const refuse = (dbPath: string, table: string, sentence: string, when = ''): void => {
    const raw = new Database(dbPath, { create: false, readwrite: true });
    raw.exec(`CREATE TRIGGER refuse_${table} BEFORE INSERT ON ${table} ${when} BEGIN
        SELECT RAISE(ROLLBACK, '${sentence}');
      END`);
    raw.close();
  };

  test('a pull request import fails with that failure as its cause, and the observation written first is gone', async () => {
    const dbPath = await createStore('pull-request-rolled-back');
    refuse(
      dbPath,
      'pull_request_observations',
      'the store refused the pull request observation',
      'WHEN NEW.number = 67',
    );
    const failure = await Effect.runPromise(
      Effect.flip(
        importPullRequestObservations({ dbPath, observations: [pullRequest(), pullRequest({ number: 67 })] }),
      ),
    );
    expect(failure.reason).toBe('storage-failure');
    expect(failure.message).toContain('the store refused the pull request observation');
    expect(failure.message).not.toContain('no transaction is active');
    expect((await Effect.runPromise(queryLatestPullRequestObservations({ dbPath }))).items).toEqual([]);
  });

  test('a pull request import in a write unit fails with that cause, leaves nothing of it, and the unit runs its next write', async () => {
    const dbPath = await createStore('pull-request-unit-rolled-back');
    refuse(dbPath, 'pull_request_observations', 'the store refused pull request 67', 'WHEN NEW.number = 67');
    const outcome = await Effect.runPromise(
      withUsageStoreUnit(dbPath, (store) =>
        Effect.gen(function* () {
          const failure = yield* Effect.flip(
            importPullRequestObservations({ store, observations: [pullRequest(), pullRequest({ number: 67 })] }),
          );
          const next = yield* importPullRequestObservations({ store, observations: [pullRequest({ number: 68 })] });
          return { failure, next };
        }),
      ),
    );
    expect(outcome.failure.reason).toBe('storage-failure');
    expect(outcome.failure.message).toContain('the store refused pull request 67');
    expect(outcome.failure.message).not.toContain('no transaction is active');
    expect(outcome.next).toEqual({ inserted: 1, pruned: 0, rejected: 0, unchanged: 0 });
    const stored = await Effect.runPromise(queryLatestPullRequestObservations({ dbPath }));
    expect(stored.items.map(({ latest }) => latest.number)).toEqual([68]);
  });

  test('a checkout status import fails with that failure as its cause, and the observation written first is gone', async () => {
    const dbPath = await createStore('checkout-rolled-back');
    refuse(
      dbPath,
      'checkout_status_observations',
      'the store refused the checkout status observation',
      "WHEN NEW.checkout_path = '/home/alex/projects/second'",
    );
    const failure = await Effect.runPromise(
      Effect.flip(
        importCheckoutStatusObservations({
          dbPath,
          observations: [checkout(), checkout({ checkoutPath: '/home/alex/projects/second' })],
        }),
      ),
    );
    expect(failure.reason).toBe('storage-failure');
    expect(failure.message).toContain('the store refused the checkout status observation');
    expect(failure.message).not.toContain('no transaction is active');
    expect((await Effect.runPromise(queryLatestCheckoutStatusObservations({ dbPath }))).items).toEqual([]);
  });

  test('a Jira issue import fails with that failure as its cause, and the observation written first is gone', async () => {
    const dbPath = await createStore('jira-rolled-back');
    refuse(
      dbPath,
      'jira_issue_observations',
      'the store refused the Jira issue observation',
      "WHEN NEW.issue_key = 'FIX-2'",
    );
    const failure = await Effect.runPromise(
      Effect.flip(importJiraIssueObservations({ dbPath, observations: [jiraIssue(), jiraIssue({ key: 'FIX-2' })] })),
    );
    expect(failure.reason).toBe('storage-failure');
    expect(failure.message).toContain('the store refused the Jira issue observation');
    expect(failure.message).not.toContain('no transaction is active');
    expect((await Effect.runPromise(queryLatestJiraIssueObservations({ dbPath }))).items).toEqual([]);
  });
});
