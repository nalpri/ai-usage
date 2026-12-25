/** What becomes of the branches of Work over several reports, for `golden/branches.jsonl`. */
import {
  answerOf,
  BRANCH,
  BRANCHES,
  below,
  chance,
  combine,
  DAY,
  DESK,
  DETACHED,
  desktop,
  HOSTS,
  ISSUE,
  iso,
  link,
  load,
  many,
  observe,
  PULL_REQUEST,
  pick,
  REPOSITORIES,
  randomChange,
  SEPARATED,
  START,
  say,
  serve,
  session,
  several,
  task,
} from './work.js';

const { reconcileWorkBranches } = await load('packages/usage-store/src/writer.ts');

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
  'a branch that the index has in other letters': [
    (db) => serve(db, 'one', [session('a', 'feature/a')]),
    (db) => {
      for (const table of ['work_thread_events', 'work_thread_links', 'work_threads']) {
        db.run(`DELETE FROM ${table}`);
      }
      db.run("UPDATE work_session_branches SET link_key = 'branch:github.com/Garden/Allotment@Feature/A'");
    },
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
  'a repository has a longer name than a task can tell': [
    (db) =>
      serve(db, 'one', [
        session('a', 'feature/a', {
          vcs: { repository: { host: 'github.com', ownerPath: `garden/${'a'.repeat(210)}` } },
        }),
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

await say({
  act: (dbPath, { defaultBranches, hostAliases, now, sharedBranches }) =>
    answerOf(
      reconcileWorkBranches({
        dbPath,
        defaultBranchOf: (folder) => defaultBranches[folder] ?? null,
        hostAliases: Object.fromEntries(hostAliases),
        machineId: DESK,
        now: iso(now),
        sharedBranches,
      }),
    ),
  first: { defaultBranches: {}, hostAliases: [], now: START, sharedBranches: [] },
  golden: 'branches.jsonl',
  large: LARGE,
  randomRound,
  rules: RULES,
});
