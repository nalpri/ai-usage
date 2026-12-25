import type { JsonValue } from '../digest';
import type { Observation } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { asking, collecting } from './collections';
import { pick, type Row, rowsOf } from './projections';
import { eachSaid, LEFT_TO_CHANCE, nobodyIsToldASecret, pass, SOURCE, told } from './pull-request-looks';
import { sharedCases } from './shared-cases';
import { machineFiles } from './synthetic';
import { readingGithub, TOKENS } from './synthetic-github';
import { LATER_REQUESTS, NOTING_SESSIONS, REQUESTS } from './work-found';
import { prepared, tasksOf } from './work-stores';

const caseId = (name: string): string => `work.pull-requests/${name}`;

/** Of a key only what tells it from others: `#4`, `@change-4`, `SHOP-9` or `Session 31`. */
const SHOP = /^(?:branch:)?github\.com\/example\/shop/;
const SESSION = /^session:.*-0*(?<number>\d+)$/;
const shortly = (key: JsonValue | undefined): string =>
  `${key}`.replace(SHOP, '').replace('jira:default/', '').replace(SESSION, 'Session $<number>');
const FIRST_RUN = '2026-07-15T10:05:00.000Z';
/** A task that the first run makes, with its links. */
const made = (title: string, links: readonly string[], more: Row = {}): Row => ({
  at: [FIRST_RUN],
  follow_state: 'following',
  intent: 'change',
  links: [...links],
  origin: 'pull-request',
  project_label: 'example/shop',
  title,
  ...more,
});
const WAITS = 'waiting 2, for something';

const MANY_BRANCHES = 'Some branches exceeded the bounded branch reconciliation.';
const MANY_SESSIONS = 'Some declared session links could not be read or exceeded the read or attachment limits.';
const WHOSE_IT_IS =
  'Session evidence does not establish a unique task identity; pull requests remain independently discovered.';
const unproven = (waits: number): string =>
  `Stored observations cannot prove a new review decision for ${waits} identified waits; they remain waiting.`;
/** What a run says that asked about so many requests. The run that is stored has nothing about branches. */
const saying = (time: string, asked: number, failed: number, warnings: Readonly<Record<string, string>>): Row => ({
  ...told(time, asked, {
    failed,
    message: Object.values(warnings)
      .filter((message) => message !== MANY_BRANCHES)
      .join(' '),
    observed: asked - failed,
  }),
  outcome: 'warning',
  warnings: Object.entries(warnings).map(([code, message]) => ({ code, message })),
});

const tasksIn = (observation: Observation, action: string): Row[] => rowsOf(observation, action, 'work_threads');
const linksIn = (observation: Observation, action: string): Row[] => rowsOf(observation, action, 'work_thread_links');
const eventsIn = (observation: Observation, action: string): Row[] =>
  rowsOf(observation, action, 'work_thread_events').map(
    ({ event_json }) => (event_json as { readonly json: Row }).json,
  );

/** The titles of the tasks, by their identifiers. */
const titlesIn = (observation: Observation, action: string): ((thread: JsonValue | undefined) => string) => {
  const tasks = tasksIn(observation, action);
  return (thread) => String(tasks.find(({ thread_id }) => thread_id === thread)?.title);
};
const RECORDED: ReadonlySet<JsonValue | undefined> = new Set(tasksOf('work-found'));
const madeIn = (observation: Observation, action: string): Row[] =>
  tasksIn(observation, action).filter(({ thread_id }) => !RECORDED.has(thread_id));
const linkOf = ({ detached_at, link_key, provenance }: Row): string =>
  `${shortly(link_key)} ${provenance}${detached_at === null ? '' : ', taken away'}`;

/** What happened to each task that was there, and to those that were made, from one action on. */
const toldFrom = (observation: Observation, action: string, isMade: boolean): JsonValue => {
  const since = observation.actions.find(({ name }) => name === action)?.clock.at ?? '';
  const titleOf = titlesIn(observation, action);
  const happened = eventsIn(observation, action)
    .filter(({ at, threadId }) => at === since && RECORDED.has(threadId) !== isMade)
    .map((event) => {
      const { kind, linkKey, reason, threadId, toState } = event;
      const about = linkKey === null ? '' : ` ${shortly(linkKey)}`;
      const why = reason === null ? '' : ` (${`${reason}`.replaceAll('github.com/example/shop', '')})`;
      return `${titleOf(threadId)}: ${kind}${about}${toState === null ? '' : `, ${toState}`}${why}`;
    });
  return happened.sort();
};

/** The recorded store knows how far a rollout was read by its path, which begins with the home directory of that time. */
const WITHOUT_A_HOME = "DELETE FROM provider_quota_source_state WHERE source_key = 'codex-rollout'";

export const workPullRequests: Scenario = {
  cases: [
    ...sharedCases('work.pull-requests'),
    {
      expected: {
        '#1': made('Paint the shop', ['#1 origin', '@feat/number-1 declared'], { project_label: 'Example/Shop' }),
        // Of two requests for one ticket, the first one makes its task.
        '#11': made('About 11', [
          '#11 origin',
          '#15 declared',
          '@SHOP-11 declared',
          '@again/SHOP-11 declared',
          'SHOP-11 declared',
        ]),
        // Whoever ended the task of a ticket gets another one, and so does a ticket that two follow. It is of neither.
        '#13': made('About 13', ['#13 origin', '@SHOP-13 declared']),
        '#14': made('About 14', ['#14 origin', '@SHOP-14 declared']),
        // A branch names a ticket when it names one alone, and as a part of its own.
        '#16': made('About 16', ['#16 origin', '@SHOP-16/SHOP-17 declared']),
        '#18': made('About 18', ['#18 origin', '@SHOP-9-door declared']),
        '#2': made('example/shop#2', ['#2 origin', '@feat/number-2 declared']),
        // Somebody who is asked for a review does not work on the branch, nor on its ticket.
        '#21': made('About 21', ['#21 origin', '@SHOP-10/review declared'], { intent: 'review' }),
        '#22': made('About 22', ['#22 origin'], { intent: 'review' }),
        '#3': made(`é${'t'.repeat(198)}\u{fffd}`, ['#3 origin', '@feat/number-3 declared']),
        // The Sessions say too little: two tasks have one, it is not the client's own word, or there was a request before.
        '#33': made('About 33', [
          '#33 origin',
          '@feat/number-33 declared',
          'Session 33 declared',
          'Session 34 declared',
        ]),
        '#35': made('About 35', ['#35 origin', '@feat/number-35 declared', 'Session 35 declared']),
        '#36': made('About 36', ['#36 origin', '@feat/number-36 declared', 'Session 36 declared']),
        // The branch is of a task that ended or is full, of another repository, or everybody's.
        '#5': made('About 5', ['#5 origin']),
        '#6': made('About 6', ['#6 origin']),
        '#7': made('About 7', ['#7 origin']),
        '#8': made('About 8', ['#8 origin']),
      },
      id: caseId('what-a-task-is-made-of'),
      project: (observation) =>
        Object.fromEntries(
          madeIn(observation, 'first').map((task) => [
            shortly(task.origin_key),
            {
              ...pick(task, ['follow_state', 'intent', 'origin', 'project_label', 'title']),
              at: [...new Set([task.created_at, task.last_activity_at, task.updated_at])].map((at) => `${at}`),
              links: linksIn(observation, 'first')
                .filter(({ thread_id }) => thread_id === task.thread_id)
                .map(linkOf)
                .sort(),
            },
          ]),
        ),
    },
    {
      expected: [
        'Has the Session of a request that nobody searched: link-added #31',
        'Has the Session of a request that nobody searched: link-added @feat/number-31 (Head branch of #31)',
        'Has the Session of a request: link-added #32',
        'Has the Session of a request: link-added @feat/number-32 (Head branch of #32)',
        'Has the branch, which names a ticket: link-added #24 (Head branch SHOP-24/change)',
        'Has the branch: link-added #4 (Head branch change-4)',
        'Has the request, and not its Session: link-added @feat/number-37 (Head branch of #37)',
        'Has the request, and not its Session: link-added Session 37',
        'Has the request, and somebody took its Session away: link-added @feat/number-38 (Head branch of #38)',
        'Has the ticket: link-added #9 (Head branch names SHOP-9)',
        'Has the ticket: link-added @fix/SHOP-9/door (Head branch of #9)',
        'Keeps another task: link-added #49',
        'Keeps another task: link-added #52 (Head branch change-52)',
        'Keeps another task: link-added @feat/number-49 (Head branch of #49)',
        'Keeps another task: link-added @feat/number-51 (Head branch of #51)',
        'Keeps another task: link-added Session 51',
        'Waits for a review that nobody gave: link-added @feat/number-45 (Head branch of #45)',
        'Waits for one that is merged: link-added @feat/number-43 (Head branch of #43)',
        'Waits for one that is merged: wait-satisfied #43, following (Pull request MERGED at 2026-07-14T18:00:00.000Z)',
        'Waits since it was merged: link-added @feat/number-44 (Head branch of #44)',
        'Waits since the last change: link-added @feat/number-46 (Head branch of #46)',
        'Waits, and was never seen: link-added @feat/number-42 (Head branch of #42)',
        'Waits, and was seen before: link-added @feat/number-53 (Head branch of #53)',
        'Waits, and was seen without a review: link-added @feat/number-41 (Head branch of #41)',
        'Waits, and was seen without a review: wait-satisfied #41, following (Pull request review APPROVED; ' +
          'source updated at 2026-07-14T18:30:00.000Z; previous REVIEW_REQUIRED observed at 2026-07-14T09:00:00.000Z)',
      ],
      id: caseId('which-tasks-they-belong-to'),
      project: (observation) => toldFrom(observation, 'first', false),
    },
    {
      expected: [
        ...[11, 13, 14, 16, 18, 21, 22, 33, 35, 36, 5, 6, 7, 8].map((number) => `About ${number}: created, following`),
        'About 11: link-added #15 (Head branch names SHOP-11)',
        'About 11: link-added @again/SHOP-11 (Head branch of #15)',
        'About 11: link-added SHOP-11 (Head branch names SHOP-11)',
        'About 33: link-added Session 33',
        'About 33: link-added Session 34',
        'About 35: link-added Session 35',
        'About 36: link-added Session 36',
        'Paint the shop: created, following',
        'example/shop#2: created, following',
        `é${'t'.repeat(198)}\u{fffd}: created, following`,
      ].sort(),
      id: caseId('what-is-told-of-a-new-task'),
      project: (observation) => toldFrom(observation, 'first', true),
    },
    {
      // After the first run and after the second one, with the number of changes to the state.
      expected: {
        'Waits for a review that nobody gave': [WAITS, 'following 3'],
        'Waits for one that is merged': ['following 3', 'following 3'],
        'Waits since it was merged': [WAITS, WAITS],
        'Waits since the last change': [WAITS, WAITS],
        // What was decided before a look since the wait began may be older than it.
        'Waits, and was never seen': [WAITS, 'following 3'],
        'Waits, and was seen before': [WAITS, WAITS],
        'Waits, and was seen without a review': ['following 3', 'following 3'],
      },
      id: caseId('which-waits-end'),
      project: (observation) =>
        Object.fromEntries(
          tasksIn(observation, 'histories')
            .filter(({ follow_state }) => follow_state === 'waiting')
            .map(({ thread_id, title }) => [
              `${title}`,
              ['first', 'later'].map((action) => {
                const task = tasksIn(observation, action).find((other) => other.thread_id === thread_id) ?? {};
                return `${task.follow_state} ${task.follow_revision}${task.waiting_on_json === null ? '' : ', for something'}`;
              }),
            ]),
        ),
    },
    {
      // The reviews of two are others now. Everything else was there.
      expected: [
        0,
        0,
        [
          'Waits for a review that nobody gave: wait-satisfied #45, following (Pull request review APPROVED; ' +
            'source updated at 2026-07-15T10:08:00.000Z; previous REVIEW_REQUIRED observed at 2026-07-15T10:05:00.000Z)',
          'Waits, and was never seen: wait-satisfied #42, following (Pull request review APPROVED; ' +
            'source updated at 2026-07-15T10:07:00.000Z; previous CHANGES_REQUESTED observed at 2026-07-15T10:05:00.000Z)',
        ],
        [],
      ],
      id: caseId('nothing-is-made-twice'),
      project: (observation) => [
        ...['work_threads', 'work_thread_links'].map(
          (table) => rowsOf(observation, 'later', table).length - rowsOf(observation, 'first', table).length,
        ),
        toldFrom(observation, 'later', false),
        toldFrom(observation, 'later', true),
      ],
    },
    {
      expected: {
        first: saying('10:05', 40, 2, {
          'work-branches-truncated': MANY_BRANCHES,
          'pull-request-wait-unproven': unproven(2),
          'declared-sessions-truncated': MANY_SESSIONS,
          'work-thread-identity-uncertain': WHOSE_IT_IS,
        }),
        later: saying('10:10', 38, 0, {
          'work-branches-truncated': MANY_BRANCHES,
          'pull-request-wait-unproven': unproven(2),
          'declared-sessions-truncated': MANY_SESSIONS,
          'work-thread-identity-uncertain': WHOSE_IT_IS,
        }),
      },
      id: caseId('what-a-run-says'),
      project: eachSaid,
    },
    nobodyIsToldASecret('work.pull-requests'),
  ],
  collects: [`collection.source/${SOURCE}`],
  confidential: Object.values(TOKENS),
  fixture: {
    files: { ...machineFiles, ...prepared('work-found', WITHOUT_A_HOME), ...NOTING_SESSIONS, ...REQUESTS },
    id: 'work.pull-requests',
    tools: { gh: readingGithub },
    version: 1,
  },
  id: 'work.pull-requests',
  perform: async ({ play, write }) => {
    const run = (name: string, number: number): Promise<unknown> =>
      play(name, asking(number, { command: 'run-source', sourceId: SOURCE }), pass(number));
    await play('histories', collecting(0, 'claude'), pass(0));
    await run('first', 1);
    await write(LATER_REQUESTS);
    await run('later', 2);
  },
  undecided: { first: LEFT_TO_CHANCE, later: LEFT_TO_CHANCE },
};
