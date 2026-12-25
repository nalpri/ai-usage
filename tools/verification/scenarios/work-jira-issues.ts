import type { JsonValue } from '../digest';
import type { Scenario } from '../replay/replay';
import { asking, collecting } from './collections';
import { checkpointIn, eachAsked, eachSaid, foundIn, intakeIn, nobodyIsToldAnAddress, ran, SOURCE } from './jira-looks';
import { type Row, rowsOf } from './projections';
import { pass } from './pull-request-looks';
import { sharedCases } from './shared-cases';
import { machineFiles } from './synthetic';
import { ADDRESSES, changesOf, configured, mine, readingJira, upTo } from './synthetic-jira';
import { toldFrom, WITHOUT_A_HOME, waitsIn } from './work-happened';
import { prepared, tasksOf } from './work-stores';
import { LATER_TICKETS, TICKETS } from './work-tickets';

const caseId = (name: string): string => `work.jira-issues/${name}`;
const RECORDED: ReadonlySet<JsonValue | undefined> = new Set(tasksOf('work-tickets'));

const shop = (...numbers: readonly number[]): string[] => numbers.map((number) => `SHOP-${number}`);
/**
 * Those of the tasks, those that the branches of followed requests name, the one seen last first, that of Claude Desktop, and
 * then ours. SHOP-91 is named by a request that is one too many to be read.
 */
const FOLLOWED = [...[...shop(1, 5, 6, ...upTo(11, 8)), ...shop(90, 8, 7, 9, 10)], ...[...shop(20), ...shop(21, 40)]];
const [WAITS, FOLLOWS] = ['waiting 2, for something', 'following 3'];

export const workJiraIssues: Scenario = {
  cases: [
    ...sharedCases('work.jira-issues'),
    {
      expected: {
        first: { changes: [], seen: shop(1, ...upTo(5, 14), 20, 21, 40, 90).join(' '), sites: 0 },
        later: { changes: [changesOf(FOLLOWED, 7)], seen: shop(12, 14, 18).join(' '), sites: 0 },
      },
      id: caseId('which-are-asked-about'),
      project: eachAsked,
    },
    {
      expected: FOLLOWED.join(' '),
      id: caseId('in-which-order'),
      project: (observation) =>
        foundIn(observation, 'first')
          .map(({ issue_key }) => issue_key)
          .join(' '),
    },
    {
      expected: {
        'Waits for one that is not there any more': [WAITS, WAITS],
        // At first the change is still to come.
        'Waits for what changes later than now': [WAITS, FOLLOWS],
        'Waits since the last change': [WAITS, WAITS],
        'Waits, and had another status in between': [FOLLOWS, FOLLOWS],
        'Waits, and has the same status': [WAITS, WAITS],
        'Waits, and nobody knows when it changed': [WAITS, WAITS],
        'Waits, and was never seen': [WAITS, FOLLOWS],
        'Waits, and was seen before': [FOLLOWS, FOLLOWS],
      },
      id: caseId('which-waits-end'),
      project: (observation) => waitsIn(observation, 'histories', ['first', 'later']),
    },
    {
      expected: {
        first: [
          'Waits, and had another status in between: wait-satisfied SHOP-17, following ' +
            `(Jira status ${'n'.repeat(96)} -> To Do; source updated at 2026-07-14T18:30:00.000Z; ` +
            'previous observed at 2026-07-14T09:00:00.000Z)',
          'Waits, and was seen before: wait-satisfied SHOP-11, following ' +
            '(Jira status In Progress -> To Do; source updated at 2026-07-14T18:30:00.000Z; ' +
            'previous observed at 2026-07-14T09:00:00.000Z)',
        ],
        later: [
          'Waits for what changes later than now: wait-satisfied SHOP-18, following ' +
            '(Jira status In Progress -> To Do; source updated at 2026-07-15T10:05:00.001Z; ' +
            'previous observed at 2026-07-14T09:00:00.000Z)',
          'Waits, and was never seen: wait-satisfied SHOP-12, following ' +
            '(Jira status To Do -> Done; source updated at 2026-07-15T10:07:00.000Z; ' +
            'previous observed at 2026-07-15T10:05:00.000Z)',
        ],
        // A ticket makes no task, and is given to none.
        made: [0, 0],
      },
      id: caseId('what-is-told-of-the-tasks'),
      project: (observation) => ({
        first: toldFrom(observation, 'first', RECORDED, false),
        later: toldFrom(observation, 'later', RECORDED, false),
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
        first: ran('10:05:00', { absent: 1, looked: 19, omitted: true, unproven: 5 }),
        later: ran('10:10:00', { looked: 3, omitted: true, unproven: 1 }),
      },
      id: caseId('what-a-run-says'),
      project: eachSaid,
    },
    nobodyIsToldAnAddress('work.jira-issues'),
  ],
  collects: [`collection.source/${SOURCE}`],
  confidential: ADDRESSES,
  fixture: {
    files: { ...machineFiles, ...prepared('work-tickets', WITHOUT_A_HOME), ...TICKETS },
    id: 'work.jira-issues',
    tools: { acli: readingJira() },
    version: 1,
  },
  id: 'work.jira-issues',
  perform: async ({ play, write }) => {
    const run = (name: string, number: number): Promise<unknown> =>
      play(name, asking(number, { command: 'run-source', sourceId: SOURCE }), pass(number));
    await play('histories', collecting(0, 'claude'), pass(0));
    await run('first', 1);
    await write(LATER_TICKETS);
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
