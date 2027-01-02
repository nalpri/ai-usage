/** What ends the questions about tickets, what is asked again and since when, and how many tickets are followed. */
import type { Scenario } from '../replay/replay';
import { asking } from './collections';
import {
  checkpointIn,
  eachAsked,
  eachSaid,
  foundIn,
  intakeIn,
  keptOf,
  outcomesIn,
  ran,
  SOURCE,
  saidOf,
} from './jira-looks';
import type { Row } from './projections';
import { sharedCases } from './shared-cases';
import { machineFiles } from './synthetic';
import {
  ALMOST_FULL,
  CHANGED_IN_PART,
  CHANGES_REFUSED,
  changesOf,
  ENDED,
  FEW,
  FOREIGN,
  FULL,
  IN_PART,
  KNOWN,
  MANY,
  MANY_KEYS,
  MORE_THAN_FULL,
  NOTHING_OF_OURS,
  OFFLINE,
  placeOf,
  REFUSED_AMONG_MANY,
  REFUSED_MEANWHILE,
  readingJira,
  SEARCH_REFUSED,
  SIGNED_OUT,
  SLOW,
  SLOW_SEARCHES,
  slowJira,
  TOO_MUCH,
  tend,
  upTo,
} from './synthetic-jira';

const REFUSED = 'collection.jira-issues-refused';
const caseId = (name: string): string => `${REFUSED}/${name}`;
const time = (clock: string): string => `2026-07-15T${clock}Z`;
const DESKTOP = 'claude.desktop-sessions';

const LOOKED = [
  ...['first', 'search refused', 'foreign', 'changes refused', 'in part', 'signed out', 'offline', 'soon again'],
  ...['nearly six hours', 'six hours', 'full', 'set back', 'many', 'many in part'],
];

const rejected = (status: number): string =>
  `Jira rejected the credentials (HTTP ${status}); sign in to Jira (acli jira auth login)`;
const UNREACHABLE = 'acli exited 1 without output (network failure or not signed in)';
/** Three are asked about at once. The others are not, since they would meet the same. */
const endedBy = (code: string, why: string): Row => ({
  ...Object.fromEntries(['BEDS-1', 'TEND-1', 'TEND-3'].map((key) => [key, `${code}: ${why}`])),
  ...Object.fromEntries(['BEDS-5', 'TEND-2'].map((key) => [key, `${code}: not attempted: ${why}`])),
});

/** Those of the first run, those that stay once one of them is not ours any more, and these behind the one that is missed. */
const FOUND = ['TEND-1', 'TEND-2', 'BEDS-1', 'TEND-3', 'TEND-4', 'BEDS-5'];
const MISSED = 'TEND-2';
const behindTheMissedOne = (keys: readonly string[]): string[] => [MISSED, ...keys.filter((key) => key !== MISSED)];
const STILL = FOUND.filter((key) => key !== 'TEND-4');
/** One that changed comes first, then those that were seen once, and at last the one that was missed. */
const ENDED_FIRST = ['BEDS-1', 'TEND-1', 'TEND-3', 'BEDS-5', MISSED];
/** From the search on that says too much, there is a second one. */
const BOTH_MISSED = ['BEDS-1', MISSED];
/** What six hours leave: those that nobody looked at, those that failed before, and those that are ours by now. */
const LEFT_ALONE = FEW.slice(39);
const OURS_BY_NOW = upTo(200, 49).map(tend);
const AFTER_SIX_HOURS = [...LEFT_ALONE, ...BOTH_MISSED, 'TEND-1', ...OURS_BY_NOW];
/** Those that failed come later. */
const NEXT = [...LEFT_ALONE, 'TEND-1', ...OURS_BY_NOW].slice(0, 20);
/** The tickets of a question that is asked in parts. */
const AT_ONCE = 40;
const inParts = (keys: readonly string[], minutes: number): string[] =>
  Array.from({ length: Math.ceil(keys.length / AT_ONCE) }, (_, index) =>
    changesOf(keys.slice(index * AT_ONCE, (index + 1) * AT_ONCE), minutes),
  );
/** Five hundred are followed: first those that are missed, and then those of the branches. */
const FOLLOWED = [...BOTH_MISSED, ...MANY_KEYS.slice(0, 498)];

const looked = (changes: readonly string[], seen: readonly string[], sites = 0): Row => ({
  changes: [...changes],
  seen: seen.join(' '),
  sites,
});
const checkpoint = (checked: string, full: string, known: number, left: number): Row => ({
  checked: `${checked}Z`,
  full: `${full}Z`,
  known,
  left,
});
const oursSince = (until: string): Row =>
  Object.fromEntries(
    ['BEDS-5', 'TEND-1', 'TEND-3'].map((key) => [`jira:default/${key}`, `ours, seen 10:00:00.000 to ${until}`]),
  );
const OTHER_SCOPE = { 'changes-invalid': 'Jira change search scope or response is invalid' };
const OTHER_SHAPE = { 'discovery-invalid': 'acli returned an unexpected issue search shape' };
const NOBODY = 'acli discovery unauthenticated (exit 1)';
const NETWORK = 'acli discovery network (exit 1)';
const TOO_MANY = {
  'scope-truncated': 'Jira synchronization scope exceeds 500 tickets; additional tickets may be omitted.',
};

export const collectionJiraIssuesRefused: Scenario = {
  cases: [
    ...sharedCases(REFUSED),
    {
      expected: { offline: endedBy('network', UNREACHABLE), 'signed out': endedBy('unauthenticated', rejected(401)) },
      id: caseId('what-ends-the-questions'),
      project: (observation) =>
        Object.fromEntries(['signed out', 'offline'].map((action) => [action, outcomesIn(observation, action)])),
    },
    {
      expected: {
        first: looked([], ['BEDS-1', 'BEDS-5', ...upTo(1, 4).map(tend)]),
        // Nothing is left, so changes are asked for again, however soon.
        'search refused': looked([changesOf(FOUND, 3)], ['TEND-2', 'TEND-3']),
        foreign: looked([changesOf(behindTheMissedOne(FOUND), 12)], [MISSED]),
        // Nobody knows what changed since the last question that was answered.
        'changes refused': looked([changesOf(behindTheMissedOne(STILL), 22)], [MISSED]),
        'in part': looked([changesOf(behindTheMissedOne(STILL), 26)], [MISSED]),
        'signed out': looked([changesOf(behindTheMissedOne(STILL), 31)], ['BEDS-1', 'TEND-1', 'TEND-3']),
        offline: looked([changesOf(ENDED_FIRST, 7)], ['BEDS-1', 'TEND-1', 'TEND-3']),
        'soon again': looked([changesOf(ENDED_FIRST, 8)], ['BEDS-1', 'BEDS-5', 'TEND-1', 'TEND-2', 'TEND-3']),
        // The second part tells of others than were asked about. What the first one found is looked at all the same.
        'nearly six hours': looked(inParts([...BOTH_MISSED, 'TEND-1', ...FEW], 326).sort(), [
          'TEND-1',
          ...FEW.slice(0, 19),
        ]),
        // All of ours are looked for, and nothing else is asked.
        'six hours': looked([], FEW.slice(19, 39)),
        full: looked(
          [changesOf(AFTER_SIX_HOURS.slice(0, AT_ONCE), 7)],
          ['TEND-1', ...NEXT.filter((key) => key !== 'TEND-1')],
        ),
        'set back': looked([], ['BEDS-1', 'TEND-1', 'TEND-2']),
        many: looked(inParts(FOLLOWED, 9).sort(), MANY_KEYS.slice(0, 20)),
        // The third part is refused, and the others are not asked for.
        'many in part': looked(inParts(MANY_KEYS.slice(20), 7).slice(0, 3), MANY_KEYS.slice(20, 40)),
      },
      id: caseId('which-are-asked-about'),
      project: eachAsked,
    },
    {
      expected: {
        first: FOUND.join(' '),
        'search refused': 'TEND-2 TEND-3',
        ...Object.fromEntries(['foreign', 'changes refused', 'in part'].map((action) => [action, MISSED])),
        ...Object.fromEntries(['signed out', 'offline', 'soon again'].map((action) => [action, ENDED_FIRST.join(' ')])),
        'nearly six hours': ['TEND-1', ...FEW.slice(0, 19)].join(' '),
        'six hours': FEW.slice(19, 39).join(' '),
        full: NEXT.join(' '),
        // Of the two others there are five later looks, so this one is not kept.
        'set back': 'BEDS-1',
        many: MANY_KEYS.slice(0, 20).join(' '),
        'many in part': MANY_KEYS.slice(20, 40).join(' '),
      },
      id: caseId('in-which-order'),
      project: (observation) =>
        Object.fromEntries(
          LOOKED.map((action) => [
            action,
            foundIn(observation, action)
              .map(({ issue_key }) => issue_key)
              .join(' '),
          ]),
        ),
    },
    {
      expected: {
        first: checkpoint('10:00:00.000', '10:00:00.000', 6, 0),
        ...Object.fromEntries(
          ['search refused', 'foreign'].map((action) => [action, checkpoint('10:01:00.000', '10:00:00.000', 6, 1)]),
        ),
        ...Object.fromEntries(
          ['changes refused', 'in part'].map((action) => [action, checkpoint('10:01:00.000', '10:00:00.000', 5, 1)]),
        ),
        ...Object.fromEntries(
          ['signed out', 'offline'].map((action) => [action, checkpoint('10:30:00.000', '10:00:00.000', 5, 5)]),
        ),
        'soon again': checkpoint('10:36:00.000', '10:00:00.000', 5, 2),
        'nearly six hours': checkpoint('10:36:00.000', '10:00:00.000', 52, 32),
        'six hours': checkpoint('16:00:00.000', '16:00:00.000', 101, 81),
        full: checkpoint('16:00:00.000', '16:00:00.000', 150, 110),
        'set back': checkpoint('09:59:00.000', '09:59:00.000', 3, 2),
        many: checkpoint('10:06:00.000', '09:59:00.000', 500, 480),
        'many in part': checkpoint('10:06:00.000', '09:59:00.000', 500, 460),
      },
      id: caseId('since-when-changes-are-asked-for'),
      project: (observation) =>
        Object.fromEntries(
          LOOKED.map((action) => {
            const [{ checkedThrough, fullScanAt, knownKeys, pendingKeys }] = checkpointIn(observation, action) as [Row];
            return [
              action,
              {
                checked: `${checkedThrough}`.slice(11),
                full: `${fullScanAt}`.slice(11),
                known: (knownKeys as readonly string[]).length,
                left: (pendingKeys as readonly string[]).length,
              },
            ];
          }),
        ),
    },
    {
      expected: {
        'search refused': {
          ...oursSince('10:00:00.000'),
          'jira:default/TEND-4': 'ours, seen 10:00:00.000 to 10:00:00.000',
        },
        ...Object.fromEntries(
          ['changes refused', 'in part'].map((action) => [
            action,
            {
              ...oursSince('10:20:00.001'),
              'jira:default/TEND-4': 'no longer ours, seen 10:00:00.000 to 10:00:00.000',
            },
          ]),
        ),
        'nearly six hours': { last: 'jira:default/TEND-147', ours: 49 },
        'set back': { last: null, ours: 0 },
        'six hours': { last: 'jira:default/TEND-248', ours: 98 },
        full: { last: 'jira:default/TEND-298', ours: 147 },
      },
      id: caseId('which-are-ours'),
      project: (observation) => ({
        ...Object.fromEntries(
          ['search refused', 'changes refused', 'in part'].map((action) => [action, intakeIn(observation, action)]),
        ),
        // Only a search that found all of them says which ones are not ours any more.
        ...Object.fromEntries(
          ['nearly six hours', 'six hours', 'full', 'set back'].map((action) => {
            const ours = Object.entries(intakeIn(observation, action) as Row).filter(([, said]) =>
              `${said}`.startsWith('ours'),
            );
            return [action, { last: ours.map(([key]) => key).at(-1) ?? null, ours: ours.length }];
          }),
        ),
      }),
    },
    {
      expected: {
        // What was seen when the clock was set back is the oldest.
        'BEDS-1': [
          '09:59:00.000 invalid',
          '10:00:00.000 observed',
          '10:30:00.000 unauthenticated',
          '10:35:00.000 network',
          '10:36:00.000 invalid',
        ],
        'TEND-2': [
          '10:00:00.000 observed',
          '10:20:00.001 invalid',
          '10:25:00.000 invalid',
          '10:30:00.000 unauthenticated',
          '10:35:00.000 network',
          '10:36:00.000 invalid',
        ],
      },
      id: caseId('how-many-looks-are-kept'),
      project: (observation) =>
        Object.fromEntries(
          ['BEDS-1', 'TEND-2'].map((key) => [
            key,
            keptOf(observation, 'many in part', key).map(
              ({ observed_at, outcome }) => `${String(observed_at).slice(11, 23)} ${outcome}`,
            ),
          ]),
        ),
    },
    {
      expected: {
        first: ran('10:00:00', { looked: 6 }),
        'search refused': ran('10:01:00', {
          left: 1,
          looked: 2,
          missed: 1,
          outcomeCode: 'unauthenticated',
          problems: { 'discovery-unauthenticated': NOBODY },
        }),
        foreign: ran('10:10:30', { left: 1, looked: 1, missed: 1, omitted: true, problems: OTHER_SCOPE }),
        'changes refused': ran('10:20:00', {
          left: 1,
          looked: 1,
          missed: 1,
          outcomeCode: 'unauthenticated',
          problems: { 'changes-unauthenticated': NOBODY },
        }),
        'in part': ran('10:25:00', {
          left: 1,
          looked: 1,
          missed: 1,
          problems: {
            ...OTHER_SHAPE,
            'changes-truncated': 'Jira change search was incomplete; the last complete checkpoint is retained.',
          },
        }),
        'signed out': ran('10:30:00', { left: 5, looked: 5, missed: 5, problems: OTHER_SHAPE }),
        offline: ran('10:35:00', {
          left: 5,
          looked: 5,
          missed: 5,
          problems: { 'discovery-network': NETWORK, 'changes-network': NETWORK },
        }),
        'soon again': ran('10:36:00', {
          left: 2,
          looked: 5,
          missed: 2,
          problems: { 'discovery-invalid': 'acli discovery output-limit' },
        }),
        'nearly six hours': ran('15:59:59', {
          absent: 18,
          left: 32,
          looked: 20,
          problems: { 'changes-invalid': 'acli returned an unexpected issue search shape' },
        }),
        'six hours': ran('16:00:00', { absent: 20, left: 81, looked: 20, omitted: true }),
        full: ran('16:05:00', {
          absent: 19,
          left: 110,
          looked: 20,
          omitted: true,
          problems: { 'changes-invalid': 'acli returned an unexpected issue search shape' },
        }),
        'set back': ran('09:59:00', { left: 2, looked: 3, missed: 2 }),
        many: ran('10:06:00', {
          absent: 19,
          left: 480,
          looked: 20,
          omitted: true,
          problems: { 'discovery-not-found': 'acli discovery not-found (exit 1)', ...TOO_MANY },
        }),
        'many in part': ran('10:11:00', {
          absent: 20,
          left: 460,
          looked: 20,
          omitted: true,
          problems: { 'discovery-invalid': 'acli discovery failed', ...TOO_MANY, 'changes-network': NETWORK },
        }),
      },
      id: caseId('what-a-run-says'),
      project: eachSaid,
    },
  ],
  collects: [`collection.source/${SOURCE}`],
  fixture: {
    files: { ...machineFiles, ...KNOWN },
    id: REFUSED,
    tools: { acli: readingJira([CHANGED_IN_PART, ...REFUSED_AMONG_MANY]) },
    version: 1,
  },
  id: REFUSED,
  perform: async ({ play, remove, write }) => {
    let done = 0;
    const run = async (name: string, at: string, sourceId = SOURCE): Promise<void> => {
      done += 1;
      await play(name, asking(done, { command: 'run-source', sourceId }), time(at));
    };
    await run('registry', '09:55:00.000', DESKTOP);
    await run('first', '10:00:00.000');
    await write(SEARCH_REFUSED);
    await run('search refused', '10:01:00.000');
    await remove([placeOf('mine-refused.json')]);
    await write(FOREIGN);
    await run('foreign', '10:10:30.000');
    await write(CHANGES_REFUSED);
    await run('changes refused', '10:20:00.001');
    await remove([placeOf('changed-refused.json')]);
    await write(IN_PART);
    await run('in part', '10:25:00.000');
    await write(SIGNED_OUT);
    await run('signed out', '10:30:00.000');
    await write(OFFLINE);
    await run('offline', '10:35:00.000');
    await remove([placeOf('offline'), placeOf('refused.json')]);
    await write(TOO_MUCH);
    await run('soon again', '10:36:00.000');
    await write(ALMOST_FULL);
    await run('nearly six hours', '15:59:59.999');
    await write(MORE_THAN_FULL);
    await run('six hours', '16:00:00.000');
    await write(FULL);
    await run('full', '16:05:00.000');
    await write(NOTHING_OF_OURS);
    await run('set back', '09:59:00.000');
    await write(MANY);
    await run('registry again', '10:04:00.000', DESKTOP);
    await run('many', '10:06:00.000');
    await remove([placeOf('mine-refused.json')]);
    await write(ENDED);
    await run('many in part', '10:11:00.000');
  },
};

const SLOWLY = 'collection.jira-issues-too-slow';
const LATE = 'acli discovery timed-out';
const outcomes = (numbers: readonly number[], outcome: string): Row =>
  Object.fromEntries(numbers.map((number) => [tend(number), outcome]));

/** An `acli` that does not answer. It is told to end after ten seconds, and then no other ticket is asked about. */
export const collectionJiraIssuesTooSlow: Scenario = {
  cases: [
    ...sharedCases(SLOWLY),
    {
      expected: {
        asked: {
          asked: looked([], ['TEND-1', 'TEND-2', 'TEND-3'], 1),
          'asked again': looked([changesOf([2, 3, 4, 5, 1].map(tend), 7)], [2, 3, 4, 5].map(tend)),
          'refused meanwhile': looked([changesOf(upTo(11, 12).map(tend), 17)], upTo(11, 9).map(tend)),
        },
        found: {
          // The address of the first one is known, and not what a person could open instead of it.
          asked: {
            'TEND-1': 'observed: null',
            ...outcomes([2, 3], 'timeout: acli timed out'),
            ...outcomes([4, 5], 'timeout: not attempted: acli timed out'),
          },
          'asked again': { ...outcomes([2, 4, 5], 'observed: null'), 'TEND-3': 'timeout: acli timed out' },
          // Those that were asked about beside the seventh one are told all the same.
          'refused meanwhile': {
            ...outcomes([...upTo(11, 6), 18, 19], 'observed: null'),
            'TEND-17': `unauthenticated: ${rejected(403)}`,
            ...outcomes([20, 21, 22], `unauthenticated: not attempted: ${rejected(403)}`),
          },
        },
        said: {
          asked: ran('10:05:00', { left: 4, looked: 5, missed: 4 }),
          'asked again': ran('10:10:00', {
            left: 1,
            looked: 4,
            missed: 1,
            problems: { 'discovery-timeout': LATE, 'changes-timeout': LATE },
          }),
          'refused meanwhile': ran('10:20:00', { left: 4, looked: 12, missed: 4 }),
        },
      },
      id: `${SLOWLY}/it-is-not-waited-for`,
      project: (observation) => ({
        asked: eachAsked(observation),
        found: Object.fromEntries(
          ['asked', 'asked again', 'refused meanwhile'].map((action) => [
            action,
            Object.fromEntries(
              foundIn(observation, action).map(({ issue_key, outcome, outcome_message, url }) => [
                `${issue_key}`,
                `${outcome}: ${outcome_message ?? url}`,
              ]),
            ),
          ]),
        ),
        said: eachSaid(observation),
      }),
    },
  ],
  collects: [`collection.source/${SOURCE}`],
  fixture: { files: { ...machineFiles, ...SLOW }, id: SLOWLY, tools: { acli: slowJira }, version: 1 },
  id: SLOWLY,
  perform: async ({ play, remove, write }) => {
    const run = (sequence: number, name: string, at: string, sourceId = SOURCE) =>
      play(name, asking(sequence, { command: 'run-source', sourceId }), time(at));
    await run(1, 'registry', '10:00:00.000', DESKTOP);
    await run(2, 'asked', '10:05:00.000');
    await write(SLOW_SEARCHES);
    await run(3, 'asked again', '10:10:00.000');
    await remove([placeOf('slow')]);
    await write(REFUSED_MEANWHILE);
    await run(4, 'registry again', '10:15:00.000', DESKTOP);
    await run(5, 'refused meanwhile', '10:20:00.000');
  },
};

const WITHOUT = 'collection.jira-issues-without-acli';

/** A machine on which `acli` is not installed. */
export const collectionJiraIssuesWithoutAcli: Scenario = {
  cases: [
    ...sharedCases(WITHOUT, { endings: [{ action: 'asked', ending: 'exited 1', process: 'command' }] }),
    {
      expected: {
        found: [],
        said: {
          availability: 'not-detected',
          message: 'The Atlassian CLI (acli) was not found on PATH, so Jira issues cannot be observed.',
          outcome: 'not-run',
          reason: 'input-missing',
          run: [],
          sessions: '<absent>',
          warnings: [],
        },
      },
      id: `${WITHOUT}/nothing-is-looked-at`,
      project: (observation) => ({ found: foundIn(observation, 'asked'), said: saidOf(observation, 'asked') }),
    },
  ],
  collects: [`collection.source/${SOURCE}`],
  fixture: { files: machineFiles, id: WITHOUT, tools: {}, version: 1 },
  id: WITHOUT,
  perform: async ({ play }) => {
    await play('asked', asking(1, { command: 'run-source', sourceId: SOURCE }), time('10:00:00.000'));
  },
};
