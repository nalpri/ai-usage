import type { ScriptedAnswer, ToolBehaviour } from '../sandbox/fake-tools';
import type { Fixture } from '../sandbox/fixture';
import { claudeAnswer, claudeFile, claudeLines } from './synthetic-claude';
import { at, day, file, session } from './synthetic-desktop';

export const HEAD = 'a'.repeat(40);
/** What Git gives of a repository whose objects have the longer names. */
export const LONG_HEAD = 'b'.repeat(64);

const BRANCH = [`# branch.oid ${HEAD}`, '# branch.head main'];
const FOLLOWED = ['# branch.upstream origin/main', '# branch.ab +2 -1'];
const COMMITTED = 'c'.repeat(40);
const STAGED = 'd'.repeat(40);
/** A changed file with what Git says of it: its modes in the commit, in the index and in the directory come first. */
const entry = (kind: string, state: string, name: string, modes = '100644 100644 100644', submodule = 'N...'): string =>
  `${kind} ${state} ${submodule} ${modes} ${COMMITTED} ${state.startsWith('.') ? COMMITTED : STAGED} ${name}`;
const ADDED = `1 A. N... 000000 100644 100644 ${'0'.repeat(40)} ${STAGED} staged`;
const CONFLICT = `u UU N... 100644 100644 100644 100644 ${COMMITTED} ${STAGED} ${HEAD} conflict`;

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
const numbered = (index: number): string => `? new ${String(index).padStart(6, '0')}`;
/** An answer of so many bytes: another new file in each line, and one more whose name fills it up. */
const answerOf = (bytes: number): string[] => {
  const left = bytes - [...BRANCH, ''].join('\n').length;
  const each = numbered(0).length + 1;
  const lines = Math.floor(left / each) - 2;
  // One of its letters has two bytes, as Git writes it when it is set not to quote.
  const last = `${numbered(lines).padEnd(left - lines * each - 3, 'e')}é`;
  return [...BRANCH, ...Array.from({ length: lines }, (_, index) => numbered(index)), last];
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
  ...['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'TMPDIR'],
  ...['HOME', 'LANG', 'TZ', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME'],
  ...['GIT_NO_LAZY_FETCH', 'GIT_OPTIONAL_LOCKS', 'GIT_TERMINAL_PROMPT', 'LC_ALL'],
];
const asked = (name: string): string[] => [...FOR_ALL, '-C', `/work/${name}`, 'status'];
const told = (answer: ScriptedAnswer): ScriptedAnswer => ({ ...answer, variables: VARIABLES });
/** More than a pipe holds, which Git says beside an answer that is right. */
const WARNINGS = "warning: could not open directory 'locked/': Permission denied\n".repeat(8000);

/** It says of each checkout what the files in it hold, also when it fails, and nothing it does changes any. */
export const readingGit: ToolBehaviour = {
  answers: [
    // Later than anybody waits, but not by much.
    told({ afterMs: 6200, asked: asked('hangs'), stdoutOf: '<argument after -C>/.status' }),
    told({ asked: asked('killed'), endsBy: 'SIGTERM', stdoutOf: '<argument after -C>/.status' }),
    told({ asked: asked('failed'), code: 1, stderr: 'error: bad index\n', stdoutOf: '<argument after -C>/.status' }),
    told({ asked: asked('refused'), code: 129, stderr: 'error: bad index\n', stdoutOf: '<argument after -C>/.status' }),
    told({ asked: asked('plain'), code: 128, stderr: 'fatal: detected dubious ownership in repository\n' }),
    told({ asked: asked('changed'), stderr: WARNINGS, stdoutOf: '<argument after -C>/.status' }),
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
const sessionsIn = (names: readonly string[], first: number, dayOf = day): Files =>
  Object.assign(
    {},
    ...names.map((name, index) => {
      const number = first + index;
      const id = `80000000-0000-4000-8000-00000000000${number}`;
      const call = { at: dayOf(number), id: `call-${number}`, usage: { input: 100, output: 10 } };
      return claudeFile(`${id}.jsonl`, claudeLines([claudeAnswer(id, call, { cwd: `/work/${name}` })]), dayOf(number));
    }),
  );

/** A directory that is gone. Its name has a letter in two parts, and stays so. */
export const GONE = 'gone-e\u0301';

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
  ...sessionsIn(['gardens', 'gardens/packages/web', 'beds', SECOND_CHECKOUT], 0),
  // The report has no end, so the directory of an old Session is looked at too.
  ...sessionsIn([GONE], 4, () => '2026-05-14T09:04:07.123Z'),
};

/** Two weeks before the first look, to the millisecond. A Session that is older by one more names no checkout. */
const TWO_WEEKS = Date.UTC(2026, 6, 1, 10, 15);
/** One that is too old for any look after the first one, and one that is for any after the second one. */
const onlyFirst = (name: string): Files => workedIn(name, 1, { lastActivityAt: TWO_WEEKS });
const onlyTwice = (name: string): Files => workedIn(name, 2, { lastActivityAt: TWO_WEEKS + 5 * 60_000 });

/** A checkout whose name has a letter in two parts, and stays so. */
export const RESPELLED = 'cafe\u0301';

/** As long as a name may be, which is told in the units of JavaScript. */
export const LONGEST = `feat/${'é'.repeat(251)}`;

export const FIRST: Files = {
  // Its directory for the work, not the one it was opened in.
  ...workedIn('changed', 59, { cwd: '/work/elsewhere', worktreePath: '/work/changed' }),
  // As Git writes it, but for the last line: it names no ignored file when it is asked so. The application in use passes
  // over one all the same.
  ...checkout('changed', [
    ...BRANCH,
    ...FOLLOWED,
    '# stash 2',
    entry('1', 'MM', '"b\\303\\264th"'),
    entry('2', 'C.', 'C91 copy\toriginal'),
    entry('1', 'T.', 'kind', '100644 120000 120000'),
    entry('2', 'RM', 'R87 renamed\told'),
    entry('1', '.M', 'two words', '160000 160000 160000', 'SCMU'),
    entry('2', 'R.', 'R97 "\\303\\251 new"\t"\\303\\251 old"'),
    CONFLICT,
    '? new/',
    '! left out',
  ]),
  // The same directory in other words, which is not looked at twice.
  ...workedIn('again', 58, { cwd: '/work/elsewhere/.././/changed/' }),
  ...onlyTwice('clean'),
  // Git ends its lines so nowhere that this application runs, but the application in use reads them.
  ...checkout('clean', BRANCH, '2026-07-13T16:00:00Z', '\r\n'),
  // Nothing was committed yet, so nobody asks when.
  ...onlyFirst('unborn'),
  // The longest name that is stored. It has more bytes than letters.
  ...checkout('unborn', ['# branch.oid (initial)', `# branch.head ${LONGEST}`, '? first']),
  ...workedIn('detached', 55),
  ...checkout('detached', [`# branch.oid ${LONG_HEAD}`, '# branch.head (detached)'], '2025-12-31T22:30:00-03:30'),
  ...workedIn('away', 54),
  ...checkout('away', BRANCH),
  // Git tells its state, but not when it was committed to.
  ...onlyTwice('undated'),
  ...checkout('undated', [...BRANCH, '# branch.upstream origin/main'], ''),
  ...onlyTwice('missing'),
  // A file, where a checkout was.
  ...onlyFirst('file'),
  '<work>/file': { content: 'no directory' },
  ...onlyFirst('plain'),
  // Nobody keeps a repository there, and Git is asked all the same. The home directory would do as well, but each
  // implementation has one of its own, and what is stored of a Session has a digest of where it worked.
  ...workedIn('root', 1, { cwd: '/', lastActivityAt: TWO_WEEKS }),
  '<work>/plain/README.md': { content: 'No repository\n' },
  ...onlyFirst('odd'),
  ...checkout('odd', [...BRANCH, 'x something new']),
  ...onlyFirst('short'),
  ...checkout('short', [`# branch.oid ${'a'.repeat(50)}`, '# branch.head main']),
  ...onlyFirst('shortened'),
  ...checkout('shortened', ['# branch.oid abc', '# branch.head main']),
  ...onlyFirst('headless'),
  ...checkout('headless', ['# branch.head main']),
  ...onlyFirst('nameless'),
  ...checkout('nameless', [`# branch.oid ${HEAD}`]),
  ...onlyFirst('refused'),
  ...checkout('refused', BRANCH),
  ...onlyFirst('failed'),
  ...checkout('failed', BRANCH),
  ...onlyFirst('endless'),
  ...checkout('endless', answerOf(MOST_BYTES + 1)),
  ...onlyFirst('most'),
  ...checkout('most', answerOf(MOST_BYTES), 'yesterday'),
  ...onlyFirst('apart'),
  ...checkout('apart', [...BRANCH, '# branch.upstream origin/main', '# branch.ab +2 -1 more']),
  ...onlyFirst('unsigned'),
  ...checkout('unsigned', [...BRANCH, '# branch.upstream origin/main', '# branch.ab 2 1']),
  // The name of its branch has a letter that is no UTF-8.
  ...onlyFirst('latin'),
  '<work>/latin/.status': {
    content: Buffer.from(`# branch.oid ${HEAD}\n# branch.head caf\xe9\n`, 'latin1').toString('base64'),
    encoding: 'base64',
  },
  ...onlyFirst('hangs'),
  ...checkout('hangs', BRANCH),
  ...onlyFirst('killed'),
  ...checkout('killed', BRANCH),
  // Nobody writes it in a shorter way, and its name has a letter in two parts.
  ...workedIn('respelled', 1, { cwd: `/work/below/../${RESPELLED}/`, lastActivityAt: TWO_WEEKS }),
  ...checkout(RESPELLED, BRANCH),
  // The name of its branch is longer than any that is stored.
  ...onlyFirst('long'),
  ...checkout('long', [`# branch.oid ${HEAD}`, `# branch.head ${'🌱'.repeat(129)}`]),
  // That of its upstream is, by one.
  ...onlyFirst('followed'),
  ...checkout('followed', [...BRANCH, `# branch.upstream origin/${'b'.repeat(250)}`]),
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
  // Somebody made it since. A conflict is all that is in it.
  ...checkout('missing', [...BRANCH, CONFLICT]),
  // One count in each of the others.
  ...checkout('gardens', [...BRANCH, '# branch.upstream origin/main', '# branch.ab +3 -1']),
  ...checkout('gardens/packages/web', [...BRANCH, '# branch.upstream origin/main', '# branch.ab +2 -2']),
  ...checkout('beds', [...BRANCH, ADDED]),
  ...checkout('fields', [...BRANCH, entry('1', '.D', 'gone', '100644 100644 000000')]),
  ...checkout(SECOND_CHECKOUT, [...BRANCH, NEW_FILE]),
};
export const NO_LONGER_THERE = ['<work>/away/.status', '<work>/detached/.status'];

/** It is a repository again, with a count that is not the one before it went. */
export const BACK: Files = {
  ...checkout('away', [...BRANCH, NEW_FILE]),
  // Nobody can tell its distance for a while.
  ...checkout('gardens', [...BRANCH, '# branch.upstream origin/main']),
  // All of it is there and here.
  ...checkout('gardens/packages/web', [...BRANCH, '# branch.upstream origin/main', '# branch.ab +0 -0']),
};

/** What changed in one of them when an engine looks once more at the very same moment. */
export const AGAIN: Files = checkout('away', [...BRANCH, NEW_FILE]);

/** What an engine whose clock was set back finds. It sorts before all that is kept. */
export const EARLIER: Files = {
  ...checkout('changed', [...BRANCH, ...FOLLOWED, '? found/', '? other/']),
  // Between the two looks that are kept of it, so the second one is a change now.
  ...checkout('clean', [...BRANCH, NEW_FILE]),
};

/**
 * Directories of the report that are gone: one with two Sessions, and three with one. Of these the names come first, by
 * the letters that people read, and then the paths.
 */
export const LATER_SESSIONS = sessionsIn(['zucchini', 'yard/äpfel', 'Beans', 'zucchini', 'yellow/äpfel'], 5);

/**
 * With those of the report as many directories as are looked at in one run. The only one that is there comes last. Three
 * more were worked in two weeks before, in one moment: an engine whose clock is set back looks at them too.
 */
export const MANY: Files = Object.assign(
  {},
  ...Array.from({ length: 84 }, (_, index) => workedIn(`many-${103 + index}`, 60 + index)),
  ...['many-100', 'many-101', 'many-102'].map((name) => workedIn(name, 1, { lastActivityAt: TWO_WEEKS + 45 * 60_000 })),
  // More Sessions than directories are looked at.
  ...Array.from({ length: 10 }, (_, index) => workedIn(`again-${index}`, 57, { cwd: '/work/changed' })),
  // Below a file, and the file itself, which is there although it is no directory.
  workedIn('below', 150, { cwd: '/work/file/below' }),
  workedIn('at-file', 1, { cwd: '/work/file' }),
  workedIn('last', 0, { isArchived: true, originCwd: '/work/origin' }),
  checkout('last', BRANCH),
  checkout('away', BRANCH),
  checkout('gardens', [...BRANCH, '# branch.upstream origin/main', '# branch.ab +4 -1']),
);
