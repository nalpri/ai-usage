/** What a run for the issues of Jira does with the store, over several runs, for `golden/jira-issues.jsonl`. */
import { Database } from 'bun:sqlite';
import {
  answerOf,
  below,
  chance,
  combine,
  DAY,
  DESK,
  DETACHED,
  desktop,
  insert,
  iso,
  link,
  load,
  many,
  observe,
  pick,
  randomChange,
  START,
  say,
  several,
  task,
  uuid,
} from './work.js';

const {
  applyWorkThreadWaitObservations,
  importJiraIssueObservations,
  queryActiveWorkThreadLinks,
  queryJiraSyncState,
  queryLatestPullRequestObservations,
  queryWorkThreadWaitCandidates,
  recordJiraIntake,
} = await load('packages/usage-store/src/writer.ts');
const { prepareJiraSync, settleJiraSync } = await load('packages/usage-engine-runtime/src/jira-sync.ts');
const { desktopWorkFactInputs } = await load('packages/usage-engine-runtime/src/work-fact-sources.ts');
const { createDesktopWakeLedger } = await load('packages/usage-engine-runtime/src/desktop-work-fact-wake.ts');
const { parseWorkThreadLinkKey } = await load('packages/report-core/src/work-thread.ts');
const { jiraKeysInBranch } = await load('packages/report-core/src/work-attention-facts.ts');
const { fail, succeed } = await load('node_modules/effect/dist/Effect.js');

const HOUR = 3_600_000;
const MINUTE = 60_000;
const keyed = (...numbers) => numbers.map((number) => `KEY-${number}`);
const between = (first, last) => many(last - first + 1, (at) => `KEY-${first + at}`);
const linkOf = (key) => `jira:default/${key}`;

const COMMENT = { authorLabel: 'Ada', createdAt: iso(START - DAY), excerpt: 'Water it', id: '1' };
/** What a look shows, when a case says nothing else. */
const SHOWN = {
  assigneeLabel: 'Ada',
  commentCount: 1,
  comments: [COMMENT],
  outcome: 'observed',
  outcomeMessage: null,
  parentKey: null,
  sprint: null,
  status: 'To do',
  statusCategory: 'todo',
  summary: 'Plant beans',
  updatedAt: iso(START - 2 * MINUTE),
  url: null,
};
const NOTHING = Object.fromEntries(Object.keys(SHOWN).map((name) => [name, null]));
const unseen = (outcome) => ({ ...NOTHING, comments: [], outcome, outcomeMessage: `acli says ${outcome}` });
const stored = (database, key, change = {}) =>
  insert(database, 'jira_issue_observations', {
    comments_json: '[]',
    issue_key: key,
    machine_id: DESK,
    observed_at: iso(START - DAY),
    outcome: 'observed',
    status: 'To do',
    updated_at: iso(START - 2 * DAY),
    ...change,
  });
/** What the run before left: everything was known, and asked about five minutes ago. */
const leaves = (database, change = {}) => {
  const state = {
    checkedThrough: iso(START - 5 * MINUTE),
    fullScanAt: iso(START - HOUR),
    knownKeys: [],
    pendingKeys: [],
    ...change,
  };
  database.run('DELETE FROM jira_sync_state');
  insert(database, 'jira_sync_state', { machine_id: DESK, state_json: JSON.stringify(state) });
};
const known = (database, keys, change = {}) => {
  leaves(database, { knownKeys: keys, ...change });
  for (const key of keys) {
    stored(database, key);
  }
};
const waits = (database, id, key, wait = {}, change = {}) => {
  task(database, id, {
    follow_state: 'waiting',
    waiting_for: 'Another status',
    waiting_on_json: JSON.stringify({ kind: 'jira-update', linkKey: key, since: iso(START - HOUR), ...wait }),
    ...change,
  });
  link(database, id, 'jira-issue', key);
};
const showed = (database, minutes, status, change = {}) =>
  stored(database, 'KEY-12', {
    observed_at: iso(START - minutes * MINUTE),
    status,
    updated_at: iso(START - (minutes + 1) * MINUTE),
    ...change,
  });
const showing = (change) => ({ shows: { 'KEY-12': change } });

const RULES = {
  'all are looked at when nothing was known': [
    () => ({ assigned: keyed(3, 1, 2) }),
    () => ({ changed: keyed(2), now: START + 2 * MINUTE }),
    () => ({ assigned: keyed(1, 4), now: START + 4 * MINUTE }),
  ],
  'tasks come first, then the branches of pull requests, Claude Desktop, and what the login has': [
    (db) => {
      task(db, 'a');
      link(db, 'a', 'jira-issue', linkOf('KEY-8'), { created_at: iso(START - 2 * DAY) });
      link(db, 'a', 'jira-issue', linkOf('KEY-9'), { created_at: iso(START - DAY) });
      link(db, 'a', 'jira-issue', 'jira:example.atlassian.net/KEY-7');
      link(db, 'a', 'jira-issue', linkOf('KEY-6'), DETACHED);
      link(db, 'a', 'pull-request', 'github.com/garden/allotment#1');
      link(db, 'a', 'pull-request', 'github.com/garden/allotment#2');
      link(db, 'a', 'pull-request', 'github.com/garden/allotment#3');
      task(db, 'done', { follow_state: 'done' });
      link(db, 'done', 'jira-issue', linkOf('KEY-5'));
      task(db, 'elsewhere', { machine_id: 'laptop' });
      link(db, 'elsewhere', 'jira-issue', linkOf('KEY-4'));
      observe(db, 1, { head_ref: 'fix/KEY-11/KEY-9', repository: 'Garden/Allotment' });
      observe(db, 2, { head_ref: 'KEY-10', observed_at: iso(START - HOUR), state: 'MERGED' });
      observe(db, 2, { head_ref: null, observed_at: iso(START - MINUTE), outcome: 'timeout', state: null });
      observe(db, 4, { head_ref: 'KEY-99' });
      desktop(db, 'one', 'One', { branch: 'KEY-13-title', written_branches_json: '["key-14","fix/KEY-15"]' });
      desktop(db, 'two', 'Two', { last_activity_at: iso(START - 14 * DAY - 1), branch: 'KEY-98' });
      desktop(db, 'three', 'KEY-97', { branch: 'KEY-0', cwd: '/work/KEY-96', last_activity_at: iso(START) });
      return { assigned: keyed(1, 9) };
    },
  ],
  'as many links as are read may not be all': [
    (db) => {
      task(db, 'a');
      for (const at of many(3, (number) => number + 1)) {
        link(db, 'a', 'jira-issue', linkOf(`KEY-${at}`), { created_at: iso(START - at * HOUR) });
        link(db, 'a', 'pull-request', `github.com/garden/allotment#${at}`, { created_at: iso(START - at * HOUR) });
        observe(db, at, { head_ref: `KEY-2${at}` });
      }
      return { most: 2 };
    },
    () => ({ most: 3 }),
  ],
  'what is linked to another site takes no place': [
    (db) => {
      task(db, 'a');
      for (const [at, site] of ['garden.example', 'default', 'garden.example', 'default'].entries()) {
        link(db, 'a', 'jira-issue', `jira:${site}/KEY-${at + 1}`, { created_at: iso(START - at * HOUR) });
      }
      return { most: 2 };
    },
    () => ({ most: 1 }),
  ],
  'the pull request that was looked at last comes first, also when that look failed': [
    (db) => {
      task(db, 'a');
      for (const [number, minutes] of [
        [1, 30],
        [2, 10],
        [3, 20],
        [4, 20],
      ]) {
        link(db, 'a', 'pull-request', `github.com/garden/allotment#${number}`, {
          created_at: iso(START + number * MINUTE - DAY),
        });
        observe(db, number, { head_ref: `KEY-2${number}`, observed_at: iso(START - minutes * MINUTE) });
      }
      observe(db, 1, { head_ref: null, observed_at: iso(START - MINUTE), outcome: 'timeout', state: null });
    },
    () => ({ most: 2 }),
  ],
  'without all of them what was known stays': [
    (db) => {
      known(db, keyed(1, 2, 3));
      return { assigned: keyed(4), complete: false };
    },
    () => ({ complete: true, now: START + 2 * MINUTE }),
  ],
  'a run looks at twenty, and the next ones at the rest': [
    () => ({ assigned: between(1, 25), shows: { 'KEY-3': unseen('invalid'), 'KEY-7': unseen('not-found') } }),
    () => ({ now: START + MINUTE }),
    () => ({ now: START + 2 * MINUTE }),
    () => ({ now: START + 4 * MINUTE, shows: {} }),
  ],
  'what waits is not asked about again before its time': [
    (db) => {
      known(db, keyed(1, 2), { checkedThrough: iso(START - 5 * MINUTE + 1), pendingKeys: keyed(2) });
      return { assigned: keyed(1, 2, 3), changed: keyed(1) };
    },
    (db) => {
      leaves(db, { knownKeys: keyed(1, 2), pendingKeys: keyed(2) });
    },
    (db) => {
      leaves(db, { checkedThrough: iso(START + 1), knownKeys: keyed(1, 2, 3), pendingKeys: keyed(2) });
    },
  ],
  'all are looked at after six hours': [
    (db) => {
      known(db, keyed(1, 2), { fullScanAt: iso(START - 6 * HOUR + 1) });
      return { assigned: keyed(2, 1) };
    },
    (db) => {
      leaves(db, { fullScanAt: iso(START - 6 * HOUR), knownKeys: keyed(1, 2) });
    },
    (db) => {
      leaves(db, { fullScanAt: iso(START + 1), knownKeys: keyed(1, 2) });
    },
  ],
  'those that failed come last': [
    (db) => {
      known(db, between(1, 6), { pendingKeys: keyed(5, 3) });
      for (const [key, outcome] of [
        ['KEY-5', 'timeout'],
        ['KEY-6', 'network'],
        ['KEY-2', 'not-found'],
      ]) {
        stored(db, key, { observed_at: iso(START - HOUR), outcome, status: null });
      }
      return { assigned: between(1, 8), changed: keyed(6, 4) };
    },
  ],
  'a question without a whole answer moves nothing on': [
    (db) => {
      known(db, between(1, 90));
      return { assigned: between(1, 90), changed: keyed(1, 41, 90), failsFrom: 1 };
    },
    () => ({ failsFrom: 0, now: START + 2 * MINUTE }),
    () => ({ failsFrom: null, now: START + 4 * MINUTE }),
  ],
  'a checkpoint that cannot be read is replaced': [
    ...[
      'no JSON',
      '[]',
      JSON.stringify({ checkedThrough: iso(START), fullScanAt: iso(START), knownKeys: [] }),
      JSON.stringify({ checkedThrough: iso(START), fullScanAt: iso(START), knownKeys: ['key-1'], pendingKeys: [] }),
      JSON.stringify({
        checkedThrough: iso(START),
        fullScanAt: iso(START),
        knownKeys: [],
        pendingKeys: keyed(1, 1),
      }),
      JSON.stringify({ checkedThrough: 'some day', fullScanAt: iso(START), knownKeys: [], pendingKeys: [] }),
      JSON.stringify({
        checkedThrough: '2026-06-20T11:59:00+02:00',
        fullScanAt: iso(START),
        knownKeys: keyed(1),
        more: 1,
        pendingKeys: [],
      }),
    ].map((state_json) => (db) => {
      db.run('DELETE FROM jira_sync_state');
      insert(db, 'jira_sync_state', { machine_id: DESK, state_json });
      return { assigned: keyed(1), now: START };
    }),
  ],
  'a look that no reader takes is one that nobody took': [
    (db) => {
      known(db, between(1, 9));
      for (const [at, change] of [
        { comments_json: '{' },
        { comments_json: JSON.stringify([{ ...COMMENT, id: ' ' }]) },
        { comments_json: JSON.stringify([{ ...COMMENT, authorLabel: 'ada@example.com' }]) },
        { parent_key: 'KEY' },
        { status_category: 'elsewhere' },
        { assignee_label: 'a'.repeat(65) },
        { status: 'x'.repeat(257) },
        { updated_at: 'some day' },
        { comments_json: JSON.stringify([COMMENT]), parent_key: 'KEY-1', sprint: '', summary: '' },
      ].entries()) {
        db.run('DELETE FROM jira_issue_observations WHERE issue_key = ?', [`KEY-${at + 1}`]);
        stored(db, `KEY-${at + 1}`, change);
      }
      return { assigned: between(1, 9) };
    },
  ],
  'five looks stay, and the last one that showed something': [
    (db) => {
      stored(db, 'KEY-1', { observed_at: iso(START - DAY) });
      for (const hours of [1, 2, 3, 4, 5, 6]) {
        stored(db, 'KEY-1', { observed_at: iso(START - hours * HOUR), outcome: 'timeout', status: null });
      }
      return { assigned: keyed(1), shows: { 'KEY-1': unseen('network') } };
    },
    () => ({ now: START + 6 * HOUR, shows: {} }),
    () => ({ shows: { 'KEY-1': { status: 'Of the same moment' } } }),
  ],
  'a comment without a name or with a long one leaves the look out': [
    () => ({
      assigned: keyed(1, 2, 3, 4),
      shows: {
        'KEY-1': { comments: [{ ...COMMENT, id: 'x'.repeat(256) }] },
        'KEY-2': { comments: [{ ...COMMENT, id: 'x'.repeat(257) }] },
        'KEY-3': { comments: [COMMENT, { ...COMMENT, id: ' ' }] },
        'KEY-4': {
          comments: [],
          handedOff: true,
          parentKey: 'KEY-1',
          sprint: 'Spring',
          url: 'https://garden.atlassian.net/browse/KEY-4',
        },
      },
    }),
  ],
  'another status ends the wait': [
    (db) => {
      waits(db, 'a', linkOf('KEY-12'), {}, { last_activity_at: iso(START + DAY) });
      waits(db, 'b', linkOf('KEY-12'));
      showed(db, 30, 'To do');
      return showing({ status: 'In review' });
    },
  ],
  'what does not prove another status leaves the wait': [
    (db) => {
      waits(db, 'a', linkOf('KEY-12'));
      showed(db, 61, 'To do');
      showed(db, 30, 'Done');
      return showing({ status: 'Done' });
    },
    () => ({ ...showing({ status: null }), now: START + 6 * HOUR }),
    () => ({ ...showing(unseen('timeout')), now: START + 12 * HOUR }),
    () => ({ ...showing({ status: 'Open', updatedAt: null }), now: START + 18 * HOUR }),
    () => ({ ...showing({ status: 'Closed', updatedAt: iso(START + 25 * HOUR) }), now: START + 24 * HOUR }),
    () => ({ ...showing({ status: 'Closed', updatedAt: iso(START + 29 * HOUR) }), now: START + 30 * HOUR }),
  ],
  'a wait tells the letters of an issue apart, and its site': [
    (db) => {
      waits(db, 'site', 'jira:example.atlassian.net/KEY-12');
      waits(db, 'letters', linkOf('KEY-12'), { linkKey: 'JIRA:default/KEY-12' });
      waits(db, 'review', linkOf('KEY-12'), { kind: 'pull-request-review' });
      showed(db, 30, 'To do');
      return { ...showing({ status: 'Done' }), assigned: keyed(12) };
    },
  ],
  'a long status is told in part': [
    (db) => {
      waits(db, 'a', linkOf('KEY-12'));
      showed(db, 30, 'é'.repeat(97));
      return showing({ status: `${'x'.repeat(94)}\u{1f331}y` });
    },
  ],
  'a combination waits for the issue of its member': [
    (db) => {
      waits(db, 'kept', linkOf('KEY-12'));
      db.run('DELETE FROM work_thread_links');
      task(db, 'member');
      link(db, 'member', 'jira-issue', linkOf('KEY-12'));
      combine(db, 'member', 'kept');
      showed(db, 30, 'To do');
      return showing({ status: 'Done' });
    },
  ],
  'while Jira answers: a decision of the operator': [
    (db) => {
      waits(db, 'a', linkOf('KEY-12'));
      showed(db, 30, 'To do');
      return { ...showing({ status: 'Done' }), meanwhile: 'UPDATE work_threads SET follow_revision = 2' };
    },
  ],
  'while a task waits, a look that is left out stops the run': [
    (db) => {
      waits(db, 'a', linkOf('KEY-12'));
      showed(db, 30, 'To do');
      return {
        assigned: keyed(1),
        shows: { 'KEY-1': { comments: [{ ...COMMENT, id: '' }] }, 'KEY-12': { status: 'Done' } },
      };
    },
  ],
  'a wait that cannot be read stops everything': [
    (db) => {
      waits(db, 'a', linkOf('KEY-12'), { since: 'some day' });
      return showing({ status: 'Done' });
    },
  ],
  'what the login has is noted, and what it has no more': [
    (db) => {
      const seen = { assigned: 1, assigned_at: iso(START - DAY), first_seen_at: iso(START - DAY), machine_id: DESK };
      insert(db, 'work_jira_intake', { ...seen, link_key: linkOf('KEY-1') });
      insert(db, 'work_jira_intake', { ...seen, assigned: 0, dismissed_at: iso(START), link_key: linkOf('KEY-2') });
      insert(db, 'work_jira_intake', { ...seen, link_key: linkOf('KEY-3'), machine_id: 'laptop' });
      return { assigned: keyed(2, 4), complete: false };
    },
    () => ({ assigned: keyed(4, 5), complete: true, now: START + DAY }),
    () => ({ assigned: null, now: START + 2 * DAY }),
    () => ({ assigned: [] }),
  ],
  'tasks that cannot be read stop the run': [
    (db) => {
      task(db, 'a');
      link(db, 'a', 'jira-issue', linkOf('KEY-1'), { created_at: 'some day' });
    },
    (db) => {
      db.run('DELETE FROM work_thread_links');
      link(db, 'a', 'pull-request', 'garden#1');
    },
  ],
  'Claude Desktop names nothing when one of its Sessions cannot be read': [
    (db) => {
      desktop(db, 'one', 'One', { branch: 'KEY-1' });
      desktop(db, 'two', 'Two', { branch: 'KEY-2', written_branches_json: '{' });
    },
  ],
};

const LARGE = {
  'more than 500 are too many': [
    (db) => {
      known(db, between(400, 700), { pendingKeys: keyed(650, 660) });
      return { assigned: between(1, 300), complete: false };
    },
    () => ({ complete: true, now: START + DAY }),
  ],
  '501 tasks wait': [
    (db) => {
      showed(db, 30, 'To do');
      for (const at of many(501, (number) => number)) {
        waits(db, `t${at}`, linkOf('KEY-12'), {}, { updated_at: iso(START - at * MINUTE) });
      }
      return showing({ status: 'Done' });
    },
  ],
};

const NUMBERS = [1, 2, 3, 4, 5, 12, 12, 13];
const STATUSES = ['To do', 'To do', 'In review', 'Done', 'Fertig 🌱', '', null];
const randomKey = () => `KEY-${pick(NUMBERS)}`;
const randomShown = (now) => {
  if (chance(0.25)) {
    return unseen(pick(['disabled', 'invalid', 'network', 'not-found', 'timeout', 'unauthenticated']));
  }
  return {
    ...(chance(0.2) ? { comments: [{ ...COMMENT, id: pick(['', ' ', '7', 'x'.repeat(257)]) }] } : {}),
    ...(chance(0.2) ? { handedOff: true } : {}),
    parentKey: pick([null, null, 'KEY-1']),
    status: pick(STATUSES),
    updatedAt: pick([null, iso(now), iso(now + MINUTE), iso(now - below(200) * MINUTE)]),
  };
};
const spoilAtRandom = (database) => {
  if (chance(0.1)) {
    const [column, value] = pick([
      ['comments_json', '{'],
      ['status_category', 'elsewhere'],
      ['outcome_message', ' '],
      ['parent_key', 'key-1'],
      ['observed_at', '2026-06-20 10:00'],
    ]);
    // Two looks at one ticket cannot have the same time, so only the first one gets it.
    database.run(`UPDATE OR IGNORE jira_issue_observations SET ${column} = ? WHERE id % 5 = 0`, [value]);
  }
  if (chance(0.05)) {
    database.run("UPDATE jira_sync_state SET state_json = '[]'");
  }
};
const waitAtRandom = (database, now) => {
  for (const [thread] of database.query("SELECT thread_id FROM work_threads WHERE follow_state = 'waiting'").values()) {
    const key = linkOf(randomKey());
    const wait = { kind: 'jira-update', linkKey: key, since: iso(now - below(300) * MINUTE) };
    database.run('UPDATE work_threads SET waiting_on_json = ? WHERE thread_id = ?', [JSON.stringify(wait), thread]);
    database.run(
      `INSERT INTO work_thread_links (link_id, thread_id, kind, link_key, provenance, created_at)
         SELECT ?4, ?1, 'jira-issue', ?2, 'user', ?3
         WHERE NOT EXISTS (SELECT 1 FROM work_thread_links WHERE thread_id = ?1 AND link_key = ?2)`,
      [thread, key, iso(now), uuid(`${thread} waits ${key} ${now}`)],
    );
  }
};
let clock = START;
const randomRound = (round) => (database) => {
  clock = (round === 0 ? START : clock) + pick([0, 1, 2, 5, 60, 360, 400, -3]) * MINUTE;
  const now = clock;
  randomChange(database, round, now);
  waitAtRandom(database, now);
  spoilAtRandom(database);
  for (const at of several(3, (number) => number)) {
    desktop(database, `branches${round}${at}`, 'Of a branch', {
      archived: below(2),
      branch: pick([null, 'KEY-4', 'fix/KEY-5/KEY-1', 'KEY-0', 'key-3']),
      last_activity_at: iso(now - pick([0, 1, 13, 14, 15]) * DAY),
      written_branches_json: pick(['[]', '["KEY-3-x"]', '["KEY-2/a","KEY-1"]']),
    });
  }
  for (const [key, minutes] of several(3, () => [randomKey(), 1 + below(400)])) {
    const at = iso(now - minutes * MINUTE);
    database.run('DELETE FROM jira_issue_observations WHERE issue_key = ? AND observed_at = ?', [key, at]);
    stored(database, key, { observed_at: at, status: pick(STATUSES), updated_at: pick([at, null]) });
  }
  return {
    assigned: chance(0.15) ? null : [...new Set(several(5, randomKey))],
    changed: [...new Set(several(3, randomKey))],
    complete: chance(0.7),
    failsFrom: chance(0.15) ? 0 : null,
    most: pick([200, 200, 2, 1]),
    now,
    shows: Object.fromEntries(NUMBERS.map((number) => [`KEY-${number}`, randomShown(now)])),
  };
};

/** Answers a question about the changes to some issues. */
const answering = ({ changed, failsFrom }) => {
  let questions = 0;
  return ({ args }) => {
    const asked = args[4].slice(args[4].indexOf('(') + 1, args[4].indexOf(')')).split(',');
    questions += 1;
    if (failsFrom !== null && questions > failsFrom) {
      return fail({ kind: 'timed-out' });
    }
    const rows = changed.filter((key) => asked.includes(key)).map((key) => ({ key }));
    return succeed({ exitCode: 0, stdout: JSON.stringify(rows) });
  };
};

/** The issues that the tasks in progress are linked to, and those in the branches of their pull requests. */
const linkedIssues = async (dbPath, most) => {
  const linked = (kind, more = {}) =>
    answerOf(queryActiveWorkThreadLinks({ dbPath, kind, limit: most, machineId: DESK, ...more }));
  const issues = await linked('jira-issue', { jiraSite: 'default' });
  if ('failure' in issues) {
    return issues;
  }
  const pullRequests = await linked('pull-request');
  if ('failure' in pullRequests) {
    return pullRequests;
  }
  const parsed = (listed) => listed.links.flatMap(({ key, kind }) => parseWorkThreadLinkKey(kind, key) ?? []);
  const links = parsed(pullRequests);
  let items = [];
  if (links.length > 0) {
    const looks = await answerOf(queryLatestPullRequestObservations({ dbPath, limit: 500, links, machineId: DESK }));
    if ('failure' in looks) {
      return looks;
    }
    items = looks.items;
  }
  const heads = items.map(({ latest, latestObserved }) => (latest.outcome === 'observed' ? latest : latestObserved));
  return {
    branches: [...new Set(heads.flatMap((head) => jiraKeysInBranch(head?.headRef ?? '')))],
    hasMoreBranches: pullRequests.truncated,
    hasMoreTasks: issues.truncated,
    tasks: parsed(issues).map(({ key }) => key),
  };
};

const lookAt = (key, { now, shows }) => {
  const shown = { ...SHOWN, ...shows[key], key, machineId: DESK, observedAt: iso(now) };
  // The source knows no category of an issue without a status.
  return shown.status === null ? { ...shown, statusCategory: null } : shown;
};

/** Does what a run does, one step after another, and gives what each one found. */
const act = async (dbPath, facts) => {
  const [machineId, now] = [DESK, iso(facts.now)];
  const linked = await linkedIssues(dbPath, facts.most);
  if ('failure' in linked) {
    return linked;
  }
  const { jiraKeys, warnings: unread } = await answerOf(
    desktopWorkFactInputs({
      dbPath,
      desktopWake: createDesktopWakeLedger(),
      machineId,
      now: () => new Date(facts.now),
      producer: 'jira.issues',
    }),
  );
  const named = [...new Set([...linked.tasks, ...linked.branches, ...jiraKeys, ...(facts.assigned ?? [])])];
  const left = await answerOf(queryJiraSyncState({ dbPath, machineId }));
  const sync = await answerOf(
    prepareJiraSync({
      candidates: named.slice(0, 500),
      completeCandidates: facts.assigned !== null && facts.complete && !linked.hasMoreBranches && !linked.hasMoreTasks,
      dbPath,
      machineId,
      now: new Date(facts.now),
      run: answering(facts),
    }),
  );
  if ('failure' in sync) {
    return sync;
  }
  const linkKeys = sync.keys.map(linkOf);
  const waiting = await answerOf(queryWorkThreadWaitCandidates({ dbPath, kind: 'jira-update', linkKeys, machineId }));
  if ('failure' in waiting) {
    return waiting;
  }
  if (facts.meanwhile !== null) {
    const database = new Database(dbPath);
    database.run(facts.meanwhile);
    database.close();
  }
  const looks = sync.keys.map((key) => lookAt(key, facts));
  const told = looks.filter(({ outcome }) => outcome === 'observed' || outcome === 'not-found').map(({ key }) => key);
  const pendingKeys = [
    ...sync.state.pendingKeys.filter((key) => !sync.keys.includes(key)),
    ...sync.keys.filter((key) => !told.includes(key)),
  ];
  let unproven = 0;
  const steps = [
    () => importJiraIssueObservations({ dbPath, observations: looks }),
    ...(waiting.candidates.length === 0
      ? []
      : [
          () =>
            applyWorkThreadWaitObservations({
              candidates: waiting.candidates,
              dbPath,
              jiraIssues: looks,
              machineId,
              now,
            }),
        ]),
    () => settleJiraSync({ dbPath, machineId, pendingKeys, state: sync.state }),
    ...(facts.assigned === null
      ? []
      : [() => recordJiraIntake({ complete: facts.complete, dbPath, keys: facts.assigned, machineId, now })]),
  ];
  for (const step of steps) {
    const answer = await answerOf(step());
    if (typeof answer === 'object' && 'failure' in answer) {
      return answer;
    }
    unproven = answer?.unproven ?? unproven;
  }
  return {
    ...linked,
    asked: sync.keys,
    desktop: jiraKeys,
    hasMoreWaits: waiting.truncated,
    isDesktopUnread: unread.length > 0,
    isIncomplete: sync.warnings.some(({ code }) => code.startsWith('jira-changes-')),
    isTooMuch: sync.warnings.some(({ code }) => code === 'jira-scope-truncated'),
    isUnreadable: left.kind === 'unreadable',
    unproven,
  };
};

await say({
  act,
  first: {
    assigned: [],
    changed: [],
    complete: true,
    failsFrom: null,
    meanwhile: null,
    most: 200,
    now: START,
    shows: {},
  },
  golden: 'jira-issues.jsonl',
  large: LARGE,
  randomRound,
  rules: RULES,
});
