/** What the looks at pull requests do to the tasks of Work, over several runs, for `golden/pull-request-tasks.jsonl`. */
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

const {
  applyWorkThreadWaitObservations,
  attachDeclaredWorkThreadSessions,
  importPullRequestObservations,
  queryWorkThreadWaitCandidates,
  seedWorkThreads,
} = await load('packages/usage-store/src/writer.ts');
const { workThreadSeedsFromPullRequests } = await load('packages/report-core/src/work-thread-seeds.ts');

const HOUR = 3_600_000;
const MINUTE = 60_000;
const keyOf = ({ host, number, repository }) => `${host}/${repository.toLowerCase()}#${number}`;

/** A look at `github.com/garden/allotment` that the login found among those that it wrote. */
const look = (number, change = {}) => ({
  accountLabel: null,
  baseRef: 'main',
  checksRollup: 'success',
  closedAt: null,
  createdAt: iso(START - 2 * DAY),
  crossRepository: false,
  discoveryRole: 'author',
  draft: false,
  headRef: `feature/${number}`,
  host: 'github.com',
  machineId: DESK,
  mergeable: 'MERGEABLE',
  mergedAt: null,
  mergeStateStatus: 'CLEAN',
  number,
  observedAt: iso(START - MINUTE),
  outcome: 'observed',
  outcomeMessage: null,
  repository: 'garden/allotment',
  reviewDecision: null,
  state: 'OPEN',
  title: `Pull request ${number}`,
  unresolvedReviewThreads: 0,
  updatedAt: iso(START - 2 * MINUTE),
  url: `https://github.com/garden/allotment/pull/${number}`,
  ...change,
});
const NOTHING = Object.fromEntries(
  [
    ...['baseRef', 'checksRollup', 'closedAt', 'createdAt', 'draft', 'headRef', 'mergeable', 'mergedAt'],
    ...['mergeStateStatus', 'reviewDecision', 'state', 'title', 'unresolvedReviewThreads', 'updatedAt', 'url'],
  ].map((name) => [name, null]),
);
const unseen = (number, change = {}) => {
  const { crossRepository, ...rest } = look(number, { ...NOTHING, outcome: 'timeout', outcomeMessage: 'gh timed out' });
  return { ...rest, ...change };
};
/** A Session that says that a pull request is its own. */
const own = (number, id, { recorded = true, harness = 'claude', repository = 'garden/allotment' } = {}) => ({
  pullRequest: `github.com/${repository}#${number}`,
  recorded: recorded && harness === 'claude',
  session: `session:desk/${harness}/${id}`,
});
const holds = (db, id, session, change) => link(db, id, 'session', `session:desk/claude/${session}`, change);

/** A task that has waited for a review since an hour ago. */
const waits = (db, id, change = {}, wait = {}) => {
  task(db, id, {
    follow_state: 'waiting',
    waiting_for: 'A review',
    waiting_on_json: JSON.stringify({
      kind: 'pull-request-review',
      linkKey: 'GitHub.com/Garden/allotment#1',
      since: iso(START - HOUR),
      ...wait,
    }),
    ...change,
  });
  link(db, id, 'pull-request', PULL_REQUEST);
};
/** What a look showed so many minutes ago. */
const showed = (db, minutes, decision, change = {}) =>
  observe(db, 1, {
    observed_at: iso(START - minutes * MINUTE),
    review_decision: decision,
    updated_at: iso(START - (minutes + 1) * MINUTE),
    ...change,
  });
const reviewed = (decision, change = {}) => ({ looks: [look(1, { reviewDecision: decision, ...change })] });
const merged = (minutes) =>
  reviewed(null, {
    closedAt: iso(START - minutes * MINUTE),
    mergedAt: iso(START - minutes * MINUTE),
    state: 'MERGED',
  });
/** Between the look at the store and the one at its waits somebody else writes. */
const meanwhile = (statement) => ({ ...reviewed('APPROVED'), meanwhile: statement });

const RULES = {
  'a review that comes ends the wait': [
    (db) => {
      waits(db, 'a', { last_activity_at: iso(START + DAY) });
      waits(db, 'b');
      showed(db, 30, 'REVIEW_REQUIRED');
      return reviewed('APPROVED');
    },
    () => reviewed('CHANGES_REQUESTED', { observedAt: iso(START - 30_000) }),
  ],
  'what was there before the wait does not end it': [
    (db) => {
      waits(db, 'a');
      showed(db, 90, 'REVIEW_REQUIRED');
      return reviewed('APPROVED', { updatedAt: iso(START - HOUR) });
    },
  ],
  'a review that nobody saw come is not proven': [
    (db) => {
      waits(db, 'a');
      waits(db, 'b');
      return reviewed('APPROVED');
    },
    (db) => {
      showed(db, 61, 'REVIEW_REQUIRED');
      showed(db, 1.5, 'REVIEW_REQUIRED');
      showed(db, 40, 'APPROVED');
      showed(db, 39, 'COMMENTED');
      showed(db, 38, null);
      showed(db, 37, 'REVIEW_REQUIRED', { outcome: 'timeout' });
      showed(db, 36, 'REVIEW_REQUIRED', { machine_id: 'laptop' });
      return reviewed('APPROVED', { observedAt: iso(START - 30_000) });
    },
    (db) => {
      showed(db, 60, 'CHANGES_REQUESTED', { host: 'GitHub.com', repository: 'Garden/Allotment' });
      return reviewed('APPROVED', { observedAt: iso(START - 20_000) });
    },
  ],
  'one look tells of the six before it': [
    (db) => {
      waits(db, 'a');
      showed(db, 50, 'REVIEW_REQUIRED');
      for (const minutes of [45, 40, 35, 30, 25, 20]) {
        showed(db, minutes, 'APPROVED', { updated_at: iso(START - 46 * MINUTE) });
      }
      return reviewed('APPROVED');
    },
  ],
  'the last of several decisions is the one before it': [
    (db) => {
      waits(db, 'a');
      showed(db, 50, 'REVIEW_REQUIRED');
      showed(db, 40, 'CHANGES_REQUESTED', { updated_at: null });
      return reviewed('APPROVED');
    },
  ],
  'a look before may show it already': [
    (db) => {
      waits(db, 'a');
      showed(db, 50, 'REVIEW_REQUIRED');
      showed(db, 40, 'CHANGES_REQUESTED');
      return { looks: [unseen(1)] };
    },
  ],
  'a merge ends the wait': [
    (db) => {
      waits(db, 'a');
      return merged(5);
    },
  ],
  'a merge from before or after does not': [
    (db) => {
      waits(db, 'a');
      return merged(60);
    },
    () => merged(-1),
    (db) => {
      showed(db, 20, null, { merged_at: null, state: 'MERGED' });
      showed(db, 15, 'REVIEW_REQUIRED', { state: 'CLOSED' });
      return { looks: [look(1, { observedAt: iso(START - 30_000), reviewDecision: 'APPROVED', state: 'MERGED' })] };
    },
  ],
  'a look from after this moment says nothing': [
    (db) => {
      waits(db, 'a');
      showed(db, 30, 'REVIEW_REQUIRED');
      return reviewed('APPROVED', { observedAt: iso(START + MINUTE) });
    },
    () => ({ ...reviewed('APPROVED', { updatedAt: iso(START + MINUTE) }), now: START }),
  ],
  'another look at the same moment was there first': [
    (db) => {
      waits(db, 'a');
      showed(db, 30, 'REVIEW_REQUIRED');
      showed(db, 1, 'REVIEW_REQUIRED');
      return reviewed('APPROVED');
    },
  ],
  'only what waits for the review of a link waits': [
    (db) => {
      waits(db, 'other-machine', { machine_id: 'laptop' });
      waits(db, 'another-kind', {}, { kind: 'jira-update' });
      waits(db, 'another-one', {}, { linkKey: 'github.com/garden/allotment#2' });
      waits(db, 'member');
      task(db, 'kept');
      combine(db, 'member', 'kept');
      task(db, 'not-linked', {
        follow_state: 'waiting',
        waiting_on_json: JSON.stringify({
          kind: 'pull-request-review',
          linkKey: PULL_REQUEST,
          since: iso(START - HOUR),
        }),
      });
      link(db, 'not-linked', 'pull-request', PULL_REQUEST, DETACHED);
      showed(db, 30, 'REVIEW_REQUIRED');
      return reviewed('APPROVED');
    },
  ],
  'a combination waits for what its members have': [
    (db) => {
      const waiting_on_json = JSON.stringify({
        kind: 'pull-request-review',
        linkKey: PULL_REQUEST,
        since: iso(START - HOUR),
      });
      for (const id of ['kept', 'parted']) {
        task(db, id, { follow_state: 'waiting', waiting_on_json });
        task(db, `${id}-member`);
        link(db, `${id}-member`, 'pull-request', PULL_REQUEST);
      }
      combine(db, 'kept-member', 'kept');
      combine(db, 'parted-member', 'parted', SEPARATED);
      showed(db, 30, 'REVIEW_REQUIRED');
      return reviewed('APPROVED');
    },
  ],
  ...Object.fromEntries(
    Object.entries({
      'a decision of the operator': 'UPDATE work_threads SET follow_revision = 2',
      'another machine': "UPDATE work_threads SET machine_id = 'laptop'",
      'another kind of wait':
        "UPDATE work_threads SET waiting_on_json = json_set(waiting_on_json, '$.kind', 'jira-update')",
      'another start of the wait': `UPDATE work_threads SET waiting_on_json =
        json_set(waiting_on_json, '$.since', '${iso(START - HOUR - 1)}')`,
      'another thing to wait for': `UPDATE work_threads SET waiting_on_json =
        json_set(waiting_on_json, '$.linkKey', 'github.com/garden/allotment#2')`,
      'the end of the task':
        "UPDATE work_threads SET follow_state = 'done', done_at = '2026-06-20', waiting_for = NULL, waiting_on_json = NULL",
      'the link that is gone': `UPDATE work_thread_links SET detached_at = '${iso(START)}'`,
      'the task that is gone': 'DELETE FROM work_thread_links; DELETE FROM work_threads',
      'nothing that matters': "UPDATE work_threads SET title = 'Another'",
    }).map(([name, statement]) => [
      `while GitHub answers: ${name}`,
      [
        (db) => {
          waits(db, 'a');
          showed(db, 30, 'REVIEW_REQUIRED');
          return meanwhile(statement);
        },
      ],
    ]),
  ),
  'while GitHub answers: the task is combined with another': [
    (db) => {
      waits(db, 'a');
      task(db, 'kept');
      combine(db, 'a', 'kept', SEPARATED);
      showed(db, 30, 'REVIEW_REQUIRED');
      return meanwhile('UPDATE work_thread_combinations SET separated_at = NULL, separate_command_id = NULL');
    },
  ],
  'while GitHub answers: a task is combined with one that waits for the same': [
    (db) => {
      waits(db, 'a');
      // It is judged before the one that it is combined into.
      waits(db, 'b');
      combine(db, 'b', 'a', SEPARATED);
      showed(db, 30, 'REVIEW_REQUIRED');
      return meanwhile('UPDATE work_thread_combinations SET separated_at = NULL, separate_command_id = NULL');
    },
  ],
  'the sixth look before it still tells': [
    (db) => {
      waits(db, 'a');
      showed(db, 50, 'REVIEW_REQUIRED');
      for (const minutes of [45, 40, 35, 30, 25]) {
        showed(db, minutes, null);
      }
      return reviewed('APPROVED');
    },
  ],
  'while GitHub answers: the older link of a combination is detached': [
    (db) => {
      waits(db, 'a');
      task(db, 'member');
      link(db, 'member', 'pull-request', PULL_REQUEST, { created_at: iso(START - 4 * DAY) });
      combine(db, 'member', 'a');
      showed(db, 30, 'REVIEW_REQUIRED');
      return meanwhile(`UPDATE work_thread_links SET detached_at = '${iso(START)}' WHERE thread_id = '${uuid('a')}'`);
    },
  ],
  'while GitHub answers: the task is separated from another': [
    (db) => {
      waits(db, 'a');
      task(db, 'kept');
      combine(db, 'a', 'kept');
      showed(db, 30, 'REVIEW_REQUIRED');
      return meanwhile(
        `UPDATE work_thread_combinations SET separated_at = '${iso(START)}', separate_command_id = '${uuid('separate')}'`,
      );
    },
  ],
  'a merge at this very moment ends the wait': [
    (db) => {
      waits(db, 'a');
      return merged(0);
    },
  ],
  'a review at the very moment of the look before it ends the wait': [
    (db) => {
      waits(db, 'a');
      showed(db, 30, 'REVIEW_REQUIRED');
      return reviewed('APPROVED', { updatedAt: iso(START - 30 * MINUTE) });
    },
  ],
  'two tasks of a Session are asked about, and no third one': [
    (db) => {
      const [member, kept, third] = ['a', 'b', 'c'].sort((left, right) => (uuid(left) < uuid(right) ? -1 : 1));
      for (const id of [member, kept, third]) {
        task(db, id);
        holds(db, id, 'one');
      }
      combine(db, member, kept);
      return { declared: [own(1, 'one')], looks: [look(1)] };
    },
  ],
  'one Session of a task that was recorded is enough': [
    (db) => {
      task(db, 'a');
      holds(db, 'a', 'one');
      holds(db, 'a', 'two');
      return { declared: [own(1, 'one'), own(1, 'two', { recorded: false })], looks: [look(1)] };
    },
  ],
  'a full task has no place for a Session that it never had, and needs none for one that was detached': [
    (db) => {
      task(db, 'a');
      link(db, 'a', 'pull-request', PULL_REQUEST);
      holds(db, 'a', 'one', DETACHED);
      for (const at of many(63, (number) => number)) {
        holds(db, 'a', at);
      }
      return { declared: [own(1, 'one')], looks: [] };
    },
    () => ({ declared: [own(1, 'two')] }),
  ],
  'a pull request goes to the task whose other one has the issue': [
    (db) => {
      task(db, 'a');
      link(db, 'a', 'pull-request', 'github.com/garden/allotment#2');
      observe(db, 2, { head_ref: 'fix/KEY-12/a' });
      // Another machine looked later, and another issue begins with the same digits.
      observe(db, 2, { head_ref: 'other', machine_id: 'laptop', observed_at: iso(START - HOUR) });
      return { looks: [look(1, { headRef: 'fix/KEY-12/b' }), look(3, { headRef: 'fix/KEY-1' })] };
    },
  ],
  'a combination does not take the issue that one of its members lost': [
    (db) => {
      task(db, 'kept');
      link(db, 'kept', 'jira-issue', ISSUE);
      task(db, 'member');
      link(db, 'member', 'jira-issue', ISSUE, DETACHED);
      combine(db, 'member', 'kept');
      return { looks: [look(1, { headRef: 'fix/KEY-12' })] };
    },
  ],
  'a combination whose kept task was ended follows the issue of a member no more': [
    (db) => {
      task(db, 'kept', { follow_state: 'done' });
      task(db, 'member');
      link(db, 'member', 'jira-issue', ISSUE);
      combine(db, 'member', 'kept');
      return { looks: [look(1, { headRef: 'fix/KEY-12' })] };
    },
  ],
  'an issue does not lead to a task whose pull request was detached': [
    (db) => {
      task(db, 'a');
      link(db, 'a', 'pull-request', 'github.com/garden/allotment#5', DETACHED);
      observe(db, 5, { head_ref: 'fix/KEY-12' });
      return { looks: [look(1, { headRef: 'fix/KEY-12' })] };
    },
  ],
  'an issue leads to a task although the last look at its pull request failed': [
    (db) => {
      task(db, 'a');
      link(db, 'a', 'pull-request', 'github.com/garden/allotment#5');
      observe(db, 5, { head_ref: 'fix/KEY-12', observed_at: iso(START - 2 * HOUR) });
      observe(db, 5, { head_ref: null, observed_at: iso(START - HOUR), outcome: 'timeout' });
      return { looks: [look(1, { headRef: 'fix/KEY-12' })] };
    },
  ],
  'an issue leads to a task by the last look at its pull request, whatever its capitals': [
    (db) => {
      task(db, 'a');
      link(db, 'a', 'pull-request', 'github.com/garden/allotment#5');
      observe(db, 5, { observed_at: iso(START - 2 * HOUR) });
      observe(db, 5, {
        head_ref: 'fix/KEY-12',
        host: 'GitHub.com',
        observed_at: iso(START - HOUR),
        repository: 'Garden/Allotment',
      });
      return { looks: [look(1, { headRef: 'fix/KEY-12' })] };
    },
  ],
  'each issue that a branch names leads to its task': [
    (db) => {
      task(db, 'a');
      link(db, 'a', 'pull-request', 'github.com/garden/allotment#5');
      observe(db, 5, { head_ref: 'fix/KEY-7/KEY-12' });
      return { looks: [look(1, { headRef: 'fix/KEY-12' })] };
    },
  ],
  'an issue does not lead to a task of another machine': [
    (db) => {
      task(db, 'a', { machine_id: 'laptop' });
      link(db, 'a', 'pull-request', 'github.com/garden/allotment#5');
      observe(db, 5, { head_ref: 'fix/KEY-12' });
      return { looks: [look(1, { headRef: 'fix/KEY-12' })] };
    },
  ],
  'a Session that was detached from a task says nothing of it': [
    (db) => {
      task(db, 'a');
      holds(db, 'a', 'one', DETACHED);
      return { declared: [own(1, 'one')], looks: [look(1)] };
    },
  ],
  'a wait that cannot be read stops everything': [
    (db) => {
      waits(db, 'a', {}, { since: 'some day' });
      return reviewed('APPROVED');
    },
    (db) => {
      // A day before, so that it is before the look in every zone.
      db.run(`UPDATE work_threads SET waiting_on_json = json_set(waiting_on_json, '$.since', '2026-06-19T08:00:00')`);
      showed(db, 30, 'REVIEW_REQUIRED', { updated_at: 'some day' });
      return reviewed('APPROVED');
    },
    (db) => {
      db.run(
        "UPDATE pull_request_observations SET updated_at = '2026-06-20T09:00:00Z', observed_at = '2026-06-20 11:30+02:00'",
      );
      return reviewed('APPROVED');
    },
  ],
  'a pull request becomes a task': [
    () => ({
      looks: [
        look(1),
        look(2, { discoveryRole: 'review-requested', repository: 'Garden/Allotment' }),
        look(3, { discoveryRole: 'team-review-requested', title: `  ${'é'.repeat(250)}  ` }),
        look(4, { title: ' \n' }),
        look(5, { title: '😀'.repeat(120) }),
        look(6, { discoveryRole: null }),
        unseen(7),
      ],
    }),
    () => ({ now: START + DAY }),
  ],
  'a pull request that a task had is not brought back': [
    (db) => {
      task(db, 'a');
      link(db, 'a', 'pull-request', 'GitHub.com/Garden/allotment#1', DETACHED);
      task(db, 'b', { origin: 'pull-request', origin_key: 'github.com/Garden/allotment#2' });
      task(db, 'c', { follow_state: 'done' });
      link(db, 'c', 'pull-request', 'github.com/garden/allotment#3');
      return { looks: [look(1), look(2), look(3)] };
    },
  ],
  'a pull request goes to the task of its branch': [
    (db) => {
      task(db, 'linked');
      link(db, 'linked', 'branch', 'branch:GitHub.com/Garden/allotment@feature/1');
      task(db, 'made', { origin: 'session', origin_key: `${BRANCH}feature/2` });
      task(db, 'member');
      task(db, 'kept');
      link(db, 'member', 'branch', `${BRANCH}feature/3`);
      link(db, 'kept', 'branch', `${BRANCH}feature/3`);
      combine(db, 'member', 'kept');
      return { looks: [look(1, { repository: 'Garden/Allotment' }), look(2), look(3)] };
    },
  ],
  'a task that another version stored is written as this one does': [
    (database) => {
      task(database, 'a', {
        follow_state: 'waiting',
        origin: 'session',
        origin_key: `${BRANCH}feature/1`,
        waiting_for: 'the review',
        waiting_on_json:
          '{ "since": "2026-06-15T12:00:00+02:00", "linkKey": "GitHub.com/A/B#1", "kind": "jira-update" }',
      });
      return { looks: [look(1)] };
    },
  ],
  'what somebody wrote of a task stays when it gets something': [
    (db) => {
      const written = { note: ' Ask the neighbour\n', objective: 'Beans in June', title: ' Plant the beans ' };
      // The clock of this machine was ahead when the tasks were written.
      const ahead = { last_activity_at: iso(START + DAY), updated_at: iso(START + DAY) };
      const ended = { done_at: '2026-06-15', done_reason: ' Planted ', follow_state: 'done' };
      task(db, 'its own', { ...written, ...ahead, ...ended });
      task(db, 'not followed', { ...written, ...ahead, ...ended });
      holds(db, 'its own', 'one');
      holds(db, 'not followed', 'two');
      return { declared: [own(1, 'one'), own(2, 'two')], looks: [look(1), look(2, { discoveryRole: null })] };
    },
    () => ({ declared: [own(1, 'three')], looks: [] }),
    (db) => {
      waits(db, 'waits', { note: ' Ask the neighbour\n', title: ' Plant the beans ', updated_at: iso(START + DAY) });
      showed(db, 30, 'REVIEW_REQUIRED');
      return reviewed('APPROVED', { observedAt: iso(START - 30_000) });
    },
  ],
  'a branch whose task nobody can tell': [
    (db) => {
      for (const id of ['a', 'b']) {
        task(db, id);
        link(db, id, 'branch', `${BRANCH}feature/1`);
      }
      task(db, 'done', { follow_state: 'done' });
      link(db, 'done', 'branch', `${BRANCH}feature/2`);
      task(db, 'detached');
      link(db, 'detached', 'branch', `${BRANCH}feature/3`, DETACHED);
      task(db, 'other-letters');
      link(db, 'other-letters', 'branch', `${BRANCH}Feature/4`);
      task(db, 'open');
      for (const branch of ['feature/5', 'feature/6', 'feature/7', 'main', 'develop']) {
        link(db, 'open', 'branch', `${BRANCH}${branch}`);
      }
      const { crossRepository, ...unsaid } = look(6);
      return {
        looks: [
          ...[look(1), look(2), look(3), look(4), look(5, { crossRepository: true }), unsaid],
          look(7, { discoveryRole: 'review-requested' }),
          look(8, { headRef: 'main' }),
          look(9, { headRef: 'develop' }),
          look(10, { headRef: 'a b' }),
          look(11, { headRef: 'Main' }),
        ],
      };
    },
  ],
  'a pull request goes to the one open task of its issue': [
    (db) => {
      task(db, 'linked');
      link(db, 'linked', 'jira-issue', ISSUE);
      task(db, 'made', { origin: 'jira-issue', origin_key: 'jira:default/KEY-13' });
      for (const id of ['a', 'b']) {
        task(db, id);
        link(db, id, 'jira-issue', 'jira:default/KEY-14');
      }
      task(db, 'done', { follow_state: 'done' });
      link(db, 'done', 'jira-issue', 'jira:default/KEY-15');
      return {
        looks: [
          look(1, { headRef: 'fix/KEY-12/a' }),
          look(2, { crossRepository: true, headRef: 'KEY-13-title' }),
          look(3, { headRef: 'fix/KEY-14/a' }),
          look(4, { headRef: 'fix/KEY-15' }),
          look(5, { headRef: 'fix/KEY-12/KEY-13' }),
          look(6, { discoveryRole: 'review-requested', headRef: 'fix/KEY-12/b' }),
          look(7, { headRef: 'fix/KEY-16/a' }),
          look(8, { headRef: 'fix/KEY-16/b' }),
          look(9, { headRef: 'fix/KEY-17/c' }),
        ],
      };
    },
  ],
  'whoever reviews a pull request does not work on its issue': [
    (db) => {
      task(db, 'linked');
      link(db, 'linked', 'jira-issue', ISSUE);
      return {
        looks: [
          look(1, { discoveryRole: 'review-requested', headRef: 'fix/KEY-12' }),
          look(2, { discoveryRole: 'team-review-requested', headRef: 'fix/KEY-16' }),
        ],
      };
    },
  ],
  'the branch comes before the issue': [
    (db) => {
      task(db, 'of-the-branch');
      link(db, 'of-the-branch', 'branch', `${BRANCH}fix/KEY-12`);
      task(db, 'of-the-issue');
      link(db, 'of-the-issue', 'jira-issue', ISSUE);
      return { looks: [look(1, { headRef: 'fix/KEY-12' })] };
    },
  ],
  'a task that is made has its branch, unless another had it': [
    (db) => {
      task(db, 'a');
      link(db, 'a', 'branch', `${BRANCH}feature/1`, DETACHED);
      return { looks: [look(1), look(2, { headRef: 'feature/2' }), look(3, { headRef: 'feature/2' })] };
    },
  ],
  'a full task gets no pull request': [
    (db) => {
      task(db, 'branch');
      task(db, 'issue');
      link(db, 'branch', 'branch', `${BRANCH}feature/1`);
      link(db, 'issue', 'jira-issue', ISSUE);
      for (const at of many(63, (number) => number)) {
        holds(db, 'branch', at);
        holds(db, 'issue', at);
      }
      return { looks: [look(1), look(2, { headRef: 'fix/KEY-12' })] };
    },
  ],
  'a pull request goes to the task of the Session that made it': [
    (db) => {
      for (const id of ['a', 'b', 'c', 'kept']) {
        task(db, id);
      }
      holds(db, 'a', 'one');
      holds(db, 'b', 'two');
      holds(db, 'c', 'three');
      combine(db, 'c', 'kept');
      return {
        declared: [
          own(4, 'nobody'),
          own(3, 'three'),
          own(2, 'two', { repository: 'Garden/Allotment' }),
          own(1, 'one'),
          own(1, 'another', { recorded: false }),
          own(9, 'one'),
        ],
        looks: [look(1), look(2, { discoveryRole: null }), look(3, { discoveryRole: null }), look(4)],
      };
    },
  ],
  'those that no login found come in the order of the Sessions': [
    (db) => {
      for (const at of [1, 2, 3]) {
        task(db, `t${at}`);
        holds(db, `t${at}`, at);
      }
      return {
        declared: [own(3, 3), own(1, 1), own(2, 2)],
        looks: [1, 2, 3].map((number) => look(number, { discoveryRole: null })),
      };
    },
  ],
  'nobody can tell whose pull request it is': [
    (db) => {
      for (const id of ['a', 'b', 'c', 'd', 'e']) {
        task(db, id);
      }
      holds(db, 'a', 'one');
      holds(db, 'b', 'one');
      holds(db, 'c', 'two');
      link(db, 'c', 'pull-request', 'github.com/garden/allotment#8', DETACHED);
      link(db, 'd', 'session', 'session:desk/codex/three');
      holds(db, 'e', 'four');
      return {
        declared: [
          own(1, 'one'),
          own(2, 'two'),
          own(3, 'three', { harness: 'codex' }),
          own(4, 'four', { recorded: false }),
        ],
        looks: [look(1), look(2), look(3, { discoveryRole: null }), look(4, { discoveryRole: null })],
      };
    },
  ],
  'Sessions that are not all known tell nothing for sure': [
    (db) => {
      task(db, 'a');
      holds(db, 'a', 'one');
      return { declared: [own(1, 'one')], looks: [look(1)], truncated: true };
    },
  ],
  'a task has a place for all of its pull requests or for none': [
    (db) => {
      for (const id of ['almost', 'enough']) {
        task(db, id);
        for (const at of many(id === 'almost' ? 62 : 61, (number) => number)) {
          holds(db, id, `${id}-${at}`);
        }
      }
      return {
        declared: [...[1, 2, 3].map((at) => own(at, 'almost-1')), ...[4, 5, 6].map((at) => own(at, 'enough-1'))],
        looks: [1, 2, 3, 4, 5, 6].map((number) => look(number, { discoveryRole: null })),
      };
    },
  ],
  'a Session goes to the tasks of its pull request': [
    (db) => {
      for (const id of ['a', 'b', 'full', 'had', 'member', 'kept', 'its-member', 'its-kept']) {
        task(db, id);
      }
      task(db, 'elsewhere', { machine_id: 'laptop' });
      for (const id of ['a', 'b', 'full', 'had', 'member', 'its-member', 'elsewhere']) {
        link(db, id, 'pull-request', 'GitHub.com/Garden/allotment#1');
      }
      link(db, 'kept', 'pull-request', PULL_REQUEST, DETACHED);
      combine(db, 'member', 'kept');
      combine(db, 'its-member', 'its-kept');
      holds(db, 'its-kept', 'one');
      holds(db, 'had', 'one', DETACHED);
      for (const at of many(63, (number) => number)) {
        holds(db, 'full', at);
      }
      return { declared: [own(1, 'one', { repository: 'Garden/Allotment' }), own(1, 'one'), own(2, 'one')] };
    },
    () => ({ now: START + DAY }),
  ],
  'a task that cannot be read stops everything': [
    (db) => {
      task(db, 'a', { title: ' ' });
      link(db, 'a', 'branch', `${BRANCH}feature/1`);
      link(db, 'a', 'pull-request', 'github.com/garden/allotment#2');
      holds(db, 'a', 'one');
      return { looks: [look(1)] };
    },
    () => ({ looks: [look(1, { headRef: 'other' })], declared: [own(2, 'two')] }),
    () => ({ looks: [look(3, { headRef: 'other' })], declared: [own(3, 'one')] }),
  ],
};

const LARGE = {
  '501 tasks wait': [
    (db) => {
      showed(db, 30, 'REVIEW_REQUIRED');
      for (const at of many(501, (number) => number)) {
        waits(db, `t${at}`, { updated_at: iso(START - at * MINUTE) });
      }
      return reviewed('APPROVED');
    },
  ],
  '501 Sessions say what is theirs': [
    (db) => {
      for (const id of ['a', 'b']) {
        task(db, id);
      }
      holds(db, 'a', 'one');
      link(db, 'b', 'pull-request', 'github.com/garden/allotment#2');
      const others = many(500, (at) => own(3, at));
      return { declared: [...others, own(2, 'last')], looks: [look(1)] };
    },
    () => ({ declared: [...many(499, (at) => own(3, at)), own(1, 'one')] }),
  ],
  'one Session more than are asked about leaves nothing sure': [
    (db) => {
      task(db, 'a');
      holds(db, 'a', 'one');
      return { declared: [own(1, 'one'), ...many(500, (at) => own(3, at))], looks: [look(1)] };
    },
  ],
  'the Session after the 500th says nothing': [
    (db) => {
      task(db, 'a');
      holds(db, 'a', 'one');
      return { declared: [...many(500, (at) => own(3, at)), own(1, 'one')], looks: [look(1)] };
    },
  ],
  'one run links 500 Sessions': [
    (db) => {
      for (const at of many(501, (number) => number)) {
        task(db, `t${at}`);
        link(db, `t${at}`, 'pull-request', PULL_REQUEST);
      }
      return { declared: [own(1, 'one'), own(1, 'two')], looks: [] };
    },
    () => undefined,
  ],
};

const DECISIONS = [null, 'REVIEW_REQUIRED', 'APPROVED', 'APPROVED', 'CHANGES_REQUESTED', 'COMMENTED'];
const randomLook = (number, now) => {
  const change = {
    discoveryRole: pick([null, 'author', 'author', 'author', 'review-requested', 'team-review-requested']),
    observedAt: iso(now - below(3) * MINUTE + (chance(0.05) ? HOUR : 0)),
    repository: pick(['garden/allotment', 'garden/allotment', 'Garden/Allotment']),
  };
  if (chance(0.1)) {
    return unseen(number, change);
  }
  const state = pick(['OPEN', 'OPEN', 'OPEN', 'MERGED', 'CLOSED']);
  const { crossRepository, ...seen } = look(number, {
    ...change,
    headRef: pick(BRANCHES.filter((branch) => branch !== '')),
    mergedAt: state === 'MERGED' && chance(0.9) ? iso(now - below(6) * HOUR) : null,
    reviewDecision: pick(DECISIONS),
    state,
    title: pick(['Plant beans', '  Water  ', '', ' ', 'é'.repeat(230)]),
    updatedAt: iso(now - below(300) * MINUTE),
  });
  return chance(0.1) ? seen : { ...seen, crossRepository: chance(0.1) };
};

const waitAtRandom = (database, now) => {
  const waiting = database.query("SELECT thread_id FROM work_threads WHERE follow_state = 'waiting'").values().flat();
  for (const thread of waiting) {
    const wait = {
      kind: pick(['pull-request-review', 'pull-request-review', 'pull-request-review', 'jira-update']),
      linkKey: `${pick(['github.com', 'GitHub.com'])}/garden/allotment#${1 + below(4)}`,
      since: iso(now - below(8) * HOUR),
    };
    database.run('UPDATE work_threads SET waiting_on_json = ? WHERE thread_id = ?', [JSON.stringify(wait), thread]);
    if (chance(0.7)) {
      database.run(
        `INSERT INTO work_thread_links (link_id, thread_id, kind, link_key, provenance, created_at)
           SELECT ?4, ?1, 'pull-request', ?2, 'user', ?3
           WHERE NOT EXISTS (SELECT 1 FROM work_thread_links WHERE thread_id = ?1 AND link_key = ?2)`,
        [thread, wait.linkKey, iso(now), uuid(`${thread} waits ${wait.linkKey} ${now}`)],
      );
    }
  }
  database.run('UPDATE pull_request_observations SET review_decision = ?, updated_at = observed_at WHERE id % 2 = 0', [
    pick(DECISIONS),
  ]);
};

const randomRound = (round) => (database) => {
  const now = START + round * below(12) * DAY;
  randomChange(database, round, now);
  waitAtRandom(database, now);
  return {
    declared: several(6, () =>
      own(1 + below(5), `s${below(9)}`, {
        harness: pick(['claude', 'claude', 'claude', 'codex']),
        recorded: chance(0.8),
        repository: pick(['garden/allotment', 'Garden/Allotment']),
      }),
    ),
    looks: many(5, (at) => at + 1)
      .filter(() => chance(0.6))
      .map((number) => randomLook(number, now)),
    now,
    truncated: chance(0.1),
  };
};

/** Does what a run does with the looks and with the Sessions that say what is theirs, and gives what it warns of. */
const act = async (dbPath, { declared, looks, meanwhile: statement, now: ms, truncated }) => {
  const [machineId, now] = [DESK, iso(ms)];
  const waiting = await answerOf(
    queryWorkThreadWaitCandidates({ dbPath, kind: 'pull-request-review', linkKeys: looks.map(keyOf), machineId }),
  );
  if ('failure' in waiting) {
    return waiting;
  }
  if (statement !== null) {
    const database = new Database(dbPath);
    database.run(statement);
    database.close();
  }
  const declarations = declared.map(({ pullRequest, recorded, session }) => ({
    ...(recorded ? { provenance: 'session-pr-link' } : {}),
    pullRequestKey: pullRequest,
    sessionKey: session,
  }));
  const steps = [
    () => importPullRequestObservations({ dbPath, observations: looks }),
    () =>
      applyWorkThreadWaitObservations({
        candidates: waiting.candidates,
        dbPath,
        machineId,
        now,
        pullRequests: looks,
      }),
    () =>
      seedWorkThreads({
        dbPath,
        declarations,
        declarationsTruncated: truncated,
        machineId,
        now,
        observedPullRequestKeys: looks.filter(({ outcome }) => outcome === 'observed').map(keyOf),
        seeds: workThreadSeedsFromPullRequests(looks),
      }),
    () => attachDeclaredWorkThreadSessions({ dbPath, declarations, machineId, now }),
  ];
  const said = [];
  for (const step of steps) {
    const answer = await answerOf(step());
    if ('failure' in answer) {
      return answer;
    }
    said.push(answer);
  }
  const [, { unproven }, { uncertain }, { truncated: hasMore }] = said;
  return { hasMore, hasMoreWaits: waiting.truncated, uncertain, unproven };
};

await say({
  act,
  first: { declared: [], looks: [], meanwhile: null, now: START, truncated: false },
  golden: 'pull-request-tasks.jsonl',
  large: LARGE,
  randomRound,
  rules: RULES,
});
