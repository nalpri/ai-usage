/**
 * The branches of Work on the TypeScript side: stores with Sessions, pull requests and tasks, and what the
 * reconciliation makes of them, over several reports.
 *
 *   bun branches.js golden            writes `golden/branches.jsonl`, a case for each rule
 *   bun branches.js compare 1 1000    says the cases of the rules, then random ones: a seed, and how many
 *
 * Whatever is random here is the same again for the same seed. The ids that the application makes have another one in
 * their place, made from their number.
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { rowsOf } from '../golden/stores.js';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const { runPromise } = await load('node_modules/effect/dist/Effect.js');
const { initializeUsageStore, reconcileWorkBranches } = await load('packages/usage-store/src/writer.ts');

const DESK = 'desk';
const START = Date.parse('2026-06-20T10:00:00.000Z');
const DAY = 86_400_000;
/** In the order that their rows need each other. */
const TABLES = [
  'served_report_revisions',
  'served_report_current',
  'served_report_rows',
  'claude_desktop_sessions',
  'pull_request_observations',
  'work_threads',
  'work_thread_links',
  'work_thread_events',
  'work_thread_combinations',
  'work_session_branches',
  'work_session_branch_builds',
  'work_branch_reconciliation',
];

const DIGEST = /^(.{8})(.{4})(.{4})(.{4})(.{12}).*/;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

const iso = (ms) => new Date(ms).toISOString();
const IDS_OF_CASES = new Set();
const uuid = (text) => {
  const id = createHash('sha256').update(text).digest('hex').replace(DIGEST, '$1-$2-$3-$4-$5');
  IDS_OF_CASES.add(id);
  return id;
};

const withNumberedIds = (text) => {
  const numbered = new Map();
  return text.replace(UUID, (id) => {
    if (IDS_OF_CASES.has(id)) {
      return id;
    }
    if (!numbered.has(id)) {
      numbered.set(id, uuid(`made ${numbered.size}`));
    }
    return numbered.get(id);
  });
};

const insert = (database, table, row) => {
  const names = Object.keys(row);
  database
    .query(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
    .run(...Object.values(row));
};

/** Serves another report. The columns that nothing here reads have a value that means nothing. */
const serve = (database, revision, sessions, { complete = 1 } = {}) => {
  for (const table of ['served_report_current', 'served_report_rows', 'served_report_revisions']) {
    database.run(`DELETE FROM ${table}`);
  }
  const filled = (table, row) => {
    const columns = database.query(`PRAGMA table_info(${table})`).all();
    for (const { dflt_value, name, notnull, type } of columns) {
      if (notnull && dflt_value === null && !(name in row)) {
        row[name] = type === 'TEXT' ? '' : 0;
      }
    }
    insert(database, table, row);
  };
  filled('served_report_revisions', { complete, projection_schema_version: 1, revision });
  filled('served_report_current', { revision, singleton: 1 });
  sessions.forEach(({ machineId = DESK, ...row }, at) => {
    filled('served_report_rows', {
      machine_id: machineId,
      ordinal: at,
      revision,
      row_id: `row-${at}`,
      source_authority: 'local-observed',
      source_row_json: JSON.stringify(row),
    });
  });
};

/** A Session of the operator on a branch of `github.com/garden/allotment`. */
const session = (id, branch, change = {}) => {
  const { source = {}, vcs = {}, ...row } = change;
  return {
    date: iso(START - 3_600_000),
    origin: 'human',
    sessionLabel: `Session ${id}`,
    titleSource: 'harness',
    ...row,
    source: {
      harnessKey: 'claude',
      sourcePath: '/work/allotment',
      sourceSessionId: id,
      vcs: {
        branches: [branch].flat().map((name) => ({ name })),
        partial: false,
        repository: { host: 'github.com', ownerPath: 'garden/allotment' },
        ...vcs,
      },
      ...source,
    },
  };
};

const observe = (database, number, change = {}) =>
  insert(database, 'pull_request_observations', {
    base_ref: 'main',
    cross_repository: 0,
    head_ref: `feature/${number}`,
    host: 'github.com',
    machine_id: DESK,
    number,
    observed_at: iso(START - DAY),
    outcome: 'observed',
    repository: 'garden/allotment',
    state: 'OPEN',
    ...change,
  });

const task = (database, id, change = {}) => {
  const done = change.follow_state === 'done' ? { done_at: iso(START - DAY) } : {};
  insert(database, 'work_threads', {
    created_at: iso(START - 5 * DAY),
    follow_revision: 1,
    follow_state: 'following',
    last_activity_at: iso(START - 5 * DAY),
    machine_id: DESK,
    origin: 'user',
    thread_id: uuid(id),
    title: `Task ${id}`,
    updated_at: iso(START - 5 * DAY),
    ...done,
    ...change,
  });
};

const link = (database, id, kind, key, change = {}) =>
  insert(database, 'work_thread_links', {
    created_at: iso(START - 5 * DAY),
    kind,
    link_id: uuid(`${id} ${kind} ${key} ${change.detached_at ?? ''}`),
    link_key: key,
    provenance: 'user',
    thread_id: uuid(id),
    ...change,
  });
const DETACHED = { detached_at: iso(START - 2 * DAY) };

const combine = (database, member, kept, change = {}) =>
  insert(database, 'work_thread_combinations', {
    combine_command_id: uuid(`combine ${member}`),
    combined_at: iso(START - DAY),
    kept_thread_id: uuid(kept),
    member_thread_id: uuid(member),
    ticket_key: 'jira:default/KEY-12',
    ...change,
  });
const SEPARATED = { separate_command_id: uuid('separate'), separated_at: iso(START - 3_600_000) };

const desktop = (database, id, title, change = {}) =>
  insert(database, 'claude_desktop_sessions', {
    account_directory: 'account',
    archived: 0,
    cli_session_id: id,
    content_hash: '',
    created_at: iso(START - DAY),
    cwd: '/work',
    declared_pull_requests_json: '[]',
    desktop_session_id: `desktop-${id}-${title}`,
    file_modified_at: iso(START - DAY),
    file_path: '/desktop.json',
    first_imported_at: iso(START),
    format: 'claude-desktop-session-v1',
    last_activity_at: iso(START - DAY),
    last_imported_at: iso(START),
    machine_id: DESK,
    observed_at: iso(START),
    open_suggestions_json: '[]',
    organization_directory: 'organization',
    prior_cli_session_ids_json: '[]',
    resolved_suggestions_json: '{}',
    side_session_notes_json: '[]',
    title,
    title_source: 'auto',
    written_branches_json: '[]',
    ...change,
  });

const LEGIBLE = {
  created_at: '2026-06-01',
  done_at: null,
  done_reason: null,
  follow_revision: 1,
  follow_state: 'following',
  note: null,
  objective: null,
  origin: 'user',
  origin_key: null,
  project_label: null,
  title: 'Fine',
  updated_at: '2026-06-01',
  waiting_for: null,
  waiting_on_json: null,
};
const waiting = (since) => ({
  follow_state: 'waiting',
  waiting_on_json: JSON.stringify({ kind: 'jira-update', linkKey: 'k', since }),
});
/** Each breaks one rule of a task, in all of its columns. */
const UNREADABLE = [
  { follow_state: 'waiting', waiting_on_json: 'null' },
  { follow_state: 'waiting', waiting_on_json: '{"kind":"jira-update","linkKey":"k","since":"2026-06-01","more":1}' },
  waiting('some day'),
  { follow_state: 'waiting', waiting_for: ' ' },
  { title: 'a'.repeat(201) },
  { title: ' ' },
  { follow_revision: 1.5 },
  { created_at: 'some day' },
  { updated_at: '' },
  { done_at: 'some day', follow_state: 'done' },
  { done_at: '2026-06-01', done_reason: ' ', follow_state: 'done' },
  { note: Buffer.from([0]) },
  { note: 'a'.repeat(2001) },
  { objective: ' ' },
  { objective: 'a'.repeat(513) },
  { origin: 'session', origin_key: '' },
  { project_label: '\u{a0}' },
];
const alter = (database, change) => {
  const columns = { ...LEGIBLE, ...change };
  const set = Object.keys(columns).map((name) => `${name} = ?`);
  database.query(`UPDATE work_threads SET ${set.join(', ')}`).run(...Object.values(columns));
};

const PULL_REQUEST = 'github.com/garden/allotment#1';
const ISSUE = 'jira:default/KEY-12';
const BRANCH = 'branch:github.com/garden/allotment@';
const many = (count, make) => Array.from({ length: count }, (_, at) => make(at));

/**
 * A case for each rule. A round changes the store and says when it is and what the machine says; the facts of the round
 * before hold on.
 */
const RULES = {
  'no report is served': [() => undefined],
  'a report on its way is not served': [(db) => serve(db, 'one', [session('a', 'feature/a')], { complete: 0 })],
  'a branch becomes a task': [(db) => serve(db, 'one', [session('a', 'feature/a')])],
  'the same report changes nothing': [
    (db) => serve(db, 'one', [session('a', 'feature/a')]),
    () => ({ now: START + DAY }),
  ],
  'other aliases make the index anew': [
    (db) => {
      serve(db, 'one', [session('a', 'feature/a', { vcs: { repository: { host: 'GH-Work', ownerPath: 'G/A' } } })]);
      return {
        hostAliases: [
          ['gh-work', 'github.com'],
          ['GH-WORK', 'GitHub.com'],
          ['a-host', 'b'],
          ['a.host', 'c'],
          ['B', 'c'],
        ],
      };
    },
    () => ({ hostAliases: [] }),
  ],
  // The name of the first list keeps its place before the other spelling, though it has its host from the second one.
  'a name of a host in two spellings': [
    (db) => {
      serve(db, 'one', [session('a', 'feature/a', { vcs: { repository: { host: 'gh', ownerPath: 'g/a' } } })]);
      return {
        hostAliases: [
          ['gh', 'ssh.example'],
          ['GH', 'github.com'],
          ['gh', 'gitlab.example'],
        ],
      };
    },
  ],
  // An accent of its own and one with its letter are one name to a reader.
  'names of hosts that a reader takes for one': [
    (db) => {
      serve(db, 'one', [session('a', 'feature/a')]);
      return {
        hostAliases: [
          ['\u{e9}', 'a.example'],
          ['e\u{301}', 'b.example'],
        ],
      };
    },
    () => ({
      hostAliases: [
        ['e\u{301}', 'b.example'],
        ['\u{e9}', 'a.example'],
      ],
    }),
  ],
  // Git takes a space that does not break for the name of a branch, and no task can have such a title.
  'a task that nobody could read is not made': [
    (db) =>
      serve(db, 'one', [
        session('a', 'feature/a'),
        session('b', '\u{a0}', { date: iso(START - 1000), titleSource: 'id' }),
      ]),
  ],
  'a branch without a name has the title of its Session': [
    (db) => serve(db, 'one', [session('a', '\u{a0}'), session('b', '\u{3000}', { sessionLabel: '\u{a0}b' })]),
  ],
  'a Session with several branches is on each once': [
    (db) => serve(db, 'one', [session('a', ['feature/a', 'feature/b', 'feature/a', 'HEAD', '', 'a..b', 'x.lock'])]),
  ],
  'branches that are no names are left out': [
    (db) =>
      serve(db, 'one', [
        session('a', 'x', { vcs: { branches: [null, 'x', { name: 4 }, [{ name: 'y' }], { name: 'feature/a' }] } }),
        session('b', 'x', { vcs: { branches: { name: 'x' } } }),
        session('c', []),
      ]),
  ],
  'a place that is not known says nothing': [
    (db) =>
      serve(db, 'one', [
        session('a', 'x', { vcs: { partial: true } }),
        session('b', 'x', { vcs: { partial: undefined } }),
        session('c', 'x', { vcs: { repository: null } }),
        session('d', 'x', { vcs: { repository: { host: 4, ownerPath: 'garden/allotment' } } }),
        session('e', 'x', { vcs: { repository: { host: 'github.com', ownerPath: 'allotment' } } }),
        session('f', 'x', { vcs: { repository: { host: 'github.com', ownerPath: 'a/b/c' } } }),
        session('g', 'x', { source: { sourceSessionId: undefined } }),
        session('h', 'x', { source: { harnessKey: 3 } }),
      ]),
  ],
  'only the operator starts a task': [
    (db) =>
      serve(db, 'one', [
        session('a', 'b/classifier', { origin: 'classifier' }),
        session('b', 'b/subagent', { origin: 'subagent' }),
        session('c', 'b/child', { source: { parentSourceSessionId: 'a' } }),
        session('d', 'b/exec', { source: { launchMode: 'exec' } }),
        session('e', 'b/codex-older', { source: { harnessKey: 'codex' } }),
        session('f', 'b/codex-exec', { source: { harnessKey: 'codex', launchMode: 'exec' } }),
        session('g', 'b/codex', { source: { harnessKey: 'codex', launchMode: 'interactive' } }),
        session('h', 'b/unknown', { origin: 'unknown' }),
        session('i', 'b/no-origin', { origin: null }),
        session('j', 'b/handed-over', { source: { harnessKey: 'codex', launchMode: 'interactive' } }),
        session('j', 'b/same-id', {}),
        session('k', 'b/of-claude', {}),
        session('n', 'b/not-handed-over', { source: { harnessKey: 'codex', launchMode: 'interactive' } }),
        session('l', 'b/elsewhere', { machineId: 'laptop' }),
        session('m', 'main', {
          source: {
            delegatedSessions: [
              { harness: 'codex', sourceSessionId: 'j' },
              { harness: 'claude', sourceSessionId: 'k' },
              { harness: 'claude', sourceSessionId: 'n' },
              { harness: 'codex', sourceSessionId: ' ' },
              { harness: 'codex' },
              null,
            ],
          },
        }),
      ]),
  ],
  'the first Session names the task': [
    (db) =>
      serve(db, 'one', [
        session('late', 'feature/a', { date: iso(START - 1000) }),
        session('early', 'feature/a', { date: '2026-06-20T08:00:00+02:00', sessionLabel: `  ${'é'.repeat(250)}  ` }),
        session('b', 'feature/b', { sessionLabel: ' \n' }),
        session('c', 'feature/c', { titleSource: 'id' }),
        session('d', 'feature/d', { sessionLabel: null }),
        session('e', `feature/${'é'.repeat(230)}`, { titleSource: 'id' }),
      ]),
  ],
  'Claude Desktop names what has no title': [
    (db) => {
      desktop(db, 'a', '  From Desktop ');
      desktop(db, 'a', 'Older', { last_activity_at: iso(START - 2 * DAY) });
      desktop(db, 'b', 'Not used');
      desktop(db, 'c', 'Refused', { archived: 0, open_suggestions_json: 'no JSON' });
      desktop(db, 'x', 'Went on', { prior_cli_session_ids_json: '["d"]' });
      desktop(db, 'e', '  ');
      serve(db, 'one', [
        session('a', 'feature/a', { titleSource: 'id' }),
        session('b', 'feature/b'),
        session('c', 'feature/c', { titleSource: 'id' }),
        session('d', 'feature/d', { titleSource: 'id' }),
        session('e', 'feature/e', { titleSource: 'id' }),
      ]);
    },
  ],
  'older work makes no task, then or later': [
    (db) =>
      serve(db, 'one', [
        session('a', 'feature/a', { date: iso(START - 21 * DAY) }),
        session('b', 'feature/b', { date: iso(START - 21 * DAY - 1) }),
        session('c', 'feature/c', { date: null }),
        session('d', 'feature/d', { date: 'some day' }),
      ]),
    (db) => {
      serve(db, 'two', [
        session('b', 'feature/b', { date: iso(START - 21 * DAY - 1) }),
        session('e', 'feature/e', { date: iso(START - 20 * DAY) }),
      ]);
      return { now: START + 30 * DAY };
    },
  ],
  'a shared branch is nobody’s work': [
    (db) => {
      observe(db, 1, { base_ref: 'next', head_ref: 'pull/1' });
      observe(db, 2, { base_ref: 'merged', head_ref: 'pull/2', state: 'MERGED' });
      observe(db, 3, { cross_repository: 1, head_ref: 'from-a-fork' });
      observe(db, 4, { cross_repository: null, head_ref: 'not-said' });
      const branches = ['main', 'master', 'develop', 'development', 'trunk', 'release', 'usual', 'Main', 'next'];
      const others = ['merged', 'pull/1', 'from-a-fork', 'not-said', 'elsewhere'];
      serve(
        db,
        'one',
        [...branches, ...others].map((branch, at) =>
          session(`s${at}`, branch, { source: { sourcePath: branch === 'elsewhere' ? null : '/work/allotment' } }),
        ),
      );
      return { defaultBranches: { '/work/allotment': 'usual' }, sharedBranches: ['release'] };
    },
  ],
  'a task holds the head of its pull request': [
    (db) => {
      observe(db, 1, { head_ref: 'older', observed_at: iso(START - 2 * DAY) });
      observe(db, 1, { head_ref: 'feature/1', host: 'GitHub.com', repository: 'Garden/Allotment' });
      observe(db, 1, { head_ref: 'failed', observed_at: iso(START), outcome: 'failed' });
      observe(db, 2, { cross_repository: 1 });
      observe(db, 3, { cross_repository: null });
      observe(db, 4, { head_ref: 'main' });
      observe(db, 5, { head_ref: null });
      observe(db, 6, { head_ref: 'a b' });
      observe(db, 7, { machine_id: 'laptop' });
      task(db, 'a');
      for (const number of [1, 2, 3, 4, 5, 6, 7]) {
        link(db, 'a', 'pull-request', `github.com/Garden/allotment#${number}`);
      }
      observe(db, 8);
      link(db, 'a', 'pull-request', 'github.com/garden/allotment#8', DETACHED);
      serve(db, 'one', [session('a', 'feature/1')]);
    },
    () => undefined,
  ],
  'the task that another is kept in holds the head': [
    (db) => {
      observe(db, 1);
      task(db, 'member');
      task(db, 'kept');
      combine(db, 'member', 'kept');
      link(db, 'member', 'pull-request', PULL_REQUEST);
      observe(db, 2);
      task(db, 'separated');
      combine(db, 'separated', 'kept', SEPARATED);
      link(db, 'separated', 'pull-request', 'github.com/garden/allotment#2');
      serve(db, 'one', []);
    },
  ],
  'a branch that was detached is not brought back': [
    (db) => {
      observe(db, 1);
      task(db, 'a');
      link(db, 'a', 'pull-request', PULL_REQUEST);
      link(db, 'a', 'branch', `${BRANCH}feature/1`, DETACHED);
      link(db, 'a', 'branch', 'branch:GitHub.com/Garden/allotment@feature/a', DETACHED);
      link(db, 'a', 'branch', `${BRANCH}Feature/b`);
      task(db, 'made', { origin: 'session', origin_key: `${BRANCH}feature/c` });
      serve(db, 'one', [session('a', 'feature/a'), session('b', 'feature/b'), session('c', 'feature/c')]);
    },
  ],
  'a task that was ended or renamed stays so': [
    (db) => serve(db, 'one', [session('a', 'feature/a'), session('b', 'feature/b')]),
    (db) => {
      db.run("UPDATE work_threads SET title = 'My name', follow_state = 'done', done_at = ?", [iso(START)]);
      db.run('UPDATE work_thread_links SET detached_at = ?', [iso(START)]);
      serve(db, 'two', [session('a', 'feature/a', { sessionLabel: 'Another' }), session('c', 'feature/b')]);
      return { now: START + DAY };
    },
  ],
  'a branch goes to the one open task of its issue': [
    (db) => {
      task(db, 'linked');
      link(db, 'linked', 'jira-issue', ISSUE);
      task(db, 'made', { origin: 'jira-issue', origin_key: 'jira:default/KEY-13' });
      observe(db, 1, { head_ref: 'fix/KEY-14/a' });
      task(db, 'proposed', {
        waiting_for: 'x',
        waiting_on_json: `{"kind":"jira-update","linkKey":"k","since":"2026-06-01"}`,
        follow_state: 'waiting',
      });
      link(db, 'proposed', 'pull-request', 'GitHub.com/garden/allotment#1');
      link(db, 'proposed', 'branch', `${BRANCH}fix/KEY-14/a`, DETACHED);
      observe(db, 2, { head_ref: 'fix/KEY-15-title' });
      task(db, 'named-otherwise');
      link(db, 'named-otherwise', 'pull-request', 'github.com/garden/allotment#2');
      serve(db, 'one', [
        session('a', 'fix/KEY-12/a'),
        session('b', 'fix/KEY-13/b'),
        session('c', 'KEY-14'),
        session('d', 'fix/KEY-12/KEY-13'),
        session('e', 'fix/KEY-12-title'),
        session('f', 'fix/KEY-0/none'),
        session('g', 'fix/key-12/small'),
        session('h', 'fix/KEY-15/h'),
        session('i', 'fix/KEY-16_title'),
      ]);
    },
  ],
  'a task that is made follows a free issue': [
    (db) => {
      observe(db, 1, { head_ref: 'KEY-14' });
      task(db, 'review', { intent: 'review' });
      link(db, 'review', 'pull-request', PULL_REQUEST);
      task(db, 'elsewhere', { machine_id: 'laptop' });
      link(db, 'elsewhere', 'jira-issue', 'jira:default/KEY-15');
      serve(db, 'one', [
        session('a', 'fix/KEY-12/a'),
        session('b', 'fix/KEY-12/b'),
        session('c', 'fix/KEY-14/c'),
        session('d', 'fix/KEY-15/d'),
      ]);
    },
  ],
  'an issue that was ended is not followed again': [
    (db) => {
      task(db, 'done', { follow_state: 'done' });
      link(db, 'done', 'jira-issue', ISSUE);
      task(db, 'refused');
      link(db, 'refused', 'jira-issue', 'jira:default/KEY-13', DETACHED);
      link(db, 'refused', 'jira-issue', 'jira:default/KEY-13');
      serve(db, 'one', [session('a', 'fix/KEY-12/a'), session('b', 'fix/KEY-13/b')]);
    },
  ],
  'several open tasks of an issue are not chosen from': [
    (db) => {
      for (const id of ['a', 'b']) {
        task(db, id);
        link(db, id, 'jira-issue', ISSUE);
      }
      serve(db, 'one', [session('a', 'fix/KEY-12/a')]);
    },
  ],
  'a combination answers as one task': [
    (db) => {
      for (const id of ['kept', 'member', 'other', 'its-member']) {
        task(db, id);
      }
      link(db, 'kept', 'jira-issue', ISSUE);
      link(db, 'member', 'jira-issue', ISSUE);
      combine(db, 'member', 'kept');
      link(db, 'other', 'jira-issue', 'jira:default/KEY-13');
      link(db, 'its-member', 'jira-issue', 'jira:default/KEY-13', DETACHED);
      combine(db, 'its-member', 'other');
      serve(db, 'one', [session('a', 'fix/KEY-12/a'), session('b', 'fix/KEY-13/b')]);
    },
  ],
  'a task has 64 links': [
    (db) => {
      observe(db, 1);
      task(db, 'full');
      link(db, 'full', 'jira-issue', ISSUE);
      link(db, 'full', 'pull-request', PULL_REQUEST);
      for (const at of many(62, (number) => number)) {
        link(db, 'full', 'session', `session:desk/claude/${at}`);
      }
      task(db, 'almost');
      link(db, 'almost', 'jira-issue', 'jira:default/KEY-13');
      for (const at of many(62, (number) => number)) {
        link(db, 'almost', 'session', `session:desk/claude/${at}`);
      }
      link(db, 'almost', 'session', 'session:desk/claude/was', DETACHED);
      serve(db, 'one', [session('a', 'fix/KEY-12/a'), session('b', 'fix/KEY-13/b'), session('c', 'fix/KEY-13/c')]);
    },
  ],
  'one look makes 25 tasks': [
    (db) => {
      task(db, 'a');
      link(db, 'a', 'jira-issue', ISSUE);
      const late = session('z', 'fix/KEY-12/z', { date: iso(START) });
      serve(db, 'one', [...many(27, (at) => session(`s${at}`, `feature/${at}`)), late]);
    },
    () => undefined,
  ],
  'a task that cannot be read stops everything': [
    (db) => {
      task(db, 'broken', { follow_state: 'waiting', waiting_on_json: '{"kind":' });
      link(db, 'broken', 'jira-issue', ISSUE);
      serve(db, 'one', [session('a', 'fix/KEY-12/a'), session('b', 'feature/b')]);
    },
    ...UNREADABLE.map((change) => (db) => alter(db, change)),
    (db) => alter(db, { note: 'Fine', objective: 'Fine' }),
  ],
  // The Session with the smaller id, and of two spellings of a host the observation that was stored last.
  'what is of the same moment has an order': [
    (db) => {
      const opencode = { source: { harnessKey: 'opencode' } };
      serve(db, 'one', [session('b', 'feature/a'), session('a', 'feature/a', opencode), session('c', 'feature/a')]);
      observe(db, 1, { head_ref: 'older' });
      observe(db, 1, { head_ref: 'newer', host: 'GitHub.com' });
      observe(db, 2, { base_ref: 'next', head_ref: 'pull/2' });
      observe(db, 2, { base_ref: 'main', head_ref: 'pull/2', host: 'GitHub.com' });
      task(db, 'a');
      link(db, 'a', 'pull-request', PULL_REQUEST);
    },
    (db) => serve(db, 'two', [session('d', 'next')]),
  ],
  'a Session says whom it handed work to, up to a limit': [
    (db) => {
      const other = { harness: 'claude', sourceSessionId: 'x' };
      const handed = (id) => ({ harness: 'codex', sourceSessionId: id });
      const codex = { harnessKey: 'codex', launchMode: 'interactive' };
      const long = (id, length) => {
        const without = JSON.stringify([{ ...handed(id), note: '' }]).length;
        return [{ ...handed(id), note: 'é'.repeat(length - without) }];
      };
      const lists = [
        [...many(31, () => other), handed('32nd'), handed('33rd')],
        long('as-long', 20_000),
        long('too-long', 20_001),
      ];
      serve(db, 'one', [
        ...lists.map((delegatedSessions, at) => session(`s${at}`, 'main', { source: { delegatedSessions } })),
        ...['32nd', '33rd', 'as-long', 'too-long'].map((id) => session(id, `feature/${id}`, { source: codex })),
      ]);
    },
  ],
  'the pull request of a task of another machine is not looked at': [
    (db) => {
      observe(db, 1);
      task(db, 'a', { machine_id: 'laptop' });
      link(db, 'a', 'pull-request', PULL_REQUEST);
      serve(db, 'one', []);
    },
  ],
};

/** The cases that take too much room for the golden file. */
const LARGE = {
  'one look takes 500 branches': [
    (db) => {
      const late = session('z', 'fix/KEY-12/z', { date: iso(START) });
      task(db, 'a');
      link(db, 'a', 'jira-issue', ISSUE);
      const shared = (at) => ({ vcs: { repository: { host: 'github.com', ownerPath: `garden/${at}` } } });
      serve(db, 'one', [...many(500, (at) => session(`s${at}`, 'main', shared(at))), late]);
    },
  ],
  'one look takes 500 pull requests': [
    (db) => {
      for (const at of many(60, (number) => number)) {
        task(db, `t${at}`);
      }
      for (const at of many(501, (number) => number)) {
        observe(db, at + 1);
        link(db, `t${at % 60}`, 'pull-request', `github.com/garden/allotment#${at + 1}`);
      }
      serve(db, 'one', []);
    },
    () => undefined,
  ],
};

let state = 0;
let seed = '';
const random = () => {
  state += 1;
  return createHash('sha256').update(`${seed} ${state}`).digest().readUIntBE(0, 6) / 2 ** 48;
};
const below = (limit) => Math.floor(random() * limit);
const pick = (values) => values[below(values.length)];
const chance = (likelihood) => random() < likelihood;
const several = (limit, make) => many(below(limit + 1), make);

const HOSTS = ['github.com', 'github.com', 'GitHub.com', 'gh-work', 'GH-Home', 'gitlab.example', 'git_host'];
const REPOSITORIES = [
  'garden/allotment',
  'garden/allotment',
  'Garden/Allotment',
  'garden/shed',
  'shed',
  'a b/c',
  'a/b/c',
];
const BRANCHES = [
  ...['main', 'develop', 'release', 'usual', 'next', 'HEAD', '.invalid', 'a..b', '', 'été/plot', 'feature/a'],
  ...[
    'feature/b',
    'feature/B',
    'fix/KEY-12/a',
    'fix/KEY-12/b',
    'KEY-12',
    'fix/KEY-12/KEY-13',
    'fix/KEY-13/x',
    'KEY-0',
    '\u{a0}',
  ],
  ...['fix/key-12/x', 'pull/1', 'pull/2', 'KEY-13/pull', 'a@b', 'x'.repeat(255), 'x'.repeat(256)],
];
const ALIASES = [
  [],
  [['gh-work', 'github.com']],
  [
    ['GH-home', 'GitHub.com'],
    ['gh-work', 'github.com'],
  ],
  [
    ['gh-home', 'gitlab.example'],
    ['GH-HOME', 'github.com'],
    ['gh-home', 'git.example'],
  ],
];
const ISSUES = ['jira:default/KEY-12', 'jira:default/KEY-12', 'jira:default/KEY-13', 'jira:site/KEY-12'];
const FOLDERS = ['/work/allotment', '/work/shed', '/work/other', null];
const TITLES = [
  'Plant beans',
  '  Water  ',
  '',
  ' ',
  'é'.repeat(230),
  '😀'.repeat(120),
  'a "quoted" \\ name\n\t\u{1}',
  null,
  7,
];
const DATES = [-0.1, -1, -5, -20.9, -21, -22, -60];

const randomDate = (now) => {
  if (chance(0.06)) {
    return pick([null, 'some day', '', '2026-06-19', '2026-06-19T08:00:00+02:00']);
  }
  return iso(now + pick(DATES) * DAY);
};

const randomSession = (at, now) => {
  const harness = pick(['claude', 'claude', 'codex', 'codex', 'opencode']);
  return session(`s${chance(0.1) ? below(6) : at}`, several(2, () => pick(BRANCHES)).concat(pick(BRANCHES)), {
    date: randomDate(now),
    machineId: chance(0.12) ? 'laptop' : DESK,
    origin: pick(['human', 'human', 'human', 'human', 'subagent', 'classifier', 'unknown', null]),
    sessionLabel: pick(TITLES),
    source: {
      delegatedSessions: chance(0.15)
        ? several(3, () => ({ harness: pick(['codex', 'codex', 'claude']), sourceSessionId: `s${below(14)}` }))
        : undefined,
      harnessKey: harness,
      launchMode: pick(['interactive', 'interactive', 'interactive', 'exec', undefined]),
      parentSourceSessionId: chance(0.1) ? 's1' : undefined,
      sourcePath: pick(FOLDERS),
    },
    titleSource: pick(['harness', 'harness', 'id', 'desktop', undefined]),
    vcs: {
      partial: pick([false, false, false, false, false, false, false, true, undefined, 0]),
      repository: chance(0.05) ? null : { host: pick(HOSTS), ownerPath: pick(REPOSITORIES) },
      ...(chance(0.04) ? { branches: pick([[], [null, { name: 1 }], {}, null]) } : {}),
    },
  });
};

const uuidsOf = (database) => database.query('SELECT thread_id FROM work_threads ORDER BY rowid').values().flat();

const observeAtRandom = (database, now) => {
  for (const _ of several(3, () => 0)) {
    const at = iso(now - below(1000) * 60_000);
    database.run('DELETE FROM pull_request_observations WHERE observed_at = ?', [at]);
    observe(database, 1 + below(4), {
      base_ref: pick(['main', 'next', 'feature/a', null]),
      cross_repository: pick([0, 0, 0, 1, null]),
      head_ref: pick([...BRANCHES.slice(9, 24), null]),
      host: pick(['github.com', 'github.com', 'GitHub.com']),
      machine_id: chance(0.1) ? 'laptop' : DESK,
      observed_at: at,
      outcome: pick(['observed', 'observed', 'observed', 'observed', 'failed']),
      repository: pick(['garden/allotment', 'garden/allotment', 'Garden/Allotment', 'garden/shed']),
      state: pick(['OPEN', 'OPEN', 'MERGED', 'CLOSED']),
    });
  }
};

const makeTasksAtRandom = (database, round, now) => {
  for (const at of several(3, (number) => number)) {
    const follow = pick(['following', 'following', 'following', 'waiting', 'done']);
    const origin = pick(['user', 'user', 'jira-issue', 'session']);
    const key = { 'jira-issue': pick(ISSUES), session: `${BRANCH}${pick(BRANCHES)}`, user: null }[origin];
    if (key !== null && database.query('SELECT 1 FROM work_threads WHERE origin_key = ?').get(key) !== null) {
      continue;
    }
    task(database, `${seed} ${round} ${at}`, {
      created_at: iso(now - below(9) * DAY),
      follow_state: follow,
      intent: pick([null, 'change', 'change', 'review', 'analysis']),
      machine_id: chance(0.08) ? 'laptop' : DESK,
      note: chance(0.2) ? 'A note' : null,
      origin,
      origin_key: key,
      ...(chance(0.02) ? { title: pick(['', 'a'.repeat(201)]) } : {}),
      ...(follow === 'waiting' && chance(0.3)
        ? { waiting_on_json: pick(['{', 'null', '{"kind":"jira-update"}']) }
        : {}),
    });
  }
};

const linkAtRandom = (database, thread, now) => {
  for (const _ of several(2, () => 0)) {
    const kind = pick(['pull-request', 'pull-request', 'jira-issue', 'jira-issue', 'branch', 'session']);
    const key = {
      branch: `branch:${pick(['github.com', 'GitHub.com'])}/${pick(REPOSITORIES.slice(0, 4))}@${pick(BRANCHES)}`,
      'jira-issue': pick(ISSUES),
      'pull-request': `${pick(['github.com', 'GitHub.com'])}/garden/${pick(['allotment', 'shed'])}#${1 + below(4)}`,
      session: `session:desk/claude/s${below(9)}`,
    }[kind];
    const detached = chance(0.25) ? iso(now - below(9) * 3_600_000) : null;
    database
      .query(
        `INSERT OR IGNORE INTO work_thread_links (link_id, thread_id, kind, link_key, provenance, created_at, detached_at)
           VALUES (?, ?, ?, ?, 'user', ?, ?)`,
      )
      .run(uuid(`${seed} ${state}`), thread, kind, key, iso(now - below(5) * 3_600_000), detached);
  }
  if (chance(0.1)) {
    database.run('UPDATE work_thread_links SET detached_at = ? WHERE thread_id = ? AND detached_at IS NULL', [
      iso(now),
      thread,
    ]);
  }
  if (chance(0.1)) {
    database.run(
      "UPDATE work_threads SET follow_state = 'done', done_at = ?, waiting_on_json = NULL WHERE thread_id = ?",
      [iso(now), thread],
    );
  }
};

const combineAtRandom = (database, tasks, thread, now) => {
  const kept = pick(tasks);
  if (kept !== thread && chance(0.15)) {
    database
      .query(
        `INSERT OR IGNORE INTO work_thread_combinations (
             member_thread_id, kept_thread_id, ticket_key, combined_at, combine_command_id, separated_at, separate_command_id
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(thread, kept, ISSUE, iso(now), uuid(thread), ...(chance(0.3) ? [iso(now), uuid(kept)] : [null, null]));
  }
};

/** What the operator, GitHub and Claude Desktop do between two reports. */
const randomChange = (database, round, now) => {
  observeAtRandom(database, now);
  makeTasksAtRandom(database, round, now);
  const tasks = uuidsOf(database);
  for (const thread of tasks) {
    linkAtRandom(database, thread, now);
    combineAtRandom(database, tasks, thread, now);
  }
  for (const _ of several(2, () => 0)) {
    desktop(database, `s${below(14)}`, pick(['Named by Desktop', ' Trimmed ', '', 'd'.repeat(256)]), {
      desktop_session_id: `${round} ${state}`,
      last_activity_at: iso(now - below(9) * DAY),
      ...(chance(0.2) ? { open_suggestions_json: 'no JSON' } : {}),
    });
  }
};

const randomRound = (round) => (database) => {
  const now = START + round * below(12) * DAY;
  if (round === 0 || chance(0.8)) {
    serve(
      database,
      `revision-${round}`,
      several(14, (at) => randomSession(at, now)),
    );
  }
  randomChange(database, round, now);
  return {
    defaultBranches: { '/work/allotment': 'usual', '/work/shed': pick(['main', 'feature/a']) },
    now,
    ...(round === 0 || chance(0.3) ? { hostAliases: pick(ALIASES) } : {}),
    sharedBranches: ['release'],
  };
};

const answerOf = async (dbPath, { defaultBranches, hostAliases, now, sharedBranches }) => {
  try {
    return await runPromise(
      reconcileWorkBranches({
        dbPath,
        defaultBranchOf: (folder) => defaultBranches[folder] ?? null,
        hostAliases: Object.fromEntries(hostAliases),
        machineId: DESK,
        now: iso(now),
        sharedBranches,
      }),
    );
  } catch (error) {
    return { failure: error.reason, operation: error.operation };
  }
};

/** Runs a case, and gives the store before each round and the tables that changed in it. */
const run = async (dbPath, name, rounds) => {
  const database = new Database(dbPath);
  const held = () => {
    const rows = rowsOf(database);
    return Object.fromEntries(TABLES.map((table) => [table, rows[table] ?? []]));
  };
  for (const table of TABLES.toReversed()) {
    database.run(`DELETE FROM ${table}`);
  }
  let facts = { defaultBranches: {}, hostAliases: [], now: START, sharedBranches: [] };
  const steps = [];
  for (const round of rounds) {
    database.run('BEGIN');
    facts = { ...facts, ...round(database) };
    database.run('COMMIT');
    const before = held();
    const answer = await answerOf(dbPath, facts);
    const changed = Object.entries(held()).filter(([table, rows]) => rows.join('\n') !== before[table].join('\n'));
    steps.push({
      answer,
      before: Object.fromEntries(Object.entries(before).filter(([, rows]) => rows.length > 0)),
      changed: Object.fromEntries(changed),
      facts: { ...facts, now: iso(facts.now) },
    });
  }
  database.close();
  return withNumberedIds(JSON.stringify({ name, steps }));
};

const [operation, ...given] = process.argv.slice(2);
const directory = mkdtempSync(path.join(tmpdir(), 'branches-'));
const storePath = path.join(directory, 'store.sqlite');
await runPromise(initializeUsageStore({ dbPath: storePath }));
if (operation === 'golden') {
  const lines = [];
  for (const [name, rounds] of Object.entries(RULES)) {
    lines.push(await run(storePath, name, rounds));
  }
  writeFileSync(path.join(import.meta.dir, '../golden/branches.jsonl'), `${lines.join('\n')}\n`);
} else if (operation === 'compare') {
  for (const [name, rounds] of Object.entries({ ...RULES, ...LARGE })) {
    console.log(await run(storePath, name, rounds));
  }
  const [first, count] = given;
  for (let store = 0; store < Number(count); store += 1) {
    seed = `${first}:${store}`;
    state = 0;
    console.log(await run(storePath, seed, many(3, randomRound)));
  }
} else {
  throw new Error(`branches.js does not know "${operation}"`);
}
