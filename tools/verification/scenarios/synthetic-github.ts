import type { JsonValue } from '../digest';
import type { ScriptedAnswer, ToolBehaviour } from '../sandbox/fake-tools';
import type { Fixture } from '../sandbox/fixture';
import { claudeAnswer, claudeFile, claudeLines } from './synthetic-claude';
import { file, session } from './synthetic-desktop';

/** Nobody has these names. Each owner is asked about as another login, or as the one that `gh` uses by itself. */
export const POND = 'synthetic-gardens/pond';
export const BARLEY = 'Synthetic-Fields/barley';
export const APPLES = 'synthetic-orchard/old_apples.js';
/** These have a pull request of the same number as one of the pond: another name of another owner, and its own name there. */
export const REED = 'synthetic-greenhouse/reed';
export const INDOOR = 'synthetic-greenhouse/pond';
/** What `gh` gives of each login. Nobody else may be told, and no program may find it among its arguments. */
export const TOKENS = {
  active: 'synthetic-token-of-the-active-login',
  Farmer: 'synthetic-token-of-farmer',
  gardener: 'synthetic-token-of-gardener',
} as const;

/** So much is read of an answer, and not a byte more. */
const READ = 1024 * 1024;

type Files = Fixture['files'];
type Members = Readonly<Record<string, JsonValue>>;

const CONFIGURATION = '.config/ai-usage/config.json';
const ACCOUNTS: readonly Members[] = [
  { ghUser: 'gardener', host: 'github.com', owner: 'synthetic-gardens' },
  { ghUser: 'Farmer', host: 'github.com', owner: 'synthetic-fields' },
  // The first login of an owner is the one that asks.
  { ghUser: 'nobody', host: 'github.com', owner: 'Synthetic-Gardens' },
  { ghUser: 'gardener', host: 'github.com', owner: 'synthetic-greenhouse' },
];
export const configured = (more: Members = {}): Members => ({ github: { accounts: ACCOUNTS, ...more } });
export const configuration = (members: Members): Files => ({
  [CONFIGURATION]: { content: `${JSON.stringify(members, null, 2)}\n` },
});

const said = (name: string, content: JsonValue | string): Files => ({
  [`<work>/gh/${name}`]: { content: typeof content === 'string' ? content : `${JSON.stringify(content)}\n` },
});

/** What is said of those is kept apart, since their number alone does not tell which one is meant. */
const PLACES: Readonly<Record<string, string>> = { [INDOOR]: 'indoor/', [REED]: 'reed/' };
const placeOf = (repository: string): string => PLACES[repository] ?? '';

/** What GitHub shows of one pull request, in the words of `gh pr view`. It is open, and nothing was said of it. */
export const shown = (repository: string, number: number, more: Members = {}): Files =>
  said(`${placeOf(repository)}${number}.json`, {
    baseRefName: 'main',
    closedAt: null,
    createdAt: '2026-07-10T08:00:00Z',
    headRefName: `feat/number-${number}`,
    isCrossRepository: false,
    isDraft: false,
    mergeStateStatus: 'CLEAN',
    mergeable: 'MERGEABLE',
    mergedAt: null,
    reviewDecision: '',
    state: 'OPEN',
    statusCheckRollup: [],
    title: `About ${number}`,
    updatedAt: '2026-07-14T18:30:00Z',
    url: `https://github.com/${repository}/pull/${number}`,
    ...more,
  });

/** The same with a title whose bytes are no text, with an error beside it, and with blanks that make it so many bytes. */
const spoilt = (files: Files): Files =>
  Object.fromEntries(
    Object.entries(files).map(([place, { content }]) => [
      place,
      {
        content: Buffer.from(content.replace('About', '\u00ff'), 'latin1').toString('base64'),
        encoding: 'base64' as const,
      },
    ]),
  );
const beside = (files: Files, error: string): Files =>
  Object.fromEntries(
    Object.entries(files).map(([place, { content }]) => [
      place,
      { content: JSON.stringify({ ...(JSON.parse(content) as Members), errors: [{ message: error }] }) },
    ]),
  );
const padded = (files: Files, bytes: number): Files =>
  Object.fromEntries(
    Object.entries(files).map(([place, { content }]) => [
      place,
      { content: content + ' '.repeat(bytes - Buffer.byteLength(content)) },
    ]),
  );

interface Listed {
  readonly nodes: readonly JsonValue[];
  /** As many as are listed, unless GitHub has more. */
  readonly totalCount?: number;
}
const connection = ({ nodes, totalCount = nodes.length }: Listed = { nodes: [] }): Members => ({ nodes, totalCount });

interface Detail {
  readonly events?: Listed;
  readonly reviews?: Listed;
  readonly threads?: Listed;
}
/** What GitHub knows of its reviews, its threads and of what became of it, as `gh api graphql` prints it. */
const detail = ({ events, reviews, threads }: Detail): Members => ({
  data: {
    repository: {
      pullRequest: {
        reviewThreads: connection(threads),
        reviews: connection(reviews),
        timelineItems: connection(events),
      },
    },
  },
});
export const known = (number: number, what: Detail = {}, repository = POND): Files =>
  said(`${placeOf(repository)}number=${number}.json`, detail(what));

export const review = (state: string, login: string | null, submittedAt: string | null): Members => ({
  author: login === null ? null : { login },
  state,
  submittedAt,
});
const event = (kind: string, login: string | null, createdAt: string): Members => ({
  __typename: kind,
  actor: login === null ? null : { login },
  createdAt,
});
const threadsOf = (resolved: number, open: number): readonly Members[] => [
  ...Array.from({ length: resolved }, () => ({ isResolved: true })),
  ...Array.from({ length: open }, () => ({ isResolved: false })),
];

const run = (status: string, conclusion: string): Members => ({
  __typename: 'CheckRun',
  completedAt: '2026-07-14T18:20:00Z',
  conclusion,
  detailsUrl: 'https://example.com/run',
  name: 'verify',
  startedAt: '2026-07-14T18:10:00Z',
  status,
  workflowName: 'CI',
});
const context = (state: string): Members => ({
  __typename: 'StatusContext',
  context: 'ci/lint',
  startedAt: '2026-07-14T18:10:00Z',
  state,
  targetUrl: 'https://example.com/status',
});

/** A check of which this is all that is known, beside one that went well: the whole says neither. */
const besideOneThatWent = (status: string, conclusion: string): Members => ({
  statusCheckRollup: [run('COMPLETED', 'SUCCESS'), run(status, conclusion)],
});

export const address = (number: number, repository = POND): string => `https://github.com/${repository}/pull/${number}`;
const listed = (repository: string, number: number, isDraft = false): Members => ({
  isDraft,
  number,
  repository: { name: repository.split('/')[1] ?? '', nameWithOwner: repository },
  title: `About ${number}`,
  updatedAt: '2026-07-14T18:30:00Z',
  url: address(number, repository),
});
/** What one of the three searches of an owner finds, as `gh search prs` prints it. */
export const found = (
  owner: string,
  search: 'asked' | 'mine' | 'team',
  ...those: ReadonlyArray<readonly [repository: string, ...numbers: readonly number[]]>
): Files =>
  said(
    `${owner}/${search}.json`,
    those.flatMap(([repository, ...numbers]) => numbers.map((number) => listed(repository, number))),
  );

/** What the engine adds to the environment of `gh`, what it hands on, and what it keeps for itself. */
const VARIABLES = [
  ...['CLICOLOR', 'GH_HOST', 'GH_NO_UPDATE_NOTIFIER', 'GH_PAGER', 'GH_PROMPT_DISABLED', 'GH_TOKEN', 'NO_COLOR'],
  ...['HOME', 'LANG', 'XDG_CONFIG_HOME'],
  ...['AI_USAGE_HOME', 'TMPDIR', 'TZ'],
];
const told = (answer: ScriptedAnswer): ScriptedAnswer => ({ ...answer, variables: VARIABLES });
/** An error as the server gives it: `gh` prints it, and ends with 1. */
const refused = (number: number, body: JsonValue | string, code = 1): ScriptedAnswer =>
  told({
    asked: ['api', `repos/${POND}/pulls/${number}`],
    code,
    stderr: 'gh: refused\n',
    stdout: typeof body === 'string' ? body : JSON.stringify(body),
  });
const about = (status: string): Members => ({ documentation_url: 'https://example.com', message: 'Refused', status });

/** It tells what the files say, each login for itself. There is a file for each way in which it fails. */
export const readingGithub: ToolBehaviour = {
  answers: [
    told({ asked: ['auth', 'token', '--user', 'gardener'], code: 1, stdoutOf: '/work/gh/signed-out' }),
    told({ asked: ['auth', 'token', '--user', 'gardener'], stdout: `${TOKENS.gardener}\n` }),
    told({ asked: ['auth', 'token', '--user', 'Farmer'], stdout: `${TOKENS.Farmer}\n` }),
    told({ asked: ['auth', 'token', '--user'], code: 1, stderr: 'no oauth token found\n' }),
    told({ asked: ['auth', 'token', '--hostname'], code: 1, stdoutOf: '/work/gh/nobody' }),
    told({ asked: ['auth', 'token', '--hostname'], stdout: `${TOKENS.active}\n` }),
    told({ asked: ['search', 'prs'], code: 1, stdoutOf: '/work/gh/<argument after --owner>/failed.json' }),
    told({ asked: ['--author=@me'], stdoutOf: '/work/gh/<argument after --owner>/mine.json' }),
    told({ asked: ['user-review-requested:@me'], stdoutOf: '/work/gh/<argument after --owner>/asked.json' }),
    told({ asked: ['--review-requested=@me'], stdoutOf: '/work/gh/<argument after --owner>/team.json' }),
    told({ asked: ['search', 'prs'], stdout: '[]\n' }),
    // Nobody can be reached, or the login is one that GitHub no longer takes.
    told({ asked: ['pr', 'view'], code: 1, stdoutOf: '/work/gh/offline' }),
    told({ asked: ['api', 'graphql'], code: 1, stdoutOf: '/work/gh/offline' }),
    told({ asked: ['api'], code: 1, stdoutOf: '/work/gh/offline' }),
    told({ asked: ['view', '32'], code: 4, stdoutOf: '/work/gh/rejected' }),
    told({ asked: ['pr', 'view'], code: 1, stdoutOf: '/work/gh/rejected' }),
    told({ asked: ['api'], code: 1, stdoutOf: '/work/gh/rejected.json' }),
    told({ asked: ['view', '17'], code: 2, stdout: 'No default remote repository\n' }),
    // Something ends it before it is done.
    told({ asked: ['view', '10'], endsBy: 'SIGTERM', stdout: '{' }),
    told({ asked: ['view', '12'], code: 2 }),
    told({ asked: ['--repo', REED], stdoutOf: '/work/gh/reed/<argument after view>.json' }),
    told({ asked: ['--repo', INDOOR], stdoutOf: '/work/gh/indoor/<argument after view>.json' }),
    ...[REED, INDOOR].map((repository) => {
      const [owner, name] = repository.split('/');
      return told({
        asked: [`owner=${owner}`, '-f', `name=${name}`],
        stdoutOf: `/work/gh/${placeOf(repository)}<argument after -F>.json`,
      });
    }),
    told({ asked: ['pr', 'view'], stdoutOf: '/work/gh/<argument after view>.json' }),
    told({ asked: ['pr', 'view'], code: 1, stderr: 'GraphQL: Could not resolve to a PullRequest\n' }),
    told({ asked: ['api', 'graphql'], stdoutOf: '/work/gh/<argument after -F>.json' }),
    // It gives a part of it beside the error.
    told({
      asked: ['api', 'graphql'],
      code: 1,
      stdout: JSON.stringify({ ...detail({ threads: { nodes: threadsOf(0, 1) } }), errors: [{ message: 'Late' }] }),
    }),
    refused(7, about('429')),
    refused(12, about('403')),
    refused(13, about('502')),
    refused(14, { message: 'Refused' }),
    refused(15, '<html>'),
    refused(16, { number: 16 }, 0),
    told({ asked: ['api'], code: 1, stderr: 'gh: Not Found (HTTP 404)\n', stdout: JSON.stringify(about('404')) }),
  ],
  kind: 'script',
};

/** Two weeks before the first look, to the millisecond. What was worked on before is not asked about. */
export const TWO_WEEKS = Date.UTC(2026, 6, 1, 10, 15);

/** A Session of Claude Code whose transcript names these pull requests by their addresses. */
export const linking = (id: string, at: string, addresses: readonly string[]): Files => {
  const call = { at, id: `call-of-${id}`, usage: { input: 100, output: 10 } };
  const links = addresses.map((prUrl) => ({ prUrl, sessionId: id, timestamp: at, type: 'pr-link' }));
  return claudeFile(`${id}.jsonl`, claudeLines([claudeAnswer(id, call), ...links]), at);
};

/** Numbers of pull requests that nobody can look at, each for another reason. */
export const FAILING = [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20];

const linkingId = (number: number): string => `80000000-0000-4000-8000-00000000000${number}`;
export const CLAUDE_SESSIONS: Files = {
  ...linking(linkingId(1), '2026-07-14T09:01:07.123Z', [
    address(31),
    address(31, REED),
    // One of Desktop, whose owner somebody wrote in another way.
    address(21, 'Synthetic-Gardens/Pond'),
    address(32, APPLES),
    // None of these is the address of a pull request.
    `http://github.com/${POND}/pull/34`,
    `${address(35)}?tab=files`,
    `${address(36)}/files`,
  ]),
  ...linking(linkingId(2), new Date(TWO_WEEKS).toISOString(), [
    ...FAILING.map((number) => address(number)),
    address(28),
  ]),
  ...linking(linkingId(3), new Date(TWO_WEEKS - 1).toISOString(), [address(33)]),
};

const linked = (prNumber: number, own: boolean, host = 'github.com', repo = POND): Members => ({
  host,
  own,
  prNumber,
  repo,
  state: 'OPEN',
});
export const DESKTOP_SESSIONS: Files = {
  // Somebody put it away, and still waits for what it made.
  ...file(
    session('merging', {
      isArchived: true,
      prs: [
        linked(21, true),
        linked(22, false),
        linked(22, false, 'github.com', REED),
        linked(24, true),
        linked(31, false, 'git.example.com'),
      ],
    }),
    10,
  ),
  // Nobody else names the second one, which GitHub does not know.
  ...file(session('closing', { lastActivityAt: TWO_WEEKS, prs: [linked(24, true), linked(26, false)] }), 1),
  ...file(session('older', { lastActivityAt: TWO_WEEKS - 1, prs: [linked(25, true)] }), 1),
};

/** A title is cut after so many units of JavaScript, of which the last letter has two. The first one has two bytes. */
const LONG_TITLE = `é${'t'.repeat(254)}\u{1f331} and more`;

/** As many reviews and other events as are asked for, and not one more: 80 things that happened, one a second. */
const secondOf = (index: number): string => `2026-07-11T08:00:${10 + index}Z`;
const MANY_REVIEWS = Array.from({ length: 50 }, (_, index) =>
  review('CHANGES_REQUESTED', index === 0 ? null : 'first-reviewer', secondOf(index)),
);
const MANY_EVENTS = Array.from({ length: 30 }, (_, index) =>
  event(index % 2 === 0 ? 'ClosedEvent' : 'ReopenedEvent', 'gardener', secondOf(index)),
);

export const FIRST: Files = {
  ...configuration(configured()),
  // The best one comes first, whatever its number.
  ...found('synthetic-gardens', 'mine', [POND, 2], [REED, 1], [INDOOR, 1], [POND, 1, 6]),
  ...found('synthetic-gardens', 'asked', [POND, 3]),
  // Whoever is asked by name is in the search for the team too.
  ...found('synthetic-gardens', 'team', [POND, 3, 4]),
  ...found('synthetic-fields', 'mine', [BARLEY, 41]),
  ...shown(POND, 1, {
    headRefName: 'feat/total',
    reviewDecision: 'APPROVED',
    statusCheckRollup: [...['SUCCESS', 'SKIPPED', 'NEUTRAL'].map((how) => run('COMPLETED', how)), context('SUCCESS')],
    title: LONG_TITLE,
  }),
  ...known(1, {
    events: { nodes: [event('ReadyForReviewEvent', 'gardener', '2026-07-11T08:00:00Z')] },
    reviews: {
      nodes: [
        review('CHANGES_REQUESTED', 'first-reviewer', '2026-07-12T08:00:00Z'),
        review('APPROVED', 'second-reviewer', '2026-07-13T08:00:00Z'),
      ],
    },
    threads: { nodes: threadsOf(1, 2) },
  }),
  // A draft from a fork, whose checks go on.
  ...shown(POND, 2, {
    isCrossRepository: true,
    isDraft: true,
    mergeStateStatus: 'DRAFT',
    mergeable: 'UNKNOWN',
    statusCheckRollup: [run('COMPLETED', 'SUCCESS'), run('IN_PROGRESS', '')],
  }),
  ...known(2, {
    events: { nodes: [event('ConvertToDraftEvent', null, '2026-07-11T08:00:00Z')] },
    // GitHub says that there is one more than it gives.
    threads: { nodes: threadsOf(1, 1), totalCount: 3 },
  }),
  // More than GitHub gives at once.
  ...shown(POND, 3, {
    mergeStateStatus: 'BLOCKED',
    reviewDecision: 'CHANGES_REQUESTED',
    statusCheckRollup: [run('IN_PROGRESS', ''), context('FAILURE')],
  }),
  ...known(3, {
    events: { nodes: MANY_EVENTS, totalCount: 31 },
    threads: { nodes: threadsOf(100, 0), totalCount: 101 },
  }),
  // GitHub does not say what became of it. After fifty checks that went well there is one that did not.
  ...shown(POND, 4, {
    mergeStateStatus: 'DIRTY',
    mergeable: 'CONFLICTING',
    reviewDecision: 'REVIEW_REQUIRED',
    statusCheckRollup: [...Array.from({ length: 50 }, () => run('COMPLETED', 'SUCCESS')), run('COMPLETED', 'FAILURE')],
  }),
  // From a fork, and no draft. It has as many threads as GitHub gives at once, more reviews than that, no commit that
  // anything could check, and a title as long as one may be.
  ...shown(POND, 6, {
    isCrossRepository: true,
    mergeStateStatus: 'BEHIND',
    statusCheckRollup: null,
    title: 't'.repeat(256),
  }),
  ...known(6, {
    reviews: { nodes: MANY_REVIEWS, totalCount: 51 },
    threads: { nodes: threadsOf(0, 100) },
  }),
  // The same number as one of the pond, in two repositories of the second owner of that login.
  ...shown(REED, 1, besideOneThatWent('COMPLETED', 'ACTION_REQUIRED')),
  ...known(1, { events: { nodes: MANY_EVENTS }, reviews: { nodes: MANY_REVIEWS } }, REED),
  ...shown(INDOOR, 1),
  ...known(1, { threads: { nodes: threadsOf(0, 3) } }, INDOOR),
  // Two that Sessions name beside those of the pond that have these numbers. Nobody merged the first one.
  ...shown(REED, 22, besideOneThatWent('COMPLETED', 'STARTUP_FAILURE')),
  ...known(22, {}, REED),
  ...shown(REED, 31, besideOneThatWent('COMPLETED', 'STALE')),
  ...known(31, {}, REED),
  // Words that say neither that it failed nor that it goes on, and others that nobody knows yet.
  ...shown(BARLEY, 41, {
    closedAt: '',
    updatedAt: '2026-07-14T20:30:00.250+02:00',
    mergeStateStatus: 'SOON',
    reviewDecision: 'LATER',
    statusCheckRollup: [
      ...['ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE', ''].map((how) => run('COMPLETED', how)),
      run('REQUESTED', ''),
      context('SUCCESS'),
    ],
  }),
  // A review without a date spoils what became of it, and leaves its threads.
  ...known(41, {
    reviews: { nodes: [review('APPROVED', 'first-reviewer', null)] },
    threads: { nodes: threadsOf(0, 1) },
  }),
  ...shown(POND, 21, {
    closedAt: '2026-07-14T18:00:00Z',
    mergeStateStatus: 'UNKNOWN',
    mergeable: 'UNKNOWN',
    mergedAt: '2026-07-14T18:00:00Z',
    reviewDecision: 'APPROVED',
    state: 'MERGED',
    statusCheckRollup: [run('COMPLETED', 'CANCELLED')],
  }),
  // It has a thread that nobody closed. Once it is merged nobody has to.
  ...known(21, { threads: { nodes: threadsOf(0, 1) } }),
  ...shown(POND, 22, {
    closedAt: '2026-07-14T18:00:00Z',
    mergedAt: '2026-07-14T18:00:00Z',
    state: 'MERGED',
    statusCheckRollup: [run('COMPLETED', 'TIMED_OUT')],
  }),
  // A draft that somebody closed is still one.
  ...shown(POND, 24, {
    closedAt: '2026-07-14T18:00:00Z',
    isDraft: true,
    state: 'CLOSED',
    statusCheckRollup: [context('ERROR'), context('SUCCESS')],
  }),
  ...known(24, { events: { nodes: [event('ClosedEvent', 'gardener', '2026-07-14T18:00:00Z')] } }),
  ...shown(POND, 31, {
    mergeStateStatus: 'UNSTABLE',
    statusCheckRollup: [run('COMPLETED', 'ACTION_REQUIRED'), context('PENDING')],
  }),
  // Two things at one moment, which GitHub gives in two lists.
  ...known(31, {
    events: { nodes: [event('ReadyForReviewEvent', 'gardener', '2026-07-12T08:00:00Z')] },
    reviews: {
      nodes: [
        review('CHANGES_REQUESTED', 'second-reviewer', '2026-07-12T08:00:00Z'),
        review('APPROVED', 'third-reviewer', '2026-07-12T08:00:00Z'),
        review('APPROVED', 'first-reviewer', '2026-07-12T08:00:00Z'),
      ],
    },
  }),
  // A word that nobody knows, and a title that is no text.
  ...shown(POND, 8, { mergeable: 'LATER' }),
  ...spoilt(shown(POND, 9)),
  // It moved to another repository, and GitHub follows it there.
  ...shown('synthetic-gardens/lake', 18),
  ...shown(POND, 20, { state: 'QUEUED' }),
  // As long as an answer may be. What became of it is told beside an error, by a `gh` that ends as if all was well.
  ...padded(
    shown(POND, 28, { closedAt: 'yesterday', createdAt: 'last week', statusCheckRollup: [run('QUEUED', '')] }),
    READ,
  ),
  ...beside(known(28, { threads: { nodes: threadsOf(0, 1) } }), 'Late'),
  // Longer by one byte, and not by one letter.
  ...padded(shown(POND, 19, { title: 'Über 19' }), READ + 1),
};

/**
 * Three are merged now, and of one of these GitHub still does not say what became of it. Another one is no longer shown.
 * Each login finds one more, and the one of the login in use is shown to it: the newest of the followed ones is asked
 * about first, and which of those that were found together comes before the others is left to chance.
 */
export const LATER: Files = {
  // Nothing is said any more of what became of one of the merged ones, and of another one there is more than is read.
  ...known(1),
  ...known(1, { events: { nodes: MANY_EVENTS }, reviews: { nodes: MANY_REVIEWS, totalCount: 51 } }, REED),
  ...Object.assign(
    {},
    ...[REED, INDOOR].map((repository) =>
      shown(repository, 1, {
        closedAt: '2026-07-15T10:18:00Z',
        mergedAt: '2026-07-15T10:18:00Z',
        state: 'MERGED',
      }),
    ),
  ),
  ...found('synthetic-gardens', 'mine', [POND, 5]),
  ...found('synthetic-fields', 'mine', [BARLEY, 42]),
  ...found('synthetic-gardens', 'team'),
  ...found('synthetic-gardens', 'asked'),
  ...shown(POND, 1, {
    closedAt: '2026-07-15T10:18:00Z',
    mergedAt: '2026-07-15T10:18:00Z',
    state: 'MERGED',
  }),
  ...shown(POND, 4, {
    closedAt: '2026-07-15T10:18:00Z',
    mergedAt: '2026-07-15T10:18:00Z',
    state: 'MERGED',
  }),
  // It may be opened again.
  ...shown(POND, 3, { closedAt: '2026-07-15T10:18:00Z', state: 'CLOSED' }),
  // More became of it than is read, and that is enough to let it go.
  ...known(22, { reviews: { nodes: MANY_REVIEWS, totalCount: 51 } }),
  ...shown(POND, 5, { statusCheckRollup: [run('WAITING', ''), run('COMPLETED', 'SUCCESS')] }),
  ...known(5),
  ...shown(BARLEY, 42, { mergeStateStatus: 'HAS_HOOKS', statusCheckRollup: [context('EXPECTED')] }),
  ...known(42),
  ...shown(APPLES, 32, besideOneThatWent('COMPLETED', '')),
  ...known(32),
};
export const NO_LONGER_SHOWN = ['<work>/gh/2.json'];

/** Nobody named a login. The one in use has pull requests of its own, and is asked for a review of a draft. */
export const WITHOUT_LOGINS: Files = {
  ...configuration({}),
  ...said('mine.json', [listed(APPLES, 34)]),
  ...said('asked.json', [listed(APPLES, 35, true)]),
  ...shown(APPLES, 34, { isCrossRepository: null, mergeStateStatus: null, mergeable: null, reviewDecision: null }),
  ...known(34),
  ...shown(APPLES, 35, { ...besideOneThatWent('REQUESTED', ''), isDraft: true, mergeStateStatus: 'DRAFT' }),
  ...known(35),
  // The one that was closed is open again.
  ...shown(POND, 3),
};
/** More logins without a token than there is room for in what is said of a run, and none is in use. */
export const MANY_LOGINS: Files = {
  ...configuration({
    github: {
      accounts: Array.from({ length: 20 }, (_, index) => ({
        ghUser: `nobody-${index}`,
        host: 'github.com',
        owner: `synthetic-owner-${index}`,
      })),
    },
  }),
  ...said('nobody', ''),
};
export const SIGNED_OUT: Files = said('signed-out', '');
export const REJECTED: Files = {
  // It tells people why, and nothing else.
  ...said('synthetic-gardens/failed.json', ''),
  ...said('synthetic-fields/mine.json', [listed(BARLEY, 43)]),
  ...said('synthetic-fields/asked.json', [listed(BARLEY, 45), { ...listed(BARLEY, 44), url: address(44) }]),
  ...said('rejected', ''),
  ...said('rejected.json', about('401')),
};
export const NO_LONGER_SIGNED_OUT = ['<work>/gh/signed-out'];

const upTo = (first: number, count: number): readonly number[] =>
  Array.from({ length: count }, (_, index) => first + index);

/** With those that are followed more than are looked at in one run. Those of Desktop come before those of the report. */
export const MANY_SESSIONS: Files = {
  // The one behind the other has the same login.
  ...linking(linkingId(1), '2026-07-14T09:01:07.123Z', [address(32, APPLES), address(34, APPLES)]),
  ...linking(
    linkingId(2),
    '2026-07-14T09:00:07.123Z',
    upTo(80, 20).map((number) => address(number)),
  ),
  ...file(
    session('many', {
      prs: [linked(23, false, 'git.example.com'), ...upTo(60, 20).map((number) => linked(number, false))],
    }),
    10,
  ),
};
/** Nobody can be reached, though a search gives as many as it can. There is no place for these. */
export const OFFLINE: Files = {
  ...found('synthetic-gardens', 'mine', [POND, ...upTo(100, 50)]),
  ...found('synthetic-gardens', 'asked', [POND, 3]),
  ...found('synthetic-fields', 'mine'),
  ...found('synthetic-fields', 'asked'),
  ...said('offline', ''),
};
export const NO_LONGER_REJECTED = ['<work>/gh/synthetic-gardens/failed.json'];
export const NO_LONGER_OFFLINE = ['<work>/gh/offline'];
/** From then on every login is taken again. */
export const ANSWERING_AGAIN = [...NO_LONGER_OFFLINE, '<work>/gh/rejected', '<work>/gh/rejected.json'];

/** Pull requests of an owner that has this login. Somebody worked on two of the first owner. */
const slowly = (ghUser: string, repository: string): Members => ({
  ghUser,
  host: 'github.com',
  owner: repository.split('/')[0] ?? '',
});
export const SLOW: Files = {
  ...configuration({ github: { accounts: [slowly('nobody', APPLES), slowly('gardener', POND)] } }),
  ...linking(linkingId(1), '2026-07-14T09:01:07.123Z', [
    address(32, APPLES),
    address(33, APPLES),
    `https://git.example.com/${POND}/pull/23`,
  ]),
  ...found('synthetic-gardens', 'mine', [POND, 1, 2]),
  ...shown(POND, 1),
};
/** Those of the first owner are asked about as the login in use from now on, and the second owner is another one. */
export const SLOW_AS_OTHERS: Files = {
  ...configuration({ github: { accounts: [slowly('Farmer', BARLEY)] } }),
  ...found('Synthetic-Fields', 'mine', [BARLEY, 41, 42]),
  ...found('Synthetic-Fields', 'asked'),
  ...found('Synthetic-Fields', 'team'),
  ...shown(BARLEY, 41),
};
/**
 * It never gives the token of one login. It says too late what the second search of another one finds, and what the first
 * pull request of that one looks like. Later it says neither why it does not show a pull request nor what became of
 * another one.
 */
export const slowGithub: ToolBehaviour = {
  answers: [
    told({ asked: ['auth', 'token', '--user', 'nobody'], stays: true }),
    told({ asked: ['auth', 'token', '--user', 'gardener'], stdout: `${TOKENS.gardener}\n` }),
    told({ asked: ['auth', 'token', '--user', 'Farmer'], stdout: `${TOKENS.Farmer}\n` }),
    told({ asked: ['auth', 'token'], stdout: `${TOKENS.active}\n` }),
    told({ asked: ['--author=@me'], stdoutOf: '/work/gh/<argument after --owner>/mine.json' }),
    // It takes its time, and is waited for.
    told({
      afterMs: 3500,
      asked: ['user-review-requested:@me'],
      stdoutOf: '/work/gh/<argument after --owner>/asked.json',
    }),
    told({ asked: ['--review-requested=@me'], stdoutOf: '/work/gh/<argument after --owner>/team.json' }),
    // Far from the ten seconds on both sides, as a busy machine starts a program late and looks late at the clock.
    told({ afterMs: 15_000, asked: ['search', 'prs'], stdout: '[]\n' }),
    told({ afterMs: 15_000, asked: ['view', '1'], stdoutOf: '/work/gh/1.json' }),
    told({ asked: ['view', '32'], code: 1 }),
    told({ afterMs: 3500, asked: ['view', '41'], stdoutOf: '/work/gh/41.json' }),
    told({ asked: ['view', '42'], code: 1, stdout: 'No default remote repository\n' }),
    told({ asked: ['pr', 'view'], stays: true, stdout: '{' }),
    told({ asked: ['api'], stays: true, stdout: '{' }),
  ],
  kind: 'script',
};
