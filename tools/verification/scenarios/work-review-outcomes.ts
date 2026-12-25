import type { JsonValue } from '../digest';
import { type Observation, valueAt } from '../replay/action';
import { BEGUN } from '../replay/begun-reviews';
import type { Scenario } from '../replay/replay';
import type { Fixture } from '../sandbox/fixture';
import { besideEngine, leftToChance, page, pageAnswer } from './delegations';
import { listIn, pick, type Row } from './projections';
import {
  attemptsIn,
  attemptsOn,
  hasEnded,
  instant,
  isRunning,
  outcomeOf,
  prepareReviews,
  reviewersAmong,
  reviewFixture,
  SESSION,
  start,
  starting,
  stopping,
  transcript,
} from './review-attempts';
import { checkoutsNamed, gitWith, HEAD, PARENT, SLOW_CHECKOUT, TREE } from './reviews';
import { sharedCases } from './shared-cases';
import { stepsOf } from './step-results';
import {
  clientOf,
  helpFile,
  lines,
  RESULT,
  REVIEW_SESSION,
  reviewerSettingsFor,
  SAID_MS,
  STARTED,
} from './synthetic-reviewer';
import { LEFT_BY_AN_ENGINE } from './work-review-interruptions';

const OTHER_PARENT = 'd'.repeat(40);
/** What Git names the state before a first commit. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

const sessionNamed = (last: number) =>
  ({
    harness: 'claude',
    sourceSessionId: `40000000-0000-4000-8000-0000000001${String(last).padStart(2, '0')}`,
  }) as const;
const TARGET = {
  /** Its reviewer answers with nothing but blanks, and says neither how long it took nor in how many turns. */
  blank: sessionNamed(12),
  /** Its reviewer says more than anybody reads. */
  endless: sessionNamed(7),
  /** Its commit is the first one, with more bytes than a reviewer is handed. */
  first: sessionNamed(1),
  /** It worked in a directory of the checkout whose review goes on. */
  inside: sessionNamed(2),
  /** Its commit changes more files than are listed, in more lines than a reviewer is handed. */
  many: sessionNamed(3),
  /** Its commit has two parents, and the files are no longer what it made of them. */
  merged: sessionNamed(4),
  /** Its reviewer has said nothing yet when its engine is killed. */
  mute: sessionNamed(13),
  nothing: sessionNamed(5),
  pictures: sessionNamed(6),
  /** The name of its checkout begins like that of one that may be reviewed. */
  similar: sessionNamed(8),
  /** Nothing was ever committed in its checkout. */
  unborn: sessionNamed(14),
  unreadable: sessionNamed(9),
  /** Its review goes on as well. */
  waiting: sessionNamed(11),
  /** Claude Desktop knows that it worked in another checkout than the one it was started in. Its reviewer says nothing. */
  worktree: sessionNamed(10),
  /** Git fails there when it is asked for the patch. */
  withoutPatch: sessionNamed(15),
  /** And there, when it is asked for the files that are not committed. */
  withoutStatus: sessionNamed(16),
} as const;

const changed = (name: string, added: readonly string[], removed: readonly string[] = []): string =>
  [
    `diff --git a/${name} b/${name}`,
    'index 1111111..2222222 100644',
    `--- a/${name}`,
    `+++ b/${name}`,
    `@@ -1,${removed.length} +1,${added.length} @@`,
    ...removed.map((line) => `-${line}`),
    ...added.map((line) => `+${line}`),
    '',
  ].join('\n');

const MERGED_PATCH = `diff --git a/src/sum.ts b/src/total.ts
similarity index 90%
rename from src/sum.ts
rename to src/total.ts
index 1111111..2222222 100644
--- a/src/sum.ts
+++ b/src/total.ts
@@ -1,2 +1,3 @@
--- the total
-export const total = 0;
+++ the total
+export const total = 1;
+export const count = 1;
diff --git a/src/old.ts b/src/old.ts
deleted file mode 100644
index 1111111..0000000
--- a/src/old.ts
+++ /dev/null
@@ -1 +0,0 @@
-export const old = 0;
diff --git "a/src/caf\\303\\251.ts" "b/src/caf\\303\\251.ts"
new file mode 100644
index 0000000..2222222
--- /dev/null
+++ "b/src/caf\\303\\251.ts"
@@ -0,0 +1 @@
+export const cup = 1;
diff --git a/src/total.png b/src/total.png
index 1111111..2222222 100644
Binary files a/src/total.png and b/src/total.png differ
`;

const PICTURES_PATCH = `diff --git a/src/total.png b/src/total.png
index 1111111..2222222 100644
Binary files a/src/total.png and b/src/total.png differ
`;

const numbered = (count: number, line: (index: number) => string): string[] =>
  Array.from({ length: count }, (_, index) => line(index));
/** 40 lines of 4 KiB each, which is more than there is room for, and a file after them. */
const FIRST_PATCH = [
  changed(
    'src/long.ts',
    numbered(40, (index) => String(index).padEnd(2047, 'é')),
  ),
  changed('src/last.ts', ['export const last = 1;']),
].join('');
/** 70 files of 35 lines each. */
const MANY_PATCH = numbered(70, (index) =>
  changed(
    `src/file-${index}.ts`,
    numbered(30, (line) => `export const total${line} = ${index};`),
  ),
).join('');

const commitOn = (...parents: readonly string[]): string =>
  [
    `tree ${TREE}`,
    ...parents.map((parent) => `parent ${parent}`),
    'author Synthetic <synthetic@example.invalid> 1784000000 +0000',
    'committer Synthetic <synthetic@example.invalid> 1784000000 +0000',
    '',
    'Change the total',
    '',
  ].join('\n');

/** What Git says in one checkout alone. */
const inCheckout = (name: string, answers: Readonly<Record<string, string>>): Fixture['files'] =>
  Object.fromEntries(
    Object.entries(answers).map(([answer, content]) => [`<work>/git/work/${name}/${answer}`, { content }]),
  );
const committed = (name: string, patch: string, ...parents: readonly string[]): Fixture['files'] =>
  inCheckout(name, { commit: commitOn(...parents), parents: `${[HEAD, ...parents].join(' ')}\n`, patch });

const ownAnswer = (...asked: readonly string[]) => ({
  asked,
  stdoutOf: `/work/git<directory>/${(asked.at(-1) ?? '').replace('--', '')}`,
});
/** It fails in the checkouts that have a file of this name. */
const failing = (...asked: readonly string[]) =>
  ({ asked, code: 128, stderr: 'fatal: synthetic\n', stdoutOf: '/work/git<directory>/fails' }) as const;
const git = gitWith(
  ownAnswer('rev-parse', '--show-toplevel'),
  { asked: ['--end-of-options', 'HEAD^{commit}'], stdoutOf: '/work/git<directory>/head' },
  ownAnswer('rev-list', '--parents'),
  ownAnswer('cat-file', 'commit'),
  { asked: ['diff-tree'], stdoutOf: '/work/git<directory>/patch' },
  { asked: ['status', '--porcelain=v1'], stdoutOf: '/work/git<directory>/status' },
  failing('diff-tree'),
  failing('status', '--porcelain=v1'),
);

/** What the reviewers say on their way, and what they complain about. Neither is an answer. */
const THOUGHT = 'Synthetic thought before the answer';
const MUTTERED = 'Synthetic complaint of the reviewer';
const THINKING: JsonValue = { message: { content: [{ text: THOUGHT, type: 'text' }] }, type: 'assistant' };
const speaking = { afterMs: 1000, stderr: `${MUTTERED}\n` } as const;
/** An end that is told without its length and its turns. */
const { duration_ms: _length, num_turns: _turns, ...BARE_RESULT } = RESULT;
/** What each of them says is in a file for a client that ends well, or in one for a client that does not. */
const claude = clientOf(
  { ...speaking, code: 1, stdoutOf: '/work/claude<directory>/failed.jsonl' },
  { ...speaking, stdoutOf: '/work/claude<directory>/review.jsonl' },
  { ...speaking, stays: true, stdoutOf: '/work/claude<directory>/unended.jsonl' },
  { ...speaking, stays: true, stdout: lines(STARTED) },
);

/** Longer than what is kept of it: letters of two bytes, one that JSON spells as two, and one that is none. */
const LONG_REVIEW = `é😀\u0007${'é'.repeat(4200)}`;
const KEPT = 4000;
/** A program that reads 64 KiB at a time, or a part of that, has half a letter at the end of one such piece. */
const IN_THE_MIDDLE = 64 * 1024 - 4001;
const longAnswer = (): string => {
  const answer = JSON.stringify({ ...RESULT, result: LONG_REVIEW });
  return `${'Warning: '.padEnd(IN_THE_MIDDLE - answer.indexOf('é') - 2, '.')}\n\n${answer}`;
};
/** More than is read of any answer, and than a pipe holds beside that. */
const ENDLESS = `${'x'.repeat(1023)}\n`.repeat(3 * 1024);

const answered = (name: string, content: string, file = 'review'): Fixture['files'] => ({
  [`<work>/claude/work/${name}/${file}.jsonl`]: { content },
});

const DESKTOP = {
  cliSessionId: TARGET.worktree.sourceSessionId,
  createdAt: Date.parse('2026-07-15T09:00:00.000Z'),
  cwd: '/work/before',
  isArchived: false,
  lastActivityAt: Date.parse('2026-07-15T09:30:00.000Z'),
  originCwd: '/work/before',
  sessionId: 'local_worktree',
  title: 'Change the total elsewhere',
  worktreePath: '/work/worktree',
};

const CHECKOUTS = [
  'blank',
  'endless',
  'first',
  'many',
  'merged',
  'mute',
  'nothing',
  'pictures',
  'unborn',
  'unreadable',
  'waiting',
  'withoutPatch',
  'withoutStatus',
  'worktree',
] as const;
/** Every session is one of a directory of its name, but for those that say otherwise. */
const PLACES: Readonly<Record<string, string>> = { inside: 'slow/part', similar: 'slow-other', worktree: 'before' };

const FILES: Fixture['files'] = {
  ...checkoutsNamed(...CHECKOUTS, 'slow-other'),
  ...Object.assign(
    {},
    ...Object.entries(TARGET).map(([name, { sourceSessionId }]) => transcript(sourceSessionId, PLACES[name] ?? name)),
  ),
  '.config/Claude/claude-code-sessions/account/organization/local_worktree.json': {
    content: JSON.stringify(DESKTOP),
    modifiedAt: '2026-07-15T09:30:00.000Z',
  },
  // What the reviewer of one of them wrote of its own Session.
  ...transcript(REVIEW_SESSION, 'merged'),
  '<work>/slow/part/total.ts': { content: 'export const total = 1;\n' },
  ...inCheckout('slow/part', { 'show-toplevel': `${SLOW_CHECKOUT}\n` }),
  ...committed('merged', MERGED_PATCH, PARENT, OTHER_PARENT),
  ...inCheckout('merged', { status: ' M src/total.ts\0' }),
  ...committed('first', FIRST_PATCH),
  ...committed('many', MANY_PATCH, PARENT),
  ...committed('nothing', '', PARENT),
  ...committed('pictures', PICTURES_PATCH, PARENT),
  ...committed('unreadable', changed('src/total.ts', ['export const total = "\0";']), PARENT),
  ...inCheckout('unborn', { head: '' }),
  ...inCheckout('withoutPatch', { fails: '', status: '' }),
  ...inCheckout('withoutStatus', { fails: '', patch: changed('src/total.ts', ['export const total = 1;']) }),
  // Neither the beginning is said nor the last line ended, one line is none of its own and one is empty.
  ...answered('merged', longAnswer()),
  ...answered('blank', lines(STARTED, THINKING, [], { ...BARE_RESULT, result: ' \n' })),
  ...answered('endless', `${lines(STARTED)}${ENDLESS}`),
  ...answered(
    'first',
    lines(STARTED, { ...RESULT, is_error: true, num_turns: 8, result: 'It broke.', subtype: 'error_max_turns' }),
    'failed',
  ),
  ...answered(
    'many',
    lines({ ...STARTED, model: 'another-model' }, THINKING, { ...RESULT, result: 'The total is right.' }),
    'failed',
  ),
  ...answered('mute', '', 'unended'),
  ...answered('worktree', lines(STARTED, THINKING)),
};

/** How each of those that come to an end by themselves ends. */
const ENDS = {
  blank: 'finished',
  endless: 'failed',
  first: 'failed',
  many: 'failed',
  merged: 'finished',
  worktree: 'failed',
} as const;
type Ended = keyof typeof ENDS;
const oneAfterTheOther = Object.fromEntries(
  (Object.keys(ENDS) as Ended[]).flatMap((name) => [
    [`${name} started`, start(TARGET[name])],
    [name, hasEnded(TARGET[name], ENDS[name])],
  ]),
);
/** There is nothing to start a reviewer for. */
const UNREVIEWABLE = ['nothing', 'pictures', 'unreadable', 'withoutPatch', 'withoutStatus'] as const;

const latest = (observation: Observation, step: string): Row => attemptsIn(observation, 'reviewed', step)[0] ?? {};
const at = (review: Row, ...keys: readonly (number | string)[]): JsonValue => valueAt(review, keys) ?? null;

const endOf = (review: Row): JsonValue => [
  at(review, 'state'),
  at(review, 'resultKind'),
  at(review, 'failureReason'),
  at(review, 'nativeSessionId') === REVIEW_SESSION,
  at(review, 'numTurns'),
  at(review, 'durationMs'),
];
/** Its reviewer did not say how long it took. */
const MEASURED = { measuredBy: 'the application' };

const SCOPE = ['base', 'baseSha', 'fileCount', 'includedLines', 'parentCount', 'patchLines', 'truncated'];
const scopeOf = (review: Row): JsonValue => {
  const coverages = listIn(review, ['scope', 'files']).map(({ coverage }) => String(coverage));
  return {
    ...pick((at(review, 'scope') ?? {}) as Row, [...SCOPE, 'workingTreeDirty']),
    files: Object.fromEntries(
      [...new Set(coverages)].map((coverage) => [coverage, coverages.filter((one) => one === coverage).length]),
    ),
  };
};

const COMMITTED = {
  base: 'first-parent',
  baseSha: PARENT,
  parentCount: 1,
  truncated: true,
  workingTreeDirty: false,
};
const reviewedFile = (path: string, status: string, additions: number, deletions: number, coverage = 'complete') => ({
  additions,
  coverage,
  deletions,
  path,
  previousPath: null as string | null,
  status,
});

/**
 * Reviews of commits of every form, whose reviewers end in every way: what of a commit they are handed, what is told of
 * them, and what is not reviewed at all.
 */
export const workReviewOutcomes: Scenario = {
  cases: [
    ...sharedCases('work.review-outcomes', {
      endings: [{ action: 'reviewed', ending: 'signalled null', process: 'engine' }],
      files: [
        ...LEFT_BY_AN_ENGINE.map((path) => ({ action: 'reviewed', change: 'added', kind: 'file', mode: '600', path })),
        ...LEFT_BY_AN_ENGINE.map((path) => ({ action: 'older program', change: 'removed', path })),
      ],
      mayLeaveRunning: ['reviewed', 'older program'],
    }),
    {
      expected: {
        blank: ['finished', 'review', null, true, null, MEASURED],
        endless: ['failed', 'error', 'stdout exceeded 2097152 bytes; the process was terminated', true, null, MEASURED],
        first: ['failed', 'error', 'the harness reported an error result (error_max_turns)', true, 8, SAID_MS],
        many: ['failed', 'error', 'exit 1 after a result', true, 3, SAID_MS],
        merged: ['finished', 'review', null, true, 3, SAID_MS],
        worktree: ['failed', 'error', 'exit 0 without a result message', true, null, MEASURED],
      },
      id: 'work.review-outcomes/how-they-ended',
      project: (observation) =>
        Object.fromEntries(Object.keys(ENDS).map((name) => [name, endOf(latest(observation, name))])),
    },
    {
      // Blanks are no answer, and what a reviewer that failed has said is told all the same.
      expected: { blank: null, endless: null, first: 'It broke.', many: 'The total is right.', worktree: null },
      id: 'work.review-outcomes/what-they-said',
      project: (observation) =>
        Object.fromEntries(
          ['blank', 'endless', 'first', 'many', 'worktree'].map((name) => [
            name,
            at(latest(observation, name), 'resultExcerpt'),
          ]),
        ),
    },
    {
      // What they say besides is in no answer, no log and no row.
      expected: [],
      id: 'work.review-outcomes/nobody-is-told-the-rest',
      project: ({ actions }) => actions.flatMap(({ betrays = [], name }) => betrays.map((where) => [name, where])),
    },
    {
      expected: { hasBell: false, isCut: true, start: 'é😀éé', units: KEPT },
      id: 'work.review-outcomes/what-is-kept-of-a-long-one',
      project: (observation) => {
        const said = String(at(latest(observation, 'merged'), 'resultExcerpt'));
        return {
          hasBell: said.includes('\u0007'),
          isCut: said.endsWith('\n[truncated]'),
          start: said.slice(0, 5),
          units: said.length,
        };
      },
    },
    {
      expected: [
        { ...reviewedFile('src/total.ts', 'renamed', 3, 2), previousPath: 'src/sum.ts' },
        reviewedFile('src/old.ts', 'deleted', 0, 1),
        reviewedFile('src/café.ts', 'added', 1, 0),
        reviewedFile('src/total.png', 'modified', 0, 0, 'binary'),
      ],
      id: 'work.review-outcomes/files-of-a-commit',
      project: (observation) => listIn(latest(observation, 'merged'), ['scope', 'files']) as unknown as JsonValue,
    },
    {
      expected: {
        first: {
          ...COMMITTED,
          base: 'empty-tree',
          baseSha: EMPTY_TREE,
          fileCount: 2,
          files: { omitted: 1, partial: 1 },
          includedLines: 20,
          parentCount: 0,
          patchLines: 51,
        },
        many: {
          ...COMMITTED,
          fileCount: 70,
          files: { complete: 57, omitted: 6, partial: 1 },
          includedLines: 2000,
          patchLines: 2450,
        },
        merged: {
          ...COMMITTED,
          fileCount: 4,
          files: { binary: 1, complete: 3 },
          includedLines: 30,
          parentCount: 2,
          patchLines: 30,
          truncated: false,
          workingTreeDirty: true,
        },
      },
      id: 'work.review-outcomes/how-much-of-a-commit',
      project: (observation) =>
        Object.fromEntries(['first', 'many', 'merged'].map((name) => [name, scopeOf(latest(observation, name))])),
    },
    {
      expected: { isToldOfTheFiles: true, isToldOfTheMerge: true },
      id: 'work.review-outcomes/what-a-reviewer-is-told',
      project: (observation) => {
        const reviewers = observation.actions.flatMap(({ calls }) => reviewersAmong(calls));
        const parameters = reviewers.map(({ requests }) => requests.map((request) => request.parameters ?? null));
        const [, read = null] =
          parameters.find(([first]) => valueAt(first ?? null, ['directory']) === '/work/merged') ?? [];
        const text = String(valueAt(read, ['text']));
        return {
          isToldOfTheFiles: text.includes('uncommitted changes to tracked files'),
          isToldOfTheMerge: text.includes('a merge commit, compared with its first parent only'),
        };
      },
    },
    {
      expected: [
        `scope-unavailable: commit ${HEAD} changes no file against its base; nothing to review`,
        `scope-unavailable: commit ${HEAD} changes only binary files; nothing textual to review`,
        `scope-unavailable: the patch of commit ${HEAD} contains a NUL byte; it cannot be passed to the review as text`,
        `scope-unavailable: git diff-tree could not compare ${PARENT} and ${HEAD}`,
        'scope-unavailable: git status failed; whether the working tree matches the commit is unknown',
      ],
      id: 'work.review-outcomes/nothing-to-review',
      project: (observation) => UNREVIEWABLE.map((name) => at(latest(observation, name), 'failureReason')),
    },
    {
      expected: ['scope-unavailable', 'HEAD does not resolve to a commit in this checkout'],
      id: 'work.review-outcomes/nothing-was-committed',
      project: (observation) => {
        const answer = pageAnswer(stepsOf(observation, 'reviewed').beside, 2);
        return ['reason', 'message'].map((key) => valueAt(answer, ['error', key]) ?? null);
      },
    },
    {
      expected: {
        // One reviewer at a time looks at a commit, whichever directory of it a session worked in.
        inside: 'target-reserved',
        session: 'session-row-v1:80e55eda6efe027d',
        similar: 'target-not-allowed',
        worktree: ['/work/worktree', 'desktop-worktree', 'Change the total elsewhere'],
      },
      id: 'work.review-outcomes/where-it-is-reviewed',
      project: (observation) => ({
        inside: outcomeOf(observation, 'reviewed', 'beside'),
        session: at(latest(observation, 'merged'), 'nativeSessionRowId'),
        similar: outcomeOf(observation, 'reviewed', 'beside', 1),
        worktree: ['checkoutPath', 'checkoutOrigin', 'sessionTitle'].map((name) =>
          at(latest(observation, 'worktree'), 'target', name),
        ),
      }),
    },
    {
      // A program that cannot be told to leave the configuration of its owner alone does not review.
      expected:
        'executor-unavailable: claude 2.1.303 does not offer --safe-mode; a read-only review needs every one of them',
      id: 'work.review-outcomes/older-program',
      project: (observation) => at(attemptsIn(observation, 'older program', 'ended')[0] ?? {}, 'failureReason'),
    },
    {
      // Its engine was killed before the reviewer said a word.
      expected: ['lost', 'engine restarted while starting'],
      id: 'work.review-outcomes/lost-before-it-spoke',
      project: (observation) => {
        const review = attemptsIn(observation, 'older program', 'mute')[0] ?? {};
        return [at(review, 'state'), String(at(review, 'failureReason')).split(';')[0] ?? null];
      },
    },
    {
      // Whoever asks for a review again need not let go of a place whose reviewer is gone. Another reviewer is not that one.
      expected: {
        listed: [
          ['running', null],
          ['lost', 'process-absent'],
        ],
        started: { reused: false, state: BEGUN },
      },
      id: 'work.review-outcomes/asked-again',
      project: (observation) => ({
        listed: attemptsIn(observation, 'asked again', 'running').map((review) => [
          at(review, 'state'),
          at(review, 'reservation', 'releaseEvidence'),
        ]),
        started: outcomeOf(observation, 'asked again', 'started'),
      }),
    },
  ],
  confidential: [THOUGHT, MUTTERED],
  fixture: reviewFixture('work.review-outcomes', {
    claude,
    files: FILES,
    git,
    settings: reviewerSettingsFor(8, [SLOW_CHECKOUT, ...CHECKOUTS.map((name) => `/work/${name}`)]),
  }),
  id: 'work.review-outcomes',
  perform: async ({ play, write }) => {
    await prepareReviews(play);
    await play(
      'reviewed',
      besideEngine(
        {
          slow: start(SESSION.slow),
          running: isRunning(SESSION.slow),
          mute: start(TARGET.mute),
          beside: page(starting(TARGET.inside), starting(TARGET.similar), starting(TARGET.unborn)),
          unreviewable: page(...UNREVIEWABLE.map((name) => starting(TARGET[name]))),
          // One after the other: the engine writes down each end, and those of two reviewers come in any order.
          ...oneAfterTheOther,
          ...Object.fromEntries(UNREVIEWABLE.map((name) => [name, hasEnded(TARGET[name], 'failed')])),
        },
        { engineIsKilled: true, leavesRunning: true },
      ),
      instant(3),
    );
    await write(helpFile('--safe-mode'));
    await play(
      'older program',
      besideEngine({
        started: start(TARGET.worktree),
        ended: hasEnded(TARGET.worktree, 'failed'),
        mute: attemptsOn(TARGET.mute),
      }),
      instant(4),
    );
    await write(helpFile());
    // The reviewer that outlived its engine is gone, and another one is at work.
    await play(
      'asked again',
      besideEngine({
        other: start(TARGET.waiting),
        'other runs': isRunning(TARGET.waiting),
        started: start(SESSION.slow),
        running: isRunning(SESSION.slow),
        // An engine that ends with two reviewers writes down their ends in any order.
        stop: page(stopping('started')),
        ended: hasEnded(SESSION.slow, 'failed'),
      }),
      instant(5),
    );
  },
  undecided: leftToChance('reviewed', 'older program', 'asked again'),
};
