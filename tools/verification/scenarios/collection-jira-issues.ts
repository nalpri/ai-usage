/** What Jira shows of the tickets that Claude Desktop names and of those that are ours. */
import type { Scenario } from '../replay/replay';
import { asking, reportBetween } from './collections';
import {
  checkpointIn,
  eachAsked,
  eachSaid,
  foundIn,
  intakeIn,
  keptOf,
  keyed,
  nobodyIsToldAnAddress,
  outcomesIn,
  ran,
  SOURCE,
  wayOfAsking,
} from './jira-looks';
import { pick, type Row } from './projections';
import { eachOnce } from './pull-request-looks';
import { sharedCases } from './shared-cases';
import { machineFiles } from './synthetic';
import { NO_BLANK } from './synthetic-desktop';
import {
  ADDRESSES,
  AGAIN,
  BRANCHES,
  changesOf,
  configured,
  FIRST,
  LATER,
  MINE,
  NO_LONGER_THERE,
  readingJira,
  tend,
  upTo,
} from './synthetic-jira';

const caseId = (name: string): string => `collection.jira-issues/${name}`;
const time = (clock: string): string => `2026-07-15T${clock}Z`;
const DESKTOP = 'claude.desktop-sessions';

const WHAT_JIRA_SAYS = [
  ...['assignee_label', 'comment_count', 'comments_json', 'handed_off', 'outcome_message', 'parent_key', 'sprint'],
  ...['status', 'status_category', 'summary', 'updated_at', 'url'],
];

/** A ticket of which nothing but its summary is special, and what is special of it. */
const shown = (key: string, special: Row = {}): Row => ({
  assignee_label: null,
  comment_count: 0,
  comments_json: { json: [] },
  handed_off: null,
  outcome_message: null,
  parent_key: null,
  sprint: null,
  status: 'To Do',
  status_category: 'todo',
  summary: `About ${key}`,
  updated_at: '2026-07-14T18:30:00.000Z',
  url: null,
  ...special,
});
/** A comment of the second hour of a day, by its second. */
const note = (id: string, createdAt: string, excerpt: string, authorLabel = 'Gardener'): Row => ({
  authorLabel,
  createdAt: `2026-07-13T${createdAt}Z`,
  excerpt,
  id,
});
const SITE = 'https://synthetic-gardens.atlassian.net/browse';
const UNTOLD = {
  comment_count: null,
  status: null,
  status_category: null,
  summary: null,
  updated_at: null,
};
const [NOT_FOUND, UNREADABLE, OTHER_SHAPE] = [
  'not-found: Jira returned HTTP 404 (not found or not visible to this account)',
  'invalid: acli output could not be read',
  'invalid: acli returned an unexpected issue shape',
];
const FAILED = {
  'TEND-12': 'network: Jira returned HTTP 500',
  'TEND-13': 'network: acli exited 1 with an error body without an HTTP status',
  'TEND-14': 'invalid: acli exited 2 with an unreadable body',
  'TEND-15': 'network: Jira returned HTTP 429',
  'TEND-16': UNREADABLE,
  'TEND-17': 'invalid: acli output exceeded the size ceiling',
  'TEND-18': UNREADABLE,
  'TEND-19': OTHER_SHAPE,
};
const shapeless = (...numbers: readonly number[]): Row =>
  Object.fromEntries(numbers.map((number) => [tend(number), OTHER_SHAPE]));

/** Those of Claude Desktop by the branches of its Sessions from the newest one on, and then the ones that are ours. */
const NAMED = ['TEND-1', 'TEND-2', 'BEDS-2', 'TEND-3', 'TEND-4', 'TEND-5'];
const OURS = ['BEDS-6', 'TEND-7', 'BEDS-8', 'BEDS-7', 'TEND-6'];
/** Those that nobody has looked at yet come before those of which nobody knows more after a look. */
const UNSEEN = [...upTo(24, 3).map(tend), 'R2D-5', ...OURS];
const MISSED = upTo(12, 11).map(tend);

/** Since the second run, and until this one. */
const ours = (until: string, keys: readonly string[], how = 'ours'): Row =>
  Object.fromEntries(keys.map((key) => [`jira:default/${key}`, `${how}, seen 10:10:00.123 to ${until}`]));
/** No search looked for all of ours since the first run. */
const checkpoint = (through: string, knownKeys: readonly string[], pendingKeys: readonly string[]): Row => ({
  checkedThrough: time(through),
  fullScanAt: time('10:00:00.000'),
  knownKeys: [...knownKeys],
  pendingKeys: [...pendingKeys],
});

const SURROUNDINGS = {
  AI_USAGE_HOME: null,
  CI: '1',
  GH_TOKEN: null,
  HOME: '<home>',
  LANG: 'C.UTF-8',
  NO_COLOR: '1',
  PAGER: 'cat',
  TMPDIR: null,
  TZ: 'UTC',
  XDG_CONFIG_HOME: '<home>/.config',
  directory: '/work',
};
const SWITCHED_OFF = 'jira.enabled is false in the local config.';

export const collectionJiraIssues: Scenario = {
  cases: [
    ...sharedCases('collection.jira-issues'),
    {
      expected: {
        first: {
          'BEDS-2': shown('BEDS-2', { status: 'Erledigt', status_category: 'done' }),
          'BEDS-6': shown('BEDS-6', { assignee_label: 'someone', status: null, status_category: null, summary: null }),
          'BEDS-8': shown('BEDS-8', { status: 'Waiting', status_category: 'unknown' }),
          'R2D-5': shown('R2D-5', { status: 'Fertig', status_category: 'done' }),
          'TEND-1': shown('TEND-1', {
            assignee_label: 'Synthetic Gardener',
            comment_count: 3,
            comments_json: {
              json: [
                note('502', '08:00:01.000', '@Helper is it done?', 'helper'),
                note('501', '08:00:00.250', 'The first bed is'),
                note('comment-2', '07:00:00.000', 'As a text alone', 'helper'),
              ],
            },
            parent_key: 'TEND-100',
            sprint: 'Summer',
            status: 'In Bearbeitung',
            status_category: 'in-progress',
            updated_at: '2026-07-14T18:30:00.250Z',
            url: 'http://jira.example.com:8080/garden/browse/TEND-1',
          }),
          'TEND-2': shown('TEND-2', {
            assignee_label: 'helper',
            comment_count: 2,
            comments_json: {
              json: [
                note('comment-0', '08:00:00.000', '', `${'\u0436'.repeat(63)}\ud83c`),
                // Cut in the middle of its last letter.
                note('last', '08:00:00.000', `${'b'.repeat(278)} \ud83c`, 'someone'),
              ],
            },
            parent_key: 'TEND-1',
            sprint: 'Spring',
            status: 'Waiting',
            status_category: 'unknown',
            summary: `é${'s'.repeat(254)}\ufffd`,
            url: 'https://jira.example.com/browse/TEND-2',
          }),
          'TEND-23': shown('TEND-23', { url: `${SITE}/TEND-23` }),
          'TEND-3': shown('TEND-3', UNTOLD),
          'TEND-4': shown('TEND-4', {
            assignee_label: 'someone',
            comment_count: 40,
            comments_json: {
              json: [
                ...['one', 'another'].map((id) => note(id, '08:00:19.000', id)),
                note('one', '08:00:19.000', 'once more'),
                ...upTo(2, 7)
                  .reverse()
                  .map((index) => note(`${index}`, `08:00:${10 + index}.000`, `Note ${index}`)),
              ],
            },
            status: 'Later',
            status_category: 'in-progress',
            updated_at: null,
          }),
          'TEND-5': shown('TEND-5', {
            assignee_label: 'Alias',
            summary: 's'.repeat(256),
            url: `${SITE}/TEND-5`,
          }),
          'TEND-6': shown('TEND-6', {
            status: `${'N'.repeat(255)}\ufffd`,
            status_category: 'unknown',
            url: `${SITE}/TEND-6`,
          }),
          'TEND-7': shown('TEND-7', {
            comment_count: 10,
            comments_json: {
              json: [
                note('list', '08:00:19.000', upTo(16, 10).reverse().join(' ')),
                note('sign', '08:00:18.000', '\u{1f331}'),
                note('blanks', '08:00:17.000', `One bed${NO_BLANK}and another`, 'n'.repeat(63)),
                note('letters', '08:00:16.000', `${'\u0434'.repeat(200)} and more`, 'Helper'),
                note('blank', '08:00:15.000', ''),
                note('odd', '08:00:14.000', upTo(0, 9).join(' ')),
                note('cut', '08:00:13.000', `${'c'.repeat(279)} `),
                note('deep', '08:00:12.000', upTo(15, 11).reverse().join(' ')),
                note('wide', '08:00:11.000', upTo(0, 9).join(' ')),
                note(
                  'long',
                  '08:00:10.000',
                  upTo(0, 100)
                    .map((index) => `word ${index}`)
                    .join(' ')
                    .slice(0, 280),
                ),
              ],
            },
            status: 'Soon',
            status_category: 'unknown',
          }),
          'TEND-9': shown('TEND-9', { summary: 'Über TEND-9' }),
        },
        later: {
          'TEND-1': { handed_off: 1, status: 'IN REVIEW', status_category: 'in-progress', url: null },
          'TEND-10': { handed_off: 1, status: 'Waiting ', status_category: 'unknown', url: null },
          'TEND-20': { handed_off: null, status: 'Waiting for others', status_category: 'unknown', url: null },
          'TEND-6': { handed_off: 1, status: 'ÜBERGEBEN', status_category: 'todo', url: null },
        },
      },
      id: caseId('what-jira-says'),
      project: (observation) => ({
        first: keyed(
          ['first', 'rest'].flatMap((action) =>
            foundIn(observation, action).filter(({ outcome }) => outcome === 'observed'),
          ),
          (row) => pick(row, WHAT_JIRA_SAYS),
        ),
        later: keyed(
          foundIn(observation, 'later').filter(({ outcome }) => outcome === 'observed'),
          (row) => pick(row, ['handed_off', 'status', 'status_category', 'url']),
        ),
      }),
    },
    {
      expected: {
        first: { 'TEND-11': NOT_FOUND, ...FAILED, ...shapeless(20, 21, 22) },
        later: { ...FAILED, ...shapeless(21, 22, 24, 25, 26) },
        rest: { ...FAILED, ...shapeless(20, 21, 22, 24, 25, 26), 'BEDS-7': OTHER_SHAPE },
        told: [{ ...shown('', UNTOLD), outcome_message: null }],
      },
      id: caseId('what-cannot-be-told'),
      project: (observation) => ({
        first: outcomesIn(observation, 'first'),
        later: outcomesIn(observation, 'later'),
        rest: outcomesIn(observation, 'rest'),
        told: eachOnce(
          foundIn(observation, 'first')
            .filter(({ outcome }) => outcome !== 'observed')
            .map((row) => ({ ...pick(row, WHAT_JIRA_SAYS), outcome_message: null })),
        ),
      }),
    },
    {
      expected: {
        // Those that changed, then those that nobody has looked at yet, and at last those that were missed before.
        first: ['TEND-9', 'TEND-3', ...NAMED.filter((key) => key !== 'TEND-3'), ...upTo(11, 13).map(tend)].join(' '),
        later: ['TEND-6', 'TEND-1', 'TEND-10', ...upTo(24, 3).map(tend), ...MISSED].join(' '),
        rest: [...UNSEEN, ...MISSED].join(' '),
      },
      id: caseId('in-which-order'),
      project: (observation) =>
        Object.fromEntries(
          ['first', 'rest', 'later'].map((action) => [
            action,
            foundIn(observation, action)
              .map(({ issue_key }) => issue_key)
              .join(' '),
          ]),
        ),
    },
    {
      expected: {
        // Nobody knows a ticket yet, so there is none that could have changed.
        nothing: { changes: [], seen: '', sites: 0 },
        first: {
          changes: [changesOf([...NAMED, ...upTo(11, 16).map(tend), 'R2D-5', ...OURS, 'TEND-9'], 13)],
          seen: ['BEDS-2', ...[1, 2, 3, 4, 5, 9, ...upTo(11, 13)].map(tend)].join(' '),
          sites: 1,
        },
        // Two minutes have not gone by.
        rest: {
          changes: [],
          seen: ['BEDS-6', 'BEDS-7', 'BEDS-8', 'R2D-5', ...[6, 7, ...upTo(12, 11), 24, 25, 26].map(tend)].join(' '),
          sites: 1,
        },
        later: {
          changes: [
            changesOf(
              [
                ...[...upTo(24, 3).map(tend), ...MISSED, ...NAMED, 'TEND-11', 'TEND-23', 'R2D-5'],
                ...['TEND-10', 'BEDS-6', 'TEND-6'],
              ],
              4,
            ),
          ],
          seen: [1, 6, 10, ...upTo(12, 11), 24, 25, 26].map(tend).join(' '),
          sites: 1,
        },
        again: { changes: [], seen: [...upTo(12, 8), 21, 22, 24, 25, 26].map(tend).join(' '), sites: 0 },
      },
      id: caseId('which-are-asked-about'),
      project: eachAsked,
    },
    {
      expected: {
        questions: [
          'jira auth status',
          `jira workitem search --jql ${MINE} --json --limit 50`,
          `jira workitem search --jql ${changesOf([...NAMED, ...upTo(11, 16).map(tend), 'R2D-5', ...OURS, 'TEND-9'], 13)} --json --limit 50`,
          'jira workitem view TEND-1 --fields key,summary,status,assignee,updated,parent,comment --json',
        ],
        surroundings: [SURROUNDINGS],
      },
      id: caseId('how-acli-is-asked'),
      project: (observation) => wayOfAsking(observation, 'first'),
    },
    {
      expected: {
        nothing: [checkpoint('10:00:00.000', [], [])],
        first: [
          checkpoint(
            '10:10:00.123',
            [...NAMED, ...upTo(11, 16).map(tend), 'R2D-5', ...OURS, 'TEND-9'],
            [...UNSEEN, ...MISSED],
          ),
        ],
        // What is left comes first, and a ticket that is not found is no longer missed.
        rest: [
          checkpoint(
            '10:10:00.123',
            [...UNSEEN, ...MISSED, ...NAMED, 'TEND-11', 'TEND-23', 'TEND-9'],
            [...upTo(24, 3).map(tend), 'BEDS-7', ...MISSED],
          ),
        ],
        later: [
          checkpoint(
            '10:12:00.123',
            [
              ...[...upTo(24, 3).map(tend), ...MISSED, ...NAMED, 'TEND-11', 'TEND-23', 'R2D-5'],
              ...['TEND-10', 'BEDS-6', 'TEND-6'],
            ],
            [...upTo(24, 3).map(tend), ...MISSED.filter((key) => key !== 'TEND-20')],
          ),
        ],
      },
      id: caseId('what-is-left-to-do'),
      project: (observation) =>
        Object.fromEntries(
          ['nothing', 'first', 'rest', 'later'].map((action) => [action, checkpointIn(observation, action)]),
        ),
    },
    {
      expected: {
        first: ours('10:10:00.123', ['BEDS-6', 'BEDS-7', 'BEDS-8', 'TEND-1', 'TEND-6', 'TEND-7', 'TEND-9']),
        later: {
          ...ours('10:12:00.122', ['BEDS-7', 'BEDS-8', 'TEND-7', 'TEND-9'], 'no longer ours'),
          ...ours('10:12:00.123', ['BEDS-6', 'TEND-1', 'TEND-6']),
          'jira:default/TEND-10': 'ours, seen 10:12:00.123 to 10:12:00.123',
        },
      },
      id: caseId('which-are-ours'),
      project: (observation) =>
        Object.fromEntries(['first', 'later'].map((action) => [action, intakeIn(observation, action)])),
    },
    {
      expected: [
        { observed_at: time('10:10:00.123'), outcome: 'invalid' },
        { observed_at: time('10:12:00.122'), outcome: 'invalid' },
        // It could be read by the next look of this moment, which is not kept.
        { observed_at: time('10:12:00.123'), outcome: 'invalid' },
      ],
      id: caseId('looks-of-one-moment'),
      project: (observation) =>
        keptOf(observation, 'again', 'TEND-21').map((row) => pick(row, ['observed_at', 'outcome'])),
    },
    {
      expected: {
        nothing: ran('10:00:00', {}),
        first: ran('10:10:00', { absent: 1, left: 20, looked: 20, missed: 11 }),
        rest: ran('10:12:00', { left: 15, looked: 20, missed: 15 }),
        later: ran('10:12:00', { left: 13, looked: 17, missed: 13 }),
        again: ran('10:12:00', { left: 12, looked: 13, missed: 12 }),
        'switched off': {
          ...ran('10:40:00', {}),
          availability: 'not-detected',
          message: SWITCHED_OFF,
          outcome: 'skipped',
          reason: 'policy-disabled',
          run: [
            {
              disabled: 1,
              failed: 0,
              message: SWITCHED_OFF,
              observed: 0,
              outcome_code: null,
              ran_at: time('10:40:00.000'),
            },
          ],
        },
      },
      id: caseId('what-a-run-says'),
      project: eachSaid,
    },
    {
      // Work reads these facts by themselves, so no report is made for them.
      expected: { revision: 'the same', store: 'the same' },
      id: caseId('no-look-makes-another-report'),
      project: (observation) => reportBetween(observation, 'registry', 'switched off'),
    },
    nobodyIsToldAnAddress('collection.jira-issues'),
  ],
  collects: [`collection.source/${SOURCE}`],
  confidential: ADDRESSES,
  fixture: {
    files: { ...machineFiles, ...BRANCHES },
    id: 'collection.jira-issues',
    tools: { acli: readingJira() },
    version: 1,
  },
  id: 'collection.jira-issues',
  perform: async ({ play, remove, write }) => {
    let done = 0;
    const run = async (name: string, at: string, sourceId = SOURCE): Promise<void> => {
      done += 1;
      await play(name, asking(done, { command: 'run-source', sourceId }), time(at));
    };
    await run('nothing', '10:00:00.000');
    await run('registry', '10:05:00.000', DESKTOP);
    await write(FIRST);
    await run('first', '10:10:00.123');
    await run('rest', '10:12:00.122');
    await write(LATER);
    await remove(NO_LONGER_THERE);
    await run('later', '10:12:00.123');
    await write(AGAIN);
    await run('again', '10:12:00.123');
    await write(configured({ enabled: false }));
    await run('switched off', '10:40:00.000');
  },
};
