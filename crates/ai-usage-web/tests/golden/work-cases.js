/**
 * What the recorded stores of the scenario `web.work` do not hold: each statement is about one rule of the Work view, and
 * is run on a copy of the store `work-more`. `work-threads.js` asks the TypeScript application about them.
 */
import path from 'node:path';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, 'tools/verification/scenarios', file));
const [{ insert }, { NO_REPORT }] = await Promise.all([load('synthetic-database.ts'), load('work-tasks.ts')]);

const MACHINE = '10000000-0000-4000-8000-000000000001';
const numbered = (first) => (number) => `${first}0000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const taskId = numbered(7);
const sessionId = numbered(5);
const ticket = (number) => `jira:default/SHOP-${number}`;
const pull = (number, repository = 'example/shop') => `github.com/${repository}#${number}`;
const numbersFrom = (first, count) => Array.from({ length: count }, (_, index) => first + index);

let links = 0;
const link = (number, kind, key, { detachedAt = null } = {}) => {
  links += 1;
  return insert('work_thread_links', {
    created_at: '2026-07-12T09:00:00.000Z',
    detached_at: detachedAt,
    kind,
    link_id: numbered(8)(900_000 + links),
    link_key: key,
    provenance: 'user',
    thread_id: taskId(number),
  });
};
/** A task that the operator wrote, with links of these kinds. */
const task = (number, { issues = [], pulls = [], sessions = [], ...changes } = {}) =>
  [
    insert('work_threads', {
      created_at: '2026-07-12T09:00:00.000Z',
      follow_revision: 1,
      follow_state: 'following',
      last_activity_at: '2026-07-12T09:00:00.000Z',
      machine_id: MACHINE,
      origin: 'user',
      thread_id: taskId(number),
      title: `Case ${number}`,
      updated_at: '2026-07-12T09:00:00.000Z',
      ...changes,
    }),
    ...issues.map((key) => link(number, 'jira-issue', key)),
    ...pulls.map((key) => link(number, 'pull-request', key)),
    ...sessions.map(([harness, id]) => link(number, 'session', `session:${MACHINE}/${harness}/${sessionId(id)}`)),
  ].join('\n');

/** A row like another one of its table, but for these columns. The values are SQL. */
const copied = (table, like, changes) => `
  CREATE TEMP TABLE copied AS SELECT * FROM ${table} WHERE ${like};
  UPDATE copied SET ${Object.entries(changes)
    .map(([column, value]) => `${column} = ${value}`)
    .join(', ')};
  INSERT INTO ${table} SELECT * FROM copied;
  DROP TABLE copied;`;
const text = (value) => (value === null ? 'NULL' : `'${value}'`);

/** A Session that is served, as one of Codex that nobody else started. A date that is null is none. */
const served = (
  number,
  { at = '2026-07-14T07:00:00.000Z', branch, delegated, harness = 'codex', parent, place } = {},
) => {
  const source = {
    ...(branch === undefined ? {} : { vcs: { branches: [{ name: branch }] } }),
    ...(delegated === undefined
      ? {}
      : { delegatedSessions: delegated.map((id) => ({ harness: 'codex', sourceSessionId: sessionId(id) })) }),
    ...(parent === undefined ? {} : { parentSourceSessionId: sessionId(parent) }),
    ...(place === undefined ? {} : { sourcePath: place }),
    harnessKey: harness,
    rootSourceSessionId: sessionId(number),
    sourceSessionId: sessionId(number),
  };
  const row = {
    date: at,
    endDate: at === null ? null : '2026-07-14T08:00:00.000Z',
    sessionLabel: `Session ${number}`,
    source,
  };
  return copied('served_report_rows', 'ordinal = 6', {
    campaign_key: text(`case-${number}`),
    ordinal: number,
    row_id: text(`case-${number}`),
    source_row_json: `json_patch(source_row_json, '${JSON.stringify(row)}')`,
  });
};
/** The entry of Claude Desktop for a Session, and what it declared last. */
const desktop = (number, changes = {}) => `
  ${copied('claude_desktop_sessions', 'id = 2', {
    cli_session_id: text(sessionId(number)),
    desktop_session_id: text(`local_${sessionId(number)}`),
    file_path: text(`/synthetic/${number}.json`),
    id: number,
    title: text(`Desktop ${number}`),
    ...changes,
  })}
  ${insert('claude_desktop_turn_declarations', {
    declaration_key: 'turn',
    declared_at: '2026-07-14T08:00:00.000Z',
    desktop_session_id: `local_${sessionId(number)}`,
    first_observed_at: '2026-07-14T08:15:00.000Z',
    machine_id: MACHINE,
    status_category: 'completed',
    status_detail: 'Synthetic state of a turn',
  })}`;
const pullRequest = (number, changes = {}) =>
  insert('pull_request_observations', {
    base_ref: 'main',
    created_at: '2026-07-10T09:00:00.000Z',
    head_ref: `change-${number}`,
    host: 'github.com',
    machine_id: MACHINE,
    mergeable: 'MERGEABLE',
    number,
    observed_at: '2026-07-15T09:30:00.000Z',
    outcome: 'observed',
    repository: 'example/shop',
    state: 'OPEN',
    title: `Change ${number}`,
    updated_at: '2026-07-14T09:00:00.000Z',
    ...changes,
  });
const checkout = (place, changes) =>
  insert('checkout_status_observations', {
    checkout_path: place,
    machine_id: MACHINE,
    observed_at: '2026-07-15T09:00:00.000Z',
    outcome: 'observed',
    ...changes,
  });
const combine = (member, kept, key) =>
  insert('work_thread_combinations', {
    combine_command_id: numbered(4)(900_000 + member),
    combined_at: '2026-07-13T09:00:00.000Z',
    kept_thread_id: taskId(kept),
    member_thread_id: taskId(member),
    ticket_key: key,
  });

/** Tasks that several people could think of as one. */
const SUGGESTED = [
  // The keys of its pull requests stay in the order of the links, and the blockers in the one of the detached links.
  task(901, { issues: [ticket(901)], pulls: [pull(9009), pull(10_010), pull(9010)] }),
  task(902, { issues: [ticket(901)] }),
  link(902, 'pull-request', pull(9010), { detachedAt: '2026-07-13T09:00:00.000Z' }),
  link(902, 'pull-request', pull(9010), { detachedAt: '2026-07-13T10:00:00.000Z' }),
  link(902, 'pull-request', pull(9009), { detachedAt: '2026-07-14T09:00:00.000Z' }),
  // Only a branch leads these two to the ticket, and the last look at one of them failed. The oldest one is kept, and of
  // two as old the one with the smaller identity.
  task(905, { created_at: '2026-07-11T09:00:00.000Z', issues: [ticket(904)] }),
  task(904, { created_at: '2026-07-11T09:00:00.000Z', pulls: [pull(3004)] }),
  task(903, { pulls: [pull(3003)] }),
  pullRequest(3003, { head_ref: 'SHOP-904/a' }),
  pullRequest(3003, { head_ref: null, observed_at: '2026-07-15T09:50:00.000Z', outcome: 'timeout', state: null }),
  pullRequest(3004, { head_ref: 'SHOP-904/b' }),
  // As many as are listed, with more reasons than are told.
  ...numbersFrom(910, 16).map((number) => task(number, { issues: [ticket(910)], note: 'Not done yet' })),
  // Another order than the one of the bytes.
  ...['jira:B/NEW-1', 'jira:a/NEW-1'].flatMap((key, index) => [
    task(930 + index, { issues: [key] }),
    task(940 + index, { issues: [key] }),
  ]),
  // As many links as one task can have, and one more.
  ...[31, 32].flatMap((count, index) => [
    task(950 + index, {
      issues: [ticket(950 + index)],
      pulls: numbersFrom(1, 32).map((at) => pull(at, 'example/many')),
    }),
    task(960 + index, {
      issues: [ticket(950 + index)],
      pulls: numbersFrom(101, count).map((at) => pull(at, 'example/many')),
    }),
  ]),
  // What the operator took away from one of them holds for both, so the ticket waits to be taken in.
  task(970, { issues: [ticket(970)] }),
  task(971),
  link(971, 'jira-issue', ticket(970), { detachedAt: '2026-07-13T09:00:00.000Z' }),
  combine(971, 970, ticket(970)),
  insert('work_jira_intake', {
    assigned: 1,
    assigned_at: '2026-07-12T09:00:00.000Z',
    first_seen_at: '2026-07-12T09:00:00.000Z',
    link_key: ticket(970),
    machine_id: MACHINE,
  }),
].join('\n');

const LOOKED_AT = '2026-07-08T10:08:00.000Z';
/** What was found, and what follows from it. */
const FOUND = [
  // One pull request by two spellings of its number: its steps are there once.
  task(1001, { pulls: [pull('02113'), pull(2113)] }),
  task(1007, {
    done_at: '2026-07-05T09:00:00.000Z',
    follow_state: 'done',
    pulls: [pull('02113'), pull(2113), pull(3011), pull(3012)],
  }),
  // It was merged, and nobody knows when. And three things happened to another one at once.
  pullRequest(3011, { closed_at: '2026-07-13T09:00:00.000Z', state: 'MERGED' }),
  pullRequest(3012, {
    history: JSON.stringify({
      complete: true,
      items: ['ready-for-review', 'changes-requested', 'approved'].map((kind) => ({
        actor: 'somebody',
        at: '2026-07-12T09:00:00.000Z',
        kind,
      })),
    }),
    updated_at: '2026-07-12T09:00:00.000Z',
  }),
  task(1002, { pulls: [pull('02100')] }),
  // Its merge closed it a minute later at most.
  task(1003, { pulls: [pull(3010)] }),
  pullRequest(3010, {
    closed_at: '2026-07-14T09:01:00.000Z',
    history: JSON.stringify({
      complete: true,
      items: [
        { actor: 'somebody', at: '2026-07-14T08:59:00.000Z', kind: 'closed' },
        { actor: 'somebody', at: '2026-07-14T09:01:00.000Z', kind: 'closed' },
        { actor: 'somebody', at: '2026-07-14T09:01:00.001Z', kind: 'closed' },
      ],
    }),
    merged_at: '2026-07-14T09:00:00.000Z',
    state: 'MERGED',
  }),
  // The directory is gone, and it had changes that nobody counted.
  task(1004, { sessions: [['codex', 3020]] }),
  served(3020, { branch: 'gone', place: '/work/gone' }),
  checkout('/work/gone', { branch: 'gone', dirty: 1, observed_at: '2026-07-14T09:00:00.000Z' }),
  checkout('/work/gone', { outcome: 'missing' }),
  // Two Sessions of one directory, which is on the branch of the second one.
  task(1005, {
    sessions: [
      ['codex', 3021],
      ['codex', 3022],
    ],
  }),
  served(3021, { branch: 'before', place: '/work/shared' }),
  served(3022, { branch: 'now', place: '/work/shared' }),
  checkout('/work/shared', {
    ahead: 0,
    branch: 'now',
    dirty: 0,
    modified_count: 0,
    staged_count: 0,
    untracked_count: 0,
  }),
  // Everything that this one asked was read, seven days ago to the millisecond, from the only file there is.
  `UPDATE claude_desktop_collection_state SET collected_at = '${LOOKED_AT}', files_parsed = 1, files_seen = 1;`,
  task(1006, { sessions: [['claude', 3023]] }),
  served(3023, { harness: 'claude' }),
  desktop(3023, { observed_at: text(LOOKED_AT) }),
].join('\n');

const ANOTHER_MACHINE = '10000000-0000-4000-8000-000000000002';
/** A ticket that changed after everything else. */
const changedIssue = (number) =>
  insert('jira_issue_observations', {
    comments_json: '[]',
    issue_key: `SHOP-${number}`,
    machine_id: MACHINE,
    observed_at: '2026-07-15T09:20:00.000Z',
    outcome: 'observed',
    status: 'In Progress',
    status_category: 'in-progress',
    summary: `Ticket ${number}`,
    updated_at: '2026-07-14T23:00:00.000Z',
  });
/** Pull requests that were looked at more than once. */
const LOOKED_AT_AGAIN = [
  // Its branch names the ticket on another machine only, and the one of the next is no longer named after it.
  changedIssue(981),
  task(1031, { pulls: [pull(3201)] }),
  pullRequest(3201),
  pullRequest(3201, { head_ref: 'SHOP-981/a', machine_id: ANOTHER_MACHINE }),
  changedIssue(982),
  task(1032, { pulls: [pull(3202)] }),
  pullRequest(3202, { head_ref: 'SHOP-982/a', observed_at: '2026-07-14T09:30:00.000Z' }),
  pullRequest(3202),
  // The repository has the name that this host gives it, and of two at the same moment always the same one.
  task(1033, { pulls: [pull(3203, 'example/hosts')] }),
  pullRequest(3203, { host: 'GitHub.com', observed_at: '2026-07-14T09:30:00.000Z', repository: 'Example/Hosts' }),
  pullRequest(3203, { repository: 'example/hosts' }),
  task(1034, { pulls: [pull(3204, 'example/tie')] }),
  pullRequest(3204, { repository: 'Example/Tie' }),
  pullRequest(3204, { repository: 'EXAMPLE/Tie' }),
  // Nothing but blanks is no title.
  task(1035, { pulls: [pull(3205)] }),
  pullRequest(3205, { title: '  ' }),
].join('\n');

/** Two entries of Claude Desktop, with other dates than the Sessions. */
const OF_DESKTOP = [
  task(1018, {
    sessions: [
      ['claude', 3160],
      ['claude', 3161],
    ],
  }),
  desktop(3160, { created_at: text('2026-07-13T07:00:00.000Z'), last_activity_at: text('2026-07-14T10:00:00.000Z') }),
  desktop(3161, {
    created_at: text('2026-07-13T06:00:00.000Z'),
    last_activity_at: text('2026-07-14T11:00:00.000Z'),
    observed_at: text('2026-07-15T09:30:00.000Z'),
  }),
].join('\n');

const ofCodex = (number) => ['codex', number];
/** Which Session started which, as far as the records say. */
const STARTED = [
  // One more than are shown, and that one is linked too.
  task(1011, {
    sessions: [
      ['codex', 3100],
      ['codex', 3121],
    ],
  }),
  served(3100),
  ...numbersFrom(3101, 21).map((number) => served(number, { parent: 3100 })),
  // Each of two names the other one.
  task(1012, {
    sessions: [
      ['codex', 3131],
      ['codex', 3130],
    ],
  }),
  served(3130, { at: '2026-07-14T06:00:00.000Z', parent: 3131 }),
  served(3131, { parent: 3130 }),
  // A circle of two that are not linked, above one that is.
  task(1013, { sessions: [['codex', 3142]] }),
  served(3140, { parent: 3141 }),
  served(3141, { parent: 3140 }),
  served(3142, { parent: 3141 }),
  // The parent is of another task, and has no date.
  task(1014, {
    sessions: [
      ['codex', 3143],
      ['codex', 3144],
    ],
  }),
  served(3143, { parent: 2010 }),
  served(3144, { parent: 3145 }),
  task(1015, {
    sessions: [
      ['codex', 3145],
      ['codex', 3146],
    ],
  }),
  served(3145, { at: null }),
  served(3146, { parent: 3145 }),
  // Its own parent, and the one of a Session without a date.
  task(1016, { sessions: [['codex', 3147]] }),
  served(3147, { parent: 3147 }),
  served(3148, { at: null, parent: 3147 }),
  // Two of Claude Code gave work to the same ones, and one of them is linked too.
  task(1017, {
    sessions: [
      ['claude', 3150],
      ['claude', 3151],
      ['codex', 3152],
    ],
  }),
  served(3150, { delegated: [3152, 3153], harness: 'claude' }),
  served(3151, { delegated: [3153, 3154], harness: 'claude' }),
  served(3152),
  served(3153),
  served(3154, { parent: 3153 }),
  // One of Claude Code that is not linked gave work away, which nobody follows. Nor what one of Codex says of itself.
  task(1021, {
    sessions: [
      ['claude', 3155],
      ['codex', 3157],
      ['codex', 3158],
      ['codex', 3159],
    ],
  }),
  served(3155, { harness: 'claude' }),
  served(3156, { delegated: [3157], harness: 'claude', parent: 3155 }),
  served(3157),
  served(3158, { delegated: [3159] }),
  served(3159),
  // Two that name each other were both given away, so what is next below them stands at the top, wherever it is found.
  task(1019, { sessions: [3174, 3173].map(ofCodex).concat([['claude', 3170]], [3171, 3172].map(ofCodex)) }),
  task(1020, { sessions: [['claude', 3170], ...[3171, 3172, 3173, 3174].map(ofCodex)] }),
  served(3170, { delegated: [3171, 3172], harness: 'claude' }),
  served(3171, { parent: 3172 }),
  served(3172, { parent: 3171 }),
  served(3173, { parent: 3171 }),
  served(3174, { parent: 3173 }),
  OF_DESKTOP,
  served(3160, { harness: 'claude' }),
  served(3161, { harness: 'claude' }),
].join('\n');

/** One pull request by two spellings of its number counts once after the end. */
export const ENDED = task(1001, {
  done_at: '2026-07-01T09:00:00.000Z',
  follow_state: 'done',
  pulls: [pull('011'), pull(11)],
});

export const CASES = [SUGGESTED, FOUND, LOOKED_AT_AGAIN, STARTED].join('\n');

const BRANCH = 'branch:github.com/example/shop@many';
const OF_BRANCH = 60;
/** The numbers from 0 on. SQL counts, or what is recorded of a store would be as large as the store. */
const numbers = (count) =>
  `WITH RECURSIVE numbers(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM numbers WHERE n < ${count - 1})`;
const minutesAfter = (start, minutes) =>
  `strftime('%Y-%m-%dT%H:%M:%fZ', '${start}', '+' || (${minutes}) || ' minutes')`;
/** Sessions that began a minute after each other. */
const servedInTurn = (first, count) => `
  ${served(first, { at: '2026-07-14T01:00:00.000Z' })}
  CREATE TEMP TABLE copied AS ${numbers(count - 1)}
    SELECT served_report_rows.* FROM numbers, served_report_rows WHERE ordinal = ${first};
  UPDATE copied SET campaign_key = 'case-' || (${first} + rowid), ordinal = ${first} + rowid,
    row_id = 'case-' || (${first} + rowid), source_row_json = replace(
      json_set(source_row_json, '$.date', ${minutesAfter('2026-07-14T01:00:00.000Z', 'rowid')}), '${first}', ${first} + rowid);
  INSERT INTO served_report_rows SELECT * FROM copied;
  DROP TABLE copied;`;
/** A Session, 20 that it started, and what these started, four of them each. */
const startedBy = (first, count) => `
  ${servedInTurn(first, count)}
  UPDATE served_report_rows SET source_row_json = json_set(source_row_json, '$.source.parentSourceSessionId',
    printf('50000000-0000-4000-8000-%012d', iif(ordinal <= ${first + 20}, ${first}, ${first + 1} + (ordinal - ${first + 21}) / 4)))
  WHERE ordinal > ${first} AND ordinal < ${first + count};`;
const entries = (number, count) => {
  const [at, eventId] = [
    minutesAfter('2026-07-13T09:00:00.000Z', `n + ${(number % 2) / 2}`),
    `printf('90000000-0000-4000-8000-%012d', ${number * 1000} + n)`,
  ];
  return `INSERT INTO work_thread_events (event_id, thread_id, at, event_json) ${numbers(count)}
    SELECT ${eventId}, '${taskId(number)}', ${at}, json_object('acknowledgedRemainders', json('[]'), 'at', ${at},
      'eventId', ${eventId}, 'fromState', NULL, 'kind', 'note', 'linkKey', NULL, 'reason', 'Note ' || n,
      'threadId', '${taskId(number)}', 'toState', NULL) FROM numbers;`;
};
/** What only a task by itself shows, as far as it goes. */
export const LARGE = [
  // As many Sessions at the top as are shown, and one more: 60 of a branch and the others by a link of their own.
  servedInTurn(3200, OF_BRANCH + 41),
  `INSERT INTO work_session_branches (harness, link_key, machine_id, repository_label, revision, role, session_id,
      started_at, title) ${numbers(OF_BRANCH)}
    SELECT 'codex', '${BRANCH}', '${MACHINE}', 'example/shop', '30000000-0000-4000-8000-000000000001', 'interactive',
      printf('50000000-0000-4000-8000-%012d', 3200 + n), ${minutesAfter('2026-07-14T01:00:00.000Z', 'n')},
      'Session ' || (3200 + n) FROM numbers;`,
  ...[40, 41].flatMap((count, index) => [
    task(1030 + index, { sessions: numbersFrom(3200 + OF_BRANCH, count).map(ofCodex) }),
    link(1030 + index, 'branch', BRANCH),
  ]),
  // As many Sessions in one tree as an answer may have, and one more. A task has what its links started, and no more.
  ...[100, 101].flatMap((count, index) => [
    task(1036 + index, { sessions: numbersFrom(3400 + index * 200, 21).map(ofCodex) }),
    startedBy(3400 + index * 200, count),
  ]),
  // More entries than are shown, of two tasks in turn.
  task(1032, { issues: [ticket(1032)] }),
  task(1033),
  combine(1033, 1032, ticket(1032)),
  ...[1032, 1033].map((number) => entries(number, 260)),
].join('\n');

const takenAway = (number, count) =>
  numbersFrom(0, count).map((index) =>
    link(number, 'jira-issue', ticket(4000 + index), {
      detachedAt: new Date(Date.UTC(2026, 6, 13, 9, index)).toISOString(),
    }),
  );
/** As many links that were taken away as are shown, and one more. */
const LEFT_OUT = [task(1034), ...takenAway(1034, 64), task(1035), ...takenAway(1035, 65)].join('\n');
/** What a source says of itself, when links to it are left out. */
export const SOURCES = {
  'a source that is off': `${LEFT_OUT} UPDATE work_fact_run_state SET disabled = 1, message = 'Synthetic reason';`,
  'a source with an empty message': `${LEFT_OUT} UPDATE work_fact_run_state SET message = ''
    WHERE source_id = 'jira.issues';`,
  'a source without a message': LEFT_OUT,
};

const members = (count) =>
  [
    task(1100, { issues: [ticket(1100)] }),
    ...numbersFrom(1101, count).flatMap((number) => [task(number), combine(number, 1100, ticket(1100))]),
  ].join('\n');
const markers = (count) =>
  [
    task(1100, {
      issues: numbersFrom(2001, count).map(ticket),
      pulls: [pull(3100)],
    }),
    pullRequest(3100, { head_ref: 'SHOP-3001/SHOP-3002' }),
  ].join('\n');
/** A pull request whose host or whose repository is this long. A command takes a link to it. */
const longPull = (host, repository) =>
  `${'h'.repeat(host) || 'github.com'}/example/${'r'.repeat(repository && repository - 8) || 'shop'}#1`;
/** At a bound of the contract, and past it. */
export const BOUNDS = {
  // Without a report, the last look at Claude Desktop is the only one at a Session.
  fits: [
    NO_REPORT,
    OF_DESKTOP,
    members(8),
    markers(62).replaceAll(taskId(1100), taskId(1200)),
    task(1201, { pulls: [longPull(512, 0), longPull(0, 512)] }),
  ].join('\n'),
  'a host of 513 units': task(1201, { pulls: [longPull(513, 0)] }),
  'a repository of 513 units': task(1201, { pulls: [longPull(0, 513)] }),
  'a member without a title': `${members(1)} UPDATE work_threads SET title = '' WHERE thread_id = '${taskId(1101)}';`,
  'a merge state without a word': "UPDATE pull_request_observations SET merge_state_status = '';",
  'a message of 513 units': `UPDATE work_fact_run_state SET message = '${'é'.repeat(513)}';`,
  'a ticket of 641 units': `UPDATE work_jira_intake SET link_key = 'jira:' || '${'a'.repeat(629)}' || '/SHOP-1'
    WHERE link_key = '${ticket(405)}';`,
  'nine members': members(9),
  'sixty-five tickets': markers(63),
};
