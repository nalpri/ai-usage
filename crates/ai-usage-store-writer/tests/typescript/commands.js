/** What the operator does to the tasks of Work, one command after another, for `golden/commands.jsonl`. */
import { Database } from 'bun:sqlite';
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
  ISSUE,
  insert,
  iso,
  link,
  load,
  many,
  observe,
  PULL_REQUEST,
  pick,
  randomChange,
  SEPARATED,
  START,
  say,
  several,
  task,
  uuid,
} from './work.js';

const { applyWorkThreadCommand } = await load('packages/usage-store/src/writer.ts');
const { queryWorkThreadCombineSuggestions } = await load('packages/usage-store/src/reader.ts');

const HOUR = 3_600_000;
const NOTHING = { acknowledgedRemainders: [], reason: null, waitingFor: null, waitingOn: null };
const REVIEW = { kind: 'pull-request-review', linkKey: 'GitHub.com/Garden/Allotment#1', since: iso(START - HOUR) };

let commands = 0;
let hours = 0;
/** A round that changes the store by `before`, and then gives a command. The clock goes on by an hour. */
const asks =
  (op, input, before = () => undefined) =>
  (database) => {
    before(database);
    commands += 1;
    hours += 1;
    return { command: { commandId: uuid(`command ${commands}`), op, ...input }, now: START + hours * HOUR };
  };
/** The same on a machine that has another id. */
const onMachine = (machine, round) => (database) => ({ ...round(database), machine });
const same = (before) => (database) => {
  before?.(database);
  hours += 1;
  return { now: START + hours * HOUR };
};

const create = (title, input = {}) =>
  asks('create', { intent: null, links: [], objective: null, projectLabel: null, title, ...input });
const toState = (id, expectedRevision, to, { before, ...input } = {}) =>
  asks('set-follow-state', { ...NOTHING, expectedRevision, threadId: uuid(id), to, ...input }, before);
const toLink = (id, kind, key, before) => asks('link', { key, kind, threadId: uuid(id) }, before);
const detachLink = (id, linkId, before) => asks('detach-link', { linkId, threadId: uuid(id) }, before);
const detachSession = (id, key, before) => asks('detach-session', { key, threadId: uuid(id) }, before);
const setNote = (id, note, before) => asks('set-note', { note, threadId: uuid(id) }, before);
const rename = (id, title, before) => asks('rename', { threadId: uuid(id), title }, before);
const combineAll = (kept, participants, before, ticketKey = ISSUE) =>
  asks(
    'combine',
    {
      participants: participants.map(([id, expectedRevision = 1]) => ({ expectedRevision, threadId: uuid(id) })),
      threadId: uuid(kept),
      ticketKey,
    },
    before,
  );
const separate = (id, expectedRevision, before) => asks('separate', { expectedRevision, threadId: uuid(id) }, before);
const dismiss = (key, dismissed, before) => asks('dismiss-intake', { dismissed, key }, before);

/** Tasks with a link to the ticket, the first one the oldest. */
const following = (changes) => (database) => {
  for (const [at, [id, change = {}]] of Object.entries(changes).entries()) {
    task(database, id, { created_at: iso(START - (9 - at) * DAY), ...change });
    link(database, id, 'jira-issue', ISSUE);
  }
};
const both = following({ a: {}, b: {} });
const refusedFor = (change, more = () => undefined) => [
  combineAll('a', [['a'], ['b']], (database) => {
    following({ a: change, b: {} })(database);
    more(database);
  }),
];
const SESSION = 'session:desk/claude/s1';

const RULES = {
  'a combination ends, and each task has what it had': [
    combineAll('b', [['a'], ['b', 4], ['c']], (database) => {
      following({
        a: {},
        b: { follow_revision: 4, origin: 'jira-issue', origin_key: ISSUE },
        c: { project_label: 'shed' },
      })(database);
      link(database, 'a', 'pull-request', PULL_REQUEST);
      link(database, 'c', 'session', SESSION);
      link(database, 'b', 'session', SESSION);
    }),
    rename('a', 'Another name'),
    combineAll('a', [
      ['a', 2],
      ['b', 5],
      ['c', 2],
    ]),
    toState('b', 4, 'waiting', { waitingOn: REVIEW }),
    toState('b', 5, 'waiting', { waitingOn: REVIEW }),
    separate('b', 6),
    toState('b', 6, 'following'),
    detachSession('b', SESSION),
    detachLink('b', uuid(`c jira-issue ${ISSUE} `)),
    separate('b', 6),
    separate('b', 7),
    separate('b', 8),
    combineAll('b', [
      ['a', 3],
      ['b', 8],
      ['c', 3],
    ]),
  ],
  'a combination is made and ended twice': [
    combineAll('a', [['a'], ['b']], (database) => {
      both(database);
      link(database, 'a', 'pull-request', PULL_REQUEST);
    }),
    toState('a', 2, 'waiting', { waitingOn: REVIEW }),
    separate('a', 3),
    toState('a', 4, 'following'),
    combineAll('a', [
      ['a', 5],
      ['b', 3],
    ]),
    separate('a', 6),
  ],
  'a combination is made only as it was shown': [
    combineAll('a', [['a'], ['x']], both),
    combineAll('a', [['a'], ['b', 2]]),
    combineAll('b', [['a'], ['b']]),
    combineAll('x', [['x'], ['b']]),
    combineAll('a', [['a'], ['b']], () => undefined, 'jira:default/KEY-13'),
    combineAll('a', [['a'], ['b']], following({ c: {} })),
    combineAll('a', [['a'], ['b'], ['c']], (database) =>
      database.run("UPDATE work_threads SET follow_state = 'done', done_at = '2026-06-02' WHERE thread_id = ?", [
        uuid('c'),
      ]),
    ),
    combineAll('a', [['a'], ['b']], (database) =>
      database.run("UPDATE work_threads SET machine_id = 'laptop' WHERE thread_id = ?", [uuid('b')]),
    ),
    combineAll('b', [['a'], ['b']], (database) =>
      database.run("UPDATE work_threads SET created_at = '2026-06-01', machine_id = 'desk'"),
    ),
    combineAll('b', [
      ['a', 2],
      ['b', 2],
    ]),
  ],
  'a combination of others than those that are shown': [
    combineAll('a', [['a'], ['x']], (database) => {
      both(database);
      task(database, 'x');
    }),
    // The revision that is told is the one of the task that changed.
    combineAll(
      'a',
      [
        ['a', 5],
        ['b', 2],
      ],
      (database) => database.run('UPDATE work_threads SET follow_revision = 5 WHERE thread_id = ?', [uuid('a')]),
    ),
    separate('a', 9),
  ],
  'a name is told whole, and in a reason up to a point': [
    combineAll('a', [['a', 2], ['b']], following({ a: { note: 'n', title: '\u{1f33f}'.repeat(100) }, b: {} })),
    combineAll('a', [['a'], ['b']]),
    setNote('a', null),
    combineAll('a', [['a'], ['b']]),
    setNote('b', 'Not here'),
  ],
  'a note and a name': [
    setNote('a', 'Call the gardener.', (database) => task(database, 'a')),
    setNote('a', 'Call the gardener.'),
    setNote('a', 'Quotes " and \\ and a\nline \u2028 and \u0007'),
    setNote('a', null),
    setNote('a', null),
    rename('a', 'Task a'),
    rename('a', 'Task A'),
    rename('nobody', 'Task A'),
    setNote('a', ' Call the gardener.\n'),
    rename('a', ' Task A '),
  ],
  'a refusal comes again as it was': [toState('a', 9, 'done', { before: (database) => task(database, 'a') }), same()],
  'a Session is taken away for good': [
    detachSession('a', SESSION, (database) => {
      task(database, 'a');
      link(database, 'a', 'branch', `${BRANCH}feature/a`);
    }),
    detachSession('a', SESSION),
    detachSession('a', 'session:desk/claude/s2', (database) =>
      link(database, 'a', 'session', 'session:desk/claude/s2'),
    ),
    detachSession('a', 'session:desk/claude/s2'),
    toLink('a', 'session', 'session:desk/claude/s2'),
    detachSession('a', 'session:desk/claude/s2'),
    detachSession('a', 'session:desk/claude/S2'),
    detachSession('a', 'session:desk/claude/s3', (database) => {
      task(database, 'b');
      link(database, 'b', 'session', 'session:desk/claude/s3', DETACHED);
      combine(database, 'b', 'a');
    }),
  ],
  'a task has as many links as it can hold': [
    toLink('a', 'branch', `${BRANCH}b`, (database) => {
      task(database, 'a');
      link(database, 'a', 'session', SESSION);
      many(63, (at) => link(database, 'a', 'branch', `${BRANCH}many-${at}`));
    }),
    toLink('a', 'session', SESSION),
    detachLink('a', uuid(`a branch ${BRANCH}many-0 `)),
    toLink('a', 'branch', `${BRANCH}b`),
  ],
  'a task has links': [
    toLink('a', 'pull-request', 'GitHub.com/Garden/Allotment#1', (database) => task(database, 'a')),
    toLink('a', 'pull-request', PULL_REQUEST),
    toLink('a', 'branch', 'branch:GitHub.com/Garden/Allotment@Feature/A'),
    toLink('a', 'branch', `${BRANCH}Feature/A`),
    toLink('a', 'branch', `${BRANCH}feature/a`),
    toLink('a', 'jira-issue', ISSUE),
    toLink('a', 'jira-issue', 'jira:Default/KEY-12'),
    toLink('a', 'session', SESSION),
    toLink('a', 'session', SESSION),
    detachLink('a', uuid(`a branch ${BRANCH}c `), (database) => link(database, 'a', 'branch', `${BRANCH}c`)),
    detachLink('a', uuid(`a branch ${BRANCH}c `)),
    toLink('a', 'branch', `${BRANCH}c`),
    detachLink('a', uuid('no link')),
    detachLink('b', uuid(`a branch ${BRANCH}c `), (database) => task(database, 'b')),
    toLink('nobody', 'session', SESSION),
  ],
  'a task that another version stored': [
    rename('a', 'Another name', (database) => {
      task(database, 'a', {
        follow_state: 'waiting',
        last_activity_at: iso(START + 9 * DAY),
        waiting_for: 'the review',
        waiting_on_json:
          '{ "since": "2026-06-15T12:00:00+02:00", "linkKey": "GitHub.com/A/B#1", "kind": "jira-update" }',
      });
      task(database, 'b', {
        done_at: '2026-06-15',
        follow_state: 'done',
        origin: 'pull-request',
        origin_key: 'A.B/C/D#1',
      });
      link(database, 'b', 'pull-request', 'GitHub.com/Garden/Allotment#1');
      link(database, 'b', 'branch', 'branch:GitHub.com/Garden/Allotment@Feature/A');
    }),
    setNote('b', 'Done long ago'),
    toLink('b', 'pull-request', PULL_REQUEST),
    detachLink('b', uuid('b pull-request GitHub.com/Garden/Allotment#1 ')),
    detachLink('b', uuid('b branch branch:GitHub.com/Garden/Allotment@Feature/A ')),
    rename('a', 'A third one', (database) =>
      database.run("UPDATE work_threads SET waiting_on_json = '{}' WHERE thread_id = ?", [uuid('a')]),
    ),
    setNote('a', 'A note', (database) =>
      database.run("UPDATE work_threads SET waiting_on_json = NULL, title = ' ' WHERE thread_id = ?", [uuid('a')]),
    ),
    toState('b', Number.MAX_SAFE_INTEGER, 'following', {
      before: (database) =>
        database.run('UPDATE work_threads SET follow_revision = ? WHERE thread_id = ?', [
          Number.MAX_SAFE_INTEGER,
          uuid('b'),
        ]),
    }),
  ],
  'a task that the operator writes': [
    create('Plant the beans', {
      intent: 'analysis',
      links: [
        { key: 'GitHub.com/Garden/Allotment#1', kind: 'pull-request' },
        { key: PULL_REQUEST, kind: 'pull-request' },
        { key: 'branch:GitHub.com/Garden/Allotment@Feature/A', kind: 'branch' },
        { key: `${BRANCH}feature/a`, kind: 'branch' },
        { key: ISSUE, kind: 'jira-issue' },
        { key: SESSION, kind: 'session' },
      ],
      objective: 'Beans in every bed',
      projectLabel: 'allotment',
    }),
    create('Water them'),
    same(),
  ],
  'a task of a machine whose id no task can have': [
    onMachine(' \u00a0\t', create('Plant the beans')),
    onMachine('m'.repeat(641), create('Plant the beans')),
    onMachine('', dismiss(ISSUE, true)),
    onMachine('m'.repeat(640), create('Plant the beans')),
    onMachine(DESK, create('Water them')),
  ],
  'a ticket is put aside': [
    dismiss(ISSUE, true),
    dismiss(ISSUE, true),
    dismiss(ISSUE, false),
    dismiss(ISSUE, false),
    dismiss('jira:default/KEY-13', false),
    dismiss('jira:default/KEY-14', true, (database) => {
      for (const machine of [DESK, 'laptop']) {
        insert(database, 'work_jira_intake', {
          assigned: 1,
          assigned_at: iso(START - DAY),
          first_seen_at: iso(START - DAY),
          link_key: 'jira:default/KEY-14',
          machine_id: machine,
        });
      }
    }),
  ],
  'a wait keeps a combination as long as only another task has the link': [
    separate('a', 1, (database) => {
      both(database);
      combine(database, 'b', 'a');
      link(database, 'a', 'pull-request', 'GitHub.com/Garden/Allotment#1', DETACHED);
      database.run("UPDATE work_threads SET follow_state = 'waiting', waiting_on_json = ? WHERE thread_id = ?", [
        JSON.stringify(REVIEW),
        uuid('a'),
      ]);
    }),
    separate('a', 1, (database) => {
      database.run('DELETE FROM work_thread_links WHERE thread_id = ?', [uuid('a')]);
      database.run('UPDATE work_threads SET waiting_on_json = ? WHERE thread_id = ?', [
        JSON.stringify({ ...REVIEW, kind: 'jira-update', linkKey: ISSUE }),
        uuid('a'),
      ]);
    }),
    separate('a', 1, (database) => {
      link(database, 'a', 'pull-request', 'GitHub.com/Garden/Allotment#1');
      database.run('UPDATE work_threads SET waiting_on_json = ? WHERE thread_id = ?', [
        JSON.stringify({ ...REVIEW, linkKey: PULL_REQUEST }),
        uuid('a'),
      ]);
    }),
  ],
  'a wait, an end and a new start': [
    toState('a', 1, 'following', { before: (database) => task(database, 'a') }),
    toState('a', 1, 'waiting', { reason: 'It is late', waitingFor: 'the rain' }),
    toState('a', 1, 'waiting', { waitingFor: 'the sun' }),
    toState('a', 2, 'waiting', { waitingFor: 'the sun' }),
    toState('a', 2, 'done', { acknowledgedRemainders: ['Weeds', 'Weeds'], reason: 'It rained' }),
    toState('a', 3, 'waiting', { waitingOn: REVIEW }),
    toState('a', 3, 'done'),
    toState('a', 9, 'following'),
    toState('a', 3, 'following', { reason: 'Weeds again' }),
    toState('a', 4, 'waiting', { waitingFor: 'the review', waitingOn: REVIEW }),
    toState('a', 5, 'following'),
    toState('nobody', 1, 'done'),
  ],
  'an answer that was kept': [
    rename('nobody', 'Beans'),
    same((database) => task(database, 'nobody')),
    rename('nobody', 'Beans'),
    same(),
    same((database) =>
      database.run("UPDATE work_thread_commands SET result_json = json_set(result_json, '$.followRevision', 0)"),
    ),
    same((database) => database.run("UPDATE work_thread_commands SET result_json = json_remove(result_json, '$.ok')")),
    same((database) => database.run("UPDATE work_thread_commands SET result_json = 'no JSON'")),
    rename('nobody', 'Peas'),
    dismiss(ISSUE, true),
    same((database) =>
      database.run(
        "UPDATE work_thread_commands SET result_json = json_set(result_json, '$.more', 1) WHERE json_valid(result_json)",
      ),
    ),
  ],
  'what keeps tasks from being combined': [
    ...refusedFor({ follow_state: 'waiting' }),
    ...refusedFor({ intent: 'review' }),
    ...refusedFor({ note: 'Mind the slugs' }),
    ...refusedFor({ intent: 'change' }, (database) => link(database, 'b', 'session', SESSION, DETACHED)),
  ].map((round) => (database) => {
    database.run('DELETE FROM work_thread_links');
    database.run('DELETE FROM work_threads');
    return round(database);
  }),
  'what several tasks hold together': [
    combineAll('a', [['a'], ['b'], ['c']], (database) => {
      following({ a: { intent: 'review', note: 'n' }, b: { follow_state: 'waiting' }, c: {}, d: {} })(database);
      combine(database, 'd', 'c');
      database.run('DELETE FROM work_thread_links WHERE thread_id = ?', [uuid('d')]);
      link(database, 'a', 'session', SESSION);
      link(database, 'b', 'session', SESSION, DETACHED);
      many(40, (at) => link(database, 'a', 'session', `session:desk/claude/a-${at}`));
      many(40, (at) => link(database, 'b', 'session', `session:desk/claude/b-${at}`));
    }),
    combineAll('a', [['a'], ['b'], ['c']], (database) => {
      database.run('DELETE FROM work_thread_combinations');
      database.run("UPDATE work_threads SET intent = NULL, note = NULL, follow_state = 'following'");
      combine(database, 'd', 'c', SEPARATED);
    }),
    combineAll('a', [['a'], ['b'], ['c']], (database) =>
      database.run('DELETE FROM work_thread_links WHERE detached_at IS NOT NULL'),
    ),
    combineAll('a', [['a'], ['b'], ['c']], (database) =>
      database.run("DELETE FROM work_thread_links WHERE link_key LIKE 'session:desk/claude/b-%'"),
    ),
  ],
  'who follows a ticket by a branch': [
    combineAll('a', [['a'], ['b']], (database) => {
      task(database, 'a', { created_at: iso(START - 9 * DAY) });
      task(database, 'b');
      link(database, 'a', 'jira-issue', ISSUE);
      link(database, 'b', 'pull-request', 'GitHub.com/Garden/Allotment#2');
      observe(database, 2, { head_ref: 'fix/KEY-12/KEY-13' });
    }),
    combineAll('a', [['a'], ['b']], (database) => link(database, 'b', 'jira-issue', ISSUE, DETACHED)),
    combineAll('a', [['a'], ['b']], (database) => {
      database.run("DELETE FROM work_thread_links WHERE kind = 'jira-issue' AND thread_id = ?", [uuid('b')]);
      observe(database, 2, { head_ref: 'fix/KEY-12/beans', observed_at: iso(START) });
    }),
  ],
  'a task with words that no task can have': [
    create('Plant the beans', { objective: 'o'.repeat(513) }),
    create('Plant the beans', { objective: ' ' }),
    create('Plant the beans', { projectLabel: 'p'.repeat(201) }),
    create('Plant the beans', { projectLabel: '\u{feff}' }),
    create('t'.repeat(201)),
    create('t'.repeat(200), { objective: 'o'.repeat(512), projectLabel: 'p'.repeat(200) }),
  ],
};

const eight = Object.fromEntries(many(9, (at) => [`t${at}`, {}]));
const LARGE = {
  'a ticket has one task more than go together': [
    combineAll(
      't0',
      many(8, (at) => [`t${at}`]),
      following(eight),
    ),
    combineAll(
      't0',
      many(8, (at) => [`t${at}`]),
      (database) => database.run('DELETE FROM work_thread_links WHERE thread_id = ?', [uuid('t8')]),
    ),
  ],
};

const KEYS = {
  branch: () =>
    `branch:${pick(['github.com', 'GitHub.com'])}/garden/${pick(['allotment', 'Shed'])}@${pick(BRANCHES.slice(9, 20))}`,
  'jira-issue': () => pick([ISSUE, ISSUE, 'jira:default/KEY-13']),
  'pull-request': () => `${pick(['github.com', 'GitHub.com'])}/Garden/allotment#${1 + below(4)}`,
  session: () => `session:desk/claude/s${below(9)}`,
};
const randomLink = () => {
  const kind = pick(Object.keys(KEYS));
  return { key: KEYS[kind](), kind };
};
const randomText = () => pick(['A note', 'Beans', 'Été', 'Task', '\u{1f33f}']);

const randomInput = (database, now) => {
  const tasks = database.query('SELECT thread_id AS id, follow_revision AS revision FROM work_threads').all();
  const combined = database.query('SELECT kept_thread_id FROM work_thread_combinations').values().flat();
  const kept = tasks.filter(({ id }) => combined.includes(id));
  const { id: threadId, revision } = pick([...tasks, ...kept, ...kept, { id: uuid('nobody'), revision: 1 }]);
  const expectedRevision = chance(0.9) ? revision : revision + 1;
  const links = database.query('SELECT link_id AS id, thread_id AS owner FROM work_thread_links').all();
  const own = links.filter(({ owner }) => owner === threadId);
  const to = pick(['following', 'waiting', 'waiting', 'done']);
  const waits = to === 'waiting' && chance(0.7);
  return pick([
    () => ({
      intent: pick([null, 'analysis', 'change', 'review']),
      links: several(5, randomLink),
      objective: pick([null, randomText()]),
      op: 'create',
      projectLabel: pick([null, 'allotment']),
      title: randomText(),
    }),
    () => ({
      acknowledgedRemainders: several(2, randomText),
      expectedRevision,
      op: 'set-follow-state',
      reason: pick([null, randomText()]),
      threadId,
      to,
      waitingFor: waits ? pick([null, randomText()]) : null,
      waitingOn: waits
        ? pick([
            null,
            { kind: 'jira-update', linkKey: KEYS['jira-issue'](), since: iso(now - below(9) * DAY) },
            { kind: 'pull-request-review', linkKey: KEYS['pull-request'](), since: iso(now - below(9) * DAY) },
          ])
        : null,
    }),
    () => ({ ...randomLink(), op: 'link', threadId }),
    () => ({ linkId: pick([...own, ...own, ...links, { id: uuid('no link') }]).id, op: 'detach-link', threadId }),
    () => ({ key: KEYS.session(), op: 'detach-session', threadId }),
    () => ({ note: pick([null, randomText()]), op: 'set-note', threadId }),
    () => ({ op: 'rename', threadId, title: randomText() }),
    () => ({ expectedRevision, op: 'separate', threadId }),
    () => ({ dismissed: chance(0.6), key: KEYS['jira-issue'](), op: 'dismiss-intake' }),
  ])();
};

/** The tasks of a ticket as the page offers them, or nearly so. */
const offered = async (dbPath) => {
  const { items } = await answerOf(queryWorkThreadCombineSuggestions({ dbPath, machineId: DESK }));
  return items ?? [];
};

/** Tasks that follow the same ticket, and that most often can be combined. */
const followTogether = (database, now) => {
  for (const at of many(2 + below(2), (number) => number)) {
    const id = `together ${commands} ${at}`;
    task(database, id, {
      created_at: iso(now - below(9) * DAY),
      project_label: pick([null, 'allotment']),
      ...(chance(0.1) ? { note: 'A note' } : {}),
    });
    link(database, id, 'jira-issue', ISSUE);
    for (const { key, kind } of several(3, randomLink)) {
      if (key !== ISSUE) {
        database.run('DELETE FROM work_thread_links WHERE link_id = ?', [uuid(`${id} ${kind} ${key} `)]);
        link(database, id, kind, key);
      }
    }
  }
};

const randomRound = (round) => (database) => {
  const now = START + round * below(12) * DAY;
  if (round === 0 && chance(0.5)) {
    followTogether(database, now);
  } else if (round < 2) {
    randomChange(database, round, now);
  }
  commands += 1;
  return {
    command: { commandId: uuid(`command ${commands}`), ...randomInput(database, now) },
    now,
    offers: chance(0.5),
  };
};

/** Gives the command, and instead of a random one the first combination that is offered when the round says so. */
const placeOf = (dbPath, id) => {
  const database = new Database(dbPath, { readonly: true });
  try {
    const { place } = database.query('SELECT rowid AS place FROM work_threads WHERE thread_id = ?').get(id);
    return `made at ${place}`;
  } finally {
    database.close();
  }
};
const act = async (dbPath, facts) => {
  const { command, machine = DESK, now: ms, offers } = facts;
  if (offers) {
    const [offer] = await offered(dbPath);
    if (offer !== undefined && offer.participants.length <= 8) {
      facts.command = {
        commandId: command.commandId,
        op: 'combine',
        participants: offer.participants.map(({ thread }) => ({
          expectedRevision: thread.followRevision,
          threadId: thread.threadId,
        })),
        threadId: offer.keptThreadId,
        ticketKey: offer.ticketKey,
      };
    }
  }
  const answer = await answerOf(
    applyWorkThreadCommand({ command: facts.command, dbPath, machineId: machine, now: iso(ms) }),
  );
  if ('operation' in answer) {
    return answer;
  }
  if (!answer.ok) {
    const { currentRevision, failure, message } = answer;
    return { failure, message, ...(currentRevision === null ? {} : { revision: currentRevision }) };
  }
  // The identity of a new task is another one in each run, so that its place among the tasks tells which one it is.
  const own = facts.command.op === 'create' ? placeOf(dbPath, answer.threadId) : answer.threadId;
  return { applied: answer.applied, revision: answer.followRevision, ...(own === null ? {} : { task: own }) };
};

await say({
  act,
  first: { command: null, now: START, offers: false },
  golden: 'commands.jsonl',
  large: LARGE,
  randomRound,
  rules: RULES,
});
