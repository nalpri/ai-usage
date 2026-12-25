/**
 * What the TypeScript application does with random looks at pull requests, and which ones it finds named in random stores,
 * for `../pull_requests.rs`. `docs/development.md` has the commands.
 *
 * - `bun make-pull-request-stores.js` writes `pull-request-stores.json`.
 * - `bun make-pull-request-stores.js <seed> <stores>` prints other ones.
 *
 * Synthetic data only, in a directory made for the run and removed after it.
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const [
  { importPullRequestObservations, queryActiveWorkThreadLinks, queryServedSessionPullRequestLinks },
  { initializeUsageStore },
  { desktopWorkFactInputs, servedInputsOrEmpty },
  { createDesktopWakeLedger },
  { runPromise, runPromiseExit },
  { SERVED_REPORT_PROJECTION_SCHEMA_VERSION },
  { isSessionVcsContext },
] = await Promise.all([
  load('packages/usage-store/src/writer.ts'),
  load('packages/usage-store/src/testing.ts'),
  load('packages/usage-engine-runtime/src/work-fact-sources.ts'),
  load('packages/usage-engine-runtime/src/desktop-work-fact-wake.ts'),
  load('node_modules/effect/dist/Effect.js'),
  load('packages/usage-store/src/served-revision.ts'),
  load('packages/report-core/src/session-vcs.ts'),
]);

/** Its stores show a clock that was set back, two looks at one moment, and 80 things that happened. */
const GOLDEN = '10';
const [seed = GOLDEN, amount = '8'] = process.argv.slice(2);
let state = seed;
const random = () => {
  state = createHash('sha256').update(state).digest('hex');
  return Number.parseInt(state.slice(0, 12), 16) / 2 ** 48;
};
const below = (limit) => Math.floor(random() * limit);
const pick = (values) => values[below(values.length)];
const times = (count, make) => Array.from({ length: count }, (_, index) => make(index));
const id = () => {
  const digits = createHash('sha256').update(String(random())).digest('hex');
  return `${digits.slice(0, 8)}-${digits.slice(8, 12)}-4${digits.slice(13, 16)}-8${digits.slice(17, 20)}-${digits.slice(20, 32)}`;
};

const NOW = Date.UTC(2026, 6, 15, 10);
const LATELY = 14 * 86_400_000;
const MACHINES = ['desk', 'desk', 'desk', 'desk', 'laptop'];
const instant = (at) => new Date(at).toISOString();
/** A few of them are the same. */
const date = () => instant(NOW - below(40) * 60_000);
const link = () => ({
  host: pick(['github.com', 'github.com', 'github.com', 'git.example.com']),
  number: 1 + below(6),
  repository: pick(['example/garden', 'example/garden', 'Example/Garden', 'orchard/wall']),
});
const keyOf = ({ host, number, repository }) => `${host}/${repository}#${String(number)}`;

const HISTORIES = [
  { complete: true, items: [] },
  { complete: false, items: [{ actor: null, at: '2026-07-14T10:00:00.000Z', kind: 'closed' }] },
  { complete: true, items: [{ actor: 'gardener', at: '2026-07-14T09:00:00.000Z', kind: 'approved' }] },
];
/** One look can tell of 80 things that happened. One that tells of more is not stored, and no row that does is taken. */
const HAPPENED = { actor: null, at: '2026-07-14T10:00:00.000Z', kind: 'closed' };
const MANY = [80, 81].map((count) => ({ complete: true, items: times(count, () => HAPPENED) }));
const UNSEEN = ['disabled', 'invalid', 'network', 'not-found', 'timeout', 'unauthenticated'];
const NOTHING = {
  baseRef: null,
  checksRollup: null,
  closedAt: null,
  createdAt: null,
  draft: null,
  headRef: null,
  mergeable: null,
  mergedAt: null,
  mergeStateStatus: null,
  reviewDecision: null,
  state: null,
  title: null,
  unresolvedReviewThreads: null,
  updatedAt: null,
  url: null,
};
const seen = () => ({
  baseRef: 'main',
  checksRollup: pick(['success', 'failure', 'pending', 'unknown']),
  closedAt: pick([null, date()]),
  createdAt: pick([null, '2026-07-14T08:00:00.000Z']),
  ...pick([{}, { crossRepository: true }, { crossRepository: false }]),
  draft: random() < 0.3,
  headRef: pick(['feat/plot', 'été']),
  ...(random() < 0.7 ? { history: pick(HISTORIES) } : {}),
  mergeable: pick([null, 'MERGEABLE', 'CONFLICTING', 'UNKNOWN']),
  mergedAt: pick([null, date()]),
  mergeStateStatus: pick([null, 'CLEAN']),
  reviewDecision: pick([null, 'APPROVED']),
  state: pick(['OPEN', 'MERGED', 'MERGED', 'CLOSED']),
  title: pick(['Add a plot', '', 'Un été 🌱']),
  unresolvedReviewThreads: pick([null, 0, 2]),
  updatedAt: date(),
  url: 'https://github.com/example/garden/pull/1',
});
/** The clock goes on, stands still for a while, and is set back now and then, by an hour before some of the last looks. */
let clock = NOW - 86_400_000;
let last = [];
const looks = (step) => {
  if (step % 12 === 5) {
    // Each one a second time, at the very same moment.
    return last.map((look) => ({ ...look, accountLabel: 'gardener' }));
  }
  clock -= step % 12 === 11 ? pick([0, 3_600_000]) : 0;
  const links = new Map(times(1 + below(4), link).map((one) => [keyOf(one).toLowerCase(), one]));
  last = [...links.values()].map((one, place) => {
    clock += pick([0, 1, 1, 1, 3, 9, -2, -30]) * 1000;
    const outcome = random() < 0.65 ? 'observed' : pick(UNSEEN);
    const history = step % 12 === 8 && place === 0 && outcome === 'observed' ? { history: pick(MANY) } : {};
    return {
      ...one,
      ...(outcome === 'observed' ? seen() : NOTHING),
      ...history,
      accountLabel: pick([null, 'planter']),
      discoveryRole: pick([null, 'author', 'review-requested', 'team-review-requested']),
      machineId: pick(MACHINES),
      observedAt: instant(clock),
      outcome,
      outcomeMessage: outcome === 'observed' ? pick([null, 'Status history unavailable: gh failed']) : 'gh timed out',
    };
  });
  return last;
};

/** Rows of what names pull requests. A store has a wrong value now and then, and never more than one of them. */
const tasks = () => {
  const threads = times(3 + below(8), () => {
    const follow_state = pick(['following', 'following', 'waiting', 'waiting', 'done']);
    const since = date();
    const waits = pick([
      null,
      JSON.stringify({ kind: 'pull-request-review', linkKey: keyOf(link()), since }),
      JSON.stringify({ kind: 'jira-status', linkKey: keyOf(link()), since }),
    ]);
    return {
      created_at: date(),
      ...(follow_state === 'done' ? { done_at: date() } : {}),
      follow_revision: 1,
      follow_state,
      last_activity_at: date(),
      machine_id: pick(MACHINES),
      origin: 'user',
      thread_id: id(),
      title: 'A task',
      updated_at: date(),
      ...(follow_state === 'waiting' ? { waiting_on_json: waits } : {}),
    };
  });
  const linked = threads.flatMap(({ thread_id }) =>
    [
      ...new Set(
        times(below(4), () =>
          pick([keyOf(link()).toLowerCase(), keyOf(link()).toLowerCase(), keyOf(link()), 'github.com/garden-/x#1']),
        ),
      ),
    ].map((link_key) => ({
      created_at: date(),
      detached_at: random() < 0.15 ? date() : null,
      kind: 'pull-request',
      link_id: id(),
      link_key,
      provenance: 'user',
      thread_id,
    })),
  );
  const combined = threads.slice(1).filter(() => random() < 0.25);
  return {
    work_threads: threads,
    work_thread_links: [
      ...linked,
      {
        created_at: date(),
        kind: 'jira-issue',
        link_id: id(),
        link_key: 'jira:example.atlassian.net/GARDEN-1',
        provenance: 'user',
        thread_id: threads[0].thread_id,
      },
    ],
    work_thread_combinations: combined.map(({ thread_id }) => ({
      combine_command_id: id(),
      combined_at: date(),
      kept_thread_id: threads[0].thread_id,
      member_thread_id: thread_id,
      ...(random() < 0.3 ? { separate_command_id: id(), separated_at: date() } : {}),
      ticket_key: 'jira:example.atlassian.net/GARDEN-1',
    })),
  };
};
const ADDRESSES = [
  'https://github.com/example/garden/issues/1',
  'https://github.com/example/garden/pull/0',
  'https://github.com/example/garden/pull/01',
  'https://github.com/example/garden/pull/1/files',
  'https://github.com/example/garden/pull/1?a=b',
  'https://github.com/example/garden/pull/1#there',
  'https://github.com/example/garden/pull/2?#',
  'https://github.com/example/garden/pull/1234567890',
  'https://github.com/example/garden/pull/123456789',
  'https://github.com/-garden/x/pull/1',
  'https://github.com/a/x%20y/pull/1',
  'https://github.com/a/../b/c/pull/1',
  'https://planter@github.com/example/garden/pull/1',
  'https://@github.com/example/garden/pull/3',
  'https://GitHub.com:443/example/garden/pull/4',
  'https://git.example.com:8443/example/garden/pull/5',
  'http://github.com/example/garden/pull/1',
  ' https://github.com/example/garden/pull/6 ',
  'example/garden#1',
  '',
];
/** What a Session says of its pull requests: each one once, in this order. */
const contextOf = (urls) => ({
  branches: [],
  headCommit: null,
  partial: false,
  pullRequests: [...new Set(urls)]
    .sort((left, right) => left.localeCompare(right))
    .map((url) => ({
      number: null,
      observedAt: null,
      ...pick([{}, { provenance: 'session-pr-link' }]),
      repository: null,
      url,
    })),
  repository: null,
});
/** Nothing else gets into a report. */
const RECORDED = ADDRESSES.filter((address) => isSessionVcsContext(contextOf([address])));
const addressOf = ({ host, number, repository }) => `https://${host}/${repository}/pull/${String(number)}`;
const longAgo = () => NOW - LATELY + pick([-1, 0, 1, -86_400_000, 86_400_000, LATELY]);
/** A row of a Session that its readers take. */
const SESSION = {
  activeDate: '2026-07-14T10:01:00.000Z',
  calls: 1,
  costActual: 0.1,
  costApprox: 0.1,
  costKnown: true,
  costQuota: 0,
  date: '2026-07-14T10:00:00.000Z',
  durationMs: 1000,
  endDate: '2026-07-14T10:01:00.000Z',
  freshTokens: 30,
  harness: 'Claude Code',
  lineDelta: 0,
  linesAdded: 0,
  linesDeleted: 0,
  model: 'a-model',
  name: 'A Session',
  project: 'garden',
  provider: 'Claude sub',
  sessionLabel: 'A Session',
  source: { harnessKey: 'claude', machineId: 'desk', machineLabel: 'Desk', rootSourceSessionId: null },
  tokCr: 0,
  tokCw: 0,
  tokenTotal: 30,
  tokIn: 10,
  tokOut: 20,
  tools: 0,
  turns: 1,
};
const session = (vcs, sourceSessionId) => ({
  ...SESSION,
  source: {
    ...SESSION.source,
    harnessKey: pick(['claude', 'claude', 'codex']),
    sourceSessionId,
    ...(vcs === null ? {} : { vcs }),
  },
});
const REVISION = {
  capture_fingerprint: 'a'.repeat(64),
  config_fingerprint: 'b'.repeat(64),
  generated_at: instant(NOW),
  private_capture_fingerprint: 'c'.repeat(64),
  revision: '00000000-0000-4000-8000-000000000001',
};
/** Two rows may be of one Session. A large report names more than are taken from it, 16 in each row, and its last row is
    of the Session of the first one and names the same. */
const SAME = id();
const report = (isLarge) => {
  const many = times(13, (row) => times(16, (index) => addressOf({ ...link(), number: 100 + row * 16 + index })));
  const rows = times(isLarge ? 14 : below(10), (ordinal) => {
    const urls = isLarge
      ? many[ordinal % 13]
      : times(below(4), () => (random() < 0.6 ? addressOf(link()) : pick(RECORDED)));
    const vcs = isLarge ? contextOf(urls) : pick([null, contextOf(urls), contextOf(urls)]);
    return {
      machine_id: pick(MACHINES),
      ordinal,
      revision: REVISION.revision,
      row_id: String(ordinal),
      sort_date: longAgo(),
      source_authority: pick(['local-observed', 'local-observed', 'local-observed', 'portable-opaque']),
      source_row_json: JSON.stringify(session(vcs, isLarge && ordinal % 13 === 0 ? SAME : pick([null, SAME, id()]))),
      ...(isLarge ? { machine_id: MACHINES[0], sort_date: NOW, source_authority: 'local-observed' } : {}),
    };
  });
  return {
    served_report_revisions: [
      {
        ...REVISION,
        complete: 1,
        projection_schema_version: SERVED_REPORT_PROJECTION_SCHEMA_VERSION,
        row_count: rows.length,
      },
    ],
    served_report_support: [{ revision: REVISION.revision }],
    served_report_local_context: [{ revision: REVISION.revision }],
    served_report_current: [{ required_complete: 1, revision: REVISION.revision, singleton: 1 }],
    served_report_rows: rows,
  };
};
const DESKTOP_SESSION = {
  account_directory: 'one',
  archived: 0,
  cli_session_id: '00000000-0000-4000-8000-000000000001',
  content_hash: 'x',
  created_at: instant(NOW),
  cwd: '/work/garden',
  declared_pull_requests_json: '[]',
  desktop_session_id: 'local_all',
  file_modified_at: instant(NOW),
  file_path: '/registry/one.json',
  first_imported_at: instant(NOW),
  format: 'claude-desktop-session-v1',
  last_activity_at: instant(NOW),
  last_imported_at: instant(NOW),
  machine_id: 'desk',
  observed_at: instant(NOW),
  open_suggestions_json: '[]',
  organization_directory: 'one',
  prior_cli_session_ids_json: '[]',
  resolved_suggestions_json: '{}',
  side_session_notes_json: '[]',
  title: 'A task',
  title_source: 'auto',
  written_branches_json: '[]',
};
const desktop = () => ({
  claude_desktop_sessions: times(below(8), (index) => {
    const declared = times(below(4), () => ({
      baseRef: null,
      branch: pick([null, 'feat/plot']),
      own: pick([true, false, null]),
      state: 'open',
      url: null,
      ...link(),
      // Claude Desktop may list what names no pull request, and the same one again.
      ...(random() < 0.2
        ? { repository: pick(['garden', 'garden-/x', '-example/garden', 'example/garden/plot']) }
        : {}),
    }));
    const again = random() < 0.3 ? declared.slice(0, 1) : [];
    return {
      ...DESKTOP_SESSION,
      archived: below(2),
      cli_session_id: id(),
      created_at: date(),
      declared_pull_requests_json: JSON.stringify([...declared, ...again]),
      desktop_session_id: `local_${String(index)}`,
      file_modified_at: date(),
      first_imported_at: date(),
      last_activity_at: instant(longAgo()),
      last_imported_at: date(),
      machine_id: pick(MACHINES),
      observed_at: date(),
      title_source: random() < 0.1 ? 'nobody' : 'auto',
    };
  }),
});
/** A Session for which it lists everything that anybody looked at. */
const listsAll = (steps) => {
  const looked = steps.flatMap(({ observations }) => observations);
  const links = new Map(
    looked.map(({ host, number, repository }) => [keyOf({ host, number, repository }), { host, number, repository }]),
  );
  const declared = [...links.values()].map((one) => ({
    baseRef: null,
    branch: null,
    own: true,
    state: 'open',
    url: null,
    ...one,
  }));
  return { ...DESKTOP_SESSION, declared_pull_requests_json: JSON.stringify(declared) };
};

/** The columns that are not named are empty, or 0. */
const insert = (database, table, row) => {
  const columns = database.query(`PRAGMA table_info(${table})`).all();
  const nothingOf = ({ notnull, type }) => {
    if (notnull === 0) {
      return null;
    }
    return type === 'TEXT' ? '' : 0;
  };
  const marks = columns.map(() => '?').join(', ');
  database
    .query(`INSERT INTO ${table} VALUES (${marks})`)
    .run(...columns.map((column) => row[column.name] ?? nothingOf(column)));
};
const SPOILERS = [
  "UPDATE work_thread_links SET created_at = 'yesterday' WHERE link_id = (SELECT max(link_id) FROM work_thread_links)",
  "UPDATE work_thread_links SET link_key = 'garden#1' WHERE link_id = (SELECT min(link_id) FROM work_thread_links)",
  "UPDATE work_thread_links SET link_id = 'one' WHERE link_id = (SELECT max(link_id) FROM work_thread_links)",
  "UPDATE pull_request_observations SET history = '{}' WHERE id % 2 = 0",
  "UPDATE pull_request_observations SET history = replace(history, '.000Z', 'Z')",
  "UPDATE pull_request_observations SET history = replace(history, '.000Z', '+00:00')",
  "UPDATE pull_request_observations SET created_at = '2026-07-14T08:00:00+00:00'",
  "UPDATE pull_request_observations SET updated_at = '2026-07-14T08:00:00+00:00'",
  "UPDATE pull_request_observations SET mergeable = 'perhaps' WHERE id % 2 = 0",
  "UPDATE pull_request_observations SET merged_at = 'yesterday' WHERE id % 2 = 0",
  'UPDATE pull_request_observations SET draft = NULL, title = NULL, updated_at = NULL',
  'UPDATE served_report_revisions SET row_count = row_count + 1',
  'UPDATE served_report_revisions SET projection_schema_version = projection_schema_version - 1',
  'DELETE FROM served_report_current',
  "UPDATE claude_desktop_sessions SET declared_pull_requests_json = '[{}]' WHERE id = 1",
];
/** All of them were merged when they were looked at last. Of three ways to write a date in the last of these one is read. */
const ENDED = [
  ...MANY.map((history) => [history, "'2026-07-14T08:00:00Z'"]),
  [
    HISTORIES[0],
    `CASE id % 3 WHEN 0 THEN '2026-07-14T08:00:00.123+00:00' WHEN 1 THEN '2026-07-14T08:00:00.123Z'
       ELSE '2026-07-14T08:00:00.1Z' END`,
  ],
].map(
  ([history, created]) =>
    `UPDATE pull_request_observations SET outcome = 'observed', state = 'MERGED', created_at = ${created},
       history = '${JSON.stringify(history)}'`,
);

const answerTo = async (effect, told) => {
  const exit = await runPromiseExit(effect);
  return exit._tag === 'Success' ? told(exit.value) : null;
};
const linkTold = ({ host, number, repository }) => [host.toLowerCase(), repository, number];
const askedOf = async (dbPath, limit) => {
  const followed = queryActiveWorkThreadLinks({
    dbPath,
    excludeObservedMerged: true,
    kind: 'pull-request',
    limit,
    machineId: 'desk',
  });
  const linked = desktopWorkFactInputs({
    dbPath,
    desktopWake: createDesktopWakeLedger(),
    machineId: 'desk',
    now: () => new Date(NOW),
    producer: 'github.pull-requests',
  });
  const none = { declarations: [], links: [], truncated: false };
  const reported = servedInputsOrEmpty(
    'github.pull-requests',
    queryServedSessionPullRequestLinks({ dbPath, machineId: 'desk', now: NOW }),
    none,
  );
  const declaredTold = ({ provenance, pullRequestKey, sessionKey }) => [
    pullRequestKey,
    sessionKey,
    provenance !== undefined,
  ];
  return {
    desktop: await answerTo(linked, ({ declarations, declarationsTruncated, links, warnings }) =>
      warnings.length === 0
        ? { declared: declarations.map(declaredTold), links: links.map(linkTold), truncated: declarationsTruncated }
        : null,
    ),
    reported: await answerTo(reported, ({ declarations, links, truncated }) => ({
      declared: declarations.map(declaredTold),
      links: links.map(linkTold),
      truncated,
    })),
    tasks: await answerTo(followed, ({ links, truncated }) => ({
      declared: [],
      links: links.map(({ key }) => key),
      truncated,
    })),
  };
};

const home = await mkdtemp(path.join(tmpdir(), 'pull-requests-'));
const stores = [];
try {
  for (const index of times(Number(amount), (at) => at)) {
    const dbPath = path.join(home, String(index), 'usage-store.sqlite');
    await runPromise(initializeUsageStore({ dbPath }));
    const steps = [];
    for (const observations of times(seed === GOLDEN ? 12 : 30, looks)) {
      await runPromise(importPullRequestObservations({ dbPath, observations }));
      const reader = new Database(dbPath, { readonly: true });
      const rows = reader.query('SELECT * FROM pull_request_observations ORDER BY id').values();
      reader.close(true);
      steps.push({ observations, rows: seed === GOLDEN && steps.length < 11 ? rows.map(([row]) => row) : rows });
    }
    const named = { ...tasks(), ...report(index === Number(amount) - 1), ...desktop() };
    const ended = ENDED[index - 5];
    if (ended !== undefined) {
      named.claude_desktop_sessions.push(listsAll(steps));
    }
    const database = new Database(dbPath);
    for (const [table, rows] of Object.entries(named)) {
      for (const row of rows) {
        insert(database, table, row);
      }
    }
    const spoiler = ended ?? (random() < 0.4 ? pick(SPOILERS) : null);
    if (spoiler !== null) {
      database.exec(spoiler);
    }
    database.close(true);
    const limit = pick([1, 2, 3, 5, 40]);
    stores.push({ asked: await askedOf(dbPath, limit), limit, named, spoiler, steps });
  }
} finally {
  await rm(home, { force: true, recursive: true });
}
const text = `[\n${stores.map((store) => JSON.stringify(store)).join(',\n')}\n]\n`;
await (process.argv.length > 2
  ? Bun.write(Bun.stdout, text)
  : Bun.write(path.join(import.meta.dir, 'pull-request-stores.json'), text));
