/**
 * What the engine asks `gh` of pull requests, and what it stores of the answers. That GitHub refuses to answer is
 * `collection.pull-requests-refused`.
 *
 * Two things are left out. What becomes of the tasks of Work, which follow what is found here, is another scenario. And
 * which of several tasks of one instant is asked about first is drawn at random by the reference.
 */
import type { JsonValue } from '../digest';
import { type Action, type Observation, recordOf } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { allowing, asking, collecting, reportBetween } from './collections';
import { pick, type Row } from './projections';
import {
  ALL_SEARCHES,
  askedIn,
  EVERY_LOGIN,
  each,
  eachOnce,
  eachSaid,
  foundIn,
  INDOORS,
  keptOf,
  LEFT_TO_CHANCE,
  loginOf,
  NOT_FOUND,
  nobodyIsToldASecret,
  OTHER_HOST,
  ofReed,
  outcomesIn,
  pass,
  pullRequestOf,
  REEDS,
  SOURCE,
  saidOf,
  surroundingsOf,
  told,
  wordsOf,
} from './pull-request-looks';
import { sharedCases } from './shared-cases';
import { machineFiles } from './synthetic';
import {
  APPLES,
  BARLEY,
  CLAUDE_SESSIONS,
  configuration,
  configured,
  DESKTOP_SESSIONS,
  FAILING,
  FIRST,
  INDOOR,
  LATER,
  MANY_LOGINS,
  NO_LONGER_SHOWN,
  POND,
  REED,
  readingGithub,
  SLOW,
  SLOW_AS_OTHERS,
  slowGithub,
  TOKENS,
  WITHOUT_LOGINS,
} from './synthetic-github';

const DESKTOP = 'claude.desktop-sessions';
const POLICY = '<home>/.config/ai-usage/config.json';

/** The actions after tasks began to follow pull requests. */
const FOLLOWING = ['later', 'disable', 'disabled', 'enable', 'switched off', 'without logins', 'many logins'];

/** Pull requests about which all is asked that can be. */
const ONE_OF_EACH = ['32', '41'];

const VIEWED = [
  'state,isDraft,reviewDecision,createdAt,closedAt,mergedAt,mergeable,mergeStateStatus,updatedAt,title,url',
  'headRefName,baseRefName,isCrossRepository,statusCheckRollup',
].join(',');
const QUERY = [
  'query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) {',
  'pullRequest(number: $number) { reviewThreads(first: 100) { totalCount nodes { isResolved } }',
  'reviews(last: 50, states: [APPROVED, CHANGES_REQUESTED]) { totalCount nodes { state submittedAt author {',
  'login } } } timelineItems(last: 30, itemTypes: [READY_FOR_REVIEW_EVENT, CONVERT_TO_DRAFT_EVENT,',
  'CLOSED_EVENT, REOPENED_EVENT]) { totalCount nodes { __typename ... on ReadyForReviewEvent { createdAt',
  'actor { login } } ... on ConvertToDraftEvent { createdAt actor { login } } ... on ClosedEvent {',
  'createdAt actor { login } } ... on ReopenedEvent { createdAt actor { login } } } } } } }',
].join(' ');
const searching = (what: string, owners: string): string =>
  `search prs ${what} --state=open --json number,repository,title,url,updatedAt,isDraft --limit 50 ${owners}`;
const OWNERS = ['--owner synthetic-fields', '--owner synthetic-gardens --owner synthetic-greenhouse'];
const SURROUNDINGS = {
  // Where the application keeps its own things is not told.
  AI_USAGE_HOME: null,
  CLICOLOR: '0',
  GH_NO_UPDATE_NOTIFIER: '1',
  GH_PAGER: 'cat',
  GH_PROMPT_DISABLED: '1',
  HOME: '<home>',
  LANG: 'C.UTF-8',
  NO_COLOR: '1',
  TMPDIR: null,
  // The zone in which every replay runs. A child is given that of its parent.
  TZ: 'UTC',
  XDG_CONFIG_HOME: '<home>/.config',
  directory: '/work',
};

const FOLLOWED_TOO = `3 4 5 6 21 ${ofReed(22)} 24 31 ${ofReed(31)} 32 34 35 41 42`;
const FOLLOWED = { seen: `2 ${FOLLOWED_TOO}`, told: FOLLOWED_TOO };
const upTo = (count: number): readonly number[] => Array.from({ length: count }, (_, index) => index);
const NO_TOKEN = 'gh has no stored account token';
const caseId = (name: string): string => `collection.pull-requests/${name}`;

const WHAT_GITHUB_SAYS = [
  ...['base_ref', 'checks_rollup', 'closed_at', 'created_at', 'cross_repository', 'draft', 'head_ref'],
  ...['merge_state_status', 'mergeable', 'merged_at', 'outcome_message', 'review_decision', 'state', 'title'],
  ...['unresolved_review_threads', 'updated_at', 'url'],
];
const NOTHING = Object.fromEntries([...WHAT_GITHUB_SAYS, 'history'].map((column) => [column, null]));
const NO_THREADS = 'Review threads unavailable: gh exited 1';
const NO_HISTORY = 'Status history unavailable: gh exited 1';
const MERGED: Row = {
  closed_at: '2026-07-14T18:00:00.000Z',
  merged_at: '2026-07-14T18:00:00.000Z',
  state: 'MERGED',
};
/** An open pull request as it is stored when nobody could count its threads. */
const shown = (number: number, more: Row = {}): Row => ({
  base_ref: 'main',
  checks_rollup: 'unknown',
  closed_at: null,
  created_at: '2026-07-10T08:00:00.000Z',
  cross_repository: 0,
  draft: 0,
  head_ref: `feat/number-${number}`,
  merge_state_status: 'CLEAN',
  mergeable: 'MERGEABLE',
  merged_at: null,
  outcome_message: null,
  review_decision: null,
  state: 'OPEN',
  title: `About ${number}`,
  unresolved_review_threads: null,
  updated_at: '2026-07-14T18:30:00.000Z',
  url: `https://github.com/${POND}/pull/${number}`,
  ...more,
});
const observedIn = (observation: Observation, action: string): readonly (readonly [string, Row])[] =>
  Object.entries(foundIn(observation, action)).filter(([, { outcome }]) => outcome === 'observed');

interface Told {
  readonly actor: string | null;
  readonly at: string;
  readonly kind: string;
}
const SECONDS = /\.000Z$/;
/** What became of a pull request, a line for each thing that happened, and whether these are all. */
const historyOf = (row: Row | undefined): JsonValue => {
  if (row === undefined) {
    return 'no look';
  }
  const happened = JSON.parse(String(row.history)) as {
    readonly complete: boolean;
    readonly items: readonly Told[];
  } | null;
  return happened === null
    ? null
    : {
        complete: happened.complete,
        items: happened.items.map(({ actor, at, kind }) => `${at.replace(SECONDS, '')} ${kind} by ${actor}`),
      };
};

const SWITCHED_OFF = 'github.enabled is false in the local config.';

export const collectionPullRequests: Scenario = {
  cases: [
    ...sharedCases('collection.pull-requests', {
      endings: [{ action: 'disabled', ending: 'exited 1', process: 'command' }],
      files: [
        {
          action: 'disable',
          change: 'modified',
          content: { ...configured(), sourcePolicies: { [SOURCE]: { enabled: false } } },
          kind: 'file',
          mode: '600',
          path: POLICY,
        },
        { action: 'enable', change: 'modified', content: configured(), kind: 'file', mode: '600', path: POLICY },
      ],
    }),
    {
      expected: {
        // The title is cut in the middle of a letter, of which the store keeps that something was there.
        1: shown(1, {
          checks_rollup: 'success',
          head_ref: 'feat/total',
          review_decision: 'APPROVED',
          title: `é${'t'.repeat(254)}\ufffd`,
          unresolved_review_threads: 2,
        }),
        // They have the numbers of others, and at most the name of their repository.
        [INDOORS]: shown(1, { unresolved_review_threads: 3, url: `https://github.com/${INDOOR}/pull/1` }),
        ...Object.fromEntries(
          [1, 22, 31].map((number) => [
            ofReed(number),
            shown(number, { unresolved_review_threads: 0, url: `https://github.com/${REED}/pull/${number}` }),
          ]),
        ),
        2: shown(2, {
          checks_rollup: 'pending',
          cross_repository: 1,
          draft: 1,
          merge_state_status: 'DRAFT',
          mergeable: 'UNKNOWN',
          outcome_message: 'Review threads unavailable: incomplete review thread connection',
        }),
        // One check failed, whatever the others will say.
        3: shown(3, {
          checks_rollup: 'failure',
          merge_state_status: 'BLOCKED',
          outcome_message: 'Review threads unavailable: more than 100 threads; count is incomplete',
          review_decision: 'CHANGES_REQUESTED',
        }),
        4: shown(4, {
          checks_rollup: 'failure',
          merge_state_status: 'DIRTY',
          mergeable: 'CONFLICTING',
          outcome_message: `${NO_THREADS}; ${NO_HISTORY}`,
          review_decision: 'REVIEW_REQUIRED',
        }),
        6: shown(6, {
          cross_repository: 1,
          merge_state_status: 'BEHIND',
          title: 't'.repeat(256),
          unresolved_review_threads: 100,
        }),
        21: shown(21, {
          ...MERGED,
          checks_rollup: 'failure',
          merge_state_status: 'UNKNOWN',
          mergeable: 'UNKNOWN',
          review_decision: 'APPROVED',
        }),
        22: shown(22, { ...MERGED, checks_rollup: 'failure', outcome_message: NO_HISTORY }),
        24: shown(24, { checks_rollup: 'failure', closed_at: '2026-07-14T18:00:00.000Z', draft: 1, state: 'CLOSED' }),
        28: shown(28, {
          checks_rollup: 'pending',
          created_at: null,
          outcome_message: [
            'Review threads unavailable: GraphQL response contains errors',
            'Status history unavailable: GraphQL response contains errors',
            'Invalid lifecycle dates: createdAt, closedAt',
          ].join('; '),
        }),
        31: shown(31, { checks_rollup: 'pending', merge_state_status: 'UNSTABLE', unresolved_review_threads: 0 }),
        41: shown(41, {
          updated_at: '2026-07-14T18:30:00.250Z',
          merge_state_status: 'SOON',
          outcome_message: 'Status history unavailable: invalid review connection',
          review_decision: 'LATER',
          unresolved_review_threads: 1,
          url: `https://github.com/${BARLEY}/pull/41`,
        }),
      },
      id: caseId('what-github-says'),
      project: (observation) =>
        Object.fromEntries(
          observedIn(observation, 'first').map(([number, row]) => [number, pick(row, WHAT_GITHUB_SAYS)]),
        ),
    },
    {
      expected: {
        // What is no longer said is forgotten, and one that is closed may be opened again.
        later: {
          1: { complete: true, items: [] },
          3: ['OPEN', 'CLOSED', 'CLOSED', 'OPEN'],
        },
        first: {
          1: {
            complete: true,
            items: [
              '2026-07-11T08:00:00 ready-for-review by gardener',
              '2026-07-12T08:00:00 changes-requested by first-reviewer',
              '2026-07-13T08:00:00 approved by second-reviewer',
            ],
          },
          // As many as are kept, those of one moment by their kind.
          [REEDS]: {
            complete: true,
            items: Array.from({ length: 50 }, (_, index) => [
              `2026-07-11T08:00:${10 + index} changes-requested by ${index === 0 ? null : 'first-reviewer'}`,
              ...(index < 30
                ? [`2026-07-11T08:00:${10 + index} ${index % 2 === 0 ? 'closed' : 'reopened'} by gardener`]
                : []),
            ]).flat(),
          },
          [INDOORS]: { complete: true, items: [] },
          // Whoever did it has no login any more.
          2: { complete: true, items: ['2026-07-11T08:00:00 converted-to-draft by null'] },
          3: {
            complete: false,
            items: Array.from(
              { length: 30 },
              (_, index) => `2026-07-11T08:00:${10 + index} ${index % 2 === 0 ? 'closed' : 'reopened'} by gardener`,
            ),
          },
          4: null,
          6: {
            complete: false,
            items: Array.from(
              { length: 50 },
              (_, index) =>
                `2026-07-11T08:00:${10 + index} changes-requested by ${index === 0 ? null : 'first-reviewer'}`,
            ),
          },
          21: { complete: true, items: [] },
          22: null,
          [ofReed(22)]: { complete: true, items: [] },
          24: { complete: true, items: ['2026-07-14T18:00:00 closed by gardener'] },
          28: null,
          31: {
            complete: true,
            items: [
              '2026-07-12T08:00:00 approved by third-reviewer',
              '2026-07-12T08:00:00 approved by first-reviewer',
              '2026-07-12T08:00:00 changes-requested by second-reviewer',
              '2026-07-12T08:00:00 ready-for-review by gardener',
            ],
          },
          [ofReed(31)]: { complete: true, items: [] },
          // One review has no date.
          41: null,
        },
      },
      id: caseId('what-became-of-them'),
      project: (observation) => ({
        first: Object.fromEntries(observedIn(observation, 'first').map(([number, row]) => [number, historyOf(row)])),
        later: {
          1: historyOf(foundIn(observation, 'later')['1']),
          3: keptOf(observation, 'without logins', 3).map(({ state }) => state ?? null),
        },
      }),
    },
    {
      expected: {
        1: 'gardener author github.com/synthetic-gardens/pond',
        [REEDS]: `gardener author github.com/${REED}`,
        [INDOORS]: `gardener author github.com/${INDOOR}`,
        2: 'gardener author github.com/synthetic-gardens/pond',
        // Asked by name, although the search for the team finds it too.
        3: 'gardener review-requested github.com/synthetic-gardens/pond',
        4: 'gardener team-review-requested github.com/synthetic-gardens/pond',
        6: 'gardener author github.com/synthetic-gardens/pond',
        ...each([...FAILING, 21, 22, 24, 26, 28, 31], 'gardener null github.com/synthetic-gardens/pond'),
        [ofReed(22)]: `gardener null github.com/${REED}`,
        [ofReed(31)]: `gardener null github.com/${REED}`,
        '31 of git.example.com': 'null null git.example.com/synthetic-gardens/pond',
        32: `null null github.com/${APPLES}`,
        41: `Farmer author github.com/${BARLEY}`,
        'shown to the login in use': `null null github.com/${APPLES}`,
      },
      id: caseId('who-asked'),
      project: (observation) =>
        Object.fromEntries(
          [
            ...Object.entries(foundIn(observation, 'first')),
            ...observedIn(observation, 'later')
              .filter(([, { account_label }]) => account_label === null)
              .map(([, row]) => ['shown to the login in use', row] as const),
          ].map(([number, row]) => [
            number,
            `${row.account_label} ${row.discovery_role} ${row.host}/${row.repository}`,
          ]),
        ),
    },
    {
      expected: {
        'nobody signed in': [
          'disabled: host not supported in this version',
          'unauthenticated: not attempted: gh has no stored token for the active account on github.com',
        ],
        outcomes: {
          7: 'network: GitHub returned HTTP 429',
          8: 'invalid: gh returned an unexpected pull request shape',
          9: 'invalid: gh output could not be read',
          10: 'invalid: gh output could not be read',
          11: NOT_FOUND,
          12: 'network: GitHub returned HTTP 403 (forbidden or rate limited)',
          13: 'network: GitHub returned HTTP 502',
          14: 'network: GitHub returned an error without an HTTP status',
          15: 'invalid: gh follow-up REST read returned an unreadable body',
          16: 'invalid: gh pr view failed although the REST read of the same pull request succeeded',
          17: 'invalid: gh exited 2 with unexpected output',
          18: 'invalid: gh returned an unexpected pull request shape',
          19: 'invalid: gh output exceeded the size ceiling',
          20: 'invalid: gh returned an unexpected pull request shape',
          26: NOT_FOUND,
          '31 of git.example.com': OTHER_HOST,
          32: NOT_FOUND,
        },
        told: [NOTHING],
      },
      id: caseId('what-cannot-be-told'),
      project: (observation) => ({
        'nobody signed in': eachOnce(Object.values(outcomesIn(observation, 'many logins') as Row)),
        outcomes: outcomesIn(observation, 'first'),
        told: eachOnce(
          Object.values(foundIn(observation, 'first'))
            .filter(({ outcome }) => outcome !== 'observed')
            .map((row) => ({ ...pick(row, WHAT_GITHUB_SAYS), history: row.history ?? null, outcome_message: null })),
        ),
      }),
    },
    {
      expected: {
        nothing: { active: { searched: ALL_SEARCHES }, null: { secrets: 'of the login in use' } },
        first: {
          active: { refused: '32', seen: '32' },
          Farmer: { searched: ALL_SEARCHES, seen: '41', told: '41' },
          gardener: {
            refused: '7 11 12 13 14 15 16 26',
            searched: ALL_SEARCHES,
            seen: `1 ${INDOORS} ${REEDS} 2 3 4 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 ${ofReed(22)} 24 26 28 31 ${ofReed(31)}`,
            told: `1 ${INDOORS} ${REEDS} 2 3 4 6 21 22 ${ofReed(22)} 24 28 31 ${ofReed(31)}`,
          },
          null: EVERY_LOGIN,
        },
        // Nothing was known of what became of one that was merged, so that it is asked about once more.
        later: {
          active: { seen: '32', told: '32' },
          Farmer: { searched: ALL_SEARCHES, seen: '41 42', told: '41 42' },
          gardener: {
            refused: '2',
            searched: ALL_SEARCHES,
            seen: `1 ${INDOORS} ${REEDS} 2 3 4 5 6 21 22 ${ofReed(22)} 24 31 ${ofReed(31)}`,
            told: `1 ${INDOORS} ${REEDS} 3 4 5 6 21 22 ${ofReed(22)} 24 31 ${ofReed(31)}`,
          },
          null: EVERY_LOGIN,
        },
        enable: {
          active: { seen: '32', told: '32' },
          Farmer: { searched: ALL_SEARCHES, seen: '41 42', told: '41 42' },
          gardener: {
            refused: '2',
            searched: ALL_SEARCHES,
            seen: `2 3 4 5 6 21 ${ofReed(22)} 24 31 ${ofReed(31)}`,
            told: `3 4 5 6 21 ${ofReed(22)} 24 31 ${ofReed(31)}`,
          },
          null: EVERY_LOGIN,
        },
        // Nobody named a login, so that all are asked about as the one in use.
        'without logins': {
          active: { refused: '2', searched: ALL_SEARCHES, ...FOLLOWED },
          null: { secrets: 'of the login in use of the login in use' },
        },
        'many logins': {
          null: {
            secrets: [
              ...upTo(20)
                .map((index) => `nobody-${index}`)
                .sort(),
              'of the login in use',
            ].join(' '),
          },
        },
      },
      id: caseId('which-are-asked-about'),
      project: askedIn,
    },
    {
      expected: [
        // Those of Desktop, those of the report from its newest Session, and then what each login finds.
        ...[21, 22, ofReed(22), 24, 26, 31, ofReed(31), ...FAILING.slice(3), 28, 7, 8, 9],
        ...[2, REEDS, INDOORS, 1, 6, 3, 4],
        // The one that nobody is asked about, and those of the login in use and of the other one.
        ...[31, 32, 41],
      ],
      id: caseId('in-which-order'),
      project: (observation) =>
        Object.values(foundIn(observation, 'first'))
          .sort((left, right) => Number(left.id) - Number(right.id))
          .map(({ number, repository }) =>
            repository === REED || repository === INDOOR ? `${number} of ${repository}` : (number ?? null),
          ),
    },
    {
      expected: {
        questions: [
          `api graphql -f query=${QUERY} -f owner=Synthetic-Fields -f name=barley -F number=41`,
          'api repos/synthetic-orchard/old_apples.js/pulls/32',
          'auth token --hostname github.com',
          'auth token --user Farmer --hostname github.com',
          'auth token --user gardener --hostname github.com',
          `pr view 32 --repo ${APPLES} --json ${VIEWED}`,
          `pr view 41 --repo ${BARLEY} --json ${VIEWED}`,
          ...['--author=@me', '--review-requested=@me', 'user-review-requested:@me'].flatMap((what) =>
            OWNERS.map((owners) => searching(what, owners)),
          ),
        ],
        surroundings: [
          ...['Farmer', 'gardener', 'null'].map((login) => ({
            ...SURROUNDINGS,
            GH_HOST: 'github.com',
            GH_TOKEN: login,
          })),
          ...['Farmer', 'active', 'gardener', 'null'].map((login) => ({
            ...SURROUNDINGS,
            GH_HOST: null,
            GH_TOKEN: login,
          })),
        ],
      },
      id: caseId('how-gh-is-asked'),
      project: (observation) => {
        const { calls } = recordOf(observation, 'first');
        const isShown = (about = ONE_OF_EACH[0]): boolean => ONE_OF_EACH.includes(`${about}`);
        return {
          questions: eachOnce(calls.filter((call) => isShown(pullRequestOf(call))).map(wordsOf)),
          surroundings: eachOnce(calls.map((call) => ({ ...surroundingsOf(call), GH_TOKEN: loginOf(call) }))),
        };
      },
    },
    {
      // Another spelling is another repository to the store. GitHub does not tell them apart, and one is asked about.
      expected: {
        21: ['10:15 synthetic-gardens/pond', '10:20 Synthetic-Gardens/Pond', '10:35 Synthetic-Gardens/Pond'],
        41: ['10:15 Synthetic-Fields/barley', '10:20 synthetic-fields/barley', '10:35 synthetic-fields/barley'],
      },
      id: caseId('as-they-are-spelled'),
      project: (observation) =>
        Object.fromEntries(
          [21, 41].map((number) => [
            number,
            keptOf(observation, 'enable', number).map(
              ({ observed_at, repository }) => `${String(observed_at).slice(11, 16)} ${repository}`,
            ),
          ]),
        ),
    },
    {
      expected: {
        nothing: told('10:00', 0, {}),
        first: told('10:15', 32, { failed: 16, observed: 15 }),
        later: told('10:20', 18, { failed: 1, observed: 16 }),
        disable: {
          ...told('10:20', 0, { failed: 1, observed: 16 }),
          availability: 'not-detected',
          message: 'Collection is disabled.',
          outcome: 'not-run',
          reason: 'policy-disabled',
          sessions: '<absent>',
        },
        disabled: {
          ...told('10:20', 0, { failed: 1, observed: 16 }),
          message: 'Collection is disabled.',
          outcome: 'not-run',
          reason: 'policy-disabled',
          sessions: '<absent>',
        },
        enable: told('10:35', 14, { failed: 1, observed: 12 }),
        'switched off': {
          ...told('10:40', 0, { disabled: 1, message: SWITCHED_OFF }),
          availability: 'not-detected',
          message: SWITCHED_OFF,
          outcome: 'skipped',
          reason: 'policy-disabled',
        },
        'without logins': told('10:45', 16, { failed: 1, observed: 14 }),
        // There is room for so many letters, and for eight warnings.
        'many logins': {
          ...told('10:50', 16, {
            failed: 35,
            message: upTo(20)
              .map(() => NO_TOKEN)
              .join(' ')
              .slice(0, 512),
            outcome_code: 'unauthenticated',
          }),
          outcome: 'warning',
          warnings: upTo(8).map(() => ({ code: 'pull-request-discovery-unauthenticated', message: NO_TOKEN })),
        },
      },
      id: caseId('what-a-run-says'),
      project: eachSaid,
    },
    {
      // Work reads these facts by themselves, so no report is made for them.
      expected: { revision: 'the same', store: 'the same' },
      id: caseId('no-look-makes-another-report'),
      project: (observation) => reportBetween(observation, 'registry', 'enable'),
    },
    nobodyIsToldASecret('collection.pull-requests'),
  ],
  collects: [`collection.source/${SOURCE}`],
  confidential: Object.values(TOKENS),
  fixture: {
    files: { ...machineFiles, ...CLAUDE_SESSIONS, ...DESKTOP_SESSIONS },
    id: 'collection.pull-requests',
    tools: { gh: readingGithub },
    version: 1,
  },
  id: 'collection.pull-requests',
  perform: async ({ play, remove, write }) => {
    let done = 0;
    const next = async (name: string, action: (sequence: number) => Action, time?: string): Promise<void> => {
      const planned = pass(done);
      done += 1;
      await play(name, action(done), time ?? planned);
    };
    const run = (name: string, sourceId = SOURCE, time?: string) =>
      next(name, (sequence) => asking(sequence, { command: 'run-source', sourceId }), time);
    await run('nothing');
    await next('histories', (sequence) => collecting(sequence, 'claude'));
    await run('registry', DESKTOP);
    await write(FIRST);
    await run('first');
    await write(LATER);
    await remove(NO_LONGER_SHOWN);
    await run('later');
    await next('disable', (sequence) => allowing(sequence, SOURCE, false));
    await run('disabled');
    await next('enable', (sequence) => allowing(sequence, SOURCE, true));
    await write(configuration(configured({ enabled: false })));
    await run('switched off');
    await write(WITHOUT_LOGINS);
    await run('without logins');
    await write(MANY_LOGINS);
    await run('many logins');
  },
  undecided: Object.fromEntries(FOLLOWING.map((action) => [action, LEFT_TO_CHANCE])),
};

const SILENT_SEARCH = { code: 'pull-request-discovery-timeout', message: 'gh discovery timed-out' };
const NO_REASON = 'gh timed out during the follow-up REST read';

/**
 * A `gh` that does not answer. It is told to end after ten seconds, and its login is asked nothing more, unless it only
 * does not say what became of a pull request.
 */
export const collectionPullRequestsTooSlow: Scenario = {
  cases: [
    ...sharedCases('collection.pull-requests-too-slow'),
    {
      expected: {
        asked: {
          asked: {
            gardener: { searched: '--author=@me user-review-requested:@me', seen: '1' },
            null: { secrets: 'gardener gardener nobody nobody' },
          },
          'asked as others': {
            active: { refused: '32', seen: '32' },
            Farmer: { searched: ALL_SEARCHES, seen: '41 42', told: '41' },
            null: { secrets: 'Farmer Farmer of the login in use' },
          },
        },
        found: {
          asked: {
            1: 'timeout: gh timed out',
            2: 'timeout: not attempted: gh timed out',
            '23 of git.example.com': OTHER_HOST,
            ...each([32, 33], 'timeout: not attempted: gh timed out while reading the account token'),
          },
          'asked as others': {
            '23 of git.example.com': OTHER_HOST,
            32: `timeout: ${NO_REASON}`,
            33: `timeout: not attempted: ${NO_REASON}`,
            41: 'observed: Review threads unavailable: gh timeout; Status history unavailable: gh timeout',
            42: 'invalid: gh exited 1 with unexpected output',
          },
        },
        said: {
          asked: {
            ...told('10:05', 5, { failed: 6, message: `${SILENT_SEARCH.message} ${SILENT_SEARCH.message}` }),
            outcome: 'warning',
            warnings: [SILENT_SEARCH, SILENT_SEARCH],
          },
          'asked as others': told('10:10', 5, { failed: 3, observed: 1 }),
        },
      },
      id: 'collection.pull-requests-too-slow/it-is-not-waited-for',
      project: (observation) => ({
        asked: askedIn(observation),
        found: Object.fromEntries(
          ['asked', 'asked as others'].map((action) => [
            action,
            Object.fromEntries(
              Object.entries(foundIn(observation, action)).map(([number, { outcome, outcome_message }]) => [
                number,
                `${outcome}: ${outcome_message}`,
              ]),
            ),
          ]),
        ),
        said: eachSaid(observation),
      }),
    },
    nobodyIsToldASecret('collection.pull-requests-too-slow'),
  ],
  collects: [`collection.source/${SOURCE}`],
  confidential: Object.values(TOKENS),
  fixture: {
    files: { ...machineFiles, ...SLOW },
    id: 'collection.pull-requests-too-slow',
    tools: { gh: slowGithub },
    version: 1,
  },
  id: 'collection.pull-requests-too-slow',
  perform: async ({ play, write }) => {
    await play('histories', collecting(1, 'claude'), pass(0));
    await play('asked', asking(2, { command: 'run-source', sourceId: SOURCE }), pass(1));
    await write(SLOW_AS_OTHERS);
    await play('asked as others', asking(3, { command: 'run-source', sourceId: SOURCE }), pass(2));
  },
};

/** A machine on which `gh` is not installed. */
export const collectionPullRequestsWithoutGh: Scenario = {
  cases: [
    ...sharedCases('collection.pull-requests-without-gh', {
      endings: [{ action: 'asked', ending: 'exited 1', process: 'command' }],
    }),
    {
      expected: {
        found: {},
        said: {
          availability: 'not-detected',
          message: 'The GitHub CLI (gh) was not found on PATH, so pull requests cannot be observed.',
          outcome: 'not-run',
          reason: 'input-missing',
          run: [],
          sessions: '<absent>',
          warnings: [],
        },
      },
      id: 'collection.pull-requests-without-gh/nothing-is-looked-at',
      project: (observation) => ({ found: foundIn(observation, 'asked'), said: saidOf(observation, 'asked') }),
    },
  ],
  collects: [`collection.source/${SOURCE}`],
  fixture: { files: machineFiles, id: 'collection.pull-requests-without-gh', tools: {}, version: 1 },
  id: 'collection.pull-requests-without-gh',
  perform: async ({ play }) => {
    await play('asked', asking(1, { command: 'run-source', sourceId: SOURCE }), pass(0));
  },
};
