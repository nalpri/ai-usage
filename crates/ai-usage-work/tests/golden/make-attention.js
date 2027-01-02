/**
 * Build disposable stores with the TypeScript writers. Keep only the rows read by Work, as SQL.
 * Without arguments write attention.json. With a seed and count print other comparisons.
 */
import { Database } from 'bun:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const load = (file) => import(path.resolve(import.meta.dir, '../../../..', file));
const [
  store,
  { importCodexWorkObservations },
  { queryWorkThreadCombineSuggestions },
  { runPromise, result },
  { queryWorkAttention },
  { readWorkContext },
  { parseClaudeDesktopSessionObservation },
  { branchLinkKey, sessionLinkKey },
  { assembleReport },
] = await Promise.all([
  load('packages/usage-store/src/testing.ts'),
  load('packages/usage-store/src/writer.ts'),
  load('packages/usage-store/src/reader.ts'),
  load('node_modules/effect/dist/Effect.js'),
  load('packages/report-data/src/work-attention-read.ts'),
  load('packages/report-data/src/work-context-read.ts'),
  load('packages/report-core/src/work-attention.ts'),
  load('packages/report-core/src/work-thread.ts'),
  load('packages/report-data/src/report-assembly.ts'),
]);
const [seed, count] = process.argv.slice(2);
let state = seed ?? '123';
const pick = (values) => {
  state = createHash('sha256').update(state).digest('hex');
  return values[Number.parseInt(state.slice(0, 8), 16) % values.length];
};
const now = new Date('2026-10-20T12:00:00.000Z');
const at = (hours) => new Date(now.getTime() - hours * 3_600_000).toISOString();
const machineId = 'desk';
const cwd = '/fixture/repo';
const ref = 'feature/XYZ-42/detail';
const repository = 'fixture/repo';
const host = 'git.fixture.test';
const pr = { host, repository, number: 17, branch: ref, state: 'OPEN' };
const checkout = { kind: 'checkout', checkoutPath: cwd };
const project = { kind: 'project-label', projectLabel: 'repo' };
const session = (id, hours, status, extra = {}) => {
  const row = parseClaudeDesktopSessionObservation({
    accountDirectory: 'account',
    organizationDirectory: 'org',
    archived: false,
    cliSessionId: id,
    desktopSessionId: `local_${id}`,
    createdAt: at(hours + 1),
    cwd,
    fileModifiedAt: at(hours),
    filePath: `fixture/${id}.json`,
    format: 'claude-desktop-session-v1',
    lastActivityAt: at(hours),
    machineId,
    observedAt: at(0),
    title: `Session ${id}`,
    titleSource: 'auto',
    turnSummary: status
      ? { status, detail: `Turn ${id}`, needsAction: status === 'completed' ? null : 'Push the PR?' }
      : null,
    ...extra,
  });
  if (!row) {
    throw new Error(`Invalid session ${id}`);
  }
  return row;
};
const desktop = async (dbPath, observations) => {
  const n = observations.length;
  await runPromise(
    store.importClaudeDesktopSessions({
      dbPath,
      machineId: observations[0].machineId,
      observations,
      collectedAt: now,
      completeness: { filesSeen: n, filesParsed: n, rejected: 0, truncated: false, unsupported: 0 },
    }),
  );
};
const external = async (dbPath, extraRequests = [], branches = []) => {
  const observedAt = at(2);
  const common = { machineId, observedAt, outcome: 'observed', outcomeMessage: null };
  const git = {
    ...common,
    checkoutPath: cwd,
    ahead: 1,
    behind: 0,
    branch: ref,
    dirty: true,
    headSha: 'a'.repeat(40),
    lastCommitAt: at(5),
    modifiedCount: 2,
    stagedCount: 1,
    untrackedCount: 0,
    upstream: null,
  };
  const github = {
    ...common,
    host,
    repository,
    number: 17,
    accountLabel: null,
    baseRef: 'main',
    checksRollup: 'success',
    draft: false,
    headRef: ref,
    mergedAt: null,
    reviewDecision: null,
    state: 'OPEN',
    title: 'Review',
    updatedAt: at(3),
    url: null,
  };
  const jira = {
    ...common,
    key: 'XYZ-42',
    assigneeLabel: 'Sam',
    commentCount: 1,
    comments: [{ authorLabel: 'Lee', createdAt: at(2), excerpt: 'New comment', id: '1' }],
    parentKey: null,
    sprint: null,
    status: 'To Do',
    statusCategory: 'todo',
    summary: 'Fix',
    updatedAt: at(2),
  };
  for (const [sourceId, write, observations] of [
    [
      'checkouts.status',
      store.importCheckoutStatusObservations,
      [git, { ...git, outcome: 'timeout', observedAt: at(1) }, ...branches.map((b) => ({ ...git, ...b }))],
    ],
    [
      'github.pull-requests',
      store.importPullRequestObservations,
      [
        github,
        { ...github, outcome: 'unauthenticated', observedAt: at(1), state: null },
        ...extraRequests.map((v) => ({ ...github, ...v })),
      ],
    ],
    ['jira.issues', store.importJiraIssueObservations, [jira, { ...jira, outcome: 'network', observedAt: at(1) }]],
  ]) {
    const written = await runPromise(write({ dbPath, observations }));
    if (written.rejected) {
      throw new Error(JSON.stringify({ sourceId, written }));
    }
    await runPromise(
      store.recordWorkFactRun({
        dbPath,
        machineId,
        sourceId,
        ranAt: now,
        observed: 1,
        failed: 1,
        message: null,
        disabled: false,
      }),
    );
  }
};

const servedRow = (id, harnessKey, parentSourceSessionId, sourcePath = cwd) => ({
  calls: 1,
  costActual: 0,
  costApprox: 0,
  costKnown: true,
  date: new Date(at(4)),
  durationMs: 600_000,
  endDate: new Date(at(3)),
  harness: harnessKey,
  linesAdded: null,
  linesDeleted: null,
  model: 'fixture',
  name: id,
  origin: parentSourceSessionId ? 'subagent' : 'human',
  project: 'repo',
  provider: 'fixture',
  source: {
    harnessKey,
    machineId,
    machineLabel: 'Fixture',
    sourcePath,
    sourceSessionId: id,
    parentSourceSessionId,
    launchMode: 'interactive',
    vcs: {
      branches: [
        { firstObservedAt: at(4), lastObservedAt: at(4), name: ref, provenance: 'harness-recorded', webUrl: null },
      ],
      headCommit: null,
      partial: false,
      pullRequests: [],
      repository: { host, ownerPath: repository, provenance: 'harness-recorded', webUrl: null },
    },
  },
  subagent: Boolean(parentSourceSessionId),
  titleSource: 'first-prompt',
  tokCr: 0,
  tokCw: 0,
  tokIn: 10,
  tokOut: 5,
  tools: 0,
  turns: 1,
});
const command = async (dbPath, hours, body) => {
  const applied = await runPromise(
    store.applyWorkThreadCommand({
      dbPath,
      machineId,
      now: at(hours),
      command: { commandId: randomUUID(), ...body },
    }),
  );
  if (!applied.ok) {
    throw new Error(applied.failure);
  }
  return applied.threadId;
};

const publish = async (dbPath, extra = []) => {
  await runPromise(
    store.updateUsageMachineLabel({ dbPath, updatedAt: now, machine: { id: machineId, label: 'Fixture' } }),
  );
  await command(dbPath, 12, {
    op: 'create',
    title: 'Fix',
    intent: 'change',
    projectLabel: 'repo',
    objective: 'Test',
    links: [{ kind: 'branch', key: branchLinkKey({ host, repository, ref }) }],
  });
  const { payload } = assembleReport({
    configuredProjectGroups: [],
    generatedAt: now,
    options: { limit: null, minTokens: 0, project: null, since: null, sort: 'date' },
    projectGroups: [],
    rows: [
      servedRow('root', 'claude'),
      servedRow('code', 'codex'),
      servedRow('child-code', 'codex', 'code', '/fixture/other'),
      ...extra,
    ],
    timeZone: 'UTC',
    warnings: [],
  });
  const { rows, tableRows: _table, ...support } = payload;
  await runPromise(
    store.publishServedReportRevision({
      dbPath,
      now: now.getTime(),
      revision: 'one',
      ttlMs: 300_000,
      assemble: () => ({
        configFingerprint: 'c'.repeat(64),
        generatedAt: at(0),
        projectAliases: [],
        projectGroupConfigs: [],
        rows,
        sourceAuthorities: rows.map(() => 'local-observed'),
        support,
      }),
    }),
  );
  await runPromise(store.reconcileWorkBranches({ dbPath, machineId, now: at(0) }));
  await runPromise(
    importCodexWorkObservations({
      dbPath,
      machineId,
      observedAt: at(0),
      observations: ['code', 'child-code'].map((sourceSessionId, i) => ({
        sourceSessionId,
        format: 'codex-work-v1',
        originator: 'desktop',
        source: 'vscode',
        threadSource: 'user',
        forkedFromId: null,
        lastEventAt: at(1),
        latestUserMessageAt: at(1),
        omittedRequests: i,
        rejectedRecords: 0,
        requests: [
          {
            callId: 'call',
            tool: 'request_user_input',
            askedAt: at(3),
            acknowledgedAt: at(2),
            rejectedAt: null,
            questions: [{ id: 'one', text: 'Proceed?', textTruncated: false, answeredAt: i ? at(1) : null }],
          },
        ],
      })),
    }),
  );
};

const tables = [
  'usage_local_machine',
  'served_report_revisions',
  'served_report_current',
  'served_report_rows',
  'claude_desktop_sessions',
  'claude_desktop_turn_declarations',
  'claude_desktop_collection_state',
  'work_fact_run_state',
  'pull_request_observations',
  'jira_issue_observations',
  'checkout_status_observations',
  'codex_work_observations',
  'work_threads',
  'work_thread_links',
  'work_thread_combinations',
  'work_session_branches',
  'work_session_branch_builds',
];
const dump = (dbPath) => {
  const db = new Database(dbPath, { readonly: true });
  try {
    return tables.flatMap((table) => {
      const columns = db.query(`SELECT name FROM pragma_table_info('${table}')`).values().flat();
      const row = columns.map((col) => `quote(${col})`).join(" || ',' || ");
      return db
        .query(`SELECT ${row} FROM ${table}`)
        .values()
        .flat()
        .map((values) => `INSERT INTO ${table} VALUES(${values});`);
    });
  } finally {
    db.close();
  }
};

const cases = [];
const fixture = async (name, prepare, queries, zone) => {
  process.env.TZ = zone ?? 'UTC';
  const dir = await mkdtemp(path.join(tmpdir(), 'attention-'));
  try {
    const dbPath = path.join(dir, 'usage.sqlite');
    await runPromise(store.initializeUsageStore({ dbPath }));
    await prepare(dbPath);
    const sql = dump(dbPath);
    const answers = [];
    const inputs = typeof queries === 'function' ? await queries(dbPath) : queries;
    for (const input of inputs) {
      const args = { dbPath, now, ...input };
      if (input.scope) {
        answers.push([input, await readWorkContext(args)]);
        continue;
      }
      const read = await runPromise(result(queryWorkAttention(args)));
      answers.push([
        input,
        read._tag === 'Success' ? read.success : { reason: read.failure.reason, operation: read.failure.operation },
      ]);
    }
    // The task writer assigns UUIDs. Keep every occurrence of the same identity together.
    const ids = new Map();
    const text = JSON.stringify({ name, now, zone, sql, answers }).replaceAll(
      /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gu,
      (id) => {
        if (!ids.has(id)) {
          ids.set(id, `00000000-0000-4000-8000-${String(ids.size + 1).padStart(12, '0')}`);
        }
        return ids.get(id);
      },
    );
    cases.push(text);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

const combined = async (dbPath, branch) => {
  const ticket = { kind: 'jira-issue', key: 'jira:default/SHOP-7' };
  const create = { op: 'create', intent: 'change', projectLabel: 'repo', objective: 'Test' };
  const kept = await command(dbPath, 72, { ...create, title: 'Kept', links: [ticket] });
  await command(dbPath, 60, {
    ...create,
    title: 'Member',
    links: [ticket, { kind: 'branch', key: branchLinkKey({ host, repository, ref: branch }) }],
  });
  const { items } = await runPromise(queryWorkThreadCombineSuggestions({ dbPath, machineId }));
  await command(dbPath, 24, {
    op: 'combine',
    ticketKey: ticket.key,
    threadId: kept,
    participants: items[0].participants.map(({ thread }) => ({
      expectedRevision: thread.followRevision,
      threadId: thread.threadId,
    })),
  });
};

const branchSession = (id, name, directory, hours) => {
  const row = servedRow(id, 'codex', undefined, directory);
  row.source.vcs.branches[0].name = name;
  row.date = new Date(at(hours));
  row.endDate = new Date(at(hours - 1));
  return row;
};

// Vary the declarations, evidence dates and branch names on every seeded run.
const member = pick(['feat/member', 'topic/member', 'fix/member']);
const missing = `${cwd}/unknown`;
const unheld = `${cwd}/unheld`;
const variants = [
  { number: 18, draft: true },
  { number: 19, state: 'CLOSED' },
  { number: 20, reviewDecision: 'APPROVED' },
  { number: 21, reviewDecision: 'CHANGES_REQUESTED' },
  { number: 22, state: 'MERGED', mergedAt: at(3) },
];
await fixture(
  'declared reviews on two machines',
  async (db) => {
    await desktop(db, [
      ...variants.map(({ number }) =>
        session(`review-${number}`, pick([4, 8, 24]), pick([null, 'completed']), {
          declaredPullRequests: [{ ...pr, number, branch: null }],
        }),
      ),
      session('orphan', pick([4, 8]), null, {
        wrapUpDescription: 'Ready',
        lastTurnReport: 'Finished',
        spawnedFrom: { sessionId: 'absent', title: 'Parent', taskId: 'task' },
        openSuggestions: [{ id: 'one', title: 'Try it', expiresAt: at(-1) }],
      }),
      session('waiting', 10, 'completed', { declaredPullRequests: [{ ...pr, branch: null }] }),
    ]);
    await desktop(db, [session('waiting', pick([3, 5]), 'blocked', { machineId: 'away', declaredPullRequests: [pr] })]);
    await external(db, variants, [{ checkoutPath: missing, branch: 'not-recorded' }]);
    await combined(db, member);
    const detached = await command(db, 20, {
      op: 'create',
      title: 'Detached',
      intent: 'change',
      objective: 'Test',
      projectLabel: 'repo',
      links: [{ kind: 'branch', key: branchLinkKey({ host, repository, ref: 'not-held' }) }],
    });
    await publish(db, [
      branchSession('member', member, cwd, pick([6, 9, 13])),
      branchSession('unknown', 'recorded', missing, 10),
      branchSession('unheld', 'not-held', unheld, 8),
    ]);
    await command(db, 1, {
      op: 'detach-session',
      threadId: detached,
      key: sessionLinkKey({ machineId, harness: 'codex', sessionId: 'unheld' }),
    });
    // Writers canonicalize dates. Exercise older stored timestamps without an offset in both reads.
    const raw = new Database(db);
    try {
      raw.exec(`UPDATE claude_desktop_sessions SET created_at='2026-10-19T12:00:00' WHERE cli_session_id='orphan';
      UPDATE work_session_branches SET started_at='2026-10-19T11:00:00' WHERE session_id='member';
      UPDATE checkout_status_observations SET observed_at='2026-10-20T14:00:00' WHERE checkout_path='${missing}';`);
    } finally {
      raw.close();
    }
  },
  [
    {},
    { machineId },
    { machineId: 'away' },
    { scope: checkout, machineId },
    { scope: { ...checkout, branch: member } },
    { scope: { kind: 'checkouts', checkoutPaths: [missing, unheld] } },
    { scope: project, machineId: 'away' },
  ],
  seed ? pick(['Asia/Kathmandu', 'America/St_Johns', 'Asia/Tokyo']) : 'Asia/Kathmandu',
);

// Calibrate with the same resolutions and session list. Only the literal paths grow.
const boundaryQueries = (withSession) => async (dbPath) => {
  const checkoutPaths = [cwd, ...Array.from({ length: 6 }, (_, i) => `/pad${i}`)];
  const scope = { kind: 'checkouts', checkoutPaths };
  const small = await readWorkContext({ dbPath, now, scope });
  if (small.kind !== 'success' || small.value.truncated || small.value.sessions.length !== Number(withSession)) {
    throw new Error('Unexpected shape before padding');
  }
  const bytes = Buffer.byteLength(JSON.stringify(small.value));
  return [65_537, 65_538].map((target) => {
    const padding = target - bytes;
    const perRound = (checkoutPaths.length - 1) * Buffer.byteLength('文');
    const suffix = '文'.repeat(Math.floor(padding / perRound));
    const paths = checkoutPaths.map((p, i) => (i ? `${p}${suffix}` : p));
    paths[1] += 'x'.repeat(padding % perRound);
    const padded = { ...scope, checkoutPaths: paths };
    if (Buffer.byteLength(JSON.stringify({ ...small.value, scope: { ...small.value.scope, ...padded } })) !== target) {
      throw new Error('Wrong initial size');
    }
    return { scope: padded };
  });
};

if (seed) {
  await fixture(
    'the scoped campaign keeps its root, the last five children and the full count',
    (dbPath) =>
      publish(dbPath, [
        ...Array.from({ length: 7 }, (_, i) => servedRow(`delegate-${i}`, 'codex', 'code', '/fixture/other')),
        ...Array.from({ length: 25 }, (_, i) => servedRow(`codex-${i}`, 'codex')),
      ]),
    [{}, { limit: 3 }, { scope: { ...checkout, checkoutPath: '/fixture/other' } }],
  );
  await fixture(
    'older requests behind a page',
    async (dbPath) => {
      await desktop(dbPath, [
        session('waiting', 999, 'blocked'),
        ...Array.from({ length: 501 }, (_, n) => session(`recent${n}`, 1 + n, null)),
      ]);
    },
    [{ limit: 1 }, { limit: 1, machineId }],
  );
  await fixture(
    'byte budget',
    async (dbPath) => {
      await desktop(
        dbPath,
        Array.from({ length: 25 }, (_, n) =>
          session(`wait${n}`, 1, 'blocked', {
            title: '文'.repeat(250),
            turnSummary: { status: 'blocked', detail: '文'.repeat(512), needsAction: '?'.repeat(500) },
          }),
        ),
      );
    },
    [{ scope: project }],
  );
  for (let i = 0; i < Number(count); i++) {
    const rows = Array.from({ length: pick([1, 4, 8, 24]) }, (_, n) =>
      session(`s${n}`, pick([1, 3, 7, 24, 168, 169, 900]), pick(['blocked', 'completed', 'review_ready', null]), {
        branch: pick([ref, 'XYZ-42-no', null]),
        archived: pick([false, false, true]),
        latestUserFrameAt: pick([null, at(2)]),
        declaredPullRequests: pick([[], [pr]]),
        spawnedFrom: n && pick([true, false]) ? { sessionId: 'local_s0' } : null,
        worktreePath: pick([null, '/fixture/other']),
        openSuggestions: pick([[], [{ title: 'Try', id: 'a', expiresAt: pick([null, at(1)]) }]]),
      }),
    );
    await fixture(
      `random ${i}`,
      async (db) => {
        await desktop(db, rows);
        if (pick([true, false])) {
          await external(db);
        }
      },
      [
        { limit: pick([1, 5, 100]), sinceDays: pick([1, 30, 3650]) },
        { scope: pick([project, checkout]), machineId },
      ],
    );
  }
} else {
  await fixture(
    'one session over the byte limit',
    (db) => desktop(db, [session('one', 1, null)]),
    boundaryQueries(true),
  );
  await fixture('no item to remove over the byte limit', () => undefined, boundaryQueries(false));
  await fixture('empty', () => undefined, [
    {},
    { scope: checkout },
    { limit: 0 },
    { limit: 201 },
    { sinceDays: 3651 },
    { staleAfterMs: 0 },
    { machineId: ' ' },
    { scope: { ...checkout, checkoutPath: 'relative' } },
    { scope: project, sinceDays: 0 },
  ]);
  await fixture(
    'registry',
    async (db) => {
      await desktop(db, [session('root', 12, 'blocked')]);
      await desktop(db, [
        session('root', 7, 'review_ready', {
          openSuggestions: [{ id: 'p', title: 'Try it', expiresAt: at(3) }],
          resolvedSuggestions: { one: 'dismissed' },
        }),
        session('old', 900, 'blocked'),
        session('excluded', 900, 'completed'),
        session('archived', 3, 'blocked', { archived: true }),
      ]);
    },
    [{}, { limit: 1 }, { machineId: 'unknown' }, { scope: project }],
  );
  await fixture(
    'linked',
    async (db) => {
      await desktop(db, [
        session('root', 10, 'blocked', {
          latestUserFrameAt: at(8),
          sideSessionNotes: [{ at: at(7), title: 'Other', report: 'Progress', sessionId: 'missing' }],
        }),
        session('child', 4, 'completed', {
          spawnedFrom: { sessionId: 'local_root' },
          worktreePath: '/fixture/other',
          declaredPullRequests: [pr],
        }),
        session('other', 6, null, { writtenBranches: [ref] }),
        session('noise', 1, null, { title: 'XYZ-42', branch: 'XYZ-42-almost' }),
      ]);
      await external(db);
      await publish(db);
    },
    [
      {},
      { scope: { ...checkout, branch: ref } },
      {
        scope: {
          kind: 'checkouts',
          checkoutPaths: ['/fixture/other', `${cwd}/../repo`, cwd],
          branches: [ref, 'missing', 'missing'],
        },
        machineId,
      },
      { scope: project },
      { scope: { ...checkout, checkoutPath: '/fixture/other' } },
    ],
  );
  await fixture(
    'refused registry rows',
    async (dbPath) => {
      await desktop(dbPath, [session('good', 5, 'blocked'), session('bad', 1, null), session('null', 2, null)]);
      const db = new Database(dbPath);
      try {
        db.exec(`UPDATE claude_desktop_sessions SET open_suggestions_json=CASE cli_session_id
 WHEN 'bad' THEN '{' WHEN 'null' THEN 'null' ELSE '[{"id":"a","title":"Offer","extra":0,"createdAt":100.5}]' END;
 UPDATE claude_desktop_turn_declarations SET declared_at='unreadable';`);
      } finally {
        db.close();
      }
    },
    [{}],
  );
  await fixture(
    'bad checkout date',
    async (dbPath) => {
      await external(dbPath);
      const db = new Database(dbPath);
      try {
        db.exec("UPDATE checkout_status_observations SET observed_at='unreadable' WHERE outcome='timeout'");
      } finally {
        db.close();
      }
    },
    [{ scope: checkout, machineId }],
  );
  await fixture(
    'bad served row',
    async (dbPath) => {
      await publish(dbPath);
      const db = new Database(dbPath);
      try {
        db.exec("UPDATE served_report_rows SET source_row_json='{'");
      } finally {
        db.close();
      }
    },
    [{}, { scope: checkout, machineId }],
  );
  await fixture(
    'bounded facts',
    async (dbPath) => {
      await desktop(dbPath, [
        session('many', 1, 'blocked', {
          writtenBranches: Array.from({ length: 64 }, (_, i) => `topic/${i}`),
          branch: ref,
          openSuggestions: [{ id: 'p', title: 'Optional' }],
        }),
      ]);
      await external(dbPath);
    },
    [{}],
  );
  // One session on each side of a rule.
  await fixture(
    'the edges of the rules',
    async (dbPath) => {
      const asks = (id, hours, needsAction, extra) =>
        session(id, hours, 'blocked', { turnSummary: { status: 'blocked', detail: 'Stopped', needsAction }, ...extra });
      const week = 7 * 24;
      const second = 1 / 3600;
      await desktop(dbPath, [asks('again', 30, 'Which color?'), asks('answered', 30, 'Which color?')]);
      const observations = [
        asks('again', 20, 'Which size?'),
        asks('answered', 20, 'Which size?', { latestUserFrameAt: at(25) }),
      ];
      await desktop(dbPath, observations);
      await desktop(dbPath, [
        asks('again', 10, 'Which  COLOR?'),
        asks('answered', 10, 'Which  COLOR?', { latestUserFrameAt: at(15) }),
        asks('week', week, 'Which layout?'),
        asks('over-a-week', week + second, 'Which layout?'),
        asks('continued', 2 * week, 'Which layout?'),
        session('continued-child', 1.5 * week, 'completed', { spawnedFrom: { sessionId: 'local_continued' } }),
        asks('merged', 2 * week, 'Push the PR?', { declaredPullRequests: [{ ...pr, number: 22, branch: null }] }),
        asks('message', 2 * week, 'Which layout?', { latestUserFrameAt: at(2) }),
        session('no-message', 9, 'review_ready', { latestUserFrameAt: at(9) }),
        session('offer', 3, null, {
          openSuggestions: [
            { id: 'now', title: 'Ends now', expiresAt: at(0) },
            { id: 'soon', title: 'Ends soon', expiresAt: at(-second) },
          ],
        }),
        // Its question comes before the review that it waits for.
        asks('asks-and-waits', 6, 'Which layout?', { declaredPullRequests: [{ ...pr, number: 23, branch: null }] }),
        session('waits', 5, 'completed', { declaredPullRequests: [{ ...pr, number: 23, branch: null }] }),
        // The comment was written at the very moment of this activity.
        session('ticket', 2, 'completed', { branch: ref }),
      ]);
      await external(dbPath, [
        { number: 22, state: 'MERGED', mergedAt: at(1.8 * week) },
        { number: 23, state: 'OPEN' },
      ]);
    },
    [{}, { sinceDays: 1 }],
  );
}
await Bun.write(seed ? Bun.stdout : path.join(import.meta.dir, 'attention.json'), `[\n${cases.join(',\n')}\n]\n`);
