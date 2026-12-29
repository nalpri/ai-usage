/**
 * Stores with Sessions, pull requests and tasks of Work, for the programs beside this one that say what the TypeScript
 * application makes of them: each has a case for each of its rules, and makes others at random.
 *
 *   bun <program> golden            writes the golden file, a case for each rule
 *   bun <program> compare 1 1000    says the cases of the rules, then random ones: a seed, and how many
 *
 * Whatever is random here is the same again for the same seed. The ids that the application makes have another one in
 * their place, made from their number, in the store of the next round too: some things have the order of their ids.
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { rowsOf } from '../golden/stores.js';

const root = path.resolve(import.meta.dir, '../../../..');
export const load = (file) => import(path.join(root, file));
const { runPromise } = await load('node_modules/effect/dist/Effect.js');
const { initializeUsageStore } = await load('packages/usage-store/src/writer.ts');

export const DESK = 'desk';
export const START = Date.parse('2026-06-20T10:00:00.000Z');
export const DAY = 86_400_000;

/** In the order that their rows need each other. */
const TABLES = [
  'served_report_revisions',
  'served_report_current',
  'served_report_rows',
  'claude_desktop_sessions',
  'pull_request_observations',
  'jira_issue_observations',
  'jira_sync_state',
  'work_threads',
  'work_thread_links',
  'work_thread_events',
  'work_thread_combinations',
  'work_thread_commands',
  'work_jira_intake',
  'work_session_branches',
  'work_session_branch_builds',
  'work_branch_reconciliation',
  'work_jira_intake',
];

const DIGEST = /^(.{8})(.{4})(.{4})(.{4})(.{12}).*/;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

export const iso = (ms) => new Date(ms).toISOString();
const IDS_OF_CASES = new Set();
export const uuid = (text) => {
  const id = createHash('sha256').update(text).digest('hex').replace(DIGEST, '$1-$2-$3-$4-$5');
  IDS_OF_CASES.add(id);
  return id;
};

/** `numbered` has the ids that were met before in the same case. */
const withNumberedIds = (text, numbered) =>
  text.replace(UUID, (id) => {
    if (IDS_OF_CASES.has(id)) {
      return id;
    }
    if (!numbered.has(id)) {
      numbered.set(id, uuid(`made ${numbered.size}`));
    }
    return numbered.get(id);
  });

export const insert = (database, table, row) => {
  const names = Object.keys(row);
  database
    .query(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
    .run(...Object.values(row));
};

/** Serves another report. The columns that nothing here reads have a value that means nothing. */
export const serve = (database, revision, sessions, { complete = 1 } = {}) => {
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
export const session = (id, branch, change = {}) => {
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

export const observe = (database, number, change = {}) =>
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

export const task = (database, id, change = {}) => {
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

export const link = (database, id, kind, key, change = {}) =>
  insert(database, 'work_thread_links', {
    created_at: iso(START - 5 * DAY),
    kind,
    link_id: uuid(`${id} ${kind} ${key} ${change.detached_at ?? ''}`),
    link_key: key,
    provenance: 'user',
    thread_id: uuid(id),
    ...change,
  });
export const DETACHED = { detached_at: iso(START - 2 * DAY) };

export const combine = (database, member, kept, change = {}) =>
  insert(database, 'work_thread_combinations', {
    combine_command_id: uuid(`combine ${member}`),
    combined_at: iso(START - DAY),
    kept_thread_id: uuid(kept),
    member_thread_id: uuid(member),
    ticket_key: 'jira:default/KEY-12',
    ...change,
  });
export const SEPARATED = { separate_command_id: uuid('separate'), separated_at: iso(START - 3_600_000) };

export const desktop = (database, id, title, change = {}) =>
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

export const PULL_REQUEST = 'github.com/garden/allotment#1';
export const ISSUE = 'jira:default/KEY-12';
export const BRANCH = 'branch:github.com/garden/allotment@';
export const many = (count, make) => Array.from({ length: count }, (_, at) => make(at));

let state = 0;
let seed = '';
const random = () => {
  state += 1;
  return createHash('sha256').update(`${seed} ${state}`).digest().readUIntBE(0, 6) / 2 ** 48;
};
export const below = (limit) => Math.floor(random() * limit);
export const pick = (values) => values[below(values.length)];
export const chance = (likelihood) => random() < likelihood;
export const several = (limit, make) => many(below(limit + 1), make);

export const HOSTS = ['github.com', 'github.com', 'GitHub.com', 'gh-work', 'GH-Home', 'gitlab.example', 'git_host'];
export const REPOSITORIES = [
  'garden/allotment',
  'garden/allotment',
  'Garden/Allotment',
  'garden/shed',
  'shed',
  'a b/c',
  'a/b/c',
];
export const BRANCHES = [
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
const ISSUES = ['jira:default/KEY-12', 'jira:default/KEY-12', 'jira:default/KEY-13', 'jira:site/KEY-12'];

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
      "UPDATE work_threads SET follow_state = 'done', done_at = ?, waiting_for = NULL, waiting_on_json = NULL WHERE thread_id = ?",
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
export const randomChange = (database, round, now) => {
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

/** What an effect gives, or why it failed. */
export const answerOf = async (effect) => {
  try {
    return await runPromise(effect);
  } catch (error) {
    if (error.reason === undefined) {
      throw error;
    }
    return { failure: error.reason, operation: error.operation };
  }
};

/** Runs a case, and gives the store before each round and the tables that changed in it. */
const run = async (dbPath, name, rounds, { act, first }) => {
  const database = new Database(dbPath);
  const numbered = new Map();
  const held = () => {
    const rows = rowsOf(database);
    return Object.fromEntries(TABLES.map((table) => [table, rows[table] ?? []]));
  };
  const hold = (rows) => {
    database.run('PRAGMA foreign_keys = OFF');
    database.run('BEGIN');
    for (const table of TABLES) {
      database.run(`DELETE FROM ${table}`);
      for (const row of rows[table] ?? []) {
        database.run(`INSERT INTO ${table} VALUES (${row})`);
      }
    }
    database.run('COMMIT');
  };
  hold({});
  let facts = first;
  const steps = [];
  for (const round of rounds) {
    database.run('BEGIN');
    facts = { ...facts, ...round(database) };
    database.run('COMMIT');
    const before = held();
    const answer = await act(dbPath, facts);
    const changed = Object.entries(held()).filter(([table, rows]) => rows.join('\n') !== before[table].join('\n'));
    const step = {
      answer,
      before: Object.fromEntries(Object.entries(before).filter(([, rows]) => rows.length > 0)),
      changed: Object.fromEntries(changed),
      facts: { ...facts, now: iso(facts.now) },
    };
    steps.push(JSON.parse(withNumberedIds(JSON.stringify(step), numbered)));
    hold({ ...before, ...steps.at(-1).changed });
  }
  database.close();
  return JSON.stringify({ name, steps });
};

/**
 * Says what the arguments of the program ask for. A round of a case changes the store, and gives the facts of the round;
 * those of the round before hold on, after the ones that come `first`. The `large` cases take too much room for the
 * golden file. `act` is what the application does with a store and these facts, and gives its answer.
 */
export const say = async ({ act, first, golden, large, randomRound, rules }) => {
  const [operation, ...given] = process.argv.slice(2);
  const storePath = path.join(mkdtempSync(path.join(tmpdir(), 'work-')), 'store.sqlite');
  await runPromise(initializeUsageStore({ dbPath: storePath }));
  const madeOf = (name, rounds) => run(storePath, name, rounds, { act, first });
  if (operation === 'golden') {
    const lines = [];
    for (const [name, rounds] of Object.entries(rules)) {
      lines.push(await madeOf(name, rounds));
    }
    writeFileSync(path.join(import.meta.dir, '../golden', golden), `${lines.join('\n')}\n`);
  } else if (operation === 'compare') {
    for (const [name, rounds] of Object.entries({ ...rules, ...large })) {
      console.log(await madeOf(name, rounds));
    }
    const [prefix, count] = given;
    for (let store = 0; store < Number(count); store += 1) {
      seed = `${prefix}:${store}`;
      state = 0;
      console.log(await madeOf(seed, many(3, randomRound)));
    }
  } else {
    throw new Error(`There is no "${operation}"`);
  }
};
