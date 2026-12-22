import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseCanonicalInstant } from '@ai-usage/report-core/canonical-instant';
import { actualCost, normalizeUsageRow } from '@ai-usage/report-core/usage-row';
import type { JiraIssueObservation, PullRequestObservation } from '@ai-usage/report-core/work-attention';
import {
  WORK_THREAD_BOUNDS,
  type WorkThreadCommand,
  type WorkThreadCommandResult,
  type WorkThreadLink,
  type WorkThreadTaskCommand,
} from '@ai-usage/report-core/work-thread';
import type { WorkThreadListQuery } from '@ai-usage/report-core/work-thread-view';
import { Effect } from 'effect';
import { setUsageStoreConnectionsForTesting } from './connections';
import type { UsageStoreError } from './errors';
import {
  countWorkThreads,
  queryJiraIntake,
  queryUsageStoreGenerations,
  queryWorkThreadById,
  queryWorkThreadCombinations,
  queryWorkThreadCombineSuggestions,
  queryWorkThreadEvents,
  queryWorkThreadLinks,
  queryWorkThreadProjects,
  queryWorkThreadsPage,
} from './reader';
import { workFactSchemaSql } from './work-fact-schema';
import { applyWorkThreadCommand } from './work-thread-commands';
import type { WorkThreadCombineSuggestionEntry } from './work-thread-reads';
import { workThreadSchemaSql } from './work-thread-schema';
import { seedWorkThreads, type WorkThreadSeed } from './work-thread-seeding';
import { queryWorkThreadSessionEvidence, type WorkThreadSessionEvidence } from './work-thread-session-evidence';
import {
  applyWorkThreadWaitObservations,
  attachDeclaredWorkThreadSessions,
  importJiraIssueObservations,
  importLocalRows,
  importPullRequestObservations,
  initializeUsageStore,
  queryActiveWorkThreadLinks,
  queryWorkThreadWaitCandidates,
  recordJiraIntake,
  recordWorkFactRun,
} from './writer';

const roots: string[] = [];
const connectionDisposers: Array<() => void> = [];
const NOW = parseCanonicalInstant('2026-10-24T10:00:00.000Z');
const LATER = parseCanonicalInstant('2026-10-24T11:00:00.000Z');
const MACHINE = 'thread-machine';
const SESSION = `session:${MACHINE}/codex/session-one`;
const PR = 'github.com/fixture/repo#42';
const run = <Value>(effect: Effect.Effect<Value, UsageStoreError>): Promise<Value> => Effect.runPromise(effect);

test('orders discovered work by source activity before pagination, never by collection or automatic links', async () => {
  const dbPath = await createStore();
  await run(
    seedWorkThreads({
      dbPath,
      machineId: MACHINE,
      now: NOW,
      seeds: [42, 43].map((number) => ({
        discoveredAt: NOW,
        intent: 'change',
        linkKind: 'pull-request',
        origin: 'pull-request',
        originKey: `github.com/fixture/repo#${number}`,
        projectLabel: 'fixture/repo',
        title: `PR ${number}`,
      })),
    }),
  );
  const observations: PullRequestObservation[] = [42, 43].map((number) => ({
    accountLabel: null,
    baseRef: 'main',
    checksRollup: 'success',
    draft: false,
    headRef: 'topic',
    host: 'github.com',
    machineId: MACHINE,
    mergedAt: null,
    number,
    observedAt: NOW,
    outcome: 'observed',
    outcomeMessage: null,
    repository: 'fixture/repo',
    reviewDecision: null,
    state: 'OPEN',
    title: `PR ${number}`,
    url: `https://github.com/fixture/repo/pull/${number}`,
    updatedAt: parseCanonicalInstant(number === 42 ? '2026-10-23T08:00:00.000Z' : '2026-10-24T09:00:00.000Z'),
  }));
  await run(importPullRequestObservations({ dbPath, observations }));
  await run(
    attachDeclaredWorkThreadSessions({
      dbPath,
      machineId: MACHINE,
      now: LATER,
      declarations: [{ pullRequestKey: PR, sessionKey: SESSION }],
    }),
  );
  const first = await page(dbPath, { limit: 1 });
  expect(first.rows[0]).toMatchObject({ thread: { title: 'PR 43' }, lastActivityAt: '2026-10-24T09:00:00.000Z' });
  const second = await page(dbPath, { limit: 1, cursor: first.nextCursor });
  expect(second.rows[0]).toMatchObject({ thread: { title: 'PR 42' }, lastActivityAt: '2026-10-23T08:00:00.000Z' });
  expect(second.nextCursor).toBeNull();
  await run(
    importPullRequestObservations({
      dbPath,
      observations: observations.map((item) => ({ ...item, observedAt: LATER })),
    }),
  );
  expect((await page(dbPath, { limit: 1 })).rows).toEqual(first.rows);
  await run(
    importPullRequestObservations({
      dbPath,
      observations: [
        {
          ...observations[0]!,
          observedAt: parseCanonicalInstant('2026-10-24T12:00:00.000Z'),
          headRef: 'fix/SHOP-42/changes',
        },
      ],
    }),
  );
  await run(
    importJiraIssueObservations({
      dbPath,
      observations: [
        { machineId: MACHINE, key: 'SHOP-42', observedAt: LATER, updatedAt: NOW, outcome: 'observed', comments: [] },
      ],
    }),
  );
  expect((await page(dbPath, { limit: 1 })).rows[0]).toMatchObject({ thread: { title: 'PR 42' }, lastActivityAt: NOW });
});

describe('declared sessions join existing Work threads', () => {
  test('links exact declarations to each active PR thread once, including Done, without seeding', async () => {
    const dbPath = await createStore();
    const first = await create(dbPath, { links: [{ kind: 'pull-request', key: PR }] });
    const second = await create(dbPath, { links: [{ kind: 'pull-request', key: 'github.com/fixture/repo#43' }] });
    await command(dbPath, follow(second, 1, 'done'));
    const input = {
      dbPath,
      machineId: MACHINE,
      now: LATER,
      declarations: [
        { pullRequestKey: 'GitHub.COM/Fixture/Repo#42', sessionKey: SESSION },
        { pullRequestKey: PR, sessionKey: SESSION },
        { pullRequestKey: 'github.com/fixture/repo#43', sessionKey: SESSION },
        { pullRequestKey: 'github.com/fixture/repo#999', sessionKey: `session:${MACHINE}/claude/unmatched` },
      ],
    };
    expect(await run(attachDeclaredWorkThreadSessions(input))).toEqual({
      linked: 2,
      existing: 0,
      detached: 0,
      truncated: false,
    });
    const snapshot = threadSnapshot(dbPath);
    expect(await run(attachDeclaredWorkThreadSessions(input))).toEqual({
      linked: 0,
      existing: 2,
      detached: 0,
      truncated: false,
    });
    expect(threadSnapshot(dbPath)).toEqual(snapshot);
    expect(await run(countWorkThreads({ dbPath }))).toEqual({ open: 1, done: 1 });
    for (const threadId of [first, second]) {
      const links = await run(queryWorkThreadLinks({ dbPath, threadIds: [threadId] }));
      expect(links.filter(({ kind }) => kind === 'session')).toMatchObject([
        { key: SESSION, provenance: 'declared', createdAt: LATER },
      ]);
      expect(
        (await run(queryWorkThreadEvents({ dbPath, threadId }))).events.filter(({ kind }) => kind === 'link-added'),
      ).toHaveLength(1);
    }
  });

  test('preserves detached session and PR links and refuses foreign session identities atomically', async () => {
    const dbPath = await createStore();
    const threadId = await create(dbPath, {
      links: [
        { kind: 'pull-request', key: PR },
        { kind: 'session', key: SESSION },
      ],
    });
    const links = await run(queryWorkThreadLinks({ dbPath, threadIds: [threadId] }));
    const session = links.find(({ kind }) => kind === 'session');
    if (!session) {
      throw new Error('Missing session fixture');
    }
    await command(dbPath, { commandId: randomUUID(), op: 'detach-link', threadId, linkId: session.linkId });
    const input = {
      dbPath,
      machineId: MACHINE,
      now: LATER,
      declarations: [{ pullRequestKey: PR, sessionKey: SESSION }],
    };
    expect(await run(attachDeclaredWorkThreadSessions(input))).toEqual({
      linked: 0,
      existing: 0,
      detached: 1,
      truncated: false,
    });
    const before = threadSnapshot(dbPath);
    const failure = await Effect.runPromise(
      attachDeclaredWorkThreadSessions({
        ...input,
        declarations: [
          { pullRequestKey: PR, sessionKey: `session:${MACHINE}/claude/new` },
          { pullRequestKey: PR, sessionKey: 'session:foreign/codex/session' },
        ],
      }).pipe(Effect.flip),
    );
    expect(failure.reason).toBe('invalid-input');
    expect(threadSnapshot(dbPath)).toEqual(before);
    const pr = links.find(({ kind }) => kind === 'pull-request');
    if (!pr) {
      throw new Error('Missing PR fixture');
    }
    await command(dbPath, { commandId: randomUUID(), op: 'detach-link', threadId, linkId: pr.linkId });
    expect(
      await run(
        attachDeclaredWorkThreadSessions({
          ...input,
          declarations: [{ pullRequestKey: PR, sessionKey: `session:${MACHINE}/claude/new` }],
        }),
      ),
    ).toEqual({ linked: 0, existing: 0, detached: 0, truncated: false });
  });

  test('reports full threads and the declaration bound without exceeding active link capacity', async () => {
    const dbPath = await createStore();
    const threadId = await create(dbPath, {
      links: [
        { kind: 'pull-request', key: PR },
        ...Array.from({ length: 63 }, (_, i) => ({
          kind: 'session' as const,
          key: `session:${MACHINE}/codex/existing-${i}`,
        })),
      ],
    });
    const result = await run(
      attachDeclaredWorkThreadSessions({
        dbPath,
        machineId: MACHINE,
        now: LATER,
        declarations: Array.from({ length: 501 }, (_, i) => ({
          pullRequestKey: PR,
          sessionKey: `session:${MACHINE}/codex/new-${i}`,
        })),
      }),
    );
    expect(result).toEqual({ linked: 0, existing: 0, detached: 0, truncated: true });
    expect(await run(queryWorkThreadLinks({ dbPath, threadIds: [threadId] }))).toHaveLength(64);
  });

  test('continues a bounded attachment batch past already-linked threads on the next run', async () => {
    const dbPath = await createStore();
    const first = await create(dbPath, { links: [{ kind: 'pull-request', key: PR }] });
    const db = new Database(dbPath);
    try {
      for (let i = 0; i < 500; i++) {
        const threadId = randomUUID();
        db.query(
          'INSERT INTO work_threads SELECT ?, machine_id, title, objective, project_label, intent, origin, origin_key, follow_state, follow_revision, waiting_for, waiting_on_json, done_at, done_reason, note, created_at, updated_at, last_activity_at FROM work_threads WHERE thread_id = ?',
        ).run(threadId, first);
        db.query(`INSERT INTO work_thread_links VALUES (?, ?, 'pull-request', ?, 'declared', ?, NULL)`).run(
          randomUUID(),
          threadId,
          PR,
          NOW,
        );
      }
    } finally {
      db.close();
    }
    const input = {
      dbPath,
      machineId: MACHINE,
      now: LATER,
      declarations: [{ pullRequestKey: PR, sessionKey: SESSION }],
    };
    expect(await run(attachDeclaredWorkThreadSessions(input))).toEqual({
      linked: 500,
      existing: 0,
      detached: 0,
      truncated: true,
    });
    expect(await run(attachDeclaredWorkThreadSessions(input))).toEqual({
      linked: 1,
      existing: 500,
      detached: 0,
      truncated: false,
    });
    expect(await run(attachDeclaredWorkThreadSessions(input))).toEqual({
      linked: 0,
      existing: 501,
      detached: 0,
      truncated: false,
    });
  });
});

afterEach(async () => {
  for (const dispose of connectionDisposers.splice(0)) {
    dispose();
  }
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

const createStore = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'usage-store-work-threads-'));
  roots.push(root);
  const dbPath = path.join(root, 'usage.sqlite');
  await run(initializeUsageStore({ dbPath }));
  return dbPath;
};

const command = (dbPath: string, input: WorkThreadTaskCommand, now: string = NOW): Promise<WorkThreadCommandResult> =>
  run(applyWorkThreadCommand({ command: input, dbPath, machineId: MACHINE, now }));

const createCommand = (
  overrides: Partial<Extract<WorkThreadCommand, { op: 'create' }>> = {},
): Extract<WorkThreadCommand, { op: 'create' }> => ({
  commandId: randomUUID(),
  intent: 'change',
  links: [],
  objective: 'Deliver the change',
  op: 'create',
  projectLabel: 'fixture',
  title: 'A durable thread',
  ...overrides,
});

const create = async (
  dbPath: string,
  overrides: Partial<Extract<WorkThreadCommand, { op: 'create' }>> = {},
  now = NOW,
): Promise<string> => {
  const result = await command(dbPath, createCommand(overrides), now);
  if (!result.ok) {
    throw new Error(result.message);
  }
  return result.threadId;
};

const follow = (
  threadId: string,
  expectedRevision: number,
  to: 'following' | 'waiting' | 'done',
  overrides: Partial<Extract<WorkThreadCommand, { op: 'set-follow-state' }>> = {},
): Extract<WorkThreadCommand, { op: 'set-follow-state' }> => ({
  acknowledgedRemainders: [],
  commandId: randomUUID(),
  expectedRevision,
  op: 'set-follow-state',
  reason: null,
  threadId,
  to,
  waitingFor: null,
  waitingOn: null,
  ...overrides,
});

const page = (dbPath: string, query: Partial<WorkThreadListQuery> = {}) =>
  run(
    queryWorkThreadsPage({
      dbPath,
      query: { cursor: null, limit: 50, project: null, search: null, tab: 'open', ...query },
    }),
  );

const seed = (overrides: Partial<WorkThreadSeed> = {}): WorkThreadSeed => ({
  discoveredAt: NOW,
  intent: 'review',
  linkKind: 'pull-request',
  origin: 'pull-request',
  originKey: PR,
  projectLabel: 'fixture',
  title: 'Discovered pull request',
  ...overrides,
});

const threadSnapshot = (dbPath: string, { includeCommands = true } = {}): unknown[] => {
  const db = new Database(dbPath, { readonly: true });
  try {
    const tables = ['work_threads', 'work_thread_links', 'work_thread_events', 'work_thread_combinations'];
    if (includeCommands) {
      tables.push('work_thread_commands');
    }
    return tables.map((table) => db.query(`SELECT * FROM ${table} ORDER BY rowid`).all());
  } finally {
    db.close();
  }
};

/** Real disposable SQLite, reduced served columns, and counted query-only connection ownership. */
const evidenceFixture = async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'work-thread-evidence-'));
  roots.push(root);
  const dbPath = path.join(root, 'evidence.sqlite');
  const db = new Database(dbPath);
  db.exec(workThreadSchemaSql);
  db.exec(workFactSchemaSql);
  db.exec(`
    CREATE TABLE served_report_current(singleton INTEGER, revision TEXT);
    CREATE TABLE served_report_revisions(revision TEXT, generated_at TEXT, complete INTEGER);
    CREATE TABLE served_report_rows(revision TEXT, ordinal INTEGER, row_id TEXT, project_label TEXT,
      campaign_root INTEGER, origin TEXT, active_time INTEGER, machine_id TEXT, source_row_json TEXT, source_authority TEXT DEFAULT 'local-observed',
      cost_approx REAL DEFAULT 0, cost_known INTEGER DEFAULT 1, unpriced_fresh_tokens REAL DEFAULT 0,
      tok_in REAL DEFAULT 0, tok_out REAL DEFAULT 0, tok_cr REAL DEFAULT 0, tok_cw REAL DEFAULT 0,
      usage_unavailable INTEGER DEFAULT 0, sort_partial INTEGER DEFAULT 0, campaign_key TEXT);
    CREATE TABLE claude_desktop_sessions(id INTEGER PRIMARY KEY, machine_id TEXT, desktop_session_id TEXT,
      cli_session_id TEXT, prior_cli_session_ids_json TEXT, title TEXT, created_at TEXT, last_activity_at TEXT,
      cwd TEXT, worktree_path TEXT, last_turn_report TEXT, status_category TEXT, needs_action TEXT,
      status_detail TEXT, spawned_from_session_id TEXT, observed_at TEXT, branch TEXT,
      format TEXT DEFAULT 'claude-desktop-session-v1', archived INTEGER DEFAULT 0);
    INSERT INTO served_report_current VALUES (1, 'fixture');
  `);
  db.query('INSERT INTO served_report_revisions VALUES (?, ?, 1)').run('fixture', NOW);
  let connections = 0;
  let queries = 0;
  connectionDisposers.push(
    setUsageStoreConnectionsForTesting(dbPath, {
      withUsageStoreReader: (_path, use) =>
        Effect.suspend(() => {
          connections++;
          const reader = new Database(dbPath, { readonly: true });
          reader.exec('PRAGMA query_only = ON');
          return use({
            exec: (sql: string) => reader.exec(sql),
            query: (sql: string) => {
              queries++;
              return reader.query(sql) as unknown as ReturnType<Parameters<typeof use>[0]['query']>;
            },
          } as unknown as Parameters<typeof use>[0]).pipe(Effect.ensuring(Effect.sync(() => reader.close())));
        }),
      withUsageStoreWriter: (_path, use) => use(db as unknown as Parameters<typeof use>[0]),
    }),
  );
  const store = {
    applyWorkThreadCommand,
    queryActiveWorkThreadLinks,
    queryWorkThreadEvents,
    queryWorkThreadLinks,
    queryWorkThreadSessionEvidence,
    queryWorkThreadsPage,
  };
  let ordinal = 0;
  const addSession = (
    id: string,
    title: string,
    options: {
      machine?: string;
      harness?: string;
      parent?: string;
      revision?: string;
      checkout?: string;
      branch?: string;
      repository?: string;
      delegatedSessions?: unknown;
    } = {},
  ) => {
    ordinal++;
    db.query(`INSERT INTO served_report_rows (revision, ordinal, row_id, project_label, campaign_root, origin,
      active_time, machine_id, source_row_json, source_authority) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'local-observed')`).run(
      options.revision ?? 'fixture',
      ordinal,
      `row-${ordinal}`,
      'fixture',
      Number(!options.parent),
      options.parent ? 'subagent' : 'human',
      ordinal,
      options.machine ?? MACHINE,
      JSON.stringify({
        date: NOW,
        endDate: LATER,
        sessionLabel: title,
        source: {
          delegatedSessions: options.delegatedSessions,
          harnessKey: options.harness ?? 'codex',
          sourceSessionId: id,
          parentSourceSessionId: options.parent ?? null,
          sourcePath: options.checkout ?? '/fixture',
          vcs: options.repository
            ? {
                repository: { host: 'GitHub.COM', ownerPath: options.repository },
                branches: [{ name: options.branch }],
              }
            : undefined,
        },
      }),
    );
  };
  const addDesktop = (id: string, title: string, prior: readonly string[] = [], machine = MACHINE) => {
    db.query(`INSERT INTO claude_desktop_sessions (
      machine_id, desktop_session_id, cli_session_id, prior_cli_session_ids_json, title, created_at,
      last_activity_at, cwd, observed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      machine,
      `desktop-${id}`,
      id,
      JSON.stringify(prior),
      title,
      NOW,
      LATER,
      '/fixture',
      LATER,
    );
  };
  const createThread = async (links: readonly { kind: 'session'; key: string }[], now = NOW) => {
    const result = await run(
      store.applyWorkThreadCommand({ dbPath, machineId: MACHINE, now, command: createCommand({ links }) }),
    );
    if (!result.ok) {
      throw new Error(result.message);
    }
    return result.threadId;
  };
  return { addSession, addDesktop, createThread, db, dbPath, store, counts: () => ({ connections, queries }) };
};

const evidenceLink = (threadId: string, sessionId: string, harness = 'codex'): WorkThreadLink => ({
  linkId: randomUUID(),
  threadId,
  kind: 'session',
  key: `session:${MACHINE}/${harness}/${sessionId}`,
  provenance: 'user',
  createdAt: NOW,
  detachedAt: null,
});

describe('work thread store', () => {
  test('measures session-title search across 20,000 served rows and 500 threads', async () => {
    const { db, dbPath, store, addSession, createThread } = await evidenceFixture();
    try {
      db.transaction(() => {
        for (let index = 0; index < 20_000; index++) {
          addSession(`benchmark-${index}`, index % 5 === 0 ? 'Needle session title' : 'Unrelated session');
        }
      })();
      for (let index = 0; index < 500; index++) {
        await createThread(
          Array.from({ length: 5 }, (_, link) => ({
            kind: 'session' as const,
            key: `session:${MACHINE}/codex/benchmark-${index * 40 + link}`,
          })),
        );
      }
      const durations: number[] = [];
      for (let index = 0; index < 5; index++) {
        const start = performance.now();
        const result = await run(
          store.queryWorkThreadsPage({
            dbPath,
            query: { cursor: null, limit: 100, project: null, search: 'needle session', tab: 'open' },
          }),
        );
        durations.push(performance.now() - start);
        expect(result.rows).toHaveLength(100);
        expect(result.nextCursor).not.toBeNull();
      }
      console.info(
        `Session-title search 20,000 rows x 500 threads: ${durations.map((ms) => ms.toFixed(1)).join(', ')} ms; median ${durations.toSorted((a, b) => a - b)[2]?.toFixed(1)} ms`,
      );
    } finally {
      db.close();
    }
  }, 120_000);

  test('searches exact linked served and Desktop titles before pagination, excluding detached and other identities', async () => {
    const fixture = await evidenceFixture();
    const { db, dbPath, store, addSession, addDesktop, createThread } = fixture;
    try {
      addSession('served', 'Rare served title');
      addSession('served', 'Other machine title', { machine: 'elsewhere' });
      addSession('served', 'Other harness title', { harness: 'claude' });
      addSession('served', 'Unpublished title', { revision: 'older' });
      addDesktop('current-cli', 'Rare Desktop title', ['prior-cli']);
      addDesktop('current-cli', 'Other Desktop machine title', [], 'elsewhere');
      const served = await createThread([{ kind: 'session', key: `session:${MACHINE}/codex/served` }]);
      const current = await createThread([{ kind: 'session', key: `session:${MACHINE}/claude/current-cli` }]);
      const prior = await createThread([{ kind: 'session', key: `session:${MACHINE}/claude/prior-cli` }]);
      await createThread([{ kind: 'session', key: `session:${MACHINE}/codex/current-cli` }], LATER);
      for (let index = 0; index < 8; index++) {
        await createThread([], LATER);
      }
      const search = (text: string, cursor: string | null = null) =>
        run(
          store.queryWorkThreadsPage({ dbPath, query: { cursor, limit: 1, project: null, search: text, tab: 'open' } }),
        );
      expect((await search('RARE SERVED')).rows.map((row) => row.thread.threadId)).toEqual([served]);
      const desktopFirst = await search('Rare Desktop');
      const desktopSecond = await search('Rare Desktop', desktopFirst.nextCursor);
      expect(
        [desktopFirst, desktopSecond].flatMap((result) => result.rows.map((row) => row.thread.threadId)).toSorted(),
      ).toEqual([current, prior].toSorted());
      expect(desktopSecond.nextCursor).toBeNull();
      for (const wrong of ['Other machine', 'Other harness', 'Unpublished', 'Other Desktop machine']) {
        expect((await search(wrong)).rows).toEqual([]);
      }
      const [link] = await run(store.queryWorkThreadLinks({ dbPath, threadIds: [served] }));
      if (!link) {
        throw new Error('Expected linked served session');
      }
      await run(
        store.applyWorkThreadCommand({
          dbPath,
          machineId: MACHINE,
          now: LATER,
          command: { op: 'detach-link', commandId: randomUUID(), threadId: served, linkId: link.linkId },
        }),
      );
      expect((await search('Rare served')).rows).toEqual([]);
    } finally {
      db.close();
    }
  });

  test('reads attested Codex delegations once without changing native parent identity', async () => {
    const { db, dbPath, store, addSession } = await evidenceFixture();
    try {
      const delegatedSessions = [
        { harness: 'codex', sourceSessionId: 'codex-parent' },
        { harness: 'codex', sourceSessionId: 'codex-child' },
      ] as const;
      addSession('claude-parent', 'Claude parent', { harness: 'claude', delegatedSessions });
      addSession('codex-parent', 'Codex parent');
      addSession('codex-child', 'Codex child', { parent: 'codex-parent' });
      addSession('codex-parent', 'Wrong machine', { machine: 'elsewhere' });
      addSession('codex-child', 'Unpublished', { revision: 'future' });
      const threadId = randomUUID();
      const links = [evidenceLink(threadId, 'claude-parent', 'claude'), evidenceLink(threadId, 'codex-parent')];
      for (const ordered of [links, links.toReversed()]) {
        const evidence = await run(
          store.queryWorkThreadSessionEvidence({ dbPath, machineId: MACHINE, links: ordered }),
        );
        expect(evidence.truncated).toBe(false);
        expect(evidence.sessions).toHaveLength(3);
        expect(evidence.sessions.find((entry) => entry.harness === 'claude')?.member.delegatedSessions).toEqual(
          delegatedSessions,
        );
        expect(
          evidence.sessions.find((entry) => entry.member.sourceSessionId === 'codex-parent')?.member
            .parentSourceSessionId,
        ).toBeNull();
        expect(
          evidence.sessions.find((entry) => entry.member.sourceSessionId === 'codex-child')?.member
            .parentSourceSessionId,
        ).toBe('codex-parent');
        expect(evidence.sessions.filter((entry) => entry.harness === 'codex')).toHaveLength(2);
      }
    } finally {
      db.close();
    }
  });

  test('counts unavailable or ambiguous attested identities without inventing rows', async () => {
    const { db, dbPath, store, addSession } = await evidenceFixture();
    try {
      addSession('claude-parent', 'Claude parent', {
        harness: 'claude',
        delegatedSessions: ['missing', 'remote', 'future', 'ambiguous'].map((sourceSessionId) => ({
          harness: 'codex',
          sourceSessionId,
        })),
      });
      addSession('remote', 'Remote', { machine: 'elsewhere' });
      addSession('future', 'Future', { revision: 'future' });
      addSession('ambiguous', 'First');
      addSession('ambiguous', 'Second');
      const evidence = await run(
        store.queryWorkThreadSessionEvidence({
          dbPath,
          machineId: MACHINE,
          links: [evidenceLink(randomUUID(), 'claude-parent', 'claude')],
        }),
      );
      expect(evidence.sessions.map((entry) => entry.member.sourceSessionId)).toEqual(['claude-parent']);
      expect(evidence.truncated).toBe(true);
    } finally {
      db.close();
    }
  });

  test('keeps attested delegation queries constant across many linked Claude parents', async () => {
    const fixture = await evidenceFixture();
    const { db, dbPath, store, addSession } = fixture;
    try {
      const scopes = Array.from({ length: 3 }, (_, index) => {
        const threadId = randomUUID();
        return {
          threadId,
          machineId: MACHINE,
          links: Array.from({ length: 24 }, (_entry, parentIndex) => {
            const id = `claude-${index}-${parentIndex}`;
            const delegatedSessions = [0, 1].map((child) => ({
              harness: 'codex',
              sourceSessionId: `${id}-child-${child}`,
            }));
            addSession(id, id, { harness: 'claude', delegatedSessions });
            for (const child of delegatedSessions) {
              addSession(child.sourceSessionId, child.sourceSessionId);
            }
            return evidenceLink(threadId, id, 'claude');
          }),
        };
      });
      const before = fixture.counts();
      const one = await run(store.queryWorkThreadSessionEvidence({ dbPath, threads: scopes.slice(0, 1) }));
      const singleQueries = fixture.counts().queries - before.queries;
      const between = fixture.counts();
      const many = await run(store.queryWorkThreadSessionEvidence({ dbPath, threads: scopes }));
      expect(singleQueries).toBeLessThanOrEqual(7);
      expect(fixture.counts().queries - between.queries).toBe(singleQueries);
      expect(fixture.counts().connections - between.connections).toBe(1);
      expect(one[0]?.evidence.sessions).toHaveLength(72);
      expect(many.map((entry) => entry.evidence.sessions.length)).toEqual([72, 72, 72]);
      expect(many.every((entry) => !entry.evidence.truncated)).toBe(true);
    } finally {
      db.close();
    }
  });

  test('honors per-thread detached attested children without marking intentional exclusion unavailable', async () => {
    const { db, dbPath, store, addSession, createThread } = await evidenceFixture();
    try {
      addSession('claude-parent', 'Claude parent', {
        harness: 'claude',
        delegatedSessions: [{ harness: 'codex', sourceSessionId: 'child' }],
      });
      addSession('child', 'Codex child');
      const first = await createThread([
        { kind: 'session', key: `session:${MACHINE}/claude/claude-parent` },
        { kind: 'session', key: `session:${MACHINE}/codex/child` },
      ]);
      const second = await createThread([{ kind: 'session', key: `session:${MACHINE}/claude/claude-parent` }]);
      db.query('UPDATE work_thread_links SET detached_at = ? WHERE thread_id = ? AND link_key = ?').run(
        LATER,
        first,
        `session:${MACHINE}/codex/child`,
      );
      const threads = await Promise.all(
        [first, second].map(async (threadId) => ({
          threadId,
          machineId: MACHINE,
          links: (await run(store.queryWorkThreadLinks({ dbPath, threadIds: [threadId] }))).filter(
            (link) => link.detachedAt === null,
          ),
        })),
      );
      const result = await run(store.queryWorkThreadSessionEvidence({ dbPath, threads }));
      expect(result.map((entry) => entry.evidence.sessions.length)).toEqual([1, 2]);
      expect(result.map((entry) => entry.evidence.truncated)).toEqual([false, false]);
      db.query('UPDATE work_thread_links SET detached_at = ? WHERE thread_id = ?').run(LATER, second);
      const detached = await run(
        store.queryWorkThreadSessionEvidence({
          dbPath,
          machineId: MACHINE,
          links: await run(store.queryWorkThreadLinks({ dbPath, threadIds: [second] })),
        }),
      );
      expect(detached.sessions).toEqual([]);
      expect(detached.truncated).toBe(false);
    } finally {
      db.close();
    }
  });

  test('bounds attested metadata and children while exposing malformed or excess evidence', async () => {
    const { db, dbPath, store, addSession } = await evidenceFixture();
    try {
      const delegatedSessions = Array.from({ length: 33 }, (_, index) => ({
        harness: 'codex',
        sourceSessionId: `child-${index}`,
      }));
      addSession('claude-parent', 'Claude parent', { harness: 'claude', delegatedSessions });
      for (const child of delegatedSessions) {
        addSession(child.sourceSessionId, child.sourceSessionId);
      }
      const input = { dbPath, machineId: MACHINE, links: [evidenceLink(randomUUID(), 'claude-parent', 'claude')] };
      const bounded = await run(store.queryWorkThreadSessionEvidence(input));
      expect(bounded.sessions).toHaveLength(21);
      expect(bounded.sessions.find((entry) => entry.harness === 'claude')?.member.delegatedSessions).toHaveLength(32);
      expect(bounded.truncated).toBe(true);
      db.query(
        "UPDATE served_report_rows SET source_row_json = json_set(source_row_json, '$.source.delegatedSessions', json(?)) WHERE ordinal = 1",
      ).run(
        JSON.stringify([
          { harness: 'other', sourceSessionId: 'child-0' },
          { harness: 'codex', sourceSessionId: ' ' },
          { harness: 'codex', sourceSessionId: 'child-1' },
        ]),
      );
      const malformed = await run(store.queryWorkThreadSessionEvidence(input));
      expect(malformed.sessions.map((entry) => entry.member.sourceSessionId)).toEqual(['claude-parent', 'child-1']);
      expect(malformed.truncated).toBe(true);
      db.query(
        "UPDATE served_report_rows SET source_row_json = json_set(source_row_json, '$.source.delegatedSessions', ?) WHERE ordinal = 1",
      ).run(JSON.stringify([{ harness: 'codex', sourceSessionId: 'child-1' }]));
      const encodedString = await run(store.queryWorkThreadSessionEvidence(input));
      expect(encodedString.sessions).toHaveLength(1);
      expect(encodedString.truncated).toBe(true);
    } finally {
      db.close();
    }
  });

  test('preserves the native Desktop checkout branch apart from served session history', async () => {
    const { db, dbPath, store, addSession, addDesktop } = await evidenceFixture();
    try {
      addSession('desktop', 'Served Desktop', { harness: 'claude', repository: 'fixture/repo', branch: 'old-branch' });
      addDesktop('desktop', 'Native Desktop');
      db.query('UPDATE claude_desktop_sessions SET branch = ?').run('native-branch');
      const input = { dbPath, machineId: MACHINE, links: [evidenceLink(randomUUID(), 'desktop', 'claude')] };
      const known = await run(store.queryWorkThreadSessionEvidence(input));
      expect(known.sessions[0]?.member.branch).toBe('old-branch');
      expect(known.sessions[0]?.desktop?.branch).toBe('native-branch');
      db.query('UPDATE claude_desktop_sessions SET branch = NULL').run();
      const unknown = await run(store.queryWorkThreadSessionEvidence(input));
      expect(unknown.sessions[0]?.member.branch).toBe('old-branch');
      expect(unknown.sessions[0]?.desktop?.branch).toBeNull();
    } finally {
      db.close();
    }
  });

  test.each([
    { raw: null, expected: null },
    { raw: 'null', expected: null },
    { raw: '0', expected: 0 },
    { raw: '1234.5', expected: 1234.5 },
    { raw: '-1', expected: null },
    { raw: '1e999', expected: null },
    { raw: 'true', expected: null },
    { raw: '"1200"', expected: null },
  ])('keeps recorded active duration $raw separate from session spans', async ({ raw, expected }) => {
    const { db, dbPath, store, addSession, addDesktop } = await evidenceFixture();
    try {
      addSession('duration-root', 'Root');
      addSession('duration-child', 'Child', { parent: 'duration-root' });
      addDesktop('native-duration', 'Native-only Desktop');
      if (raw !== null) {
        db.query(
          "UPDATE served_report_rows SET source_row_json = json_set(source_row_json, '$.durationMs', json(?)) WHERE ordinal = 1",
        ).run(raw);
      }
      db.query(
        "UPDATE served_report_rows SET source_row_json = json_set(source_row_json, '$.durationMs', 12.5) WHERE ordinal = 2",
      ).run();
      const threadId = randomUUID();
      const read = await run(
        store.queryWorkThreadSessionEvidence({
          dbPath,
          machineId: MACHINE,
          links: [evidenceLink(threadId, 'duration-root'), evidenceLink(threadId, 'native-duration', 'claude')],
        }),
      );
      expect(read.sessions.find((entry) => entry.member.sourceSessionId === 'duration-root')?.member.durationMs).toBe(
        expected,
      );
      expect(read.sessions.find((entry) => entry.member.sourceSessionId === 'duration-child')?.member.durationMs).toBe(
        12.5,
      );
      expect(
        read.sessions.find((entry) => entry.member.sourceSessionId === 'native-duration')?.member.durationMs,
      ).toBeNull();
    } finally {
      db.close();
    }
  });

  /** Sets served volume columns on one fixture row; column names come from the test, never from data. */
  const setServed = (db: Database, ordinal: number, columns: Readonly<Record<string, number | string | null>>) => {
    const names = Object.keys(columns);
    db.query(`UPDATE served_report_rows SET ${names.map((name) => `${name} = ?`).join(', ')} WHERE ordinal = ?`).run(
      ...names.map((name) => columns[name] ?? null),
      ordinal,
    );
  };
  const volumeEvidence = async (
    fixture: Awaited<ReturnType<typeof evidenceFixture>>,
    links: readonly WorkThreadLink[],
  ) => {
    const read = await run(
      fixture.store.queryWorkThreadSessionEvidence({ dbPath: fixture.dbPath, machineId: MACHINE, links }),
    );
    const entry = (sessionId: string) => {
      const found = read.sessions.find((session) => session.member.sourceSessionId === sessionId);
      if (found === undefined) {
        throw new Error(`No evidence for ${sessionId}`);
      }
      return found;
    };
    return { read, entry };
  };

  test('reads each session volume and campaign from its served row, classifiers outside the shown members', async () => {
    const fixture = await evidenceFixture();
    const { db, addSession, addDesktop } = fixture;
    try {
      addSession('volume-root', 'Root');
      addSession('volume-child', 'Child', { parent: 'volume-root' });
      addSession('volume-grandchild', 'Grandchild', { parent: 'volume-child' });
      addSession('volume-guardian', 'Guardian');
      addSession('volume-elsewhere', 'Other campaign');
      addDesktop('native-volume', 'Native-only Desktop');
      setServed(db, 1, {
        campaign_key: 'campaign-a',
        cost_approx: 1.5,
        tok_in: 100,
        tok_out: 20,
        tok_cr: 300,
        tok_cw: 5,
      });
      setServed(db, 2, {
        campaign_key: 'campaign-a',
        cost_approx: 0.25,
        cost_known: 0,
        unpriced_fresh_tokens: 40,
        tok_in: 60,
        sort_partial: 1,
      });
      setServed(db, 3, { campaign_key: 'campaign-a', cost_approx: 0.1, tok_in: 10 });
      setServed(db, 4, { campaign_key: 'campaign-a', campaign_root: 0, origin: 'classifier', tok_in: 10 });
      setServed(db, 5, { campaign_key: 'campaign-b', campaign_root: 1 });
      const threadId = randomUUID();
      const { read, entry } = await volumeEvidence(fixture, [
        evidenceLink(threadId, 'volume-root'),
        evidenceLink(threadId, 'native-volume', 'claude'),
      ]);
      expect(read.truncated).toBe(false);
      expect(entry('volume-root')).toMatchObject({
        volume: {
          apiValue: { knownCost: 1.5, state: 'measured', unpricedFreshTokens: 0 },
          partial: false,
          rootOwnedCandidate: false,
          usageUnavailable: false,
        },
        // Root, child and grandchild: the classifier joins the campaign but the Work view never reads it.
        campaign: { key: 'campaign-a', root: true, shownMembers: 3 },
      });
      expect(entry('volume-child')).toMatchObject({
        volume: {
          apiValue: { knownCost: 0.25, state: 'partially measured', unpricedFreshTokens: 40 },
          partial: true,
          rootOwnedCandidate: false,
          usageUnavailable: false,
        },
        campaign: { key: 'campaign-a', root: false, shownMembers: null },
      });
      expect(entry('native-volume')).toMatchObject({ volume: null, campaign: null, member: { rowId: null } });
    } finally {
      db.close();
    }
  });

  test('a served row without a campaign key reads without a campaign', async () => {
    const fixture = await evidenceFixture();
    const { db, addSession } = fixture;
    try {
      addSession('volume-no-campaign', 'No campaign');
      const { entry } = await volumeEvidence(fixture, [evidenceLink(randomUUID(), 'volume-no-campaign')]);
      expect(entry('volume-no-campaign').campaign).toBeNull();
      expect(entry('volume-no-campaign').volume?.apiValue).toEqual({
        knownCost: 0,
        state: 'zero',
        unpricedFreshTokens: 0,
      });
    } finally {
      db.close();
    }
  });

  test('a campaign member detached from one task leaves that task shown members, not the other task', async () => {
    const fixture = await evidenceFixture();
    const { db, dbPath, store, addSession, createThread } = fixture;
    try {
      addSession('detach-root', 'Root');
      addSession('detach-child', 'Child', { parent: 'detach-root' });
      setServed(db, 1, { campaign_key: 'campaign-detach' });
      setServed(db, 2, { campaign_key: 'campaign-detach' });
      const first = await createThread([
        { kind: 'session', key: `session:${MACHINE}/codex/detach-root` },
        { kind: 'session', key: `session:${MACHINE}/codex/detach-child` },
      ]);
      const second = await createThread([{ kind: 'session', key: `session:${MACHINE}/codex/detach-root` }]);
      const links = async (threadId: string) =>
        (await run(store.queryWorkThreadLinks({ dbPath, threadIds: [threadId] }))).filter(
          (link) => link.detachedAt === null,
        );
      const child = (await links(first)).find((link) => link.key.endsWith('/detach-child'));
      if (!child) {
        throw new Error('Expected child link');
      }
      await run(
        store.applyWorkThreadCommand({
          dbPath,
          machineId: MACHINE,
          now: LATER,
          command: { commandId: randomUUID(), op: 'detach-link', threadId: first, linkId: child.linkId },
        }),
      );
      const rootCampaign = (evidence: WorkThreadSessionEvidence) =>
        evidence.sessions.find((entry) => entry.member.sourceSessionId === 'detach-root')?.campaign;
      const batch = await run(
        store.queryWorkThreadSessionEvidence({
          dbPath,
          threads: [
            { threadId: first, machineId: MACHINE, links: await links(first) },
            { threadId: second, machineId: MACHINE, links: await links(second) },
          ],
        }),
      );
      expect(batch[0]?.evidence.sessions.map((entry) => entry.member.sourceSessionId)).toEqual(['detach-root']);
      // The detached child is an intentional exclusion of the first task, never a member it failed to read.
      expect(batch[0] && rootCampaign(batch[0].evidence)).toEqual({
        key: 'campaign-detach',
        root: true,
        shownMembers: 1,
      });
      expect(batch[1] && rootCampaign(batch[1].evidence)).toEqual({
        key: 'campaign-detach',
        root: true,
        shownMembers: 2,
      });
      const single = await run(
        store.queryWorkThreadSessionEvidence({ dbPath, machineId: MACHINE, links: await links(first) }),
      );
      expect(rootCampaign(single)?.shownMembers).toBe(1);
      await run(
        store.applyWorkThreadCommand({
          dbPath,
          machineId: MACHINE,
          now: LATER,
          command: { commandId: randomUUID(), op: 'link', threadId: first, kind: 'session', key: child.key },
        }),
      );
      const relinked = await run(
        store.queryWorkThreadSessionEvidence({ dbPath, machineId: MACHINE, links: await links(first) }),
      );
      expect(rootCampaign(relinked)?.shownMembers).toBe(2);
    } finally {
      db.close();
    }
  });

  test.each([
    { column: 'cost_approx', value: -1, label: '-1' },
    { column: 'cost_approx', value: null, label: 'null' },
    { column: 'cost_approx', value: 'free', label: 'text' },
    { column: 'unpriced_fresh_tokens', value: -1, label: '-1' },
    { column: 'unpriced_fresh_tokens', value: null, label: 'null' },
    { column: 'unpriced_fresh_tokens', value: 0.5, label: '0.5' },
    { column: 'cost_known', value: 2, label: '2' },
    { column: 'cost_known', value: null, label: 'null' },
    { column: 'tok_in', value: -1, label: '-1' },
    { column: 'tok_cw', value: null, label: 'null' },
    { column: 'usage_unavailable', value: null, label: 'null' },
    { column: 'sort_partial', value: 2, label: '2' },
  ])(
    'an out-of-shape $column ($label) gives that session no volume and the read still answers',
    async ({ column, value }) => {
      const fixture = await evidenceFixture();
      const { db, addSession } = fixture;
      try {
        addSession('volume-bad-root', 'Root');
        addSession('volume-good-child', 'Child', { parent: 'volume-bad-root' });
        setServed(db, 1, { campaign_key: 'campaign-bad', cost_known: 0, unpriced_fresh_tokens: 12, tok_in: 12 });
        setServed(db, 2, { campaign_key: 'campaign-bad', cost_approx: 0.5, tok_in: 50 });
        setServed(db, 1, { [column]: value });
        const { entry } = await volumeEvidence(fixture, [evidenceLink(randomUUID(), 'volume-bad-root')]);
        expect(entry('volume-bad-root').volume).toBeNull();
        // The campaign does not depend on the volume columns.
        expect(entry('volume-bad-root').campaign).toEqual({ key: 'campaign-bad', root: true, shownMembers: 2 });
        expect(entry('volume-good-child').volume?.apiValue).toEqual({
          knownCost: 0.5,
          state: 'measured',
          unpricedFreshTokens: 0,
        });
      } finally {
        db.close();
      }
    },
  );

  test('a zero-token row the collector left unpriced measures as zero, as its canonical measurement does', async () => {
    const fixture = await evidenceFixture();
    const { db, addSession } = fixture;
    try {
      addSession('volume-zero-unpriced', 'Zero tokens on an unpriced model');
      addSession('volume-unpriced', 'Tokens on an unpriced model');
      // A segment whose four token counters are zero is priced (`segmentCostKnown`), whatever `cost_known` says.
      setServed(db, 1, { cost_known: 0 });
      setServed(db, 2, { cost_known: 0, unpriced_fresh_tokens: 30, tok_out: 30 });
      const threadId = randomUUID();
      const { entry } = await volumeEvidence(fixture, [
        evidenceLink(threadId, 'volume-zero-unpriced'),
        evidenceLink(threadId, 'volume-unpriced'),
      ]);
      expect(entry('volume-zero-unpriced').volume).toEqual({
        apiValue: { knownCost: 0, state: 'zero', unpricedFreshTokens: 0 },
        partial: false,
        rootOwnedCandidate: false,
        usageUnavailable: false,
      });
      expect(entry('volume-unpriced').volume?.apiValue).toEqual({
        knownCost: 0,
        state: 'partially measured',
        unpricedFreshTokens: 30,
      });
    } finally {
      db.close();
    }
  });

  test('only a Codex child without model segments, usage unavailable and priced is a root-owned candidate', async () => {
    const fixture = await evidenceFixture();
    const { db, addSession } = fixture;
    try {
      addSession('owned-root', 'Root');
      addSession('owned-fork', 'Fork whose usage the root owns', { parent: 'owned-root' });
      addSession('owned-no-usage', 'Child without token usage', { parent: 'owned-root' });
      addSession('owned-unpriced', 'Child left unpriced', { parent: 'owned-root' });
      addSession('owned-available', 'Child with usage', { parent: 'owned-root' });
      addSession('claude-root', 'Claude root', { harness: 'claude' });
      addSession('claude-fork', 'Claude child', { harness: 'claude', parent: 'claude-root' });
      addSession('owned-parentless', 'Parentless Codex session');
      for (const ordinal of [2, 3, 4, 7, 8]) {
        setServed(db, ordinal, { usage_unavailable: 1 });
      }
      setServed(db, 4, { cost_known: 0, unpriced_fresh_tokens: 0 });
      // The session without token usage keeps one zero model segment; the root-owned fork has none.
      db.query(
        "UPDATE served_report_rows SET source_row_json = json_set(source_row_json, '$.modelSegments', json('[]')) WHERE ordinal = 3",
      ).run();
      const threadId = randomUUID();
      const { entry } = await volumeEvidence(fixture, [
        evidenceLink(threadId, 'owned-root'),
        evidenceLink(threadId, 'claude-root', 'claude'),
        evidenceLink(threadId, 'owned-parentless'),
      ]);
      const candidate = (sessionId: string) => entry(sessionId).volume?.rootOwnedCandidate;
      expect(candidate('owned-fork')).toBe(true);
      expect(entry('owned-fork').volume?.usageUnavailable).toBe(true);
      for (const sessionId of ['owned-root', 'owned-no-usage', 'owned-unpriced', 'owned-available']) {
        expect({ sessionId, candidate: candidate(sessionId) }).toEqual({ sessionId, candidate: false });
      }
      expect(candidate('claude-fork')).toBe(false);
      expect(candidate('owned-parentless')).toBe(false);
    } finally {
      db.close();
    }
  });

  test('batches more than 64 session links in one snapshot with independent per-thread and parent bounds', async () => {
    const fixture = await evidenceFixture();
    const { db, dbPath, store, addSession, addDesktop } = fixture;
    try {
      const scopes = Array.from({ length: 3 }, (_, thread) => {
        const threadId = randomUUID();
        return {
          threadId,
          machineId: MACHINE,
          links: Array.from({ length: 32 }, (_session, index) => {
            const id = `thread-${thread}-session-${index}`;
            addSession(id, id);
            return evidenceLink(threadId, id);
          }),
        };
      });
      const first = scopes[0];
      if (!first) {
        throw new Error('Expected evidence scopes');
      }
      addSession('thread-0-session-0', 'wrong machine', { machine: 'elsewhere' });
      addSession('thread-0-session-0', 'wrong harness', { harness: 'claude' });
      for (let index = 0; index < 23; index++) {
        addSession(`child-${index}`, `child-${index}`, { parent: 'thread-0-session-0' });
      }
      addSession('desktop-prior', 'Served Desktop', { harness: 'claude' });
      addDesktop('desktop-current', 'Newest Desktop', ['desktop-prior']);
      first.links.push(evidenceLink(first.threadId, 'desktop-prior', 'claude'));
      const emptyId = randomUUID();
      scopes.push({ threadId: emptyId, machineId: MACHINE, links: [] });
      const before = fixture.counts();
      const results = await run(store.queryWorkThreadSessionEvidence({ dbPath, threads: scopes }));
      expect(fixture.counts().connections - before.connections).toBe(1);
      // One additional bounded native Desktop lookup covers roots absent from the served revision.
      expect(fixture.counts().queries - before.queries).toBeLessThanOrEqual(7);
      expect(results.map((entry) => entry.threadId)).toEqual(scopes.map((scope) => scope.threadId));
      expect(results.map((entry) => entry.evidence.sessions.length)).toEqual([53, 32, 32, 0]);
      expect(results.map((entry) => entry.evidence.truncated)).toEqual([true, false, false, false]);
      expect(
        results[0]?.evidence.sessions.filter((entry) => entry.member.parentSourceSessionId === 'thread-0-session-0'),
      ).toHaveLength(20);
      expect(
        results[0]?.evidence.sessions.find((entry) => entry.member.sourceSessionId === 'desktop-prior')?.desktop?.title,
      ).toBe('Newest Desktop');
      expect(
        results.flatMap((entry) => entry.evidence.sessions).some((entry) => entry.member.title.startsWith('wrong')),
      ).toBe(false);
      expect(results[1]?.evidence.sessions.every((entry) => entry.member.sourceSessionId.startsWith('thread-1-'))).toBe(
        true,
      );
      expect(results.every((entry) => entry.evidence.revision === 'fixture')).toBe(true);
      expect(await run(store.queryWorkThreadSessionEvidence({ dbPath, threads: [] }))).toEqual([]);
      const tooMany = Array.from({ length: 65 }, (_, index) => evidenceLink(first.threadId, `extra-${index}`));
      const invalid = await Effect.runPromise(
        Effect.result(store.queryWorkThreadSessionEvidence({ dbPath, threads: [{ ...first, links: tooMany }] })),
      );
      expect(invalid._tag).toBe('Failure');
      if (invalid._tag === 'Failure') {
        expect(invalid.failure.reason).toBe('invalid-input');
      }
      const crossThread = await Effect.runPromise(
        Effect.result(
          store.queryWorkThreadSessionEvidence({
            dbPath,
            threads: [{ ...first, links: [evidenceLink(emptyId, 'thread-0-session-0')] }],
          }),
        ),
      );
      expect(crossThread._tag).toBe('Failure');
    } finally {
      db.close();
    }
  });

  test('excludes detached children before the per-parent bound independently per thread and permits relinks', async () => {
    const { db, dbPath, store, addSession, createThread } = await evidenceFixture();
    try {
      addSession('parent', 'Root');
      for (let index = 0; index < 21; index++) {
        addSession(`child-${index}`, `Child ${index}`, { parent: 'parent' });
      }
      const first = await createThread([
        { kind: 'session', key: `session:${MACHINE}/codex/parent` },
        { kind: 'session', key: `session:${MACHINE}/codex/child-20` },
      ]);
      const second = await createThread([{ kind: 'session', key: `session:${MACHINE}/codex/parent` }]);
      const child = (await run(store.queryWorkThreadLinks({ dbPath, threadIds: [first] }))).find((link) =>
        link.key.endsWith('/child-20'),
      );
      if (!child) {
        throw new Error('Expected child link');
      }
      await run(
        store.applyWorkThreadCommand({
          dbPath,
          machineId: MACHINE,
          now: LATER,
          command: { commandId: randomUUID(), op: 'detach-link', threadId: first, linkId: child.linkId },
        }),
      );
      // Old detach decisions must survive more history than the bounded view returns.
      db.transaction(() => {
        for (let index = 0; index < 300; index++) {
          db.query('INSERT INTO work_thread_links VALUES (?, ?, ?, ?, ?, ?, ?)').run(
            randomUUID(),
            first,
            'session',
            `session:${MACHINE}/codex/old-${index}`,
            'user',
            NOW,
            LATER,
          );
        }
      })();
      const scope = async (threadId: string) => ({
        threadId,
        machineId: MACHINE,
        links: (await run(store.queryWorkThreadLinks({ dbPath, threadIds: [threadId] }))).filter(
          (link) => link.detachedAt === null,
        ),
      });
      const result = await run(
        store.queryWorkThreadSessionEvidence({ dbPath, threads: [await scope(first), await scope(second)] }),
      );
      expect(result[0]?.evidence.sessions).toHaveLength(21);
      expect(result[0]?.evidence.sessions.some((entry) => entry.member.sourceSessionId === 'child-20')).toBe(false);
      expect(result[0]?.evidence.sessions.some((entry) => entry.member.sourceSessionId === 'child-0')).toBe(true);
      expect(result[0]?.evidence.truncated).toBe(false);
      expect(result[1]?.evidence.sessions.some((entry) => entry.member.sourceSessionId === 'child-20')).toBe(true);
      expect(result[1]?.evidence.truncated).toBe(true);
      await run(
        store.applyWorkThreadCommand({
          dbPath,
          machineId: MACHINE,
          now: LATER,
          command: { commandId: randomUUID(), op: 'link', threadId: first, kind: 'session', key: child.key },
        }),
      );
      const relinked = await run(store.queryWorkThreadSessionEvidence({ dbPath, ...(await scope(first)) }));
      expect(relinked.sessions.some((entry) => entry.member.sourceSessionId === 'child-20')).toBe(true);
    } finally {
      db.close();
    }
  });

  test('joins legacy branch authorities without changing ref case or resurrecting detached checkout evidence', async () => {
    const { db, dbPath, store, addSession, createThread } = await evidenceFixture();
    try {
      addSession('branch-session', 'Branch match', {
        repository: 'Fixture/Repo',
        branch: 'Feature',
        checkout: '/matching',
      });
      addSession('other-ref', 'Other ref', { repository: 'fixture/repo', branch: 'feature', checkout: '/other-ref' });
      addSession('detached', 'Detached', { repository: 'Fixture/Repo', branch: 'Feature', checkout: '/detached' });
      const threadId = await createThread([{ kind: 'session', key: `session:${MACHINE}/codex/detached` }]);
      await run(
        store.applyWorkThreadCommand({
          dbPath,
          machineId: MACHINE,
          now: NOW,
          command: {
            op: 'link',
            commandId: randomUUID(),
            threadId,
            kind: 'branch',
            key: 'branch:github.com/Fixture/Repo@Feature',
          },
        }),
      );
      db.query("UPDATE work_thread_links SET link_key = ? WHERE kind = 'branch'").run(
        'branch:GitHub.COM/FIXTURE/REPO@Feature',
      );
      db.query("UPDATE work_thread_links SET detached_at = ? WHERE kind = 'session'").run(LATER);
      const links = (await run(store.queryWorkThreadLinks({ dbPath, threadIds: [threadId] }))).filter(
        (link) => link.detachedAt === null,
      );
      const evidence = await run(store.queryWorkThreadSessionEvidence({ dbPath, links, machineId: MACHINE }));
      expect(evidence.branchCheckouts.map((checkout) => checkout.checkoutPath)).toEqual(['/matching']);
    } finally {
      db.close();
    }
  });

  test('a store without the session branch table reads branch-linked evidence as schema-too-old', async () => {
    const { db, dbPath, store, addSession, createThread } = await evidenceFixture();
    try {
      addSession('branch-session', 'Branch match', { repository: 'fixture/repo', branch: 'feature' });
      addSession('plain-session', 'Plain session');
      const branchThread = await createThread([{ kind: 'session', key: `session:${MACHINE}/codex/branch-session` }]);
      const plainThread = await createThread([{ kind: 'session', key: `session:${MACHINE}/codex/plain-session` }]);
      await run(
        store.applyWorkThreadCommand({
          dbPath,
          machineId: MACHINE,
          now: NOW,
          command: {
            op: 'link',
            commandId: randomUUID(),
            threadId: branchThread,
            kind: 'branch',
            key: 'branch:github.com/fixture/repo@feature',
          },
        }),
      );
      const activeLinks = async (threadId: string) =>
        (await run(store.queryWorkThreadLinks({ dbPath, threadIds: [threadId] }))).filter(
          (link) => link.detachedAt === null,
        );
      const branchLinks = await activeLinks(branchThread);
      const plainLinks = await activeLinks(plainThread);
      expect(branchLinks.some((link) => link.kind === 'branch')).toBe(true);

      // The query-only readers meet stores the engine has not reopened since the table was added.
      const dropping = new Database(dbPath, { create: false, readwrite: true });
      dropping.exec('DROP TABLE work_session_branches');
      dropping.close(true);

      const missing = await Effect.runPromise(
        Effect.result(store.queryWorkThreadSessionEvidence({ dbPath, links: branchLinks, machineId: MACHINE })),
      );
      expect(missing._tag).toBe('Failure');
      if (missing._tag === 'Failure') {
        expect(missing.failure._tag).toBe('UsageStoreError');
        expect(missing.failure.reason).toBe('schema-too-old');
        expect(missing.failure.message).toContain(
          'The engine must migrate the work thread tables before they can be read',
        );
      }
      const plain = await run(store.queryWorkThreadSessionEvidence({ dbPath, links: plainLinks, machineId: MACHINE }));
      expect(plain.sessions.map((entry) => entry.member.sourceSessionId)).toEqual(['plain-session']);
    } finally {
      db.close();
    }
  });

  test('returns bounded distinct active PR and Jira links of non-Done local threads', async () => {
    const { db, dbPath, store } = await evidenceFixture();
    try {
      const add = async (machineId: string, links: Extract<WorkThreadCommand, { op: 'create' }>['links']) => {
        const result = await run(
          store.applyWorkThreadCommand({ dbPath, machineId, now: NOW, command: createCommand({ links }) }),
        );
        if (!result.ok) {
          throw new Error('Expected thread');
        }
        return result.threadId;
      };
      const first = await add(MACHINE, [
        { kind: 'pull-request', key: PR },
        { kind: 'jira-issue', key: 'jira:default/FIX-42' },
      ]);
      await add(MACHINE, [{ kind: 'pull-request', key: 'github.com/FIXTURE/REPO#42' }]);
      await add(MACHINE, [{ kind: 'pull-request', key: 'github.com/fixture/repo#43' }]);
      const done = await add(MACHINE, [{ kind: 'pull-request', key: 'github.com/fixture/repo#44' }]);
      const detached = await add(MACHINE, [{ kind: 'pull-request', key: 'github.com/fixture/repo#45' }]);
      await add('different-machine', [{ kind: 'pull-request', key: 'github.com/fixture/repo#46' }]);
      await run(
        store.applyWorkThreadCommand({ dbPath, machineId: MACHINE, now: NOW, command: follow(done, 1, 'done') }),
      );
      db.query('UPDATE work_thread_links SET detached_at = ? WHERE thread_id = ?').run(LATER, detached);
      db.query("UPDATE work_thread_links SET link_key = ? WHERE thread_id = ? AND kind = 'pull-request'").run(
        'GitHub.COM/Fixture/Repo#42',
        first,
      );
      const limited = await run(
        store.queryActiveWorkThreadLinks({ dbPath, machineId: MACHINE, kind: 'pull-request', limit: 1 }),
      );
      expect(limited.links).toHaveLength(1);
      expect(limited.truncated).toBe(true);
      const complete = await run(
        store.queryActiveWorkThreadLinks({ dbPath, machineId: MACHINE, kind: 'pull-request', limit: 100 }),
      );
      expect(complete.links.map((link) => link.key).toSorted()).toEqual([PR, 'github.com/fixture/repo#43']);
      expect(complete.truncated).toBe(false);
      expect(
        (
          await run(store.queryActiveWorkThreadLinks({ dbPath, machineId: MACHINE, kind: 'jira-issue', limit: 100 }))
        ).links.map((link) => link.key),
      ).toEqual(['jira:default/FIX-42']);
    } finally {
      db.close();
    }
  });

  test('observation eligibility precedes the active-link bound and keeps failures after a merge', async () => {
    const dbPath = await createStore();
    await create(dbPath, {
      links: [1, 2, 3].map((number) => ({ kind: 'pull-request', key: `github.com/fixture/repo#${number}` })),
    });
    const observed = (number: number, overrides: Record<string, unknown> = {}) => ({
      accountLabel: null,
      baseRef: 'main',
      checksRollup: 'success',
      draft: false,
      headRef: 'fixture',
      history: { complete: true, items: [] },
      host: 'github.com',
      machineId: MACHINE,
      mergedAt: NOW,
      number,
      observedAt: NOW,
      outcome: 'observed',
      outcomeMessage: null,
      repository: 'Fixture/Repo',
      reviewDecision: null,
      state: 'MERGED',
      title: 'Merged fixture',
      updatedAt: NOW,
      url: `https://github.com/Fixture/Repo/pull/${number}`,
      ...overrides,
    });
    expect(
      await run(
        importPullRequestObservations({
          dbPath,
          observations: [
            observed(1),
            observed(1, {
              observedAt: LATER,
              outcome: 'timeout',
              outcomeMessage: 'Timed out',
              repository: 'fixture/repo',
            }),
            observed(2),
            observed(3, { machineId: 'other-machine' }),
          ],
        }),
      ),
    ).toMatchObject({ inserted: 4, rejected: 0 });
    const query = { dbPath, machineId: MACHINE, kind: 'pull-request' as const, limit: 100 };
    expect((await run(queryActiveWorkThreadLinks(query))).links).toHaveLength(3);
    const pending = await run(queryActiveWorkThreadLinks({ ...query, excludeObservedMerged: true }));
    expect(pending.links.map((link) => link.key).toSorted()).toEqual([
      'github.com/fixture/repo#1',
      'github.com/fixture/repo#3',
    ]);
    expect(pending.truncated).toBe(false);
    expect(await run(queryActiveWorkThreadLinks({ ...query, excludeObservedMerged: true, limit: 1 }))).toMatchObject({
      truncated: true,
    });
    // A merged read that did not establish the status history keeps the link eligible to read it again.
    const { history: _unread, ...withoutHistory } = observed(2, { observedAt: LATER });
    await run(importPullRequestObservations({ dbPath, observations: [withoutHistory] }));
    expect(
      (await run(queryActiveWorkThreadLinks({ ...query, excludeObservedMerged: true }))).links
        .map((link) => link.key)
        .toSorted(),
    ).toEqual(['github.com/fixture/repo#1', 'github.com/fixture/repo#2', 'github.com/fixture/repo#3']);
  });

  test('batches latest event history and active/detached links with independent thread limits', async () => {
    const { db, dbPath, store, createThread, counts } = await evidenceFixture();
    try {
      const first = await createThread([{ kind: 'session', key: SESSION }]);
      const second = await createThread([{ kind: 'session', key: SESSION }]);
      const insertEvent = db.query('INSERT INTO work_thread_events VALUES (?, ?, ?, ?)');
      const insertLink = db.query('INSERT INTO work_thread_links VALUES (?, ?, ?, ?, ?, ?, ?)');
      db.transaction(() => {
        for (const threadId of [first, second]) {
          for (let index = 0; index < WORK_THREAD_BOUNDS.maxEventsPerThread + 4; index++) {
            const eventId = randomUUID();
            insertEvent.run(
              eventId,
              threadId,
              LATER,
              JSON.stringify({
                eventId,
                threadId,
                at: LATER,
                kind: 'note',
                acknowledgedRemainders: [],
                fromState: null,
                toState: null,
                linkKey: null,
                reason: `Note ${index}`,
              }),
            );
            insertLink.run(randomUUID(), threadId, 'session', SESSION, 'user', NOW, LATER);
          }
        }
      })();
      const before = counts();
      const events = (await run(store.queryWorkThreadEvents({ dbPath, threadIds: [first, second] }))).events;
      expect(counts().connections - before.connections).toBe(1);
      expect(counts().queries - before.queries).toBe(10); // Nine schema checks, one scoped event query.
      for (const threadId of [first, second]) {
        const scoped = events.filter((event) => event.threadId === threadId);
        expect(scoped).toHaveLength(WORK_THREAD_BOUNDS.maxEventsPerThread);
        expect(scoped[0]?.reason).toBe('Note 4');
      }
      const links = await run(store.queryWorkThreadLinks({ dbPath, threadIds: [first, second] }));
      for (const threadId of [first, second]) {
        const scoped = links.filter((link) => link.threadId === threadId);
        expect(scoped).toHaveLength(WORK_THREAD_BOUNDS.maxEventsPerThread + 1);
        expect(scoped.filter((link) => link.detachedAt === null)).toHaveLength(1);
      }
      expect((await run(store.queryWorkThreadEvents({ dbPath, threadIds: [] }))).events).toEqual([]);
      expect(await run(store.queryWorkThreadLinks({ dbPath, threadIds: [] }))).toEqual([]);
    } finally {
      db.close();
    }
  });

  test('persists a create and replays its recorded result without a second event', async () => {
    const dbPath = await createStore();
    const input = createCommand({ links: [{ kind: 'session', key: SESSION }] });
    const first = await command(dbPath, input);
    expect(first).toMatchObject({ applied: true, followRevision: 1, ok: true });
    if (!first.ok) {
      throw new Error('Expected a created thread');
    }
    const before = threadSnapshot(dbPath);
    expect(await command(dbPath, { ...input, title: 'A duplicate payload cannot change it' }, LATER)).toEqual({
      ...first,
      applied: false,
    });
    expect(threadSnapshot(dbPath)).toEqual(before);
    const reopened = new Database(dbPath, { readonly: true });
    expect(reopened.query('SELECT COUNT(*) AS count FROM work_threads').get()).toEqual({ count: 1 });
    reopened.close();
    expect(await run(queryWorkThreadById({ dbPath, threadId: first.threadId }))).toMatchObject({
      followRevision: 1,
      followState: 'following',
      machineId: MACHINE,
      origin: 'user',
      originKey: null,
      title: input.title,
    });
    expect((await run(queryWorkThreadEvents({ dbPath, threadId: first.threadId }))).events).toHaveLength(1);
  });

  test('two tabs serialize their revision decision and failure replay keeps its original revision', async () => {
    const dbPath = await createStore();
    const threadId = await create(dbPath);
    const winner = follow(threadId, 1, 'waiting');
    const loser = follow(threadId, 1, 'done');
    const results = await Promise.all([command(dbPath, winner), command(dbPath, loser)]);
    expect(results[0]).toMatchObject({ applied: true, followRevision: 2, ok: true });
    expect(results[1]).toMatchObject({ currentRevision: 2, failure: 'revision-conflict', ok: false });
    await command(dbPath, follow(threadId, 2, 'done'), LATER);
    expect(await command(dbPath, loser)).toEqual(results[1]);
    expect(await command(dbPath, winner)).toEqual({ applied: false, followRevision: 2, ok: true, threadId });
    expect((await run(queryWorkThreadEvents({ dbPath, threadId }))).events).toHaveLength(3);
  });

  test('history entries that no longer decode are counted and not served; a corrupt thread still fails', async () => {
    const dbPath = await createStore();
    const threadId = await create(dbPath);
    await command(dbPath, follow(threadId, 1, 'waiting'));
    await command(dbPath, follow(threadId, 2, 'following'), LATER);
    const intact = (await run(queryWorkThreadEvents({ dbPath, threadId }))).events;
    expect(intact).toHaveLength(3);
    const raw = new Database(dbPath);
    const rowids = (
      raw.query('SELECT rowid FROM work_thread_events WHERE thread_id = ? ORDER BY rowid').all(threadId) as {
        rowid: number;
      }[]
    ).map(({ rowid }) => rowid);
    raw.query("UPDATE work_thread_events SET event_json = '{' WHERE rowid = ?").run(rowids[0] ?? -1);
    raw.query('UPDATE work_thread_events SET event_json = \'{"kind":"unknown"}\' WHERE rowid = ?').run(rowids[1] ?? -1);

    expect(await run(queryWorkThreadEvents({ dbPath, threadId }))).toEqual({ events: intact.slice(2), skipped: 2 });

    // A thread the operator wrote must not vanish silently: its own row keeps failing the read.
    raw.exec('PRAGMA ignore_check_constraints = ON');
    raw.query("UPDATE work_threads SET waiting_on_json = '{' WHERE thread_id = ?").run(threadId);
    raw.close();
    const failure = await Effect.runPromise(Effect.flip(queryWorkThreadById({ dbPath, threadId })));
    expect(failure.reason).toBe('corrupt');
    expect(failure.message).toContain('work_threads.waiting_on_json');
  });

  test('waiting, done and reopen preserve operator evidence and clear state-specific fields', async () => {
    const dbPath = await createStore();
    const threadId = await create(dbPath);
    const waitingOn = { kind: 'pull-request-review' as const, linkKey: PR, since: parseCanonicalInstant(NOW) };
    await command(dbPath, follow(threadId, 1, 'waiting', { waitingFor: 'Review', waitingOn }));
    expect(await run(queryWorkThreadById({ dbPath, threadId }))).toMatchObject({ waitingFor: 'Review', waitingOn });
    const done = follow(threadId, 2, 'done', {
      acknowledgedRemainders: ['A local checkout is dirty'],
      reason: 'Delivered',
    });
    await command(dbPath, done, '2026-10-24T13:00:00+02:00');
    expect(await run(queryWorkThreadById({ dbPath, threadId }))).toMatchObject({
      doneAt: LATER,
      doneReason: 'Delivered',
      followRevision: 3,
      followState: 'done',
      waitingFor: null,
      waitingOn: null,
    });
    const beforeInvalid = (await run(queryWorkThreadEvents({ dbPath, threadId }))).events;
    expect(await command(dbPath, follow(threadId, 3, 'done'))).toMatchObject({
      failure: 'invalid-transition',
      ok: false,
    });
    expect(await command(dbPath, follow(threadId, 3, 'waiting'))).toMatchObject({
      failure: 'invalid-transition',
      ok: false,
    });
    expect((await run(queryWorkThreadEvents({ dbPath, threadId }))).events).toEqual(beforeInvalid);
    await command(dbPath, follow(threadId, 3, 'following', { reason: 'Undo done' }), '2026-10-24T12:00:00.000Z');
    expect(await run(queryWorkThreadById({ dbPath, threadId }))).toMatchObject({
      doneAt: null,
      doneReason: null,
      followRevision: 4,
      followState: 'following',
      waitingFor: null,
      waitingOn: null,
    });
    expect((await run(queryWorkThreadEvents({ dbPath, threadId }))).events).toMatchObject([
      { kind: 'created' },
      { fromState: 'following', kind: 'follow-state', toState: 'waiting' },
      {
        acknowledgedRemainders: ['A local checkout is dirty'],
        fromState: 'waiting',
        reason: 'Delivered',
        toState: 'done',
      },
      { fromState: 'done', reason: 'Undo done', toState: 'following' },
    ]);
  });

  test('detaches without deleting, relinks with new identity, and shares a session between threads', async () => {
    const dbPath = await createStore();
    const threadId = await create(dbPath, {
      links: [
        { key: SESSION, kind: 'session' },
        { key: SESSION, kind: 'session' },
      ],
    });
    const second = await create(dbPath, { links: [{ key: SESSION, kind: 'session' }] });
    const link = (await run(queryWorkThreadLinks({ dbPath, threadIds: [threadId] })))[0];
    expect(link).toBeDefined();
    if (!link) {
      throw new Error('Expected original link');
    }
    expect(
      await command(dbPath, { commandId: randomUUID(), key: SESSION, kind: 'session', op: 'link', threadId }),
    ).toMatchObject({ applied: false, ok: true });
    expect(
      await command(dbPath, { commandId: randomUUID(), linkId: link.linkId, op: 'detach-link', threadId: second }),
    ).toMatchObject({ failure: 'invalid-link', ok: false });
    await command(dbPath, { commandId: randomUUID(), linkId: link.linkId, op: 'detach-link', threadId }, LATER);
    expect(
      await command(dbPath, { commandId: randomUUID(), linkId: link.linkId, op: 'detach-link', threadId }),
    ).toMatchObject({ applied: false, ok: true });
    await command(dbPath, { commandId: randomUUID(), key: SESSION, kind: 'session', op: 'link', threadId }, LATER);
    const links = await run(queryWorkThreadLinks({ dbPath, threadIds: [threadId, second] }));
    expect(links).toHaveLength(3);
    expect(links.find((item) => item.linkId === link.linkId)?.detachedAt).toBe(LATER);
    expect(links.filter((item) => item.detachedAt === null)).toHaveLength(2);
    expect((await run(queryWorkThreadEvents({ dbPath, threadId }))).events).toHaveLength(3);
  });

  test('rejects malformed links and enforces the active link bound while detached history remains', async () => {
    const dbPath = await createStore();
    const threadId = await create(dbPath, {
      links: Array.from({ length: WORK_THREAD_BOUNDS.maxLinksPerThread }, (_, index) => ({
        key: `session:${MACHINE}/codex/${index}`,
        kind: 'session',
      })),
    });
    const invalid = {
      commandId: randomUUID(),
      key: 'unqualified',
      kind: 'session' as const,
      op: 'link' as const,
      threadId,
    };
    expect(await command(dbPath, invalid)).toMatchObject({ failure: 'invalid-link', ok: false });
    expect(await command(dbPath, invalid)).toMatchObject({ failure: 'invalid-link', ok: false });
    const extra = { commandId: randomUUID(), key: SESSION, kind: 'session' as const, op: 'link' as const, threadId };
    expect(await command(dbPath, extra)).toMatchObject({ failure: 'invalid-link', ok: false });
    const [link] = await run(queryWorkThreadLinks({ dbPath, threadIds: [threadId] }));
    if (!link) {
      throw new Error('Expected original link');
    }
    await command(dbPath, { commandId: randomUUID(), linkId: link.linkId, op: 'detach-link', threadId });
    // The failed command remains failed; a new intent has a new command id.
    expect(await command(dbPath, extra)).toMatchObject({ failure: 'invalid-link', ok: false });
    expect(await command(dbPath, { ...extra, commandId: randomUUID() })).toMatchObject({ applied: true, ok: true });
    expect(await run(queryWorkThreadLinks({ dbPath, threadIds: [threadId] }))).toHaveLength(65);
  });

  test('rename and note commands are durable and leave the follow revision unchanged', async () => {
    const dbPath = await createStore();
    const threadId = await create(dbPath);
    const rename: WorkThreadCommand = { commandId: randomUUID(), op: 'rename', threadId, title: 'New title' };
    const note: WorkThreadCommand = {
      commandId: randomUUID(),
      note: 'Remember the evidence',
      op: 'set-note',
      threadId,
    };
    expect(await command(dbPath, rename, LATER)).toMatchObject({ applied: true, followRevision: 1 });
    expect(await command(dbPath, note, LATER)).toMatchObject({ applied: true, followRevision: 1 });
    expect(await command(dbPath, { ...note, commandId: randomUUID() })).toMatchObject({ applied: false });
    expect(await command(dbPath, { ...rename, commandId: randomUUID() })).toMatchObject({ applied: false });
    expect(await run(queryWorkThreadById({ dbPath, threadId }))).toMatchObject({
      note: note.note,
      title: rename.title,
    });
    expect((await run(queryWorkThreadEvents({ dbPath, threadId }))).events).toMatchObject([
      { kind: 'created' },
      { kind: 'renamed' },
      { kind: 'note' },
    ]);
  });

  test('three seed runs preserve done state and never resurrect a detached origin link', async () => {
    const dbPath = await createStore();
    const input = { dbPath, machineId: MACHINE, now: NOW, seeds: [seed(), seed()] };
    expect(await run(seedWorkThreads(input))).toEqual({ created: 1, existing: 1, uncertain: 0 });
    const first = (await page(dbPath)).rows[0]?.thread;
    if (!first) {
      throw new Error('Expected seed thread');
    }
    const [link] = await run(queryWorkThreadLinks({ dbPath, threadIds: [first.threadId] }));
    if (!link) {
      throw new Error('Expected seed origin link');
    }
    expect(link.provenance).toBe('origin');
    await command(dbPath, follow(first.threadId, 1, 'done', { reason: 'Already handled' }));
    await command(dbPath, {
      commandId: randomUUID(),
      linkId: link.linkId,
      op: 'detach-link',
      threadId: first.threadId,
    });
    const before = threadSnapshot(dbPath);
    expect(await run(seedWorkThreads({ ...input, now: LATER }))).toEqual({ created: 0, existing: 2, uncertain: 0 });
    expect(await run(seedWorkThreads({ ...input, now: LATER }))).toEqual({ created: 0, existing: 2, uncertain: 0 });
    expect(threadSnapshot(dbPath)).toEqual(before);
    expect(await run(countWorkThreads({ dbPath }))).toEqual({ done: 1, open: 0 });
  });

  test('seed deduplication includes operator and declared links on any thread and legacy PR casing', async () => {
    const dbPath = await createStore();
    const operator = await create(dbPath, {
      links: [
        { kind: 'pull-request', key: 'GitHub.COM/Fixture/Repo#42' },
        { kind: 'jira-issue', key: 'jira:default/FIX-42' },
      ],
    });
    await command(dbPath, follow(operator, 1, 'done'));
    const db = new Database(dbPath);
    db.query("UPDATE work_thread_links SET provenance = 'declared', link_key = ? WHERE kind = 'pull-request'").run(
      'GitHub.COM/Fixture/Repo#42',
    );
    db.close();
    const jira: WorkThreadSeed = {
      ...seed(),
      origin: 'jira-issue',
      linkKind: 'jira-issue',
      originKey: 'jira:default/FIX-42',
    };
    expect(
      await run(seedWorkThreads({ dbPath, machineId: 'different-machine', now: NOW, seeds: [seed(), jira] })),
    ).toEqual({ created: 0, existing: 2, uncertain: 0 });
    const [link] = await run(queryWorkThreadLinks({ dbPath, threadIds: [operator] }));
    if (!link) {
      throw new Error('Expected link');
    }
    await command(dbPath, { op: 'detach-link', commandId: randomUUID(), threadId: operator, linkId: link.linkId });
    expect(
      await run(
        seedWorkThreads({
          dbPath,
          machineId: MACHINE,
          now: NOW,
          seeds: [link.kind === 'pull-request' ? seed() : jira],
        }),
      ),
    ).toEqual({ created: 0, existing: 1, uncertain: 0 });
    expect(
      await run(
        seedWorkThreads({
          dbPath,
          machineId: MACHINE,
          now: NOW,
          seeds: [link.kind === 'pull-request' ? { ...seed(), originKey: 'GitHub.COM/FIXTURE/REPO#42' } : jira],
        }),
      ),
    ).toEqual({ created: 0, existing: 1, uncertain: 0 });
  });

  test.each([seed(), seed({ origin: 'jira-issue', linkKind: 'jira-issue', originKey: 'jira:default/FIX-42' })])(
    'preserves detached $linkKind seed suppression while allowing an explicit relink',
    async (candidate) => {
      const dbPath = await createStore();
      const threadId = await create(dbPath, {
        links: [{ kind: candidate.linkKind, key: candidate.originKey }],
      });
      const [link] = await run(queryWorkThreadLinks({ dbPath, threadIds: [threadId] }));
      if (!link) {
        throw new Error('Expected operator link');
      }
      await command(dbPath, { op: 'detach-link', commandId: randomUUID(), threadId, linkId: link.linkId });
      const before = threadSnapshot(dbPath);
      const input = { dbPath, machineId: MACHINE, now: LATER, seeds: [candidate] };
      expect(await run(seedWorkThreads(input))).toEqual({ created: 0, existing: 1, uncertain: 0 });
      expect(threadSnapshot(dbPath)).toEqual(before);
      expect(
        await command(
          dbPath,
          { op: 'link', commandId: randomUUID(), threadId, kind: candidate.linkKind, key: candidate.originKey },
          LATER,
        ),
      ).toMatchObject({ applied: true, ok: true, threadId });
      const links = await run(queryWorkThreadLinks({ dbPath, threadIds: [threadId] }));
      expect(links).toHaveLength(2);
      expect(links.find((item) => item.linkId === link.linkId)?.detachedAt).toBe(NOW);
      expect(links.filter((item) => item.detachedAt === null)).toMatchObject([
        { kind: candidate.linkKind, key: candidate.originKey, provenance: 'user', createdAt: LATER },
      ]);
      expect(await run(seedWorkThreads(input))).toEqual({ created: 0, existing: 1, uncertain: 0 });
      expect(await run(countWorkThreads({ dbPath }))).toEqual({ done: 0, open: 1 });
      expect((await run(queryWorkThreadEvents({ dbPath, threadId }))).events).toMatchObject([
        { kind: 'created' },
        { kind: 'link-detached' },
        { kind: 'link-added' },
      ]);
    },
  );

  test('canonicalizes PR and branch authorities while preserving branch ref case and legacy deduplication', async () => {
    const dbPath = await createStore();
    const threadId = await create(dbPath, {
      links: [
        { kind: 'pull-request', key: 'GitHub.COM/Fixture/Repo#42' },
        { kind: 'pull-request', key: PR },
        { kind: 'branch', key: 'branch:GitHub.COM/Fixture/Repo@Feature' },
        { kind: 'branch', key: 'branch:github.com/fixture/repo@Feature' },
        { kind: 'branch', key: 'branch:github.com/fixture/repo@feature' },
      ],
    });
    const links = await run(queryWorkThreadLinks({ dbPath, threadIds: [threadId] }));
    expect(links.map((link) => link.key).toSorted()).toEqual(
      [PR, 'branch:github.com/fixture/repo@Feature', 'branch:github.com/fixture/repo@feature'].toSorted(),
    );
    const db = new Database(dbPath);
    db.query("UPDATE work_thread_links SET link_key = ? WHERE kind = 'pull-request'").run('GitHub.COM/Fixture/Repo#42');
    db.query(
      "UPDATE work_thread_links SET link_key = ? WHERE kind = 'branch' AND link_key = 'branch:github.com/fixture/repo@Feature'",
    ).run('branch:GitHub.COM/Fixture/Repo@Feature');
    db.close();
    for (const link of [
      { kind: 'pull-request' as const, key: PR },
      { kind: 'branch' as const, key: 'branch:github.com/fixture/repo@Feature' },
    ]) {
      expect(await command(dbPath, { op: 'link', commandId: randomUUID(), threadId, ...link })).toMatchObject({
        ok: true,
        applied: false,
      });
    }
  });

  test('malformed links still fail as invalid input before storage, and omitted create links remain accepted', async () => {
    const dbPath = await createStore();
    for (const links of ['bad', [null], [{ kind: 'pull-request', key: 42 }]]) {
      const malformed: WorkThreadCommand = JSON.parse(JSON.stringify({ ...createCommand(), links }));
      const result = await Effect.runPromise(
        Effect.result(applyWorkThreadCommand({ dbPath, machineId: MACHINE, now: NOW, command: malformed })),
      );
      expect(result._tag).toBe('Failure');
      if (result._tag === 'Failure') {
        expect(result.failure.reason).toBe('invalid-input');
      }
    }
    const omitted: WorkThreadTaskCommand = JSON.parse(JSON.stringify({ ...createCommand(), links: undefined }));
    expect(await command(dbPath, omitted)).toMatchObject({ ok: true });
    expect(await run(countWorkThreads({ dbPath }))).toEqual({ done: 0, open: 1 });
  });

  test('seed validation rolls back the complete batch and canonicalizes discovered instants', async () => {
    const dbPath = await createStore();
    const failed = await Effect.runPromise(
      Effect.result(
        seedWorkThreads({
          dbPath,
          machineId: MACHINE,
          now: NOW,
          seeds: [seed(), seed({ originKey: 'not-a-qualified-key' })],
        }),
      ),
    );
    expect(failed._tag).toBe('Failure');
    expect(await run(countWorkThreads({ dbPath }))).toEqual({ done: 0, open: 0 });
    await run(
      seedWorkThreads({
        dbPath,
        machineId: MACHINE,
        now: NOW,
        seeds: [seed({ discoveredAt: '2026-10-24T11:00:00+02:00' })],
      }),
    );
    expect((await page(dbPath)).rows[0]?.thread.createdAt).toBe(parseCanonicalInstant('2026-10-24T09:00:00.000Z'));
  });

  test('SQL scope precedes pagination and searches active qualified keys with literal punctuation', async () => {
    const dbPath = await createStore();
    const old = await create(dbPath, {
      title: 'Old waiting work',
      projectLabel: 'old-project',
      links: [{ kind: 'branch', key: 'branch:github.com/fixture/repo@fix/a_b%' }],
    });
    await command(dbPath, follow(old, 1, 'waiting'));
    await run(
      seedWorkThreads({
        dbPath,
        machineId: MACHINE,
        now: LATER,
        seeds: Array.from({ length: 120 }, (_, index) =>
          seed({
            originKey: `github.com/fixture/repo#${index + 100}`,
            projectLabel: 'busy-project',
            title: `New ${index}`,
          }),
        ),
      }),
    );
    expect((await page(dbPath, { limit: 1, project: 'old-project' })).rows.map((row) => row.thread.threadId)).toEqual([
      old,
    ]);
    expect((await page(dbPath, { limit: 1, search: 'WAITING' })).rows.map((row) => row.thread.threadId)).toEqual([old]);
    expect((await page(dbPath, { limit: 1, search: 'a_b%' })).rows.map((row) => row.thread.threadId)).toEqual([old]);
    const [link] = await run(queryWorkThreadLinks({ dbPath, threadIds: [old] }));
    if (!link) {
      throw new Error('Expected branch link');
    }
    await command(dbPath, { commandId: randomUUID(), linkId: link.linkId, op: 'detach-link', threadId: old });
    expect((await page(dbPath, { search: 'a_b%' })).rows).toEqual([]);
    expect(await run(queryWorkThreadProjects({ dbPath }))).toEqual(['busy-project', 'old-project']);
  });

  test('keyset cursors visit tied instants once, reject changed scope, and keep activity monotonic', async () => {
    const dbPath = await createStore();
    const ids = [await create(dbPath), await create(dbPath), await create(dbPath)];
    const first = await page(dbPath, { limit: 1 });
    const second = await page(dbPath, { cursor: first.nextCursor, limit: 1 });
    const third = await page(dbPath, { cursor: second.nextCursor, limit: 1 });
    expect([first, second, third].flatMap((result) => result.rows.map((row) => row.thread.threadId))).toEqual(
      ids.toSorted(),
    );
    expect(third.nextCursor).toBeNull();
    const invalid = await Effect.runPromise(
      Effect.result(
        queryWorkThreadsPage({
          dbPath,
          query: { cursor: first.nextCursor, limit: 1, project: 'other', search: null, tab: 'open' },
        }),
      ),
    );
    expect(invalid._tag).toBe('Failure');
    const id = ids[0];
    if (!id) {
      throw new Error('Expected thread');
    }
    await command(
      dbPath,
      { commandId: randomUUID(), note: 'Later instant', op: 'set-note', threadId: id },
      '2026-10-24T12:30:00+02:00',
    );
    await command(
      dbPath,
      { commandId: randomUUID(), note: 'Clock moved backwards', op: 'set-note', threadId: id },
      NOW,
    );
    expect((await page(dbPath, { limit: 1 })).rows[0]).toMatchObject({
      lastActivityAt: '2026-10-24T10:30:00.000Z',
      thread: { threadId: id },
    });
  });

  test('commands and seeds do not advance report generations', async () => {
    const dbPath = await createStore();
    const before = await run(queryUsageStoreGenerations({ dbPath }));
    const threadId = await create(dbPath);
    await command(dbPath, follow(threadId, 1, 'done'));
    await run(seedWorkThreads({ dbPath, machineId: MACHINE, now: NOW, seeds: [seed()] }));
    expect(await run(queryUsageStoreGenerations({ dbPath }))).toEqual(before);
  });

  test('a collection imports usage and work facts without changing durable threads', async () => {
    const dbPath = await createStore();
    const threadId = await create(dbPath, { links: [{ key: PR, kind: 'pull-request' }] });
    await command(dbPath, follow(threadId, 1, 'done', { reason: 'Operator decision' }));
    const before = threadSnapshot(dbPath);
    await run(
      importLocalRows({
        dbPath,
        machine: { id: MACHINE, label: 'Thread fixture' },
        rows: [
          normalizeUsageRow({
            calls: 1,
            cost: actualCost(null),
            date: new Date(LATER),
            durationMs: 1000,
            endDate: new Date('2026-10-24T11:01:00.000Z'),
            harness: 'Codex',
            model: 'fixture-model',
            name: 'Further session activity',
            project: 'fixture',
            provider: 'OpenAI',
            tokens: { cr: 0, cw: 0, in: 10, out: 20 },
          }),
        ],
      }),
    );
    await run(
      importPullRequestObservations({
        dbPath,
        observations: [
          {
            accountLabel: null,
            baseRef: 'main',
            checksRollup: 'success',
            draft: false,
            headRef: 'topic',
            host: 'github.com',
            machineId: MACHINE,
            mergedAt: null,
            number: 42,
            observedAt: LATER,
            outcome: 'observed',
            outcomeMessage: null,
            repository: 'fixture/repo',
            reviewDecision: 'REVIEW_REQUIRED',
            state: 'OPEN',
            title: 'Work continues',
            updatedAt: LATER,
            url: 'https://github.com/fixture/repo/pull/42',
          },
        ],
      }),
    );
    await run(
      recordWorkFactRun({
        dbPath,
        disabled: false,
        failed: 0,
        machineId: MACHINE,
        message: null,
        observed: 1,
        ranAt: new Date(LATER),
        sourceId: 'github.pull-requests',
      }),
    );
    expect(threadSnapshot(dbPath)).toEqual(before);
  });

  test('stored corruption fails visibly rather than disappearing from reads', async () => {
    const dbPath = await createStore();
    const threadId = await create(dbPath);
    const db = new Database(dbPath);
    db.query('UPDATE work_threads SET title = ? WHERE thread_id = ?').run('', threadId);
    db.close();
    const result = await Effect.runPromise(Effect.result(queryWorkThreadById({ dbPath, threadId })));
    expect(result._tag).toBe('Failure');
    if (result._tag === 'Failure') {
      expect(result.failure.reason).toBe('corrupt');
    }
  });

  test('readers do not create missing thread tables', async () => {
    const dbPath = await createStore();
    const db = new Database(dbPath);
    db.exec(
      'DROP TABLE work_thread_commands; DROP TABLE work_thread_events; DROP TABLE work_thread_links; DROP TABLE work_threads',
    );
    db.close();
    const result = await Effect.runPromise(Effect.result(countWorkThreads({ dbPath })));
    expect(result._tag).toBe('Failure');
    if (result._tag === 'Failure') {
      expect(result.failure.reason).toBe('schema-too-old');
    }
    const reopened = new Database(dbPath, { readonly: true });
    expect(reopened.query("SELECT name FROM sqlite_schema WHERE name = 'work_threads'").get()).toBeNull();
    reopened.close();
  });
});

const waitAt = (minute: number) => parseCanonicalInstant(new Date(Date.parse(NOW) + minute * 60_000).toISOString());
const waitPullRequest = (overrides: Partial<PullRequestObservation> = {}): PullRequestObservation => ({
  accountLabel: null,
  baseRef: 'main',
  checksRollup: 'pending',
  draft: false,
  headRef: 'feature',
  host: 'GitHub.com',
  machineId: MACHINE,
  mergedAt: null,
  number: 42,
  observedAt: waitAt(20),
  outcome: 'observed',
  outcomeMessage: null,
  repository: 'Fixture/Repo',
  reviewDecision: 'REVIEW_REQUIRED',
  state: 'OPEN',
  title: 'Change',
  updatedAt: waitAt(15),
  url: 'https://github.com/Fixture/Repo/pull/42',
  ...overrides,
});
const waitJira = (overrides: Partial<JiraIssueObservation> = {}): JiraIssueObservation => ({
  assigneeLabel: null,
  commentCount: 0,
  comments: [],
  key: 'ABC-42',
  machineId: MACHINE,
  observedAt: waitAt(20),
  outcome: 'observed',
  outcomeMessage: null,
  parentKey: null,
  sprint: null,
  status: 'Open',
  statusCategory: 'todo',
  summary: 'Change',
  updatedAt: waitAt(15),
  ...overrides,
});
const createWaiting = async (
  dbPath: string,
  kind: 'pull-request-review' | 'jira-update' = 'pull-request-review',
  key = PR,
) => {
  const threadId = await create(dbPath, {
    links: [{ kind: kind === 'jira-update' ? 'jira-issue' : 'pull-request', key }],
  });
  await command(
    dbPath,
    follow(threadId, 1, 'waiting', {
      waitingFor: 'External response',
      waitingOn: { kind, linkKey: key, since: waitAt(10) },
    }),
    waitAt(10),
  );
  return threadId;
};
const captureWaits = (
  dbPath: string,
  kind: 'pull-request-review' | 'jira-update' = 'pull-request-review',
  linkKeys = [PR],
) => run(queryWorkThreadWaitCandidates({ dbPath, machineId: MACHINE, kind, linkKeys }));

describe('work thread waits', () => {
  test.each(['APPROVED', 'CHANGES_REQUESTED'])(
    'satisfies a proven %s review once and records its source time',
    async (reviewDecision) => {
      const dbPath = await createStore();
      const threadId = await createWaiting(dbPath, 'pull-request-review', 'github.com/Fixture/Repo#42');
      await run(importPullRequestObservations({ dbPath, observations: [waitPullRequest()] }));
      const { candidates } = await captureWaits(dbPath);
      expect(candidates).toHaveLength(1);
      const generations = await run(queryUsageStoreGenerations({ dbPath }));
      const observation = waitPullRequest({ reviewDecision, observedAt: LATER, updatedAt: waitAt(40) });
      // Unstored provider payloads are not durable evidence.
      expect(
        await run(
          applyWorkThreadWaitObservations({
            dbPath,
            machineId: MACHINE,
            now: LATER,
            candidates,
            pullRequests: [observation],
          }),
        ),
      ).toMatchObject({ satisfied: 0 });
      await run(importPullRequestObservations({ dbPath, observations: [observation] }));
      expect(
        await run(
          applyWorkThreadWaitObservations({
            dbPath,
            machineId: MACHINE,
            now: LATER,
            candidates,
            pullRequests: [observation],
          }),
        ),
      ).toEqual({ satisfied: 1, unchanged: 0, unproven: 0 });
      expect(await run(queryWorkThreadById({ dbPath, threadId }))).toMatchObject({
        followState: 'following',
        followRevision: 3,
        waitingOn: null,
        waitingFor: null,
      });
      const events = (await run(queryWorkThreadEvents({ dbPath, threadId }))).events;
      expect(events.filter(({ kind }) => kind === 'wait-satisfied')).toMatchObject([
        {
          fromState: 'waiting',
          toState: 'following',
          linkKey: PR,
          reason: `Pull request review ${reviewDecision}; source updated at ${waitAt(40)}; previous REVIEW_REQUIRED observed at ${waitAt(20)}`,
        },
      ]);
      expect(
        await run(
          applyWorkThreadWaitObservations({
            dbPath,
            machineId: MACHINE,
            now: waitAt(90),
            candidates,
            pullRequests: [observation],
          }),
        ),
      ).toEqual({ satisfied: 0, unchanged: 1, unproven: 0 });
      expect((await captureWaits(dbPath)).candidates).toHaveLength(0);
      expect((await run(queryWorkThreadEvents({ dbPath, threadId }))).events).toEqual(events);
      expect(await run(queryUsageStoreGenerations({ dbPath }))).toEqual(generations);
    },
  );

  test('satisfies a merge by its explicit date without a review baseline', async () => {
    const dbPath = await createStore();
    const threadId = await createWaiting(dbPath);
    const { candidates } = await captureWaits(dbPath);
    const observation = waitPullRequest({ observedAt: LATER, updatedAt: LATER, mergedAt: waitAt(30), state: 'MERGED' });
    await run(importPullRequestObservations({ dbPath, observations: [observation] }));
    expect(
      await run(
        applyWorkThreadWaitObservations({
          dbPath,
          machineId: MACHINE,
          now: LATER,
          candidates,
          pullRequests: [observation],
        }),
      ),
    ).toMatchObject({ satisfied: 1 });
    expect((await run(queryWorkThreadEvents({ dbPath, threadId }))).events.at(-1)?.reason).toBe(
      `Pull request MERGED at ${waitAt(30)}`,
    );
  });

  test.each(['following', 'done', 'waiting', 'relinked'] as const)(
    'does not overwrite an operator change to %s',
    async (move) => {
      const dbPath = await createStore();
      const threadId = await createWaiting(dbPath);
      await run(importPullRequestObservations({ dbPath, observations: [waitPullRequest()] }));
      const { candidates } = await captureWaits(dbPath);
      if (move === 'relinked') {
        const [link] = await run(queryWorkThreadLinks({ dbPath, threadIds: [threadId] }));
        await command(
          dbPath,
          { commandId: randomUUID(), op: 'detach-link', threadId, linkId: link!.linkId },
          waitAt(25),
        );
        await command(
          dbPath,
          { commandId: randomUUID(), op: 'link', threadId, key: PR, kind: 'pull-request' },
          waitAt(26),
        );
      } else {
        await command(dbPath, follow(threadId, 2, move === 'waiting' ? 'following' : move), waitAt(25));
        if (move === 'waiting') {
          await command(
            dbPath,
            follow(threadId, 3, 'waiting', {
              waitingFor: 'New wait',
              waitingOn: { kind: 'pull-request-review', linkKey: PR, since: waitAt(10) },
            }),
            waitAt(26),
          );
        }
      }
      const before = threadSnapshot(dbPath);
      const observation = waitPullRequest({ reviewDecision: 'APPROVED', observedAt: LATER, updatedAt: waitAt(40) });
      await run(importPullRequestObservations({ dbPath, observations: [observation] }));
      expect(
        await run(
          applyWorkThreadWaitObservations({
            dbPath,
            machineId: MACHINE,
            now: LATER,
            candidates,
            pullRequests: [observation],
          }),
        ),
      ).toMatchObject({ satisfied: 0 });
      expect(threadSnapshot(dbPath)).toEqual(before);
      if (move === 'done') {
        expect((await captureWaits(dbPath)).candidates).toHaveLength(0);
      }
    },
  );

  test.each(['older', 'equal', 'comment', 'ci', 'agent-review', 'future', 'old-baseline', 'no-baseline'] as const)(
    'leaves %s review evidence waiting',
    async (scenario) => {
      const dbPath = await createStore();
      const threadId = await createWaiting(dbPath);
      if (scenario !== 'no-baseline') {
        await run(
          importPullRequestObservations({
            dbPath,
            observations: [
              waitPullRequest({
                reviewDecision: scenario === 'comment' ? 'APPROVED' : 'REVIEW_REQUIRED',
                observedAt: scenario === 'old-baseline' ? waitAt(5) : waitAt(20),
                updatedAt: scenario === 'old-baseline' ? waitAt(4) : waitAt(15),
              }),
            ],
          }),
        );
      }
      const { candidates } = await captureWaits(dbPath);
      let updatedAt = waitAt(40);
      if (scenario === 'older') {
        updatedAt = waitAt(9);
      }
      if (scenario === 'equal') {
        updatedAt = waitAt(10);
      }
      const observation = waitPullRequest({
        observedAt: scenario === 'future' ? waitAt(90) : LATER,
        updatedAt,
        reviewDecision: scenario === 'ci' || scenario === 'agent-review' ? 'REVIEW_REQUIRED' : 'APPROVED',
        checksRollup: 'success',
      });
      await run(importPullRequestObservations({ dbPath, observations: [observation] }));
      const result = await run(
        applyWorkThreadWaitObservations({
          dbPath,
          machineId: MACHINE,
          now: LATER,
          candidates,
          pullRequests: [observation],
        }),
      );
      expect(result.satisfied).toBe(0);
      expect(result.unproven).toBe(
        scenario === 'old-baseline' || scenario === 'no-baseline' || scenario === 'comment' ? 1 : 0,
      );
      expect((await run(queryWorkThreadById({ dbPath, threadId })))?.followState).toBe('waiting');
      expect(
        (await run(queryWorkThreadEvents({ dbPath, threadId }))).events.some(({ kind }) => kind === 'wait-satisfied'),
      ).toBe(false);
    },
  );

  test('uses Jira status transitions proved after the wait, never just a newer update or another site', async () => {
    const dbPath = await createStore();
    const threadId = await createWaiting(dbPath, 'jira-update', 'jira:default/ABC-42');
    const anotherSite = await createWaiting(dbPath, 'jira-update', 'jira:other/ABC-42');
    await run(importJiraIssueObservations({ dbPath, observations: [waitJira()] }));
    let captured = await captureWaits(dbPath, 'jira-update', ['jira:default/ABC-42', 'jira:other/ABC-42']);
    const comment = waitJira({ observedAt: waitAt(30), updatedAt: waitAt(25), commentCount: 1 });
    await run(importJiraIssueObservations({ dbPath, observations: [comment] }));
    expect(
      await run(
        applyWorkThreadWaitObservations({
          dbPath,
          machineId: MACHINE,
          now: waitAt(30),
          candidates: captured.candidates,
          jiraIssues: [comment],
        }),
      ),
    ).toMatchObject({ satisfied: 0 });
    captured = await captureWaits(dbPath, 'jira-update', ['jira:default/ABC-42', 'jira:other/ABC-42']);
    const changed = waitJira({
      observedAt: LATER,
      updatedAt: waitAt(40),
      status: 'In Progress',
      statusCategory: 'in-progress',
    });
    await run(importJiraIssueObservations({ dbPath, observations: [changed] }));
    expect(
      await run(
        applyWorkThreadWaitObservations({
          dbPath,
          machineId: MACHINE,
          now: LATER,
          candidates: captured.candidates,
          jiraIssues: [changed],
        }),
      ),
    ).toMatchObject({ satisfied: 1 });
    expect((await run(queryWorkThreadById({ dbPath, threadId })))?.followState).toBe('following');
    expect((await run(queryWorkThreadById({ dbPath, threadId: anotherSite })))?.followState).toBe('waiting');
    expect((await run(queryWorkThreadEvents({ dbPath, threadId }))).events.at(-1)?.reason).toBe(
      `Jira status Open -> In Progress; source updated at ${waitAt(40)}; previous observed at ${waitAt(30)}`,
    );
  });

  test.each([true, false])(
    'leaves Jira without a usable baseline waiting (older baseline: %s)',
    async (oldBaseline) => {
      const dbPath = await createStore();
      const threadId = await createWaiting(dbPath, 'jira-update', 'jira:default/ABC-42');
      if (oldBaseline) {
        await run(
          importJiraIssueObservations({
            dbPath,
            observations: [waitJira({ observedAt: waitAt(5), updatedAt: waitAt(4) })],
          }),
        );
      }
      const { candidates } = await captureWaits(dbPath, 'jira-update', ['jira:default/ABC-42']);
      const observation = waitJira({
        observedAt: LATER,
        updatedAt: waitAt(40),
        status: 'Done',
        statusCategory: 'done',
      });
      await run(importJiraIssueObservations({ dbPath, observations: [observation] }));
      expect(
        await run(
          applyWorkThreadWaitObservations({
            dbPath,
            machineId: MACHINE,
            now: LATER,
            candidates,
            jiraIssues: [observation],
          }),
        ),
      ).toEqual({ satisfied: 0, unchanged: 1, unproven: 1 });
      expect((await run(queryWorkThreadById({ dbPath, threadId })))?.followState).toBe('waiting');
    },
  );
});

describe('work thread wait recovery', () => {
  test.each(['review', 'merge', 'jira'] as const)(
    'accepts a %s change during a provider read, before apply time',
    async (kind) => {
      const dbPath = await createStore();
      const jira = kind === 'jira';
      const threadId = await createWaiting(
        dbPath,
        jira ? 'jira-update' : 'pull-request-review',
        jira ? 'jira:default/ABC-42' : PR,
      );
      if (jira) {
        await run(importJiraIssueObservations({ dbPath, observations: [waitJira()] }));
      } else {
        await run(importPullRequestObservations({ dbPath, observations: [waitPullRequest()] }));
      }
      const { candidates } = await captureWaits(dbPath, jira ? 'jira-update' : 'pull-request-review', [
        jira ? 'jira:default/ABC-42' : PR,
      ]);
      const pullRequests = jira
        ? []
        : [
            waitPullRequest({
              observedAt: waitAt(30),
              updatedAt: waitAt(31),
              reviewDecision: 'APPROVED',
              state: kind === 'merge' ? 'MERGED' : 'OPEN',
              mergedAt: kind === 'merge' ? waitAt(31) : null,
            }),
          ];
      const jiraIssues = jira
        ? [waitJira({ observedAt: waitAt(30), updatedAt: waitAt(31), status: 'Done', statusCategory: 'done' })]
        : [];
      await run(importPullRequestObservations({ dbPath, observations: pullRequests }));
      await run(importJiraIssueObservations({ dbPath, observations: jiraIssues }));
      expect(
        await run(
          applyWorkThreadWaitObservations({
            dbPath,
            machineId: MACHINE,
            now: waitAt(32),
            candidates,
            pullRequests,
            jiraIssues,
          }),
        ),
      ).toMatchObject({ satisfied: 1 });
      expect((await run(queryWorkThreadById({ dbPath, threadId })))?.followState).toBe('following');
      expect((await run(queryWorkThreadEvents({ dbPath, threadId }))).events.at(-1)?.reason).toContain(waitAt(31));
    },
  );

  test.each(['review', 'jira'] as const)(
    'recovers a stored %s transition after interrupted apply without duplicating its event',
    async (kind) => {
      const dbPath = await createStore();
      const jira = kind === 'jira';
      const threadId = await createWaiting(
        dbPath,
        jira ? 'jira-update' : 'pull-request-review',
        jira ? 'jira:default/ABC-42' : PR,
      );
      const approved = waitPullRequest({ observedAt: waitAt(30), updatedAt: waitAt(25), reviewDecision: 'APPROVED' });
      const changed = waitJira({
        observedAt: waitAt(30),
        updatedAt: waitAt(25),
        status: 'Done',
        statusCategory: 'done',
      });
      if (jira) {
        await run(importJiraIssueObservations({ dbPath, observations: [waitJira(), changed] }));
      } else {
        await run(importPullRequestObservations({ dbPath, observations: [waitPullRequest(), approved] }));
      }
      // A new capture after a restart still includes the successful baseline and transition.
      const { candidates } = await captureWaits(dbPath, jira ? 'jira-update' : 'pull-request-review', [
        jira ? 'jira:default/ABC-42' : PR,
      ]);
      const pullRequests = jira ? [] : [{ ...approved, observedAt: waitAt(40) }];
      const jiraIssues = jira ? [{ ...changed, observedAt: waitAt(40) }] : [];
      await run(importPullRequestObservations({ dbPath, observations: pullRequests }));
      await run(importJiraIssueObservations({ dbPath, observations: jiraIssues }));
      expect(
        await run(
          applyWorkThreadWaitObservations({
            dbPath,
            machineId: MACHINE,
            now: waitAt(40),
            candidates,
            pullRequests,
            jiraIssues,
          }),
        ),
      ).toMatchObject({ satisfied: 1 });
      expect(
        await run(
          applyWorkThreadWaitObservations({
            dbPath,
            machineId: MACHINE,
            now: waitAt(41),
            candidates,
            pullRequests,
            jiraIssues,
          }),
        ),
      ).toMatchObject({ satisfied: 0 });
      expect(
        (await run(queryWorkThreadEvents({ dbPath, threadId }))).events.filter(
          ({ kind: eventKind }) => eventKind === 'wait-satisfied',
        ),
      ).toHaveLength(1);
    },
  );

  test('missing native review decision never establishes a baseline, and its diagnostic survives a repeated poll', async () => {
    const dbPath = await createStore();
    const threadId = await createWaiting(dbPath);
    await run(importPullRequestObservations({ dbPath, observations: [waitPullRequest({ reviewDecision: null })] }));
    for (const minute of [30, 40]) {
      const { candidates } = await captureWaits(dbPath);
      const observation = waitPullRequest({
        reviewDecision: 'APPROVED',
        observedAt: waitAt(minute),
        updatedAt: waitAt(25),
      });
      await run(importPullRequestObservations({ dbPath, observations: [observation] }));
      expect(
        await run(
          applyWorkThreadWaitObservations({
            dbPath,
            machineId: MACHINE,
            now: waitAt(minute),
            candidates,
            pullRequests: [observation],
          }),
        ),
      ).toEqual({ satisfied: 0, unchanged: 1, unproven: 1 });
    }
    expect((await run(queryWorkThreadById({ dbPath, threadId })))?.followState).toBe('waiting');
  });

  test('a merged PR remains eligible until all bounded waiting candidates have been satisfied', async () => {
    const dbPath = await createStore();
    const template = await createWaiting(dbPath);
    const db = new Database(dbPath);
    try {
      db.transaction(() => {
        for (let index = 0; index < 500; index++) {
          const id = randomUUID();
          db.query(
            'INSERT INTO work_threads SELECT ?,machine_id,title,objective,project_label,intent,origin,origin_key,follow_state,follow_revision,waiting_for,waiting_on_json,done_at,done_reason,note,created_at,updated_at,last_activity_at FROM work_threads WHERE thread_id = ?',
          ).run(id, template);
          db.query(`INSERT INTO work_thread_links VALUES (?,?,'pull-request',?,'user',?,NULL)`).run(
            randomUUID(),
            id,
            PR,
            NOW,
          );
        }
      })();
    } finally {
      db.close();
    }
    const merged = waitPullRequest({
      history: { complete: true, items: [] },
      observedAt: waitAt(30),
      updatedAt: waitAt(25),
      mergedAt: waitAt(25),
      state: 'MERGED',
    });
    await run(importPullRequestObservations({ dbPath, observations: [merged] }));
    const eligible = () =>
      run(
        queryActiveWorkThreadLinks({
          dbPath,
          machineId: MACHINE,
          kind: 'pull-request',
          excludeObservedMerged: true,
          limit: 40,
        }),
      );
    expect((await eligible()).links).toHaveLength(1);
    const first = await captureWaits(dbPath);
    expect(first.truncated).toBe(true);
    expect(first.candidates).toHaveLength(500);
    expect(
      await run(
        applyWorkThreadWaitObservations({ dbPath, machineId: MACHINE, now: waitAt(40), candidates: first.candidates }),
      ),
    ).toMatchObject({ satisfied: 500 });
    expect((await eligible()).links).toHaveLength(1);
    const second = await captureWaits(dbPath);
    expect(second.truncated).toBe(false);
    expect(second.candidates).toHaveLength(1);
    expect(
      await run(
        applyWorkThreadWaitObservations({ dbPath, machineId: MACHINE, now: waitAt(41), candidates: second.candidates }),
      ),
    ).toMatchObject({ satisfied: 1 });
    expect((await eligible()).links).toHaveLength(0);
    const final = new Database(dbPath, { readonly: true });
    try {
      expect(
        final
          .query(
            `SELECT COUNT(*) AS count FROM work_thread_events WHERE json_extract(event_json, '$.kind') = 'wait-satisfied'`,
          )
          .get(),
      ).toEqual({ count: 501 });
    } finally {
      final.close();
    }
    const oldMergeWait = await createWaiting(dbPath);
    await command(dbPath, follow(oldMergeWait, 2, 'following'), waitAt(40));
    await command(
      dbPath,
      follow(oldMergeWait, 3, 'waiting', {
        waitingOn: { kind: 'pull-request-review', linkKey: PR, since: waitAt(40) },
      }),
      waitAt(40),
    );
    expect((await eligible()).links).toHaveLength(0);
  });
});

describe('first PR reconciles a proven session task atomically', () => {
  const nativeSession = `session:${MACHINE}/claude/native`;
  const declaration = (pullRequestKey = PR, sessionKey = nativeSession) => ({
    pullRequestKey,
    sessionKey,
    provenance: 'session-pr-link' as const,
  });
  const reconcile = (dbPath: string, declarations = [declaration()], seeds = [seed()]) =>
    run(seedWorkThreads({ dbPath, machineId: MACHINE, now: LATER, declarations, seeds }));

  test('preserves personal fields, notes, event history and Done through repeated concurrent writers', async () => {
    const dbPath = await createStore();
    const threadId = await create(dbPath, {
      title: 'My analysis',
      intent: 'analysis',
      links: [{ kind: 'session', key: nativeSession }],
    });
    await command(dbPath, { op: 'set-note', commandId: randomUUID(), threadId, note: 'Keep the decision context' });
    await command(dbPath, follow(threadId, 1, 'done', { reason: 'Ended voluntarily' }));
    const before = await run(queryWorkThreadById({ dbPath, threadId }));
    if (before === null) {
      throw new Error('Missing followed task fixture');
    }
    const history = (await run(queryWorkThreadEvents({ dbPath, threadId }))).events;
    await Promise.all([reconcile(dbPath), reconcile(dbPath), reconcile(dbPath)]);
    expect(await run(countWorkThreads({ dbPath }))).toEqual({ open: 0, done: 1 });
    expect(await run(queryWorkThreadById({ dbPath, threadId }))).toEqual({ ...before, updatedAt: LATER });
    const events = (await run(queryWorkThreadEvents({ dbPath, threadId }))).events;
    expect(events.slice(0, history.length)).toEqual([...history]);
    expect(events.filter((event) => event.kind === 'link-added')).toHaveLength(1);
    expect((await run(queryWorkThreadLinks({ dbPath, threadIds: [threadId] }))).map((link) => link.key).sort()).toEqual(
      [PR, nativeSession].sort(),
    );
  });

  test('two proven PR declarations enrich the same task independently of batch ordering and replay', async () => {
    for (const reverse of [false, true]) {
      const dbPath = await createStore();
      const threadId = await create(dbPath, { links: [{ kind: 'session', key: nativeSession }] });
      const seeds = [seed(), seed({ originKey: 'github.com/fixture/repo#43' })];
      const declarations = [declaration(), declaration('github.com/fixture/repo#43')];
      if (reverse) {
        seeds.reverse();
        declarations.reverse();
      }
      await reconcile(dbPath, declarations, seeds);
      const before = threadSnapshot(dbPath);
      await reconcile(dbPath, declarations.toReversed(), seeds.toReversed());
      expect(threadSnapshot(dbPath)).toEqual(before);
      expect(await run(countWorkThreads({ dbPath }))).toEqual({ open: 1, done: 0 });
      expect(await run(queryWorkThreadLinks({ dbPath, threadIds: [threadId] }))).toHaveLength(3);
    }
  });

  test('ambiguous session membership preserves intentionally distinct tasks and discovers independently', async () => {
    const dbPath = await createStore();
    const ids = await Promise.all([
      create(dbPath, { title: 'Analysis', links: [{ kind: 'session', key: nativeSession }] }),
      create(dbPath, { title: 'Implementation', links: [{ kind: 'session', key: nativeSession }] }),
    ]);
    expect(await reconcile(dbPath)).toEqual({ created: 1, existing: 0, uncertain: 1 });
    expect(await run(countWorkThreads({ dbPath }))).toEqual({ open: 3, done: 0 });
    expect(
      (await run(queryWorkThreadLinks({ dbPath, threadIds: ids }))).some((link) => link.kind === 'pull-request'),
    ).toBe(false);
  });

  test('weak, foreign-harness and unrelated repository declarations cannot assign identity', async () => {
    for (const mode of ['weak', 'harness', 'repository'] as const) {
      const dbPath = await createStore();
      const threadId = await create(dbPath, { links: [{ kind: 'session', key: nativeSession }] });
      const evidence =
        mode === 'weak'
          ? { pullRequestKey: PR, sessionKey: nativeSession }
          : declaration(
              mode === 'repository' ? 'github.com/different/repo#42' : PR,
              mode === 'harness' ? `session:${MACHINE}/codex/native` : nativeSession,
            );
      await run(seedWorkThreads({ dbPath, machineId: MACHINE, now: LATER, seeds: [seed()], declarations: [evidence] }));
      expect(await run(countWorkThreads({ dbPath }))).toEqual({ open: 2, done: 0 });
      expect(await run(queryWorkThreadLinks({ dbPath, threadIds: [threadId] }))).toHaveLength(1);
    }
  });

  test('does not cross machines or revive detached session or PR links', async () => {
    for (const mode of ['machine', 'session', 'pull-request'] as const) {
      const dbPath = await createStore();
      const threadId = await create(dbPath, {
        links: [
          { kind: 'session', key: mode === 'machine' ? 'session:foreign/claude/native' : nativeSession },
          ...(mode === 'pull-request' ? [{ kind: 'pull-request' as const, key: PR }] : []),
        ],
      });
      if (mode !== 'machine') {
        const link = (await run(queryWorkThreadLinks({ dbPath, threadIds: [threadId] }))).find(
          (item) => item.kind === mode,
        );
        if (!link) {
          throw new Error('Fixture link missing');
        }
        await command(dbPath, { op: 'detach-link', commandId: randomUUID(), threadId, linkId: link.linkId });
      }
      const before = await run(queryWorkThreadLinks({ dbPath, threadIds: [threadId] }));
      await reconcile(dbPath);
      expect(await run(queryWorkThreadLinks({ dbPath, threadIds: [threadId] }))).toEqual(before);
    }
  });

  test('an existing PR task and a session task are never silently merged; explicit multi-associations remain', async () => {
    const dbPath = await createStore();
    const first = await create(dbPath, { links: [{ kind: 'session', key: nativeSession }] });
    const second = await create(dbPath, { links: [{ kind: 'pull-request', key: PR }] });
    await reconcile(dbPath);
    expect(await run(countWorkThreads({ dbPath }))).toEqual({ open: 2, done: 0 });
    expect((await run(queryWorkThreadLinks({ dbPath, threadIds: [first] }))).some((link) => link.key === PR)).toBe(
      false,
    );
    await command(dbPath, { op: 'link', commandId: randomUUID(), threadId: first, kind: 'pull-request', key: PR });
    await reconcile(dbPath);
    expect(
      (await run(queryWorkThreadLinks({ dbPath, threadIds: [first, second] }))).filter((link) => link.key === PR),
    ).toHaveLength(2);
  });

  test('partial declaration coverage cannot establish uniqueness', async () => {
    const dbPath = await createStore();
    const threadId = await create(dbPath, { links: [{ kind: 'session', key: nativeSession }] });
    expect(
      await run(
        seedWorkThreads({
          dbPath,
          machineId: MACHINE,
          now: LATER,
          seeds: [seed()],
          declarations: [declaration()],
          declarationsTruncated: true,
        }),
      ),
    ).toEqual({ created: 1, existing: 0, uncertain: 1 });
    expect(await run(queryWorkThreadLinks({ dbPath, threadIds: [threadId] }))).toHaveLength(1);
  });
});

test('first PR batch cannot exceed task link capacity or pick one declaration by input order', async () => {
  for (const reversed of [false, true]) {
    const dbPath = await createStore();
    const sessionKey = `session:${MACHINE}/claude/native`;
    const threadId = await create(dbPath, {
      links: Array.from({ length: WORK_THREAD_BOUNDS.maxLinksPerThread - 1 }, (_, index) => ({
        kind: 'session',
        key: index === 0 ? sessionKey : `session:${MACHINE}/claude/other-${index}`,
      })),
    });
    const seeds = [seed(), seed({ originKey: 'github.com/fixture/repo#43' })];
    if (reversed) {
      seeds.reverse();
    }
    expect(
      await run(
        seedWorkThreads({
          dbPath,
          machineId: MACHINE,
          now: LATER,
          seeds,
          declarations: seeds.map((item) => ({
            pullRequestKey: item.originKey,
            sessionKey,
            provenance: 'session-pr-link',
          })),
        }),
      ),
    ).toEqual({ created: 2, existing: 0, uncertain: 2 });
    expect(await run(queryWorkThreadLinks({ dbPath, threadIds: [threadId] }))).toHaveLength(
      WORK_THREAD_BOUNDS.maxLinksPerThread - 1,
    );
  }
});

test('observation-only PRs enrich a proven task but never create an unsolicited task', async () => {
  const dbPath = await createStore();
  const input = { dbPath, machineId: MACHINE, now: LATER, seeds: [], observedPullRequestKeys: [PR], declarations: [] };
  expect(await run(seedWorkThreads(input))).toEqual({ created: 0, existing: 0, uncertain: 0 });
  expect(await run(countWorkThreads({ dbPath }))).toEqual({ open: 0, done: 0 });
  const sessionKey = `session:${MACHINE}/claude/native`;
  const threadId = await create(dbPath, { links: [{ kind: 'session', key: sessionKey }] });
  const declarations = [{ pullRequestKey: PR, sessionKey, provenance: 'session-pr-link' as const }];
  expect(await run(seedWorkThreads({ ...input, declarations }))).toEqual({ created: 0, existing: 1, uncertain: 0 });
  const before = threadSnapshot(dbPath);
  await run(seedWorkThreads({ ...input, declarations }));
  expect(threadSnapshot(dbPath)).toEqual(before);
  expect(await run(queryWorkThreadLinks({ dbPath, threadIds: [threadId] }))).toHaveLength(2);
});

describe('ticket routing and the Jira intake', () => {
  const authored = (number: number, ticket: string | null = 'SHOP-7'): WorkThreadSeed => ({
    ...seed({ intent: 'change', originKey: `github.com/fixture/repo#${number}`, title: `PR ${number}` }),
    routingJiraKey: ticket === null ? null : `jira:default/${ticket}`,
  });
  const observePullRequest = (dbPath: string, number: number, headRef: string) =>
    run(
      importPullRequestObservations({
        dbPath,
        observations: [
          {
            accountLabel: null,
            baseRef: 'main',
            checksRollup: 'success',
            draft: false,
            headRef,
            host: 'github.com',
            machineId: MACHINE,
            mergedAt: null,
            number,
            observedAt: NOW,
            outcome: 'observed',
            outcomeMessage: null,
            repository: 'fixture/repo',
            reviewDecision: null,
            state: 'OPEN',
            title: `PR ${number}`,
            updatedAt: NOW,
            url: `https://github.com/fixture/repo/pull/${number}`,
          },
        ],
      }),
    );
  const linksOf = async (dbPath: string) => {
    const { rows } = await page(dbPath);
    const links = await run(queryWorkThreadLinks({ dbPath, threadIds: rows.map((row) => row.thread.threadId) }));
    return rows.map((row) =>
      links
        .filter((link) => link.threadId === row.thread.threadId && link.detachedAt === null)
        .map((link) => link.key)
        .toSorted(),
    );
  };
  const intake = async (dbPath: string) =>
    (await run(queryJiraIntake({ dbPath, machineId: MACHINE, limit: 50 }))).items.map((item) => item.key);

  test('authored PRs naming one ticket share one task, which records the ticket and the evidence', async () => {
    const dbPath = await createStore();
    expect(
      await run(seedWorkThreads({ dbPath, machineId: MACHINE, now: NOW, seeds: [authored(1), authored(2)] })),
    ).toEqual({ created: 1, existing: 1, uncertain: 0 });
    expect(await linksOf(dbPath)).toEqual([
      ['github.com/fixture/repo#1', 'github.com/fixture/repo#2', 'jira:default/SHOP-7'],
    ]);
    const [row] = (await page(dbPath)).rows;
    const events = (await run(queryWorkThreadEvents({ dbPath, threadIds: [row?.thread.threadId ?? ''] }))).events;
    expect(events.filter((event) => event.kind === 'link-added').map((event) => event.reason)).toEqual([
      'Head branch names SHOP-7',
      'Head branch names SHOP-7',
    ]);
  });

  test('a PR joins the task that follows its ticket by origin or through an earlier branch', async () => {
    const dbPath = await createStore();
    await run(
      seedWorkThreads({
        dbPath,
        machineId: MACHINE,
        now: NOW,
        seeds: [seed({ intent: null, linkKind: 'jira-issue', origin: 'jira-issue', originKey: 'jira:default/SHOP-7' })],
      }),
    );
    await run(seedWorkThreads({ dbPath, machineId: MACHINE, now: NOW, seeds: [authored(1)] }));
    expect(await linksOf(dbPath)).toEqual([['github.com/fixture/repo#1', 'jira:default/SHOP-7']]);

    const branchOnly = await createStore();
    await run(seedWorkThreads({ dbPath: branchOnly, machineId: MACHINE, now: NOW, seeds: [authored(1, null)] }));
    await observePullRequest(branchOnly, 1, 'fix/SHOP-7/first');
    await run(seedWorkThreads({ dbPath: branchOnly, machineId: MACHINE, now: NOW, seeds: [authored(2)] }));
    expect(await linksOf(branchOnly)).toEqual([['github.com/fixture/repo#1', 'github.com/fixture/repo#2']]);
  });

  test('several open followers, a Done follower or a review keep the new PR separate', async () => {
    const ambiguous = await createStore();
    await run(
      seedWorkThreads({
        dbPath: ambiguous,
        machineId: MACHINE,
        now: NOW,
        seeds: [authored(1, null), authored(2, null)],
      }),
    );
    await observePullRequest(ambiguous, 1, 'fix/SHOP-7/first');
    await observePullRequest(ambiguous, 2, 'fix/SHOP-7/second');
    await run(seedWorkThreads({ dbPath: ambiguous, machineId: MACHINE, now: NOW, seeds: [authored(3)] }));
    expect((await linksOf(ambiguous)).toSorted()).toEqual([
      ['github.com/fixture/repo#1'],
      ['github.com/fixture/repo#2'],
      ['github.com/fixture/repo#3'],
    ]);

    const done = await createStore();
    const doneId = await create(done, { links: [{ kind: 'jira-issue', key: 'jira:default/SHOP-7' }] });
    await command(done, follow(doneId, 1, 'done'));
    await run(seedWorkThreads({ dbPath: done, machineId: MACHINE, now: NOW, seeds: [authored(1)] }));
    expect(await linksOf(done)).toEqual([['github.com/fixture/repo#1']]);

    const review = await createStore();
    await create(review, { links: [{ kind: 'jira-issue', key: 'jira:default/SHOP-7' }] });
    await run(
      seedWorkThreads({
        dbPath: review,
        machineId: MACHINE,
        now: NOW,
        seeds: [{ ...authored(1, null), intent: 'review' }],
      }),
    );
    expect(await run(countWorkThreads({ dbPath: review }))).toEqual({ done: 0, open: 2 });
  });

  test('a detached ticket link vetoes routing to that task', async () => {
    const dbPath = await createStore();
    const threadId = await create(dbPath, { links: [{ kind: 'jira-issue', key: 'jira:default/SHOP-7' }] });
    const [link] = await run(queryWorkThreadLinks({ dbPath, threadIds: [threadId] }));
    await command(dbPath, { commandId: randomUUID(), op: 'detach-link', threadId, linkId: link?.linkId ?? '' });
    await run(seedWorkThreads({ dbPath, machineId: MACHINE, now: NOW, seeds: [authored(1)] }));
    expect(await run(countWorkThreads({ dbPath }))).toEqual({ done: 0, open: 2 });
  });

  test('assigned issues wait in the intake until followed, attached, dismissed or unassigned', async () => {
    const dbPath = await createStore();
    const record = (keys: readonly string[], complete = true) =>
      run(recordJiraIntake({ complete, dbPath, keys, machineId: MACHINE, now: NOW }));
    expect(await record(['SHOP-1', 'SHOP-2', 'SHOP-3', 'SHOP-7'])).toBe(4);
    await run(seedWorkThreads({ dbPath, machineId: MACHINE, now: NOW, seeds: [authored(1)] }));
    await create(dbPath, { links: [{ kind: 'jira-issue', key: 'jira:default/SHOP-1' }] });
    expect((await intake(dbPath)).toSorted()).toEqual(['jira:default/SHOP-2', 'jira:default/SHOP-3']);

    const dismiss = {
      commandId: randomUUID(),
      dismissed: true,
      key: 'jira:default/SHOP-2',
      op: 'dismiss-intake',
    } as const;
    const decide = (input: WorkThreadCommand) =>
      run(applyWorkThreadCommand({ command: input, dbPath, machineId: MACHINE, now: NOW }));
    expect(await decide(dismiss)).toEqual({ applied: true, followRevision: 1, ok: true, threadId: null });
    expect(await decide(dismiss)).toEqual({ applied: false, followRevision: 1, ok: true, threadId: null });
    expect(await intake(dbPath)).toEqual(['jira:default/SHOP-3']);
    await record(['SHOP-1', 'SHOP-2', 'SHOP-3', 'SHOP-7']);
    expect(await intake(dbPath)).toEqual(['jira:default/SHOP-3']);
    await decide({ ...dismiss, commandId: randomUUID(), dismissed: false });
    expect((await intake(dbPath)).toSorted()).toEqual(['jira:default/SHOP-2', 'jira:default/SHOP-3']);

    await record(['SHOP-2'], false);
    expect((await intake(dbPath)).toSorted()).toEqual(['jira:default/SHOP-2', 'jira:default/SHOP-3']);
    await record(['SHOP-2']);
    expect(await intake(dbPath)).toEqual(['jira:default/SHOP-2']);
  });
});

describe('combined tasks (ADR 0080)', () => {
  const pullRequestSeed = (number: number): WorkThreadSeed => ({
    ...seed({ intent: 'change', originKey: `github.com/fixture/repo#${number}`, title: `PR ${number}` }),
    routingJiraKey: null,
  });
  const observeBranch = (dbPath: string, number: number, headRef: string) =>
    run(
      importPullRequestObservations({
        dbPath,
        observations: [
          {
            accountLabel: null,
            baseRef: 'main',
            checksRollup: 'success',
            draft: false,
            headRef,
            host: 'github.com',
            machineId: MACHINE,
            mergedAt: null,
            number,
            observedAt: NOW,
            outcome: 'observed',
            outcomeMessage: null,
            repository: 'fixture/repo',
            reviewDecision: null,
            state: 'OPEN',
            title: `PR ${number}`,
            updatedAt: NOW,
            url: `https://github.com/fixture/repo/pull/${number}`,
          },
        ],
      }),
    );
  /** A ticket task and two PR tasks naming it in their branches, as discovery left them. */
  const splitTicket = async () => {
    const dbPath = await createStore();
    await run(
      seedWorkThreads({
        dbPath,
        machineId: MACHINE,
        now: NOW,
        seeds: [
          seed({
            intent: null,
            linkKind: 'jira-issue',
            origin: 'jira-issue',
            originKey: 'jira:default/SHOP-7',
            // Discovery labels a ticket task with its Jira project, not where the work lands.
            projectLabel: 'SHOP',
            title: 'Ticket',
          }),
          pullRequestSeed(1),
          pullRequestSeed(2),
        ],
      }),
    );
    await observeBranch(dbPath, 1, 'fix/SHOP-7/first');
    await observeBranch(dbPath, 2, 'fix/SHOP-7/second');
    return { dbPath, suggestion: await preview(dbPath) };
  };
  const combineCommand = (suggestion: WorkThreadCombineSuggestionEntry): WorkThreadTaskCommand => ({
    commandId: randomUUID(),
    op: 'combine',
    participants: suggestion.participants.map(({ thread }) => ({
      expectedRevision: thread.followRevision,
      threadId: thread.threadId,
    })),
    threadId: suggestion.keptThreadId,
    ticketKey: suggestion.ticketKey,
  });

  const issue = { kind: 'jira-issue', key: 'jira:default/SHOP-7' } as const;

  const preview = async (dbPath: string) => {
    const { items } = await run(queryWorkThreadCombineSuggestions({ dbPath, machineId: MACHINE }));
    const [suggestion] = items;
    if (!suggestion) {
      throw new Error('Expected a combination suggestion');
    }
    return suggestion;
  };

  test('rechecks the actual membership and replays a recorded rejection after the group recovers', async () => {
    const { dbPath, suggestion } = await splitTicket();
    const prepared = combineCommand(suggestion);
    const joined = await create(dbPath, { links: [issue] });
    const before = threadSnapshot(dbPath, { includeCommands: false });
    const rejected = await command(dbPath, prepared);
    expect(rejected).toMatchObject({ ok: false, failure: 'stale-preview' });
    expect(threadSnapshot(dbPath, { includeCommands: false })).toEqual(before);
    expect(await command(dbPath, follow(joined, 1, 'done'))).toMatchObject({ ok: true });
    expect(await command(dbPath, prepared)).toEqual(rejected);
    expect(await command(dbPath, combineCommand(suggestion))).toMatchObject({ ok: true });
  });

  test.each([63, 64])('counts the shared ticket once alongside %i distinct sessions', async (count) => {
    const dbPath = await createStore();
    const links = Array.from({ length: count }, (_, index) => ({
      kind: 'session' as const,
      key: `${SESSION}-${index}`,
    }));
    const first = await create(dbPath, { title: 'First', links: [issue, ...links.slice(0, 32)] });
    const second = await create(dbPath, { title: 'Second', links: [issue, ...links.slice(32)] });
    const suggestion = await preview(dbPath);
    const [kept, other] = first.localeCompare(second) < 0 ? [first, second] : [second, first];
    expect(suggestion.keptThreadId).toBe(kept);
    expect(await command(dbPath, combineCommand({ ...suggestion, keptThreadId: other }))).toMatchObject({
      ok: false,
      failure: 'stale-preview',
      message: 'Another task now keeps this combination; review it again.',
    });
    if (count === 63) {
      expect(suggestion.blockers).toEqual([]);
      expect(await command(dbPath, combineCommand(suggestion))).toMatchObject({ ok: true, threadId: kept });
      await create(dbPath, { links: [issue] }, LATER);
      const existing = await preview(dbPath);
      expect(existing.blockers.toSorted()).toEqual([
        '“First” is already part of a combination.',
        '“Second” is already part of a combination.',
      ]);
      expect(await command(dbPath, combineCommand(existing))).toMatchObject({
        ok: false,
        failure: 'invalid-transition',
        message: existing.blockers.join(' '),
      });
    } else {
      expect(suggestion.blockers).toEqual(['Together they hold more than 64 links.']);
      expect(await command(dbPath, combineCommand(suggestion))).toMatchObject({
        ok: false,
        failure: 'invalid-transition',
        message: suggestion.blockers.join(' '),
      });
    }
  });

  test('rechecks cross-task vetoes after preview and caps explanations only in the preview', async () => {
    const dbPath = await createStore();
    const sessions = Array.from({ length: 13 }, (_, index) => ({
      kind: 'session' as const,
      key: `${SESSION}-${index}`,
    }));
    const first = await create(dbPath, { links: [issue, ...sessions] });
    await create(dbPath, { links: [issue, ...sessions] });
    const original = await preview(dbPath);
    expect(original.blockers).toEqual([]);
    for (const { key } of sessions) {
      expect(
        await command(dbPath, { commandId: randomUUID(), key, op: 'detach-session', threadId: first }),
      ).toMatchObject({ ok: true });
    }
    const blocked = await preview(dbPath);
    expect(blocked.blockers).toHaveLength(12);
    const before = threadSnapshot(dbPath, { includeCommands: false });
    const rejected = await command(dbPath, combineCommand(original));
    expect(threadSnapshot(dbPath, { includeCommands: false })).toEqual(before);
    if (rejected.ok) {
      throw new Error('The active links should conflict with the detached sessions');
    }
    expect(rejected.failure).toBe('invalid-transition');
    expect(rejected.message.startsWith(blocked.blockers.join(' '))).toBe(true);
    for (const { key } of sessions) {
      expect(rejected.message).toContain(`${key} is detached from one task but active on another.`);
    }
  }, 30_000);

  test('proposes the ticket task as kept, combines the group into one task and separates it again', async () => {
    const { dbPath, suggestion } = await splitTicket();
    expect(suggestion).toMatchObject({ blockers: [], ticketKey: 'jira:default/SHOP-7' });
    expect(suggestion.participants.map(({ thread }) => thread.title).toSorted()).toEqual(['PR 1', 'PR 2', 'Ticket']);
    const kept = suggestion.participants.find(({ thread }) => thread.threadId === suggestion.keptThreadId)?.thread;
    expect(kept?.title).toBe('Ticket');

    const combine = combineCommand(suggestion);
    const combined = await command(dbPath, combine);
    expect(combined).toMatchObject({ ok: true, threadId: suggestion.keptThreadId, followRevision: 2 });
    expect(await command(dbPath, combine)).toMatchObject({ ok: true, applied: false });
    expect((await page(dbPath)).rows.map((row) => row.thread.title)).toEqual(['Ticket']);
    expect(await run(countWorkThreads({ dbPath }))).toEqual({ done: 0, open: 1 });
    expect((await run(queryWorkThreadCombineSuggestions({ dbPath, machineId: MACHINE }))).items).toEqual([]);
    const combinations = await run(queryWorkThreadCombinations({ dbPath, threadIds: [suggestion.keptThreadId] }));
    expect(combinations.map((item) => item.memberTitle).toSorted()).toEqual(['PR 1', 'PR 2']);

    // Members are read-only, collection follows the kept task, and a new PR routes to it.
    const member = combinations[0]?.memberThreadId ?? '';
    expect(
      await command(dbPath, { commandId: randomUUID(), op: 'rename', threadId: member, title: 'x' }),
    ).toMatchObject({
      ok: false,
      failure: 'task-combined',
    });
    const collected = await run(
      queryActiveWorkThreadLinks({ dbPath, machineId: MACHINE, kind: 'pull-request', limit: 50 }),
    );
    expect(collected.links.map((link) => link.key).toSorted()).toEqual([
      'github.com/fixture/repo#1',
      'github.com/fixture/repo#2',
    ]);
    await run(
      seedWorkThreads({
        dbPath,
        machineId: MACHINE,
        now: NOW,
        seeds: [{ ...pullRequestSeed(3), routingJiraKey: 'jira:default/SHOP-7' }],
      }),
    );
    expect((await page(dbPath)).rows.map((row) => row.thread.title)).toEqual(['Ticket']);

    const separated = await command(dbPath, {
      commandId: randomUUID(),
      expectedRevision: 3,
      op: 'separate',
      threadId: suggestion.keptThreadId,
    });
    expect(separated).toMatchObject({ ok: false, failure: 'revision-conflict' });
    const keptNow = await run(queryWorkThreadById({ dbPath, threadId: suggestion.keptThreadId }));
    expect(
      await command(dbPath, {
        commandId: randomUUID(),
        expectedRevision: keptNow?.followRevision ?? 0,
        op: 'separate',
        threadId: suggestion.keptThreadId,
      }),
    ).toMatchObject({ ok: true });
    expect((await page(dbPath)).rows.map((row) => row.thread.title).toSorted()).toEqual(['PR 1', 'PR 2', 'Ticket']);
    const events = (await run(queryWorkThreadEvents({ dbPath, threadIds: [member] }))).events;
    expect(events.map((event) => event.kind)).toEqual(['created', 'combined', 'separated']);
  });

  test('a ticket task reads as the repository of its pull requests, combined members included', async () => {
    const { dbPath, suggestion } = await splitTicket();
    const projectOf = async (title: string) =>
      (await page(dbPath)).rows.find((row) => row.thread.title === title)?.thread.projectLabel;
    expect(await projectOf('Ticket')).toBe('SHOP');
    expect(await run(queryWorkThreadProjects({ dbPath }))).toEqual(['SHOP', 'fixture/repo']);
    await command(dbPath, combineCommand(suggestion));
    expect(await projectOf('Ticket')).toBe('fixture/repo');
    expect(await run(queryWorkThreadProjects({ dbPath }))).toEqual(['fixture/repo']);
    expect((await page(dbPath, { project: 'fixture/repo' })).rows.map((row) => row.thread.title)).toEqual(['Ticket']);
    expect((await page(dbPath, { project: 'SHOP' })).rows).toEqual([]);
    const kept = await run(queryWorkThreadById({ dbPath, threadId: suggestion.keptThreadId }));
    expect(kept?.projectLabel).toBe('fixture/repo');
  });

  test('refuses a drifted preview, blocked groups and stale revisions without writing', async () => {
    const { dbPath, suggestion } = await splitTicket();
    const withoutOne = suggestion.participants.filter(
      ({ thread }, index) =>
        thread.threadId === suggestion.keptThreadId || index !== suggestion.participants.length - 1,
    );
    expect(withoutOne).toHaveLength(2);
    expect(await command(dbPath, combineCommand({ ...suggestion, participants: withoutOne }))).toMatchObject({
      ok: false,
      failure: 'stale-preview',
    });
    const stale = combineCommand({
      ...suggestion,
      participants: suggestion.participants.map((item) => ({ ...item, thread: { ...item.thread, followRevision: 9 } })),
    });
    expect(await command(dbPath, stale)).toMatchObject({ ok: false, failure: 'revision-conflict' });

    const noted = suggestion.participants.find(({ thread }) => thread.threadId !== suggestion.keptThreadId)?.thread;
    await command(dbPath, {
      commandId: randomUUID(),
      note: 'Keep separate',
      op: 'set-note',
      threadId: noted?.threadId ?? '',
    });
    const blocked = (await run(queryWorkThreadCombineSuggestions({ dbPath, machineId: MACHINE }))).items[0];
    expect(blocked?.blockers).toEqual([`“${noted?.title}” has a note; move or clear it first.`]);
    expect(await command(dbPath, combineCommand(suggestion))).toMatchObject({
      ok: false,
      failure: 'invalid-transition',
    });
    expect((await page(dbPath)).rows).toHaveLength(3);
  });

  test('detaching a link through the kept task detaches it on every combined task', async () => {
    const { dbPath, suggestion } = await splitTicket();
    for (const { thread } of suggestion.participants.filter((participant) => participant.thread.title !== 'Ticket')) {
      await command(dbPath, {
        commandId: randomUUID(),
        key: SESSION,
        kind: 'session',
        op: 'link',
        threadId: thread.threadId,
      });
    }
    const fresh = (await run(queryWorkThreadCombineSuggestions({ dbPath, machineId: MACHINE }))).items[0];
    await command(dbPath, combineCommand(fresh ?? suggestion));
    const ids = (fresh ?? suggestion).participants.map(({ thread }) => thread.threadId);
    const session = (await run(queryWorkThreadLinks({ dbPath, threadIds: ids }))).find((link) => link.key === SESSION);
    expect(
      await command(dbPath, {
        commandId: randomUUID(),
        linkId: session?.linkId ?? '',
        op: 'detach-link',
        threadId: suggestion.keptThreadId,
      }),
    ).toMatchObject({ ok: true });
    const sessions = (await run(queryWorkThreadLinks({ dbPath, threadIds: ids }))).filter(
      (link) => link.key === SESSION,
    );
    expect(sessions).toHaveLength(2);
    expect(sessions.every((link) => link.detachedAt !== null)).toBe(true);
  });
});

describe('Work list page scope before derived activity (characterization)', () => {
  const id = (index: number) => `00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`;
  const hour = (value: number) => `2026-10-24T${String(value).padStart(2, '0')}:00:00.000Z`;

  /**
   * Open, waiting and done tasks; a combination whose member carries a pull request; stored and derived
   * project labels; search matches in titles, link keys, served and Desktop session titles; tied instants.
   */
  const characterizationStore = async () => {
    const fixture = await evidenceFixture();
    const { db, addSession, addDesktop } = fixture;
    const insertThread = db.query(
      `INSERT INTO work_threads (thread_id,machine_id,title,objective,project_label,intent,origin,origin_key,follow_state,follow_revision,waiting_for,waiting_on_json,done_at,done_reason,note,created_at,updated_at,last_activity_at) VALUES (?,?,?,NULL,?,NULL,'user',NULL,?,1,?,NULL,?,NULL,NULL,?,?,?)`,
    );
    const thread = (
      index: number,
      title: string,
      project: string,
      created: number,
      state: 'following' | 'waiting' | 'done' = 'following',
    ) => {
      const at = hour(created);
      insertThread.run(
        id(index),
        MACHINE,
        title,
        project,
        state,
        state === 'waiting' ? 'reply' : null,
        state === 'done' ? at : null,
        at,
        at,
        at,
      );
    };
    const link = (index: number, kind: 'pull-request' | 'session', key: string) =>
      db
        .query(`INSERT INTO work_thread_links VALUES (?,?,?,?,'user',?,NULL)`)
        .run(randomUUID(), id(index), kind, key, hour(0));
    const pullRequest = (repository: string, number: number, updated: number) =>
      db
        .query(
          `INSERT INTO pull_request_observations (machine_id,host,repository,number,observed_at,outcome,state,updated_at,title,url)
            VALUES (?,'github.com',?,?,?,'observed','OPEN',?,'Fixture PR',?)`,
        )
        .run(MACHINE, repository, number, hour(9), hour(updated), `https://github.com/${repository}/pull/${number}`);
    thread(1, 'Needle in title', 'fixture/alpha', 1);
    thread(2, 'Plain', 'fixture/alpha', 3);
    thread(3, 'Plain', 'fixture/beta', 3, 'waiting');
    thread(4, 'Plain', 'fixture/beta', 2);
    link(4, 'pull-request', 'github.com/fixture/alpha#5');
    pullRequest('fixture/alpha', 5, 6);
    thread(5, 'Plain', 'fixture/alpha', 2);
    addSession('needle-served', 'A needle session');
    db.query('UPDATE served_report_rows SET active_time = ?').run(Date.parse(hour(5)));
    link(5, 'session', `session:${MACHINE}/codex/needle-served`);
    thread(6, 'Plain', 'fixture/beta', 1);
    addDesktop('needle-desktop', 'Needle desktop title');
    link(6, 'session', `session:${MACHINE}/claude/needle-desktop`);
    thread(7, 'Plain', 'fixture/alpha', 3);
    link(7, 'pull-request', 'github.com/fixture/needle#9');
    thread(8, 'Needle done', 'fixture/alpha', 4, 'done');
    thread(9, 'Plain', 'fixture/beta', 4, 'done');
    thread(10, 'Plain', 'fixture/alpha', 2, 'done');
    thread(11, 'Needle member', 'fixture/beta', 7);
    link(11, 'pull-request', 'github.com/fixture/alpha#11');
    // Unobserved: the kept task 12 matches a search only through this member link, with no activity or project.
    link(11, 'pull-request', 'github.com/fixture/needle#11');
    pullRequest('fixture/alpha', 11, 8);
    thread(12, 'Plain kept', 'fixture/beta', 1);
    db.query(
      `INSERT INTO work_thread_combinations (member_thread_id,kept_thread_id,ticket_key,combined_at,combine_command_id)
        VALUES (?,?,'SHOP-1',?,?)`,
    ).run(id(11), id(12), hour(7), randomUUID());
    thread(13, 'Needle tie A', 'fixture/alpha', 3);
    thread(14, 'Needle tie B', 'fixture/alpha', 3);
    thread(15, 'Needle done tie', 'fixture/alpha', 4, 'done');
    // A separated combination: the former member lists again on its own, and its links, activity and project
    // no longer reach the former kept task.
    thread(16, 'Needle separated', 'fixture/beta', 2);
    link(16, 'pull-request', 'github.com/fixture/alpha#16');
    link(16, 'pull-request', 'github.com/fixture/needle#16');
    pullRequest('fixture/alpha', 16, 9);
    thread(17, 'Plain was kept', 'fixture/beta', 1);
    db.query(
      `INSERT INTO work_thread_combinations (member_thread_id,kept_thread_id,ticket_key,combined_at,combine_command_id,separated_at,separate_command_id)
        VALUES (?,?,'SHOP-2',?,?,?,?)`,
    ).run(id(16), id(17), hour(2), randomUUID(), hour(3), randomUUID());
    return fixture;
  };

  /** Every page of one scope by cursor: the ids of each page and the cursor it hands on, decoded. */
  const walk = async (
    fixture: Awaited<ReturnType<typeof characterizationStore>>,
    scope: Pick<WorkThreadListQuery, 'project' | 'search' | 'tab'>,
  ) => {
    const pages: { ids: string[]; next: unknown }[] = [];
    let cursor: string | null = null;
    do {
      // Annotated: the cursor feeds the next query, so inference alone would be circular.
      const result: {
        readonly nextCursor: string | null;
        readonly rows: readonly { readonly thread: { readonly threadId: string } }[];
      } = await run(
        fixture.store.queryWorkThreadsPage({ dbPath: fixture.dbPath, query: { ...scope, cursor, limit: 2 } }),
      );
      cursor = result.nextCursor;
      pages.push({
        ids: result.rows.map((row) => row.thread.threadId),
        next: cursor === null ? null : JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')),
      });
    } while (cursor !== null && pages.length < 20);
    return pages;
  };

  type Scope = Pick<WorkThreadListQuery, 'project' | 'search' | 'tab'>;
  /** Per page: the task numbers it shows, then the hour and task number its cursor hands on (null on the last). */
  type Pages = [number[], [number, number] | null][];
  const cases: [string, Scope, Pages][] = [
    [
      'open tab',
      { project: null, search: null, tab: 'open' },
      [
        [
          [6, 16],
          [9, 16],
        ],
        [
          [12, 4],
          [6, 4],
        ],
        [
          [5, 2],
          [3, 2],
        ],
        [
          [3, 7],
          [3, 7],
        ],
        [
          [13, 14],
          [3, 14],
        ],
        [[1, 17], null],
      ],
    ],
    [
      'done tab',
      { project: null, search: null, tab: 'done' },
      [
        [
          [8, 9],
          [4, 9],
        ],
        [[15, 10], null],
      ],
    ],
    [
      'project',
      { project: 'fixture/alpha', search: null, tab: 'open' },
      [
        [
          [16, 12],
          [8, 12],
        ],
        [
          [4, 5],
          [5, 5],
        ],
        [
          [2, 7],
          [3, 7],
        ],
        [
          [13, 14],
          [3, 14],
        ],
        [[1], null],
      ],
    ],
    [
      'search',
      { project: null, search: 'needle', tab: 'open' },
      [
        [
          [6, 16],
          [9, 16],
        ],
        [
          [12, 5],
          [5, 5],
        ],
        [
          [7, 13],
          [3, 13],
        ],
        [[14, 1], null],
      ],
    ],
    [
      'project and search',
      { project: 'fixture/alpha', search: 'needle', tab: 'open' },
      [
        [
          [16, 12],
          [8, 12],
        ],
        [
          [5, 7],
          [3, 7],
        ],
        [
          [13, 14],
          [3, 14],
        ],
        [[1], null],
      ],
    ],
    ['done tab and search', { project: null, search: 'needle', tab: 'done' }, [[[8, 15], null]]],
    ['done tab, project and search', { project: 'fixture/alpha', search: 'needle', tab: 'done' }, [[[8, 15], null]]],
  ];

  test.each(cases)('%s: every page by cursor keeps its rows and cursors', async (_name, scope, expected) => {
    const fixture = await characterizationStore();
    try {
      expect(await walk(fixture, scope)).toEqual(
        expected.map(([ids, next]) => ({
          ids: ids.map(id),
          next:
            next === null
              ? null
              : {
                  at: hour(next[0]),
                  scope: JSON.stringify([scope.tab, scope.project, scope.search]),
                  threadId: id(next[1]),
                },
        })),
      );
    } finally {
      fixture.db.close();
    }
  });
});
