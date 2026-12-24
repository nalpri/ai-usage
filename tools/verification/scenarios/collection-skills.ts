import { zstdCompressSync } from 'node:zlib';
import type { JsonValue } from '../digest';
import type { Observation } from '../replay/action';
import type { Scenario } from '../replay/replay';
import type { Fixture } from '../sandbox/fixture';
import { collecting, warningsIn } from './collections';
import { pick, type Row, rowsOf } from './projections';
import { sharedCases } from './shared-cases';
import { SCRIPTS, SHELL_COMMANDS } from './skill-commands';
import { machineFiles } from './synthetic';
import {
  type ClaudeCall,
  claudeBlocks,
  claudeFile,
  claudeLines,
  claudeRequest,
  claudeSkillCall,
  claudeSkillResult,
  claudeSkillText,
} from './synthetic-claude';
import {
  command,
  linesOf,
  message,
  olderCommand,
  rolloutEnd,
  rolloutFile,
  rolloutLine,
  rolloutPath,
  rolloutStart,
  scriptedCommand,
  secondOf,
  skillList,
  tokenCount,
  toolInput,
  toolOutput,
} from './synthetic-codex';

const DAY_MS = 24 * 60 * 60 * 1000;
/** For how long a list of Skills is kept. */
const KEPT_MS = 400 * DAY_MS;

const FIRST_MS = Date.UTC(2026, 6, 15, 10, 0, 0, 250);
const GROWN_MS = Date.UTC(2026, 6, 15, 10, 5, 0, 250);
const instant = (milliseconds: number): string => new Date(milliseconds).toISOString();

/** The Sessions of Codex, by the numbers that their identities end with. */
const OFFERED = 1;
const COMPRESSED = 2;
const GROWING = 3;
const COPY = 4;
const TWO_FILES = 5;
const DAMAGED = 6;
const MENTIONING = 7;
const NAMELESS = 11;
const SHELL = 13;
const SCRIPT = 14;
const OTHERWISE = 15;
const LONG = 16;
/** Their lists are as old as one may be, at one of the two collections, or older by a millisecond. */
const OLD_AT_FIRST = 8;
const TOO_OLD_AT_FIRST = 9;
const OLD_AT_GROWN = 10;
const TOO_OLD_AT_GROWN = 12;
/** The Sessions of Claude Code. */
const ASKING = 21;
const WAITING = 22;
const PLACED = 23;
const LONG_AGO = 24;

const sessionId = (number: number): string => `51000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const startOf = (minute: number): string => `2026-07-14T09:${String(minute).padStart(2, '0')}:00.000Z`;

const ALPHA = '/opt/skills/alpha/SKILL.md';
const BETA = '/opt/skills/beta/SKILL.md';
const NEVER_READ = '/opt/skills/never-read/SKILL.md';
const UNLISTED = '~/.codex/skills/.system/unlisted/SKILL.md';
const SPACED = '/opt/shared tools/skills/spaced/SKILL.md';
const ABROAD = '/opt/été/skills/abroad/SKILL.md';

/** What was asked of a Skill, and what else a command that read one was for. Nobody keeps either. */
const ARGUMENTS = '--only glacier-7431';
const SOUGHT = 'quartz-5127';

const LISTED_ALPHA = `- alpha: Reviews a change: in two rounds. (file: ${ALPHA})`;

/** What the first Session did, in the order of the seconds in which it did it. */
const offered = (at: string): string[] => [
  skillList(secondOf(at, 4), [
    LISTED_ALPHA,
    `- tools:beta: A Skill of a plugin. (file: ${BETA})`,
    `- never-read: Offered only (and mentioned). (file: ${NEVER_READ})`,
    `- spaced: Below a directory with a blank. (file: ${SPACED})`,
    `- abroad: Répond en été. (file: ${ABROAD})`,
    '- placeless: Nobody says where it is.',
    '- alpha: Another one of that name. (file: /opt/other/skills/alpha/SKILL.md)',
  ]),
  command(secondOf(at, 5), 'call_alpha', `cat ${ALPHA}`),
  scriptedCommand(secondOf(at, 6), 'call_beta', `sed -n '1,120p' ${BETA}`),
  // Read again, by a command that does more than that.
  command(secondOf(at, 7), 'call_again', `git status --short && head -n 40 "${ALPHA}" | rg ${SOUGHT}`),
  // Two at once, neither of them offered.
  olderCommand(secondOf(at, 8), 'call_two', ['cat', UNLISTED, '/opt/other/skills/unlisted-too/SKILL.md']),
  // Below directories with such names.
  command(secondOf(at, 9), 'call_elsewhere', `cat "${SPACED}" ${ABROAD}`),
  // Codex writes a call again when a Session goes on.
  command(secondOf(at, 9), 'call_alpha', `cat ${ALPHA}`),
  // Offered again on the way, and others with them. What was offered first counts.
  skillList(secondOf(at, 10), [
    '- tools:beta: Moved. (file: /opt/moved/SKILL.md)',
    '- late: (file: /opt/late/SKILL.md)',
  ]),
  command(secondOf(at, 11), 'call_late', 'cat /opt/skills/late/SKILL.md'),
];

/** Commands that name a document of a Skill and read none. */
const MENTIONS = [
  `echo "Read ${NEVER_READ} first"`,
  `git add ${NEVER_READ}`,
  `rg ${NEVER_READ} docs`,
  // A pattern as well, after the value of a flag that few readers know.
  `rg --hyperlink-format none ${NEVER_READ}`,
  `sed -i s/one/two/ ${NEVER_READ}`,
  `cat notes.md > ${NEVER_READ}`,
  `cat notes.md # ${NEVER_READ}`,
  `cat '${NEVER_READ} ' notes.md`,
  `cat ${NEVER_READ}.bak`,
  'cat /opt/skills/SKILL.md',
];

/** One Session of Codex of one answer, with what else it did between the fourth second and the end. */
const session = (number: number, does: (at: string) => readonly string[], at = startOf(number)): string[] => {
  const id = sessionId(number);
  return [
    ...rolloutStart({ at, id, prompt: `Session ${number}` }),
    ...does(at),
    tokenCount(secondOf(at, 20), { cached: 400, input: 1000 + number, output: 100 }),
    rolloutEnd(id, secondOf(at, 30)),
  ];
};

const fileOf = (number: number, content: string, at = startOf(number)): Fixture['files'] =>
  rolloutFile(rolloutPath(at, sessionId(number)), content, secondOf(at, 40));

/** Whatever a shell or a piece of JavaScript was given, one call after the other. */
const shell = (at: string): string[] =>
  SHELL_COMMANDS.map(({ text }, index) => command(secondOf(at, 5), `call_${index}`, text));
const script = (at: string): string[] =>
  SCRIPTS.map(({ text }, index) => toolInput(secondOf(at, 5), `call_${index}`, 'exec', text));

/** The longest name that a Skill may have is shorter by a letter. */
const TOO_LONG = 'n'.repeat(513);

/** A list in one block of several, with entries of other shapes, and calls that nothing names or that are dated otherwise. */
const otherwise = (at: string): string[] => [
  message(secondOf(at, 4), 'developer', '### Available skills\nNone yet.'),
  message(
    secondOf(at, 4),
    'developer',
    'What may be done.',
    [
      '### Available skills',
      `- Big_Name.v2: By another word. (path: ${BETA})`,
      '- one: Of the same directory. (file: /opt/skills/both/SKILL.md)',
      '- two: Of the same directory. (file: /opt/skills/both/SKILL.md)',
      '- prose: See (file: /opt/prose/SKILL.md) for more.',
      '- two words: No name has a blank.',
      '- été: Nor such a letter.',
      `- ${TOO_LONG}: Nor so many.`,
    ].join('\n'),
    'What else there is.',
  ),
  command(secondOf(at, 6), null, `cat ${ALPHA}`),
  command(secondOf(at, 5), null, `cat ${BETA}`),
  command(secondOf(at, 7), 'call_both', 'cat /opt/skills/both/SKILL.md'),
  command(secondOf(at, 8).replace('T09', 'T11').replace('Z', '+02:00'), 'call_offset', `cat ${ALPHA}`),
  command(Date.parse(secondOf(at, 9)), 'call_number', `cat ${ALPHA}`),
  olderCommand(secondOf(at, 10), 'call_text', `ls && cat ${ALPHA}`),
  command(secondOf(at, 11), 'call_long', `cat /opt/skills/${TOO_LONG}/SKILL.md`),
];

const readingAlpha = (at: string): string[] => [
  skillList(at, [LISTED_ALPHA]),
  command(secondOf(at, 5), 'call_alpha', `cat ${ALPHA}`),
];

/** A Session whose list is of one instant. */
const listedAt = (number: number, milliseconds: number): Fixture['files'] => {
  const at = instant(milliseconds);
  const start = instant(milliseconds - 1000);
  const id = sessionId(number);
  return fileOf(
    number,
    linesOf([
      rolloutLine(start, 'session_meta', { cwd: '/work/repository', id, source: 'cli', timestamp: start }),
      skillList(at, [LISTED_ALPHA]),
      command(instant(milliseconds + 1000), 'call_alpha', `cat ${ALPHA}`),
      tokenCount(instant(milliseconds + 2000), { cached: 0, input: 1000 + number, output: 10 }),
      rolloutEnd(id, instant(milliseconds + 3000)),
    ]),
    start,
  );
};

/** A Session that goes on from another one: Codex copies what the other one did, then the new one does its own. */
const copied = (): string => {
  const [id, at] = [sessionId(COPY), startOf(COPY)];
  return linesOf([
    rolloutLine(at, 'session_meta', {
      cwd: '/work/copy',
      forked_from_id: sessionId(OFFERED),
      id,
      source: 'cli',
      timestamp: at,
    }),
    ...session(OFFERED, offered),
    ...rolloutStart({ at: secondOf(at, 40), id, prompt: 'Goes on elsewhere' }).slice(1),
    command(secondOf(at, 45), 'call_own', `cat ${BETA}`),
    tokenCount(secondOf(at, 50), { cached: 400, input: 3000, output: 300 }),
    rolloutEnd(id, secondOf(at, 55)),
  ]);
};

/** What Codex writes from one collection to the next, and where the first of them finds the file cut. */
const [GROWING_START, GROWING_END] = ((): readonly [string, string] => {
  const [id, at] = [sessionId(GROWING), startOf(GROWING)];
  const begun = command(secondOf(at, 7), 'call_begun', `cat ${BETA}`);
  const written = begun.length - 20;
  return [
    `${linesOf([...rolloutStart({ at, id, prompt: 'Still going on' }), command(secondOf(at, 5), 'call_alpha', `cat ${ALPHA}`)])}${begun.slice(0, written)}`,
    `${begun.slice(written)}\n${linesOf([
      skillList(secondOf(at, 8), [`- tools:alpha: Of a plugin. (file: ${ALPHA})`]),
      command(secondOf(at, 9), 'call_later', `cat ${ALPHA} /opt/skills/later/SKILL.md`),
      tokenCount(secondOf(at, 20), { cached: 0, input: 1000, output: 100 }),
      rolloutEnd(id, secondOf(at, 30)),
    ])}`,
  ];
})();

const damaged = (at: string): string[] => [
  command('no instant', 'call_undated', `cat ${ALPHA} ${BETA}`),
  skillList('no instant', [LISTED_ALPHA]),
  command(secondOf(at, 6), 'call_cut', `cat ${ALPHA}`).slice(0, -1),
  skillList(secondOf(at, 7), [LISTED_ALPHA]).slice(0, -1),
  command(secondOf(at, 8), 'call_whole', `cat ${ALPHA}`),
];

/** Texts with the words of a list or of a command, which are neither. */
const mentioning = (at: string): string[] => {
  const list = `### Available skills\n${LISTED_ALPHA}`;
  return [
    message(secondOf(at, 5), 'user', list),
    message(secondOf(at, 5), 'assistant', `${list}\ncat ${ALPHA}`),
    toolOutput(secondOf(at, 6), 'call_0', list),
    toolInput(
      secondOf(at, 6),
      'call_patch',
      'apply_patch',
      `*** Begin Patch\n+tools.exec_command({ cmd: "cat ${ALPHA}" })`,
    ),
    ...MENTIONS.map((cmd, index) => command(secondOf(at, 7), `call_mention_${index}`, cmd)),
  ];
};

const requested = (number: number) => claudeRequest(sessionId(number), startOf(number), 'Synthetic');
const calling = (number: number, second: number): ClaudeCall => ({
  at: secondOf(startOf(number), second),
  id: `${number}-${second}`,
  usage: { input: 10, output: 1 },
});

/** Every way in which the use of a Skill can go, one use after the other. */
const asking = (): string => {
  const id = sessionId(ASKING);
  const at = (second: number) => secondOf(startOf(ASKING), second);
  return claudeLines([
    requested(ASKING),
    claudeSkillCall(id, calling(ASKING, 1), { id: 'refused', skill: 'nowhere' }),
    claudeSkillResult(id, at(2), 'refused', 'Error: Unknown skill: nowhere'),
    claudeSkillCall(id, calling(ASKING, 3), { args: ARGUMENTS, id: 'with-arguments', skill: 'review' }),
    claudeSkillResult(id, at(4), 'with-arguments', { commandName: 'review', success: true }),
    claudeSkillText(id, at(5), 'with-arguments', '/opt/shared skills/été'),
    claudeSkillCall(id, calling(ASKING, 6), { args: ' ', id: 'again', skill: 'review' }),
    claudeSkillResult(id, at(7), 'again', { commandName: 'review', success: true }),
    claudeSkillCall(id, calling(ASKING, 8), { id: 'failed', skill: 'tools:failing' }),
    claudeSkillResult(id, at(9), 'failed', { commandName: 'tools:failing', success: false }),
  ]);
};

const WAITING_START = claudeLines([
  requested(WAITING),
  claudeSkillCall(sessionId(WAITING), calling(WAITING, 1), { id: 'waiting', skill: 'review' }),
]);
/** Three records are looked at behind a call, so what tells of the directory comes too late. */
const WAITING_END = claudeLines([
  claudeSkillResult(sessionId(WAITING), secondOf(startOf(WAITING), 2), 'another-one', 'Else'),
  claudeSkillResult(sessionId(WAITING), secondOf(startOf(WAITING), 3), 'a-third-one', 'Else'),
  claudeSkillResult(sessionId(WAITING), secondOf(startOf(WAITING), 4), 'waiting', {
    commandName: 'review',
    success: true,
  }),
  claudeSkillText(sessionId(WAITING), secondOf(startOf(WAITING), 5), 'waiting', '/opt/skills/review'),
]);

const PLACED_START = claudeLines([
  requested(PLACED),
  claudeSkillCall(sessionId(PLACED), calling(PLACED, 1), { id: 'placed', skill: 'review' }),
  claudeSkillResult(sessionId(PLACED), secondOf(startOf(PLACED), 2), 'placed', {
    commandName: 'review',
    success: true,
  }),
]);
const PLACED_END = claudeLines([
  claudeSkillText(sessionId(PLACED), secondOf(startOf(PLACED), 3), 'placed', '/opt/skills/review'),
]);

/** Longer ago than a list of Codex is kept. */
const LONG_AGO_AT = instant(FIRST_MS - KEPT_MS - DAY_MS);
const using = (input: JsonValue, more: { readonly id?: string; readonly name?: string } = {}): JsonValue => ({
  input,
  name: 'Skill',
  type: 'tool_use',
  ...more,
});
/** One answer that uses several, not all of them as it should. */
const LONG_AGO_USES = claudeLines([
  claudeRequest(sessionId(LONG_AGO), LONG_AGO_AT, 'Synthetic'),
  claudeBlocks(sessionId(LONG_AGO), { at: LONG_AGO_AT, id: 'long-ago', usage: { input: 10, output: 1 } }, [
    { text: 'All at once.', type: 'text' },
    using({ skill: 'review' }, { id: 'toolu_one' }),
    using({ name: 'by-its-old-name' }),
    using({}, { id: 'toolu_none' }),
    using({ skill: 'of-another-tool' }, { id: 'toolu_task', name: 'Task' }),
  ]),
]);

/** What Codex compressed, or the beginning of it. */
const archived = (number: number, content: string, at = startOf(number), end?: number): Fixture['files'] => ({
  [`${rolloutPath(at, sessionId(number))}.zst`]: {
    content: zstdCompressSync(content).subarray(0, end).toString('base64'),
    encoding: 'base64',
    modifiedAt: secondOf(at, 50),
  },
});
const COMPRESSED_ROLLOUT = linesOf(
  session(COMPRESSED, (at) => [command(secondOf(at, 5), 'call_alpha', `cat ${ALPHA}`)]),
);

/** How many Skills of a list, and how many that commands read, are taken from one rollout. */
const MOST = 4096;

/** A Session with a list of so many, and two commands that read so many. Codex wrote it in the given second. */
const long = (listed: number, read: number, second: number): Fixture['files'] => {
  const at = startOf(LONG);
  const skills = Array.from({ length: Math.max(listed, read) }, (_, index) => `s${index}`);
  const documents = skills.slice(0, read).map((skill) => `/skills/${skill}/SKILL.md`);
  const does = [
    skillList(
      secondOf(at, 4),
      skills.slice(0, listed).map((skill) => `- ${skill}: One of many.`),
    ),
    command(secondOf(at, 5), 'call_most', `cat ${documents.slice(0, 4000).join(' ')}`),
    command(secondOf(at, 6), 'call_others', `cat ${documents.slice(4000).join(' ')}`),
  ];
  return rolloutFile(rolloutPath(at, sessionId(LONG)), linesOf(session(LONG, () => does)), secondOf(at, second));
};

/** A rollout that never says of which Session it is. */
const nameless = (): Fixture['files'] => {
  const at = startOf(NAMELESS);
  const start = rolloutLine(at, 'session_meta', { cwd: '/work/repository', source: 'cli', timestamp: at });
  return fileOf(
    NAMELESS,
    linesOf([
      start,
      skillList(at, [LISTED_ALPHA, '- beta: (file: /b)']),
      command(at, 'call_two', `cat ${ALPHA} ${BETA}`),
    ]),
  );
};

const transcript = (number: number, content: string, modifiedAt = secondOf(startOf(number), 40)): Fixture['files'] =>
  claudeFile(`${sessionId(number)}.jsonl`, content, modifiedAt);

/** Gone before the second collection. */
const USED_LONG_AGO = transcript(LONG_AGO, LONG_AGO_USES, LONG_AGO_AT);
const IN_A_SHELL = fileOf(SHELL, linesOf(session(SHELL, shell)));

const HISTORIES: Fixture['files'] = {
  '.claude/settings.json': { content: JSON.stringify({ cleanupPeriodDays: 1000 }) },
  ...transcript(ASKING, asking()),
  ...transcript(WAITING, WAITING_START),
  ...transcript(PLACED, PLACED_START),
  ...USED_LONG_AGO,
  ...fileOf(OFFERED, linesOf(session(OFFERED, offered))),
  ...archived(COMPRESSED, COMPRESSED_ROLLOUT, startOf(COMPRESSED), 100),
  ...fileOf(GROWING, GROWING_START),
  ...fileOf(COPY, copied()),
  ...fileOf(TWO_FILES, linesOf(session(TWO_FILES, (at) => readingAlpha(secondOf(at, 4))))),
  ...fileOf(DAMAGED, linesOf(session(DAMAGED, damaged))),
  ...fileOf(MENTIONING, linesOf(session(MENTIONING, mentioning))),
  ...IN_A_SHELL,
  ...fileOf(SCRIPT, linesOf(session(SCRIPT, script))),
  ...fileOf(OTHERWISE, linesOf(session(OTHERWISE, otherwise))),
  ...long(MOST, MOST + 1, 40),
  ...nameless(),
  ...listedAt(OLD_AT_FIRST, FIRST_MS - KEPT_MS),
  ...listedAt(TOO_OLD_AT_FIRST, FIRST_MS - KEPT_MS - 1),
  ...listedAt(OLD_AT_GROWN, GROWN_MS - KEPT_MS),
  ...listedAt(TOO_OLD_AT_GROWN, GROWN_MS - KEPT_MS - 1),
};

const appended = (files: Fixture['files']): Fixture['files'] =>
  Object.fromEntries(Object.entries(files).map(([file, written]) => [file, { ...written, appended: true as const }]));

/** Taken up again ten hours later, in a rollout of its own, which is compressed already. */
const TAKEN_UP_AT = startOf(TWO_FILES).replace('T09', 'T19');

const GROWN: Fixture['files'] = {
  ...appended(transcript(WAITING, WAITING_END)),
  ...appended(transcript(PLACED, PLACED_END)),
  ...appended(fileOf(GROWING, GROWING_END)),
  ...archived(COMPRESSED, COMPRESSED_ROLLOUT),
  ...long(MOST + 1, MOST, 41),
  ...archived(
    TWO_FILES,
    linesOf(
      session(
        TWO_FILES,
        (at) => [
          skillList(secondOf(at, 4), [LISTED_ALPHA]).slice(0, -1),
          skillList('no instant', [LISTED_ALPHA]),
          skillList(secondOf(at, 4), [
            '- alpha: Moved meanwhile. (file: /opt/moved/SKILL.md)',
            `- tools:beta: New meanwhile. (file: ${BETA})`,
          ]),
          command(secondOf(at, 5), 'call_beta', `cat ${BETA}`),
        ],
        TAKEN_UP_AT,
      ),
    ),
    TAKEN_UP_AT,
  ),
};

const NAMES: ReadonlyMap<JsonValue, string> = new Map([
  [sessionId(OFFERED), 'offered'],
  [sessionId(COMPRESSED), 'compressed'],
  [sessionId(GROWING), 'growing'],
  [sessionId(COPY), 'copy'],
  [sessionId(TWO_FILES), 'two files'],
  [sessionId(DAMAGED), 'damaged'],
  [sessionId(MENTIONING), 'mentioning'],
  [sessionId(SHELL), 'shell'],
  [sessionId(SCRIPT), 'script'],
  [sessionId(OTHERWISE), 'otherwise'],
  [sessionId(LONG), 'long'],
  [sessionId(OLD_AT_FIRST), 'old at first'],
  [sessionId(TOO_OLD_AT_FIRST), 'too old at first'],
  [sessionId(OLD_AT_GROWN), 'old at grown'],
  [sessionId(TOO_OLD_AT_GROWN), 'too old at grown'],
  [sessionId(ASKING), 'asking'],
  [sessionId(WAITING), 'waiting'],
  [sessionId(PLACED), 'placed'],
  [sessionId(LONG_AGO), 'long ago'],
]);

/** What is stored of the Skills of one Session, but for what depends on the machine. */
const skillsOf = (observation: Observation, action: string, name: string): Row[] =>
  rowsOf(observation, action, 'skill_observations').filter((row) => NAMES.get(row.session_id ?? null) === name);

const placesIn = (rows: readonly Row[], tier: string): Row =>
  Object.fromEntries(
    rows.filter((row) => row.tier === tier).map((row) => [String(row.skill_name), row.resolved_path ?? null]),
  );
const offeredIn = (rows: readonly Row[]): Row => placesIn(rows, 'exposed');

/** Which call read which Skill. The key of an observation names the Skill as its directory does. */
const readIn = (rows: readonly Row[]): Row =>
  Object.fromEntries(
    rows
      .filter(({ tier }) => tier === 'inferred')
      .map((row) => [String(row.observation_key), `${row.skill_name} in ${row.resolved_path}`]),
  );

/** The Skills that each call read, in the order of the alphabet. */
const readByCall = (rows: readonly Row[], calls: readonly unknown[]): JsonValue =>
  calls.map((_, index) =>
    rows
      .filter(({ observation_key: key }) => String(key).startsWith(`exec:call_${index}:`))
      .map(({ skill_name: name }) => String(name))
      .sort(),
  );

const inBoth = (project: (action: string) => JsonValue): JsonValue =>
  Object.fromEntries(['first', 'grown'].map((action) => [action, project(action)]));

const LIST: Row = {
  abroad: '/opt/été/skills/abroad',
  alpha: '/opt/skills/alpha',
  'never-read': '/opt/skills/never-read',
  placeless: null,
  spaced: '/opt/shared tools/skills/spaced',
  'tools:beta': '/opt/skills/beta',
};
const READ: Row = {
  'exec:call_again:alpha': 'alpha in /opt/skills/alpha',
  'exec:call_alpha:alpha': 'alpha in /opt/skills/alpha',
  // The list calls it by the name of its plugin too.
  'exec:call_beta:beta': 'tools:beta in /opt/skills/beta',
  'exec:call_late:late': 'late in /opt/skills/late',
  'exec:call_two:unlisted': 'unlisted in ~/.codex/skills/.system/unlisted',
  'exec:call_two:unlisted-too': 'unlisted-too in /opt/other/skills/unlisted-too',
};
const ALPHA_READ: Row = { 'exec:call_alpha:alpha': 'alpha in /opt/skills/alpha' };

const USE = ['args_present', 'resolved_path', 'skill_name', 'success'];
const usesIn = (rows: readonly Row[]): Row =>
  Object.fromEntries(rows.map((row) => [String(row.observation_key), pick(row, USE)]));

export const collectionSkills: Scenario = {
  cases: [
    ...sharedCases('collection.skills'),
    {
      // What Codex offers the model, whether it is read or not. The list that comes first counts, and in it the first
      // of a name.
      expected: LIST,
      id: 'collection.skills/list-of-codex',
      project: (observation) => offeredIn(skillsOf(observation, 'first', 'offered')),
    },
    {
      // Each call once, also when it is written twice or reads two. Nobody finds a document below a
      // directory whose name has a blank or a letter that is not ASCII.
      expected: READ,
      id: 'collection.skills/read-by-a-command',
      project: (observation) => readIn(skillsOf(observation, 'first', 'offered')),
    },
    {
      expected: [],
      id: 'collection.skills/mentioned-is-not-read',
      project: (observation) => skillsOf(observation, 'first', 'mentioning'),
    },
    {
      // Codex took the rollout away before the second collection. What it told stays.
      expected: inBoth(() => SHELL_COMMANDS.map(({ reads }) => reads)),
      id: 'collection.skills/commands-of-a-shell',
      project: (observation) => inBoth((action) => readByCall(skillsOf(observation, action, 'shell'), SHELL_COMMANDS)),
    },
    {
      expected: SCRIPTS.map(({ reads }) => reads),
      id: 'collection.skills/commands-of-a-script',
      project: (observation) => readByCall(skillsOf(observation, 'first', 'script'), SCRIPTS),
    },
    {
      // The first message has a list of nothing, which is none.
      expected: {
        'Big_Name.v2': '/opt/skills/beta',
        one: '/opt/skills/both',
        prose: null,
        two: '/opt/skills/both',
      },
      id: 'collection.skills/list-in-one-block-of-several',
      project: (observation) => offeredIn(skillsOf(observation, 'first', 'otherwise')),
    },
    {
      // Calls without a name are numbered as they come. A directory with two names in the list gives none.
      expected: {
        'exec:call_both:both': ['both', '2026-07-14T09:15:07.000Z'],
        'exec:call_number:alpha': ['alpha', '2026-07-14T09:15:09.000Z'],
        'exec:call_offset:alpha': ['alpha', '2026-07-14T09:15:08.000Z'],
        'exec:call_text:alpha': ['alpha', '2026-07-14T09:15:10.000Z'],
        'exec:record-1:alpha': ['alpha', '2026-07-14T09:15:06.000Z'],
        'exec:record-2:beta': ['Big_Name.v2', '2026-07-14T09:15:05.000Z'],
      },
      id: 'collection.skills/calls-that-are-written-otherwise',
      project: (observation) =>
        Object.fromEntries(
          skillsOf(observation, 'first', 'otherwise')
            .filter(({ tier }) => tier === 'inferred')
            .map((row) => [String(row.observation_key), [row.skill_name ?? null, row.observed_at ?? null]]),
        ),
    },
    {
      // Nobody could read the archive at first.
      expected: { first: {}, grown: ALPHA_READ },
      id: 'collection.skills/archive-that-becomes-whole',
      project: (observation) => inBoth((action) => readIn(skillsOf(observation, action, 'compressed'))),
    },
    {
      expected: {
        first: { offered: {}, read: ALPHA_READ },
        // The list says that a plugin has it. That is the same use as before, by another name.
        grown: {
          offered: { 'tools:alpha': '/opt/skills/alpha' },
          read: {
            'exec:call_alpha:alpha': 'tools:alpha in /opt/skills/alpha',
            'exec:call_begun:beta': 'beta in /opt/skills/beta',
            'exec:call_later:alpha': 'tools:alpha in /opt/skills/alpha',
            'exec:call_later:later': 'later in /opt/skills/later',
          },
        },
        row: 'the same',
      },
      id: 'collection.skills/growing-rollout',
      project: (observation) => {
        const rowIn = (action: string): JsonValue =>
          skillsOf(observation, action, 'growing').find((row) => row.observation_key === 'exec:call_alpha:alpha')?.id ??
          null;
        return {
          ...(inBoth((action) => {
            const rows = skillsOf(observation, action, 'growing');
            return { offered: offeredIn(rows), read: readIn(rows) };
          }) as Row),
          row: rowIn('first') === rowIn('grown') ? 'the same' : 'another one',
        };
      },
    },
    {
      // Codex offers and reads anew what it copied, in the place of the Session that goes on.
      expected: {
        offered: LIST,
        projects: ['/work/copy'],
        read: { ...READ, 'exec:call_own:beta': 'tools:beta in /opt/skills/beta' },
      },
      id: 'collection.skills/copied-history',
      project: (observation) => {
        const rows = skillsOf(observation, 'first', 'copy');
        return {
          offered: offeredIn(rows),
          projects: [...new Set(rows.map((row) => row.project_path ?? null))],
          read: readIn(rows),
        };
      },
    },
    {
      expected: {
        first: { offered: { alpha: '/opt/skills/alpha' }, read: ALPHA_READ },
        grown: {
          offered: { alpha: '/opt/skills/alpha', 'tools:beta': '/opt/skills/beta' },
          read: { ...ALPHA_READ, 'exec:call_beta:beta': 'tools:beta in /opt/skills/beta' },
        },
      },
      id: 'collection.skills/taken-up-in-another-rollout',
      project: (observation) =>
        inBoth((action) => {
          const rows = skillsOf(observation, action, 'two files');
          return { offered: offeredIn(rows), read: readIn(rows) };
        }),
    },
    {
      // A list is kept for 400 days to the millisecond, and what was read for good. Neither is written again.
      expected: {
        first: {
          'old at first': { exposed: instant(FIRST_MS), inferred: instant(FIRST_MS) },
          'old at grown': { exposed: instant(FIRST_MS), inferred: instant(FIRST_MS) },
          'too old at first': { inferred: instant(FIRST_MS) },
          'too old at grown': { exposed: instant(FIRST_MS), inferred: instant(FIRST_MS) },
        },
        grown: {
          'old at first': { inferred: instant(FIRST_MS) },
          'old at grown': { exposed: instant(FIRST_MS), inferred: instant(FIRST_MS) },
          'too old at first': { inferred: instant(FIRST_MS) },
          'too old at grown': { inferred: instant(FIRST_MS) },
        },
      },
      id: 'collection.skills/old-lists-are-forgotten',
      project: (observation) =>
        inBoth((action) =>
          Object.fromEntries(
            ['old at first', 'old at grown', 'too old at first', 'too old at grown'].map((name) => [
              name,
              Object.fromEntries(
                skillsOf(observation, action, name).map((row) => [String(row.tier), row.first_observed_at ?? null]),
              ),
            ]),
          ),
        ),
    },
    {
      expected: {
        toolu_again: { args_present: 0, resolved_path: null, skill_name: 'review', success: 1 },
        toolu_failed: { args_present: 0, resolved_path: null, skill_name: 'tools:failing', success: 0 },
        // Claude Code tells of the error in a text, which says nothing that a program can rely on.
        toolu_refused: { args_present: 0, resolved_path: null, skill_name: 'nowhere', success: null },
        'toolu_with-arguments': {
          args_present: 1,
          resolved_path: '/opt/shared skills/été',
          skill_name: 'review',
          success: 1,
        },
      },
      id: 'collection.skills/used-by-claude-code',
      project: (observation) => usesIn(skillsOf(observation, 'first', 'asking')),
    },
    {
      // It stays, however old it is, and also when Claude Code took the transcript away. One without a name is counted.
      expected: inBoth(() => ({
        'record-1-block-2': { args_present: 0, resolved_path: null, skill_name: 'by-its-old-name', success: null },
        toolu_one: { args_present: 0, resolved_path: null, skill_name: 'review', success: null },
      })),
      id: 'collection.skills/used-long-ago',
      project: (observation) => inBoth((action) => usesIn(skillsOf(observation, action, 'long ago'))),
    },
    {
      expected: [],
      id: 'collection.skills/what-was-asked-of-a-skill-is-not-repeated',
      project: ({ actions }) =>
        actions.flatMap(({ betrays = [], name }) => betrays.map((where) => ({ action: name, where }))),
    },
    {
      // The same use, of which more is known. What did not change is not written again.
      expected: {
        first: {
          toolu_placed: { args_present: 0, resolved_path: null, skill_name: 'review', success: 1 },
          toolu_waiting: { args_present: 0, resolved_path: null, skill_name: 'review', success: null },
        },
        grown: {
          toolu_placed: { args_present: 0, resolved_path: '/opt/skills/review', skill_name: 'review', success: 1 },
          toolu_waiting: { args_present: 0, resolved_path: null, skill_name: 'review', success: 1 },
        },
        written: { asking: [instant(FIRST_MS)], placed: [instant(GROWN_MS)], waiting: [instant(GROWN_MS)] },
      },
      id: 'collection.skills/result-that-comes-later',
      project: (observation) => ({
        ...(inBoth((action) =>
          usesIn(['placed', 'waiting'].flatMap((name) => skillsOf(observation, action, name))),
        ) as Row),
        written: Object.fromEntries(
          ['asking', 'placed', 'waiting'].map((name) => [
            name,
            [...new Set(skillsOf(observation, 'grown', name).map((row) => row.last_observed_at ?? null))],
          ]),
        ),
      }),
    },
    {
      expected: inBoth(() => ({ offered: MOST, read: MOST })),
      id: 'collection.skills/as-many-as-one-rollout-may-tell',
      project: (observation) =>
        inBoth((action) => {
          const rows = skillsOf(observation, action, 'long');
          const exposed = rows.filter(({ tier }) => tier === 'exposed').length;
          return { offered: exposed, read: rows.length - exposed };
        }),
    },
    {
      // Counted of the lists: two of the damaged Session, one without a date and one that is cut; both entries of the
      // rollout without a Session; and the name that is too long. Then at first the archive that nobody can read, and at
      // last two in the rollout of a Session that was taken up again, one that is cut and one without a date.
      // Of the reads: three of the damaged Session, for a call without a date counts for each Skill that it reads; two
      // of the rollout without a Session; the name that is too long; and at first the archive, and the half of a call at
      // the end of the growing rollout.
      // That one rollout has more reads than may be is said at first, and at last that one has more on its list.
      expected: {
        first: {
          claude: { cut: 0, left: 1 },
          lists: { cut: 0, left: 6 },
          reads: { cut: 1, left: 8 },
          said: [
            'unreadableHistoryFile: 1',
            'malformedHistoryLine: 5',
            'skillObservationValidation: 12',
            'skillObservationTruncated: no number',
          ],
        },
        grown: {
          claude: { cut: 0, left: 0 },
          lists: { cut: 1, left: 7 },
          reads: { cut: 0, left: 6 },
          said: ['malformedHistoryLine: 6', 'skillObservationValidation: 13', 'skillObservationTruncated: no number'],
        },
      },
      id: 'collection.skills/what-was-left-out-is-said',
      project: (observation) =>
        inBoth((action) => {
          const missedIn = (harness: string, tier: string): Row => {
            const states = rowsOf(observation, action, 'skill_observation_collection_state');
            const state = states.find((row) => row.harness_key === harness);
            return { cut: state?.[`${tier}_truncated`] ?? null, left: state?.[`${tier}_rejected`] ?? null };
          };
          return {
            claude: missedIn('claude', 'invocation'),
            lists: missedIn('codex', 'exposure'),
            reads: missedIn('codex', 'invocation'),
            said: warningsIn(observation, action, 'codex.sessions'),
          };
        }),
    },
  ],
  collects: ['collection.source/claude.sessions', 'collection.source/codex.sessions'],
  confidential: [ARGUMENTS, SOUGHT],
  fixture: { files: machineFiles, id: 'collection.skills', tools: {}, version: 1 },
  id: 'collection.skills',
  perform: async ({ play, remove, write }) => {
    await write(HISTORIES);
    await play('first', collecting(1, null), instant(FIRST_MS));
    await remove([...Object.keys(USED_LONG_AGO), ...Object.keys(IN_A_SHELL)]);
    await write(GROWN);
    await play('grown', collecting(2, null), instant(GROWN_MS));
  },
};
