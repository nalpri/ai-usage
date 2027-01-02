/**
 * What a run for the issues of Jira does with the store, over several runs, for `golden/jira-issues.jsonl`. It is the one
 * of the TypeScript engine, with a program in the place of `acli` that answers as each case says.
 */
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { rowsOf } from '../golden/stores.js';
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

const { createJiraIssueSource } = await load('packages/usage-engine-runtime/src/jira-issue-source.ts');
const { createDesktopWakeLedger } = await load('packages/usage-engine-runtime/src/desktop-work-fact-wake.ts');
const { observeJiraIssues } = await load('packages/local-collectors/src/jira-issues.ts');
const { createLocalHistoryStorage } = await load('packages/local-machine/src/local-history.ts');
const {
  andThen,
  fail,
  mapError,
  runPromise,
  sleep,
  succeed,
  void: nothing,
} = await load('node_modules/effect/dist/Effect.js');

const HOUR = 3_600_000;
const MINUTE = 60_000;
const keyed = (...numbers) => numbers.map((number) => `KEY-${number}`);
const between = (first, last) => many(last - first + 1, (at) => `KEY-${first + at}`);
const linkOf = (key) => `jira:default/${key}`;

const STORED_COMMENT = { authorLabel: 'Ada', createdAt: iso(START - DAY), excerpt: 'Water it', id: '1' };
const COMMENT = { author: { displayName: 'Ada' }, body: 'Water it', created: iso(START - DAY), id: '1' };
const commented = (...comments) => ({ comment: { comments, total: 1 } });
const inStatus = (name) => ({ status: { name, statusCategory: { key: 'new' } } });
/** What `acli` prints of an issue, with the fields that a case says something else of. */
const issue = (fields = {}, more = {}) => {
  const usual = {
    ...commented(COMMENT),
    ...inStatus('To do'),
    assignee: { displayName: 'Ada' },
    summary: 'Plant beans',
    updated: iso(START - 2 * MINUTE),
  };
  return { code: 0, text: JSON.stringify({ fields: { ...usual, ...fields }, ...more }) };
};
const USUAL = issue();
const UNREADABLE = { code: 0, text: '[]' };
const refused = (status) => ({ code: 1, text: JSON.stringify({ status }) });
/** The configuration says that somebody else goes on with an issue in this status. */
const HANDED_OFF = 'In review';
/** One of a project whose name is so long that the key has this many letters. */
const longKey = (length) => `${'K'.repeat(length - 2)}-1`;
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
/** The members of what a run leaves, in the order in which every version writes them. */
const LEFT = ['knownKeys', 'checkedThrough', 'fullScanAt', 'pendingKeys'];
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
  insert(database, 'jira_sync_state', { machine_id: DESK, state_json: JSON.stringify(state, LEFT) });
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
const showing = (fields) => ({ answers: { 'KEY-12': issue(fields) } });
/** Claude Desktop has a Session whose branches name these. */
const lists = (database, id, keys) => {
  const branches = many(Math.ceil(keys.length / 25), (at) => keys.slice(at * 25, (at + 1) * 25).join('/'));
  desktop(database, id, 'Branches', { written_branches_json: JSON.stringify(branches) });
};
/** A task is about this many things of one kind. The first of them is the latest. */
const isAbout = (database, id, kind, count, keyOf, now = START) => {
  task(database, id);
  for (const at of many(count, (number) => number + 1)) {
    link(database, id, kind, keyOf(at), { created_at: iso(now - at * MINUTE) });
  }
};
const loses = (database, key) => database.run('DELETE FROM work_thread_links WHERE link_key = ?', [key]);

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
  'of 200 links to issues there may be more, and those to another site do not count': [
    (db) => {
      isAbout(db, 'a', 'jira-issue', 201, (at) => linkOf(`KEY-${at}`));
      link(db, 'a', 'jira-issue', 'jira:garden.example/KEY-900', { created_at: iso(START) });
    },
    (db) => {
      loses(db, linkOf('KEY-201'));
    },
  ],
  'of 200 links to pull requests there may be more, and the latest ones count': [
    (db) => {
      isAbout(db, 'a', 'pull-request', 201, (at) => `github.com/garden/allotment#${at}`);
      for (const at of [1, 200, 201]) {
        observe(db, at, { head_ref: `KEY-${at}` });
      }
    },
    (db) => {
      loses(db, 'github.com/garden/allotment#200');
    },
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
  ],
  'without all of them what was known stays': [
    (db) => {
      known(db, keyed(1, 2, 3));
      return { assigned: keyed(4), complete: false };
    },
    () => ({ complete: true, now: START + 2 * MINUTE }),
  ],
  'of more than 500 that are named none is forgotten': [
    (db) => {
      leaves(db, { checkedThrough: iso(START - MINUTE), knownKeys: keyed(501), pendingKeys: keyed(501) });
      lists(db, 'many', between(1, 501));
    },
    (db) => {
      leaves(db, { checkedThrough: iso(START - MINUTE), knownKeys: keyed(501), pendingKeys: keyed(501) });
      db.run('DELETE FROM claude_desktop_sessions');
      lists(db, 'all', between(1, 500));
    },
    // The 480 that wait go on waiting, but for the next twenty.
    () => ({ now: START + MINUTE }),
    () => ({ now: START + 2 * MINUTE }),
  ],
  'a run looks at twenty, and the next ones at the rest': [
    () => ({ answers: { 'KEY-3': UNREADABLE, 'KEY-7': refused(404) }, assigned: between(1, 25) }),
    () => ({ now: START + MINUTE }),
    () => ({ now: START + 2 * MINUTE }),
    () => ({ answers: {}, now: START + 4 * MINUTE }),
  ],
  'what waits is not asked about again before its time': [
    (db) => {
      known(db, keyed(1, 2), { checkedThrough: iso(START - 2 * MINUTE + 1), pendingKeys: keyed(2) });
      return { assigned: keyed(1, 2, 3), changed: keyed(1) };
    },
    (db) => {
      leaves(db, { checkedThrough: iso(START - 2 * MINUTE), knownKeys: keyed(1, 2), pendingKeys: keyed(2) });
    },
    (db) => {
      leaves(db, { checkedThrough: iso(START), knownKeys: keyed(1, 2), pendingKeys: keyed(2) });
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
      lists(db, 'many', between(1, 90));
      return { changed: keyed(1, 41, 90), failsFrom: 1 };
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
        { comments_json: JSON.stringify([{ ...STORED_COMMENT, id: ' ' }]) },
        { comments_json: JSON.stringify([{ ...STORED_COMMENT, authorLabel: 'ada@example.com' }]) },
        { parent_key: 'KEY' },
        { status_category: 'elsewhere' },
        { assignee_label: 'a'.repeat(65) },
        { status: 'x'.repeat(257) },
        { updated_at: 'some day' },
        { comments_json: JSON.stringify([STORED_COMMENT]), parent_key: 'KEY-1', sprint: '', summary: '' },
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
      return { answers: { 'KEY-1': refused(500) }, assigned: keyed(1) };
    },
    () => ({ answers: {}, now: START + 6 * HOUR }),
    () => ({ answers: { 'KEY-1': issue(inStatus('Of the same moment')) } }),
  ],
  'a comment without a name or with a long one leaves the look out, and so does a long name of the parent': [
    () => ({
      answers: {
        'KEY-1': issue(commented({ ...COMMENT, id: 'x'.repeat(512) })),
        'KEY-2': issue(commented({ ...COMMENT, id: 'x'.repeat(513) })),
        'KEY-3': issue(commented(COMMENT, { ...COMMENT, id: ' ' })),
        'KEY-4': issue({ parent: { key: longKey(256) } }),
        'KEY-5': issue({ parent: { key: longKey(257) } }),
        'KEY-6': issue(
          { ...commented(), ...inStatus(HANDED_OFF), parent: { key: 'KEY-1' }, sprint: { name: 'Spring' } },
          { self: 'https://garden.atlassian.net/rest/api/3/issue/6' },
        ),
      },
      assigned: between(1, 6),
    }),
  ],
  'another status ends the wait': [
    (db) => {
      waits(db, 'a', linkOf('KEY-12'), {}, { last_activity_at: iso(START + DAY) });
      waits(db, 'b', linkOf('KEY-12'));
      showed(db, 30, 'To do');
      return showing(inStatus(HANDED_OFF));
    },
  ],
  'what does not prove another status leaves the wait': [
    (db) => {
      waits(db, 'a', linkOf('KEY-12'));
      showed(db, 61, 'To do');
      showed(db, 30, 'Done');
      return showing(inStatus('Done'));
    },
    () => ({ ...showing({ status: null }), now: START + 6 * HOUR }),
    () => ({ answers: { 'KEY-12': refused(500) }, now: START + 12 * HOUR }),
    () => ({ ...showing({ ...inStatus('Open'), updated: null }), now: START + 18 * HOUR }),
    () => ({ ...showing({ ...inStatus('Closed'), updated: iso(START + 25 * HOUR) }), now: START + 24 * HOUR }),
    () => ({ ...showing({ ...inStatus('Closed'), updated: iso(START + 29 * HOUR) }), now: START + 30 * HOUR }),
  ],
  'a wait tells the letters of an issue apart, and its site': [
    (db) => {
      waits(db, 'site', 'jira:example.atlassian.net/KEY-12');
      waits(db, 'letters', linkOf('KEY-12'), { linkKey: 'JIRA:default/KEY-12' });
      waits(db, 'review', linkOf('KEY-12'), { kind: 'pull-request-review' });
      showed(db, 30, 'To do');
      return { ...showing(inStatus('Done')), assigned: keyed(12) };
    },
  ],
  'a long status is told in part': [
    (db) => {
      waits(db, 'a', linkOf('KEY-12'));
      showed(db, 30, 'é'.repeat(97));
      return showing(inStatus(`${'x'.repeat(94)}\u{1f331}y`));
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
      return showing(inStatus('Done'));
    },
  ],
  'while Jira answers: a decision of the operator': [
    (db) => {
      waits(db, 'a', linkOf('KEY-12'));
      showed(db, 30, 'To do');
      return { ...showing(inStatus('Done')), meanwhile: 'UPDATE work_threads SET follow_revision = 2' };
    },
  ],
  'while a task waits, a look that is left out stops the run': [
    (db) => {
      waits(db, 'a', linkOf('KEY-12'));
      showed(db, 30, 'To do');
      return {
        answers: { 'KEY-1': issue(commented({ ...COMMENT, id: ' ' })), 'KEY-12': issue(inStatus('Done')) },
        assigned: keyed(1),
      };
    },
  ],
  'a task waits for as long as the name of the parent has no room': [
    (db) => {
      waits(db, 'a', linkOf('KEY-12'));
      showed(db, 30, 'To do');
      return showing({ ...inStatus('Done'), parent: { key: longKey(257) } });
    },
    () => ({ ...showing({ ...inStatus('Done'), parent: { key: longKey(256) } }), now: START + 2 * MINUTE }),
  ],
  'a wait that cannot be read stops everything': [
    (db) => {
      waits(db, 'a', linkOf('KEY-12'), { since: 'some day' });
      return showing(inStatus('Done'));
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
      lists(db, 'many', between(1, 300));
      return { complete: false };
    },
    () => ({ complete: true, now: START + DAY }),
  ],
  '501 tasks wait': [
    (db) => {
      showed(db, 30, 'To do');
      for (const at of many(501, (number) => number)) {
        waits(db, `t${at}`, linkOf('KEY-12'), {}, { updated_at: iso(START - at * MINUTE) });
      }
      return showing(inStatus('Done'));
    },
  ],
};

const NUMBERS = [1, 2, 3, 4, 5, 12, 12, 13];
const STATUSES = ['To do', 'To do', HANDED_OFF, 'Done', 'Fertig 🌱', '', null];
const randomKey = () => `KEY-${pick(NUMBERS)}`;
const randomAnswer = (now) => {
  if (chance(0.2)) {
    return pick([UNREADABLE, refused(404), refused(500)]);
  }
  const status = pick(STATUSES);
  const id = pick(['', '7', 'x'.repeat(512), ...(chance(0.3) ? [' ', 'x'.repeat(513)] : [])]);
  return issue({
    ...(chance(0.2) ? commented({ ...COMMENT, id }) : {}),
    ...(status === null ? { status } : inStatus(status)),
    parent: chance(0.1) ? { key: longKey(255 + below(4)) } : pick([null, null, { key: 'KEY-1' }]),
    updated: pick([null, iso(now), iso(now + MINUTE), iso(now - below(200) * MINUTE)]),
  });
};
/** Whatever keeps `acli` from one answer keeps it from the others too. */
const HINDRANCES = [refused(401), { fails: 'timed-out' }, { fails: 'unavailable' }];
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
/** About as many as a run reads or follows at most. */
const crowdAtRandom = (database, round, now) => {
  if (chance(0.04)) {
    const [kind, start] = pick([
      ['jira-issue', linkOf('KEY-')],
      ['pull-request', 'github.com/garden/allotment#'],
    ]);
    isAbout(database, `crowd${round}`, kind, 195 + below(10), (at) => `${start}${at}`, now);
  }
  if (chance(0.04)) {
    lists(database, `crowd${round}`, between(101, 585 + below(20)));
  }
};
let clock = START;
const randomRound = (round) => (database) => {
  clock = (round === 0 ? START : clock) + pick([0, 1, 2, 5, 60, 360, 400, -3]) * MINUTE;
  const now = clock;
  randomChange(database, round, now);
  waitAtRandom(database, now);
  spoilAtRandom(database);
  crowdAtRandom(database, round, now);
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
  const isHindered = chance(0.1);
  return {
    answers: isHindered ? {} : Object.fromEntries(NUMBERS.map((number) => [`KEY-${number}`, randomAnswer(now)])),
    assigned: chance(0.15) ? null : [...new Set(several(5, randomKey))],
    changed: [...new Set(several(3, randomKey))],
    complete: chance(0.7),
    failsFrom: chance(0.15) ? 0 : null,
    now,
    otherwise: isHindered ? pick(HINDRANCES) : USUAL,
  };
};

const home = mkdtempSync(path.join(tmpdir(), 'jira-'));
const configuration = path.join(home, '.config/ai-usage/config.json');
mkdirSync(path.dirname(configuration), { recursive: true });
writeFileSync(configuration, JSON.stringify({ jira: { handedOffStatuses: [HANDED_OFF] } }), { mode: 0o600 });

const ABOUT_CHANGES = 'key IN (';
const found = (keys) => keys.map((key) => ({ key }));
/** What `acli` says of a question, and the words for it in which the program of the Rust tests writes it down. */
const answersOf = ({ answers, assigned, changed, complete, failsFrom, otherwise }) => {
  let questions = 0;
  return ([, , operation, key, search]) => {
    if (operation === 'view') {
      return { question: key, ...(answers[key] ?? otherwise) };
    }
    if (!search.startsWith(ABOUT_CHANGES)) {
      const issues = found(assigned ?? []);
      const text = JSON.stringify(complete ? issues : { issues, total: issues.length + 1 });
      return { question: 'assigned', ...(assigned === null ? refused(500) : { code: 0, text }) };
    }
    questions += 1;
    const asked = search.slice(ABOUT_CHANGES.length, search.indexOf(')')).split(',');
    const text = JSON.stringify(found(changed.filter((one) => asked.includes(one))));
    const isRefused = failsFrom !== null && questions > failsFrom;
    return { question: `changed ${search}`, ...(isRefused ? refused(500) : { code: 0, text }) };
  };
};
/** As with a program, the next question may be asked before this one has its answer. */
const acliThat =
  (answers) =>
  ({ args }) => {
    const { code, fails, text } = answers(args);
    const answer =
      fails === undefined ? succeed({ durationMs: 0, exitCode: code, stdout: text }) : fail({ kind: fails });
    return andThen(sleep(0), answer);
  };

/** What the looks at these issues show, as far as it is not what is there to see of the usual one. */
const showsOf = async (facts, keys) => {
  const observed = async (answers) => {
    const run = acliThat(answersOf({ ...facts, ...answers }));
    const now = () => new Date(facts.now);
    const { observations } = await runPromise(observeJiraIssues({ concurrency: 3, keys, machineId: DESK, now, run }));
    return observations;
  };
  const usual = await observed({ answers: {}, otherwise: USUAL });
  return (await observed({})).map(({ key, outcome, outcomeMessage, ...seen }, at) => {
    if (outcome !== 'observed') {
      return { key, outcome, outcomeMessage };
    }
    const isUnusual = ([name, value]) => JSON.stringify(value) !== JSON.stringify(usual[at][name]);
    const handedOff = seen.status === HANDED_OFF ? { handedOff: true } : {};
    return { key, ...Object.fromEntries(Object.entries(seen).filter(isUnusual)), ...handedOff };
  });
};

/** Runs the source, and gives what it says of the run. The facts get what it asked `acli`, and what the looks showed. */
const act = async (dbPath, facts) => {
  const answers = answersOf(facts);
  facts.heard = [];
  let planned = null;
  const run = acliThat((args) => {
    if (args[2] === 'view' && planned === null) {
      const database = new Database(dbPath);
      planned = JSON.parse(database.query('SELECT state_json FROM jira_sync_state').get().state_json).pendingKeys;
      if (facts.meanwhile !== null) {
        database.run(facts.meanwhile);
      }
      database.close();
    }
    facts.heard.push(answers(args));
    return facts.heard.at(-1);
  });
  const source = createJiraIssueSource({
    dbPath,
    desktopWake: createDesktopWakeLedger(),
    detect: succeed({ availability: 'detected', reason: { code: 'none' } }),
    machine: { id: DESK, label: 'Desk' },
    now: () => new Date(facts.now),
    options: { configCwd: home, workFactProcessRunner: run },
    storage: createLocalHistoryStorage(home),
  });
  const told = await answerOf(mapError(source.run({ reportProgress: () => nothing }), ({ cause }) => cause));
  facts.shows = await showsOf(facts, planned ?? []);
  // The page of Work shows it. The store of the next round has none.
  const database = new Database(dbPath);
  const { work_fact_run_state: record = [] } = rowsOf(database);
  database.run('DELETE FROM work_fact_run_state');
  database.close();
  return { ...told, record };
};

await say({
  act,
  first: {
    answers: {},
    assigned: [],
    changed: [],
    complete: true,
    failsFrom: null,
    meanwhile: null,
    now: START,
    otherwise: USUAL,
  },
  golden: 'jira-issues.jsonl',
  large: LARGE,
  randomRound,
  rules: RULES,
});
