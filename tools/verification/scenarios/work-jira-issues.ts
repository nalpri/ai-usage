import type { Scenario } from '../replay/replay';
import { asking, collecting } from './collections';
import { checkpointIn, eachAsked, eachSaid, foundIn, intakeIn, ran, SOURCE } from './jira-looks';
import { type Row, rowsOf } from './projections';
import { pass } from './pull-request-looks';
import { sharedCases } from './shared-cases';
import { machineFiles } from './synthetic';
import { changesOf, configured, mine, readingJira, upTo } from './synthetic-jira';
import { followedIn, WITHOUT_A_HOME, waitsIn } from './work-followed';
import { prepared } from './work-stores';
import { LATER_TICKETS, NOT_THERE_LATER, TICKETS } from './work-tickets';

const caseId = (name: string): string => `work.jira-issues/${name}`;
const { toldFrom } = followedIn('work-tickets');

const shop = (...numbers: readonly number[]): string[] => numbers.map((number) => `SHOP-${number}`);
/** Those of the tasks, the one that was linked last first. */
const OF_TASKS = shop(32, 1, 5, 6, ...upTo(11, 9), ...upTo(24, 5), 31);
/**
 * Those of the tasks, those that the branches of followed requests name, the one seen last first, that of Claude Desktop, and
 * then ours. SHOP-91 is named by a request that is one too many to be read. The last seven are left to the next run.
 */
const FOLLOWED = [...OF_TASKS, ...shop(90, 8, 7, 9, 10, 20, 21, 40)];
const [LOOKED_AT, LEFT] = [FOLLOWED.slice(0, 20), FOLLOWED.slice(20)];
const [WAITS, FOLLOWS] = ['waiting 2, for something', 'following 3'];

/** The words with which a wait ends, and the minutes of July from which they come. */
const changedTo = (
  title: string,
  number: number,
  { after = 'To Do', before = 'In Progress', seen = '14T09:00', updated = '14T18:30' } = {},
): string =>
  `${title}: wait-satisfied SHOP-${number}, following (Jira status ${before} -> ${after}; ` +
  `source updated at 2026-07-${updated}:00.000Z; previous observed at 2026-07-${seen}:00.000Z)`;

export const workJiraIssues: Scenario = {
  cases: [
    ...sharedCases('work.jira-issues'),
    {
      expected: {
        first: { changes: [], seen: shop(1, 5, 6, ...upTo(11, 9), ...upTo(24, 5), 31, 32, 90).join(' '), sites: 0 },
        later: {
          changes: [changesOf([...LEFT, ...LOOKED_AT], 7)],
          seen: shop(...upTo(7, 4), 12, 14, 18, 20, 21, 40).join(' '),
          sites: 0,
        },
      },
      id: caseId('which-are-asked-about'),
      project: eachAsked,
    },
    {
      // What the run before left to do is done before what changed since. Of one there was a look of this moment already,
      // and it stays.
      expected: {
        first: [...shop(31), ...LOOKED_AT.filter((key) => key !== 'SHOP-31')].join(' '),
        later: [...LEFT, ...shop(12, 14, 18)].join(' '),
      },
      id: caseId('in-which-order'),
      project: (observation) =>
        Object.fromEntries(
          ['first', 'later'].map((action) => [
            action,
            foundIn(observation, action)
              .map(({ issue_key }) => issue_key)
              .join(' '),
          ]),
        ),
    },
    {
      expected: {
        'Waits for one that is not there any more': [WAITS, WAITS],
        'Waits for what changes at this moment': [FOLLOWS, FOLLOWS],
        // At first the change is still to come.
        'Waits for what changes later than now': [WAITS, FOLLOWS],
        'Waits since the last change': [WAITS, WAITS],
        'Waits, and had another status after the change': [WAITS, WAITS],
        'Waits, and had another status in between': [FOLLOWS, FOLLOWS],
        // So many are kept.
        'Waits, and had another status five looks ago': [FOLLOWS, FOLLOWS],
        'Waits, and has the same status': [WAITS, WAITS],
        'Waits, and nobody knows when it changed': [WAITS, WAITS],
        'Waits, and was never seen': [WAITS, FOLLOWS],
        'Waits, and was seen at that moment': [FOLLOWS, FOLLOWS],
        'Waits, and was seen at the moment of the change': [FOLLOWS, FOLLOWS],
        // What Jira says now is not stored, so nothing ends with it.
        'Waits, and was seen at the moment of the look': [WAITS, WAITS],
        'Waits, and was seen before': [FOLLOWS, FOLLOWS],
        'Waits, and was seen before that alone': [WAITS, WAITS],
      },
      id: caseId('which-waits-end'),
      project: waitsIn,
    },
    {
      expected: {
        first: [
          changedTo('Waits for what changes at this moment', 28, { updated: '15T10:05' }),
          changedTo('Waits, and had another status five looks ago', 19, { seen: '13T12:00' }),
          changedTo('Waits, and had another status in between', 17, { before: 'n'.repeat(96) }),
          changedTo('Waits, and was seen at that moment', 25, { after: 'in progress', seen: '13T09:00' }),
          changedTo('Waits, and was seen at the moment of the change', 27, { seen: '14T18:30' }),
          changedTo('Waits, and was seen before', 11),
        ],
        later: [
          'Waits for what changes later than now: wait-satisfied SHOP-18, following ' +
            '(Jira status In Progress -> To Do; source updated at 2026-07-15T10:05:00.001Z; ' +
            'previous observed at 2026-07-14T09:00:00.000Z)',
          changedTo('Waits, and was never seen', 12, {
            // So many units are told, whatever their bytes.
            after: '\u0436'.repeat(96),
            before: 'To Do',
            seen: '15T10:05',
            updated: '15T10:07',
          }),
        ],
        // A ticket makes no task, and is given to none.
        made: [0, 0],
      },
      id: caseId('what-is-told-of-the-tasks'),
      project: (observation) => ({
        first: toldFrom(observation, 'first', false),
        later: toldFrom(observation, 'later', false),
        made: ['work_threads', 'work_thread_links'].map(
          (table) => rowsOf(observation, 'later', table).length - rowsOf(observation, 'histories', table).length,
        ),
      }),
    },
    {
      expected: {
        'jira:default/SHOP-1': 'ours, seen 09:00:00.000 to 10:05:00.000',
        'jira:default/SHOP-21': 'ours, seen 10:05:00.000 to 10:05:00.000',
        'jira:default/SHOP-40': 'ours, seen 09:00:00.000 to 10:05:00.000, dismissed',
        'jira:default/SHOP-41': 'no longer ours, seen 09:00:00.000 to 09:00:00.000',
      },
      id: caseId('which-are-ours'),
      project: (observation) => intakeIn(observation, 'first'),
    },
    {
      expected: {
        first: ran('10:05:00', { absent: 1, left: 7, looked: 20, omitted: true, unproven: 8 }),
        later: ran('10:10:00', { absent: 1, looked: 10, omitted: true, unproven: 1 }),
      },
      id: caseId('what-a-run-says'),
      project: eachSaid,
    },
  ],
  collects: [`collection.source/${SOURCE}`],
  fixture: {
    files: { ...machineFiles, ...prepared('work-tickets', WITHOUT_A_HOME), ...TICKETS },
    id: 'work.jira-issues',
    tools: { acli: readingJira() },
    version: 1,
  },
  id: 'work.jira-issues',
  perform: async ({ play, remove, write }) => {
    const run = (name: string, number: number): Promise<unknown> =>
      play(name, asking(number, { command: 'run-source', sourceId: SOURCE }), pass(number));
    await play('histories', collecting(0, 'claude'), pass(0));
    await run('first', 1);
    await write(LATER_TICKETS);
    await remove(NOT_THERE_LATER);
    await run('later', 2);
  },
};

const MANY = 'work.jira-issues-many';
const FIRST_TWENTY = shop(...upTo(1000, 20));
/** Nobody can read what the last run left to do. */
const DAMAGED =
  "INSERT INTO jira_sync_state(machine_id, state_json) SELECT machine_id, '{}' FROM work_threads LIMIT 1;";

/** Tasks with more tickets than are read of them, and a store of which one row is damaged. */
export const workJiraIssuesMany: Scenario = {
  cases: [
    ...sharedCases(MANY),
    {
      expected: {
        asked: { asked: { changes: [], seen: FIRST_TWENTY.join(' '), sites: 0 } },
        checked: [pass(1), pass(1)],
        known: '200, SHOP-1000 to SHOP-1199',
        left: 180,
        said: {
          asked: ran('10:05:00', {
            absent: 20,
            left: 180,
            looked: 20,
            notices: {
              'checkpoint-reset':
                'The stored Jira synchronization checkpoint could not be read; a full check runs and replaces it.',
            },
            omitted: true,
          }),
        },
      },
      id: `${MANY}/two-hundred-are-followed`,
      project: (observation) => {
        const [{ checkedThrough, fullScanAt, knownKeys, pendingKeys }] = checkpointIn(observation, 'asked') as [Row];
        const known = knownKeys as readonly string[];
        return {
          asked: eachAsked(observation),
          checked: [`${checkedThrough}`, `${fullScanAt}`],
          known: `${known.length}, ${known[0]} to ${known.at(-1)}`,
          left: (pendingKeys as readonly string[]).length,
          said: eachSaid(observation),
        };
      },
    },
  ],
  collects: [`collection.source/${SOURCE}`],
  fixture: {
    files: {
      ...machineFiles,
      ...prepared('work-many-tickets', `${WITHOUT_A_HOME}; ${DAMAGED}`),
      ...configured({}),
      ...mine([]),
    },
    id: MANY,
    tools: { acli: readingJira() },
    version: 1,
  },
  id: MANY,
  perform: async ({ play }) => {
    await play('asked', asking(1, { command: 'run-source', sourceId: SOURCE }), pass(1));
  },
};
