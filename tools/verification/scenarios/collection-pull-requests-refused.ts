/** What ends the questions about pull requests, how many are asked about, and how many looks at one are kept. */
import type { Action } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { asking, collecting } from './collections';
import {
  ALL_SEARCHES,
  askedIn,
  EVERY_LOGIN,
  each,
  eachSaid,
  INDOORS,
  keptOf,
  LEFT_TO_CHANCE,
  NOT_FOUND,
  nobodyIsToldASecret,
  OTHER_HOST,
  outcomesIn,
  pass,
  REEDS,
  REJECTION,
  SILENCE,
  SOURCE,
  told,
} from './pull-request-looks';
import { sharedCases } from './shared-cases';
import { machineFiles } from './synthetic';
import {
  ANSWERING_AGAIN,
  configuration,
  configured,
  FIRST,
  LATER,
  MANY_SESSIONS,
  NO_LONGER_OFFLINE,
  NO_LONGER_REJECTED,
  NO_LONGER_SHOWN,
  NO_LONGER_SIGNED_OUT,
  OFFLINE,
  REJECTED,
  readingGithub,
  SIGNED_OUT,
  TOKENS,
} from './synthetic-github';

/** The actions after tasks began to follow pull requests. */
const FOLLOWING = [
  'later',
  'histories',
  'registry',
  'signed out',
  'rejected',
  'offline',
  'at once again',
  'still offline',
  'set back',
];
/** When the clock of the machine was set back: after the first look and before the second. */
const SET_BACK = '2026-07-15T10:02:00.123Z';

const caseId = (name: string): string => `collection.pull-requests-refused/${name}`;
const upTo = (first: number, count: number): readonly number[] =>
  Array.from({ length: count }, (_, index) => first + index);

/** Those of Desktop and, of the report, as many as there is place for. The login of all of them is the one of `4`. */
const MANY = [...upTo(60, 20), ...upTo(80, 10)];
const NO_TOKEN = 'unauthenticated: not attempted: gh has no stored token for gardener on github.com';
/** One of each login is asked about, in vain, and no other one is. */
const IN_VAIN = {
  Farmer: { refused: '42', searched: ALL_SEARCHES, seen: '42' },
  gardener: { refused: '5', searched: ALL_SEARCHES, seen: '5' },
  null: EVERY_LOGIN,
};
/** The other login and the one in use are asked about all that there is. */
const TAKEN = {
  active: { refused: '34', seen: '32 34', told: '32' },
  Farmer: { searched: ALL_SEARCHES, seen: '41 42', told: '41 42' },
};
/** While no Session names one of an owner that has no login. */
const NOBODY_ELSE = { secrets: 'Farmer Farmer gardener gardener' };
const truncated = (candidates: number) => ({
  's-truncated': `Observed 40 of ${candidates} candidate pull requests; additional search results may be omitted.`,
});

export const collectionPullRequestsRefused: Scenario = {
  cases: [
    ...sharedCases('collection.pull-requests-refused'),
    {
      expected: {
        // The other login and the one in use are asked as before.
        'signed out': {
          ...each([2, 3, 4, 5, 6, ...MANY], NO_TOKEN),
          '23 of git.example.com': OTHER_HOST,
          34: NOT_FOUND,
        },
        rejected: {
          ...each([2, 3, 4, 6, 41, ...MANY], `unauthenticated: not attempted: ${REJECTION}`),
          ...each([5, 42], `unauthenticated: ${REJECTION}`),
          '23 of git.example.com': OTHER_HOST,
          32: 'unauthenticated: gh reported that authentication is required (exit 4)',
          34: 'unauthenticated: not attempted: gh reported that authentication is required (exit 4)',
        },
        offline: {
          ...each([2, 3, 4, 6, 34, 41, ...MANY], `network: not attempted: ${SILENCE}`),
          ...each([5, 42], `network: ${SILENCE}`),
          '23 of git.example.com': OTHER_HOST,
          32: `network: ${SILENCE}`,
        },
      },
      id: caseId('what-ends-the-questions'),
      project: (observation) =>
        Object.fromEntries(['signed out', 'rejected', 'offline'].map((name) => [name, outcomesIn(observation, name)])),
    },
    {
      expected: {
        first: {
          Farmer: { searched: ALL_SEARCHES, seen: '41', told: '41' },
          gardener: {
            searched: ALL_SEARCHES,
            seen: `1 ${INDOORS} ${REEDS} 2 3 4 6`,
            told: `1 ${INDOORS} ${REEDS} 2 3 4 6`,
          },
          null: NOBODY_ELSE,
        },
        later: {
          Farmer: { searched: ALL_SEARCHES, seen: '41 42', told: '41 42' },
          gardener: {
            refused: '2',
            searched: ALL_SEARCHES,
            seen: `1 ${INDOORS} ${REEDS} 2 3 4 5 6`,
            told: `1 ${INDOORS} ${REEDS} 3 4 5 6`,
          },
          null: NOBODY_ELSE,
        },
        'signed out': {
          ...TAKEN,
          null: EVERY_LOGIN,
        },
        rejected: {
          active: { seen: '32' },
          // What the first search found counts although the second one is no list of pull requests.
          Farmer: { refused: '42', searched: '--author=@me user-review-requested:@me', seen: '42' },
          gardener: { refused: '5', searched: '--author=@me', seen: '5' },
          null: EVERY_LOGIN,
        },
        offline: { active: { refused: '32', seen: '32' }, ...IN_VAIN },
        'at once again': {
          ...TAKEN,
          gardener: {
            refused: ['2', ...MANY].join(' '),
            searched: ALL_SEARCHES,
            seen: ['2 3 4 5 6', ...MANY].join(' '),
            told: '3 4 5 6',
          },
          null: EVERY_LOGIN,
        },
        'still offline': { active: { refused: '32', seen: '32' }, ...IN_VAIN },
        'set back': {
          ...TAKEN,
          null: EVERY_LOGIN,
        },
      },
      id: caseId('which-are-asked-about'),
      project: askedIn,
    },
    {
      expected: {
        // Beside the last five the last one that told something. The look of the clock that was set back is older than these.
        2: [
          '10:00 synthetic-gardens/pond observed',
          '10:05 synthetic-gardens/pond not-found',
          '10:20 synthetic-gardens/pond unauthenticated',
          '10:25 synthetic-gardens/pond unauthenticated',
          '10:30 synthetic-gardens/pond network',
          '10:40 synthetic-gardens/pond network',
        ],
        // Another spelling is another repository to the store, which keeps five looks of each.
        41: [
          '10:00 Synthetic-Fields/barley observed',
          '10:05 synthetic-fields/barley observed',
          '10:20 synthetic-fields/barley observed',
          '10:25 synthetic-fields/barley unauthenticated',
          '10:30 synthetic-fields/barley network',
          '10:40 synthetic-fields/barley network',
        ],
        // The first look at one instant stays, although a second one tells something.
        32: [
          '10:02 synthetic-orchard/old_apples.js observed',
          '10:20 synthetic-orchard/old_apples.js observed',
          '10:25 synthetic-orchard/old_apples.js unauthenticated',
          '10:30 synthetic-orchard/old_apples.js network',
          '10:40 synthetic-orchard/old_apples.js network',
        ],
      },
      id: caseId('how-many-looks-are-kept'),
      project: (observation) =>
        Object.fromEntries(
          [2, 32, 41].map((number) => [
            number,
            keptOf(observation, 'set back', number).map(
              ({ observed_at, outcome, repository }) => `${String(observed_at).slice(11, 16)} ${repository} ${outcome}`,
            ),
          ]),
        ),
    },
    {
      expected: {
        first: told('10:00', 8, { observed: 8 }),
        later: told('10:05', 10, { failed: 1, observed: 9 }),
        // A search that fails counts among those that could not be looked at.
        'signed out': told(
          '10:20',
          40,
          { failed: 37, observed: 3, outcome_code: 'unauthenticated' },
          { ...truncated(46), '-discovery-unauthenticated': 'gh has no stored account token' },
        ),
        rejected: told(
          '10:25',
          40,
          { failed: 41 },
          {
            ...truncated(47),
            '-discovery-network': 'gh discovery network (exit 1)',
            '-discovery-invalid': 'gh returned an unexpected pull request search shape',
          },
        ),
        offline: told('10:30', 40, { failed: 39 }, truncated(96)),
        // Of two runs at one instant the second one stays, and of two looks the first one.
        'at once again': told('10:30', 40, { failed: 32, observed: 7 }, truncated(96)),
        'still offline': told('10:40', 40, { failed: 39 }, truncated(96)),
        'set back': told(
          '10:02',
          40,
          { failed: 37, observed: 3, outcome_code: 'unauthenticated' },
          { ...truncated(46), '-discovery-unauthenticated': 'gh has no stored account token' },
        ),
      },
      id: caseId('what-a-run-says'),
      project: eachSaid,
    },
    nobodyIsToldASecret('collection.pull-requests-refused'),
  ],
  collects: [`collection.source/${SOURCE}`],
  confidential: Object.values(TOKENS),
  fixture: {
    files: { ...machineFiles, ...configuration(configured()), ...MANY_SESSIONS },
    id: 'collection.pull-requests-refused',
    tools: { gh: readingGithub },
    version: 1,
  },
  id: 'collection.pull-requests-refused',
  perform: async ({ play, remove, write }) => {
    let done = 0;
    const next = async (name: string, action: (sequence: number) => Action, time = pass(done)): Promise<void> => {
      done += 1;
      await play(name, action(done), time);
    };
    const run = (name: string, time?: string, sourceId = SOURCE) =>
      next(name, (sequence) => asking(sequence, { command: 'run-source', sourceId }), time);
    await write(FIRST);
    await run('first');
    await write(LATER);
    await remove(NO_LONGER_SHOWN);
    await run('later');
    await next('histories', (sequence) => collecting(sequence, 'claude'));
    await run('registry', undefined, 'claude.desktop-sessions');
    await write(SIGNED_OUT);
    await run('signed out');
    await remove(NO_LONGER_SIGNED_OUT);
    await write(REJECTED);
    await run('rejected');
    await remove(NO_LONGER_REJECTED);
    await write(OFFLINE);
    const offline = pass(done);
    await run('offline', offline);
    await remove(ANSWERING_AGAIN);
    await run('at once again', offline);
    await write(OFFLINE);
    await run('still offline');
    await remove(NO_LONGER_OFFLINE);
    await write(SIGNED_OUT);
    await run('set back', SET_BACK);
  },
  undecided: Object.fromEntries(FOLLOWING.map((action) => [action, LEFT_TO_CHANCE])),
};
