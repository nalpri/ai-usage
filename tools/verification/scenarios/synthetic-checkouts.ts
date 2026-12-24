import type { ScriptedAnswer, ToolBehaviour } from '../sandbox/fake-tools';
import type { Fixture } from '../sandbox/fixture';
import { claudeAnswer, claudeFile, claudeLines } from './synthetic-claude';
import { at, day, file, session } from './synthetic-desktop';

export const HEAD = 'a'.repeat(40);
/** What Git gives of a repository whose objects have the longer names. */
export const LONG_HEAD = 'b'.repeat(64);

const BRANCH = [`# branch.oid ${HEAD}`, '# branch.head main'];
const FOLLOWED = ['# branch.upstream origin/main', '# branch.ab +2 -1'];
const entry = (kind: string, state: string, name: string): string =>
  `${kind} ${state} N... 100644 100644 100644 ${HEAD} ${HEAD} ${name}`;

type Files = Fixture['files'];

/** What Git says of a checkout, which the fake one reads when it is asked. */
const checkout = (
  name: string,
  status: readonly string[],
  committed = '2026-07-13T18:00:00+02:00',
  end = '\n',
): Files => ({
  [`<work>/${name}/.status`]: { content: status.map((line) => `${line}${end}`).join('') },
  ...(committed === '' ? {} : { [`<work>/${name}/.committed`]: { content: `${committed}\n` } }),
});

/** The most bytes of an answer of Git that are read. */
const MOST_BYTES = 1024 * 1024;
const NEW_FILE = '? a new file';
/** An answer of so many bytes: one new file in each line, and one more whose name fills it up. */
const answerOf = (bytes: number): string[] => {
  const left = bytes - [...BRANCH, ''].join('\n').length;
  const lines = Math.floor(left / (NEW_FILE.length + 1)) - 1;
  const last = left - lines * (NEW_FILE.length + 1) - 1;
  return [...BRANCH, ...Array.from({ length: lines }, () => NEW_FILE), NEW_FILE.padEnd(last, 'e')];
};
/** How many new files are in the longest answer that is read. */
export const MOST_NEW_FILES = answerOf(MOST_BYTES).length - BRANCH.length;

/** The Desktop Session that worked in a checkout. A later minute comes first. */
const workedIn = (name: string, minute: number, members: Parameters<typeof session>[1] = {}): Files =>
  file(session(name, { cwd: `/work/${name}`, lastActivityAt: at(minute), ...members }), minute);

const FOR_ALL = [
  '--no-optional-locks',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'maintenance.auto=false',
  '-c',
  'gc.auto=0',
];
/** What the engine is started with and does not hand on, what it hands on, and what it adds. */
const VARIABLES = [
  ...['GIT_CONFIG_GLOBAL', 'TMPDIR'],
  ...['HOME', 'LANG', 'XDG_CONFIG_HOME'],
  ...['GIT_NO_LAZY_FETCH', 'GIT_OPTIONAL_LOCKS', 'GIT_TERMINAL_PROMPT', 'LC_ALL'],
];
const asked = (name: string): string[] => [...FOR_ALL, '-C', `/work/${name}`, 'status'];
const told = (answer: ScriptedAnswer): ScriptedAnswer => ({ ...answer, variables: VARIABLES });

/** It says of each checkout what the files in it hold, also when it fails, and nothing it does changes any. */
export const readingGit: ToolBehaviour = {
  answers: [
    told({ asked: asked('hangs'), stays: true }),
    told({ asked: asked('refused'), code: 1, stderr: 'error: bad index\n', stdoutOf: '<argument after -C>/.status' }),
    told({
      asked: ['status', '--porcelain=v2', '--branch', '--untracked-files=normal'],
      stdoutOf: '<argument after -C>/.status',
    }),
    told({ asked: ['log', '-1', '--format=%cI'], stdoutOf: '<argument after -C>/.committed' }),
    told({ asked: ['log'], code: 1, stdout: '2026-07-13T18:00:00+02:00\n' }),
    told({ asked: ['status'], code: 128, stderr: 'fatal: not a git repository\n' }),
  ],
  kind: 'script',
};

/** One Session of Claude Code in each of these directories, with its number. */
const sessionsIn = (names: readonly string[], first: number): Files =>
  Object.assign(
    {},
    ...names.map((name, index) => {
      const number = first + index;
      const id = `80000000-0000-4000-8000-00000000000${number}`;
      const call = { at: day(number), id: `call-${number}`, usage: { input: 100, output: 10 } };
      return claudeFile(`${id}.jsonl`, claudeLines([claudeAnswer(id, call, { cwd: `/work/${name}` })]), day(number));
    }),
  );

/** Where Claude Code itself puts the second checkouts of a repository. */
export const SECOND_CHECKOUT = 'fields/.claude/worktrees/pond';

/**
 * The Sessions of Claude Code: in a checkout, below it, in a second one of the same repository, in a second one of a
 * repository where no other Session worked, and in a directory that is gone.
 */
export const CLAUDE_SESSIONS: Files = {
  '<work>/gardens/.git/HEAD': { content: 'ref: refs/heads/main\n' },
  '<work>/gardens/packages/web/README.md': { content: 'Gardens\n' },
  '<work>/gardens/.git/worktrees/beds/commondir': { content: '../..\n' },
  '<work>/beds/.git': { content: 'gitdir: /work/gardens/.git/worktrees/beds\n' },
  ...checkout('gardens', [...BRANCH, ...FOLLOWED]),
  ...checkout('gardens/packages/web', [...BRANCH, ...FOLLOWED]),
  ...checkout('beds', BRANCH),
  ...checkout('fields', BRANCH),
  ...checkout(SECOND_CHECKOUT, BRANCH),
  ...sessionsIn(['gardens', 'gardens/packages/web', 'beds', SECOND_CHECKOUT, 'gone'], 0),
};

/** Two weeks before the first look, to the millisecond. A Session that is older by one more names no checkout. */
const TWO_WEEKS = Date.UTC(2026, 6, 1, 10, 15);
/** One that is too old for any look after the first one, and one that is for any after the second one. */
const onlyFirst = (name: string): Files => workedIn(name, 1, { lastActivityAt: TWO_WEEKS });
const onlyTwice = (name: string): Files => workedIn(name, 2, { lastActivityAt: TWO_WEEKS + 5 * 60_000 });

export const FIRST: Files = {
  // Its directory for the work, not the one it was opened in.
  ...workedIn('changed', 59, { cwd: '/work/elsewhere', worktreePath: '/work/changed' }),
  ...checkout('changed', [
    ...BRANCH,
    ...FOLLOWED,
    '# stash 2',
    entry('1', 'M.', 'staged'),
    entry('1', '.M', 'modified'),
    entry('1', 'MM', 'both'),
    entry('2', 'R.', 'renamed\told'),
    'u UU N... 100644 100644 100644 100644 a a a conflict',
    '? new/',
    '! left out',
  ]),
  // The same directory in other words, which is not looked at twice.
  ...workedIn('again', 58, { cwd: '/work/elsewhere/../changed/' }),
  ...onlyTwice('clean'),
  ...checkout('clean', BRANCH, '2026-07-13T16:00:00Z', '\r\n'),
  // Nothing was committed yet, so nobody asks when.
  ...onlyFirst('unborn'),
  ...checkout('unborn', ['# branch.oid (initial)', '# branch.head main', '? first']),
  ...workedIn('detached', 55),
  ...checkout('detached', [`# branch.oid ${LONG_HEAD}`, '# branch.head (detached)'], 'yesterday'),
  ...workedIn('away', 54),
  ...checkout('away', BRANCH),
  // Git tells its state, but not when it was committed to.
  ...onlyTwice('undated'),
  ...checkout('undated', BRANCH, ''),
  ...onlyTwice('missing'),
  // A file, where a checkout was.
  ...onlyFirst('file'),
  '<work>/file': { content: 'no directory' },
  ...onlyFirst('plain'),
  '<work>/plain/README.md': { content: 'No repository\n' },
  ...onlyFirst('odd'),
  ...checkout('odd', [...BRANCH, 'x something new']),
  ...onlyFirst('short'),
  ...checkout('short', ['# branch.oid abc', '# branch.head main']),
  ...onlyFirst('headless'),
  ...checkout('headless', ['# branch.head main']),
  ...onlyFirst('nameless'),
  ...checkout('nameless', [`# branch.oid ${HEAD}`]),
  ...onlyFirst('refused'),
  ...checkout('refused', BRANCH),
  ...onlyFirst('endless'),
  ...checkout('endless', answerOf(MOST_BYTES + 1)),
  ...onlyFirst('most'),
  ...checkout('most', answerOf(MOST_BYTES)),
  ...onlyFirst('apart'),
  ...checkout('apart', [...BRANCH, '# branch.upstream origin/main', '# branch.ab 2 1']),
  ...onlyFirst('hangs'),
  '<work>/hangs/README.md': { content: 'It never answers\n' },
  // The name of its branch is longer than any that is stored.
  ...onlyFirst('long'),
  ...checkout('long', [`# branch.oid ${HEAD}`, `# branch.head ${'b'.repeat(300)}`]),
  ...workedIn('relative', 43, { cwd: 'work/relative' }),
  ...workedIn('older', 1, { lastActivityAt: TWO_WEEKS - 1 }),
  ...checkout('older', BRANCH),
};

/** Other counts in one, another branch and no other count in the next, one that is there now and one that is no more. */
export const LATER: Files = {
  ...checkout('changed', [...BRANCH, ...FOLLOWED, entry('1', '.M', 'modified')]),
  ...checkout('clean', [`# branch.oid ${LONG_HEAD}`, '# branch.head other'], '2026-07-14T16:00:00Z'),
  // It has an upstream now, which is no change of a count that was not known before.
  ...checkout('undated', [...BRANCH, ...FOLLOWED], ''),
  // Somebody made it since.
  ...checkout('missing', BRANCH),
  // One count in each of the others.
  ...checkout('gardens', [...BRANCH, '# branch.upstream origin/main', '# branch.ab +3 -1']),
  ...checkout('gardens/packages/web', [...BRANCH, '# branch.upstream origin/main', '# branch.ab +2 -2']),
  ...checkout('beds', [...BRANCH, entry('1', 'A.', 'staged')]),
  ...checkout('fields', [...BRANCH, entry('1', '.D', 'gone')]),
  ...checkout(SECOND_CHECKOUT, [...BRANCH, NEW_FILE]),
};
export const NO_LONGER_THERE = ['<work>/away/.status', '<work>/detached/.status'];

/** It is a repository again, with a count that is not the one before it went. */
export const BACK: Files = checkout('away', [...BRANCH, NEW_FILE]);

/** What an engine whose clock was set back finds. It sorts before all that is kept. */
export const EARLIER: Files = checkout('changed', [...BRANCH, ...FOLLOWED, '? found/', '? other/']);

/**
 * Directories of the report that are gone: one with two Sessions, and three with one. Of these the names come first, by
 * the letters that people read, and then the paths.
 */
export const LATER_SESSIONS = sessionsIn(['zucchini', 'yard/apples', 'Beans', 'zucchini', 'yellow/apples'], 5);

/** With those of the report more directories than are looked at in one run. The only one that is there comes last. */
export const MANY: Files = Object.assign(
  {},
  ...Array.from({ length: 89 }, (_, index) => workedIn(`many-${100 + index}`, 60 + Math.max(index, 1))),
  workedIn('last', 0),
  checkout('last', BRANCH),
  checkout('away', BRANCH),
);
