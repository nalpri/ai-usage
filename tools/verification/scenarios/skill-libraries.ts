import { type JsonValue, sha256 } from '../digest';
import type { Fixture } from '../sandbox/fixture';

type Files = Fixture['files'];
type Links = NonNullable<Fixture['links']>;

/** The library that the settings name at first, the one its owner turns to, and one whose writers died at their work. */
export const LIBRARY = 'library';
export const SECOND = 'second-library';
export const LEFT_BEHIND = 'library-left-behind';
/** One with texts, files and entries of every kind, which its owner reaches by a link. */
export const ALL_SORTS = 'library-of-all-sorts';
/** Those that say in four ways what nobody can read of their switches. */
export const UNREAD = ['behind-a-link', 'below-a-link', 'later', 'half-right'].map((name) => `library-${name}`);
/** Which the settings name and nobody has. */
export const GONE = 'gone';
/** Where the owner keeps what no library has. */
export const OWN = 'own-things';

export const CLAUDE = '.claude/skills';
export const AGENTS = '.agents/skills';
const CURSOR = '.cursor/skills';
export const NEW = '.new/deep/skills';
const LINKED = '.linked-skills';

export const markdown = (name: string, purpose: string, more: readonly string[] = []): string =>
  ['---', `name: ${name}`, `description: To ${purpose}`, ...more, '---', `# To ${purpose}`, ''].join('\n');

/** The text that its owner finds, and the one that the scenario begins with. */
export const FIRST_NOTES = markdown('write-notes', 'write a note');
export const NOTES = markdown('write-notes', 'write notes');
export const OTHER_NOTES = markdown('write-notes', 'write other notes');
/** An estimate says that these are 5,000 tokens. */
export const LONG = `${markdown('long', 'be long')}${'x '.repeat(3703)}`;

export const textOf = (library: string, skill: string): string => `${library}/skills/${skill}/SKILL.md`;
export const stateOf = (library: string): string => `${library}/.skill-tracker/state.json`;

/** Which Skills are switched off, with something that another version of the application keeps there. */
export const stateWith = (enabled: Readonly<Record<string, boolean>>) => ({
  skillEnabledByName: enabled,
  skillOriginByName: { copied: 'own' },
  version: 1,
});

const target = (path: string, { enabled = true, kind = 'native' } = {}) => ({
  enabled,
  kind,
  path: `<home>/${path}`,
  scope: 'system',
});
const TARGETS = {
  agents: target(AGENTS, { kind: 'standard-interop' }),
  'below-a-file': target(`${LIBRARY}/README.md/skills`, { enabled: false, kind: 'custom' }),
  claude: target(CLAUDE),
  cursor: target(CURSOR, { enabled: false }),
  linked: target(LINKED),
  new: target(NEW),
};

type Settings = Readonly<Record<string, JsonValue>>;
export const settingsOf = (library: string, targets: Settings = TARGETS): Settings => ({
  sourceRepoPath: `<home>/${library}`,
  targets,
});
export const ONE_TARGET: Settings = { claude: TARGETS.claude };
export const UNKNOWN_TARGET: Settings = { claude: target(CLAUDE, { kind: 'none' }) };

/** A directory of tools that is reached by a link, and one of a tool that its owner does not link to. */
export const THROUGH = 'by-name/tools';
const OFF = `${OWN}/off`;
/** One file, one text and one Skill have exactly as many tokens as are told: 5, which are three words, 45 and 50. */
const bounds = (warn: number, high: number) => ({ high, warn });
/** The targets are not in the order of their names, and the library is written as nobody would. */
export const ALL_SETTINGS: Settings = {
  connectors: { tool: { consumesTargets: ['through'], enabled: true } },
  ignoredTargetFindings: ['synthetic'],
  projectPaths: [`<home>/${OWN}`],
  projectsRootPath: `<home>/${OWN}`,
  sourceRepoPath: `<home>/${OWN}/../by-name/`,
  targets: {
    through: target(THROUGH, { kind: 'custom' }),
    off: target(OFF, { enabled: false }),
    behind: target('by-name/not-there/skills', { enabled: false }),
  },
  tokenThresholds: { referenceFile: bounds(5, 100), skillMd: bounds(10, 45), totalSkill: bounds(50, 100) },
};

/** Of another page. */
const LABELS = [{ campaignKey: 'one', label: 'First' }];
export const configurationWith = (skills: Settings): Settings => ({ campaignLabelOverrides: LABELS, skills });

const plain = (texts: Readonly<Record<string, string>>): Files =>
  Object.fromEntries(Object.entries(texts).map(([file, content]) => [file, { content }]));

export const textBefore = (skill: string): string => markdown(skill, 'be edited');
/** One that was only taken away is no text to its last byte, and comes back as it was. */
export const BYTES_TAKEN = Buffer.concat([Buffer.from(textBefore('claimed')), Buffer.from([0xff])]);
export const textAfter = (skill: string): string => markdown(skill, 'have been edited');

/** What a writer notes before each step of an edit, so that the next one can bring it to an end. */
const noteOf = (skill: string, phase: 'claimed' | 'prepared' | 'published'): string =>
  `${JSON.stringify({
    baseSha256: sha256(skill === 'claimed' ? BYTES_TAKEN : textBefore(skill)),
    newSha256: sha256(textAfter(skill)),
    operationId: skill,
    phase,
    tempName: `.SKILL.md.ai-usage.${skill}.tmp`,
    version: 1,
  })}\n`;

const beside = (skill: string, name: string): string => `${LEFT_BEHIND}/skills/${skill}/.SKILL.md.ai-usage.${name}`;
const noted = (skill: string): string => beside(skill, 'journal.json');
const claimed = (skill: string): string => beside(skill, 'claim');
const edited = (skill: string): string => beside(skill, `${skill}.tmp`);

/** As the writer leaves it when it dies between taking the text from its place and noting so. */
export const TAKEN: Files = plain({
  [claimed('announced')]: textBefore('announced'),
  [noted('announced')]: noteOf('announced', 'prepared'),
});
/** The same a step later. */
export const TAKEN_AND_NOTED: Files = plain({
  [claimed('taken')]: textBefore('taken'),
  [noted('taken')]: noteOf('taken', 'claimed'),
});

/** An edit that ended at each of its steps, by the name of the Skill. */
const INTERRUPTED: Files = {
  // Taken, and nothing else.
  [claimed('claimed')]: { content: BYTES_TAKEN.toString('base64'), encoding: 'base64' },
  ...plain({
    // Only announced.
    [noted('announced')]: noteOf('announced', 'prepared'),
    [textOf(LEFT_BEHIND, 'announced')]: textBefore('announced'),
    // Taken from its place, with the new text beside it.
    [claimed('taken')]: textBefore('taken'),
    [edited('taken')]: textAfter('taken'),
    [noted('taken')]: noteOf('taken', 'claimed'),
    // The new text is in its place, which nobody noted.
    [claimed('placed')]: textBefore('placed'),
    [noted('placed')]: noteOf('placed', 'claimed'),
    [textOf(LEFT_BEHIND, 'placed')]: textAfter('placed'),
    // Noted as well, and the old text is gone.
    [noted('published')]: noteOf('published', 'published'),
    [textOf(LEFT_BEHIND, 'published')]: textAfter('published'),
    // Noted, and the old text is still there.
    [claimed('noted')]: textBefore('noted'),
    [noted('noted')]: noteOf('noted', 'published'),
    [textOf(LEFT_BEHIND, 'noted')]: textAfter('noted'),
    // All is done but for the note.
    [noted('named')]: noteOf('named', 'published'),
    [textOf(LEFT_BEHIND, 'named')]: textAfter('named'),
    [noted('claimed')]: noteOf('claimed', 'prepared'),
    // Taken and noted, and there is no new text yet.
    [claimed('without-text')]: textBefore('without-text'),
    [noted('without-text')]: noteOf('without-text', 'claimed'),
    // Put back, and all else is still there.
    [edited('restored')]: textAfter('restored'),
    [noted('restored')]: noteOf('restored', 'claimed'),
    [textOf(LEFT_BEHIND, 'restored')]: textBefore('restored'),
    // The new text was only half written.
    [claimed('half-written')]: textBefore('half-written'),
    [edited('half-written')]: textAfter('half-written').slice(0, 20),
    [noted('half-written')]: noteOf('half-written', 'claimed'),
    // Nobody can read the note.
    [claimed('cut-short')]: textBefore('cut-short'),
    [noted('cut-short')]: noteOf('cut-short', 'claimed').slice(0, 40),
    // There is no note at all.
    [claimed('without-note')]: textBefore('without-note'),
    // What was taken is not what the note says.
    [claimed('other-text')]: textAfter('other-text'),
    [noted('other-text')]: noteOf('other-text', 'claimed'),
    // Put back, but for the last step.
    [textOf(LEFT_BEHIND, 'put-back')]: textBefore('put-back'),
    // Taken from its place, where another program wrote a new one meanwhile.
    [claimed('in-conflict')]: textBefore('in-conflict'),
    [edited('in-conflict')]: textAfter('in-conflict'),
    [noted('in-conflict')]: noteOf('in-conflict', 'claimed'),
    [textOf(LEFT_BEHIND, 'in-conflict')]: markdown('in-conflict', 'be written by another program'),
    // The new text is there twice, and not under two names: the library was copied since.
    [claimed('copied-since')]: textBefore('copied-since'),
    [edited('copied-since')]: textAfter('copied-since'),
    [noted('copied-since')]: noteOf('copied-since', 'claimed'),
    [textOf(LEFT_BEHIND, 'copied-since')]: textAfter('copied-since'),
  }),
};

/** The lock of a writer on another host, which has not been heard of for a day. */
const OLD_LOCK = JSON.stringify({
  createdAt: '2026-07-14T09:00:00.000Z',
  heartbeatAt: '2026-07-14T09:00:01.000Z',
  hostname: 'another-host',
  ownerId: 'synthetic',
  pid: 1,
  version: 1,
});

/** The lock of a program of this machine that died a moment ago: too young to be taken over from a living one. */
export const lockOfTheDead = (now: string): Files => {
  const died = new Date(Date.parse(now) - 500).toISOString();
  const lock = { createdAt: died, heartbeatAt: died, hostname: 'fixture-host', ownerId: 'synthetic', pid: 4_000_000 };
  return plain({ [`${textOf(LEFT_BEHIND, 'taken')}.ai-usage.lock`]: JSON.stringify({ ...lock, version: 1 }) });
};

const inAllSorts = (skill: string, file: string): string => `${ALL_SORTS}/skills/${skill}/${file}`;
/** With all that people write there. */
const FIELDS = `---
name: "all-fields"
description: 'Use when: there is a colon'
disable-model-invocation: true
allowed-tools:
  - Read
  - Write
hooks:
metadata:
  colour: blue
# of nobody: this
no field
description: again
---
# All fields
`;
/** It begins with a mark of the order of its bytes, and one of them is no letter. */
export const MARKED = Buffer.concat([
  Buffer.from(`\uFEFF${markdown('marked', 'be marked')}`),
  Buffer.from([0x66, 0xff, 0x0a]),
]);
/** One more than a file may have to be counted, and one more than a text may. */
const LONG_FILE = 'a '.repeat(100_000).concat('a');
const LONG_TEXT = 'a'.repeat(262_145);

const ALL_SORTS_FILES: Files = {
  ...plain({
    [stateOf(ALL_SORTS)]: JSON.stringify({
      note: 'synthetic',
      skillEnabledByName: {},
      skillOriginByName: { 'No Skill': 'own', 'all-fields': 'own', windows: 5 },
      version: 1,
    }),
    [textOf(ALL_SORTS, 'all-fields')]: FIELDS,
    [inAllSorts('all-fields', 'references/deep/one.md')]: 'Three short words.',
    [inAllSorts('all-fields', 'references/long.txt')]: LONG_FILE,
    [inAllSorts('all-fields', 'references/SKILL.md')]: 'Not counted.',
    [inAllSorts('all-fields', 'node_modules/one.md')]: 'Not counted either.',
    [inAllSorts('all-fields', 'references/zero.bin')]: 'a\0b',
    [inAllSorts('Not_A_Name', 'SKILL.md')]: markdown('not-a-name', 'have no name'),
    [inAllSorts('without-text', 'notes.md')]: 'Synthetic.',
    [textOf(ALL_SORTS, 'windows')]: markdown('windows', 'be written there').replaceAll('\n', '\r\n'),
    [textOf(ALL_SORTS, 'too-long')]: LONG_TEXT,
    [textOf(ALL_SORTS, 'new')]: markdown('new', 'be linked'),
    [textOf(ALL_SORTS, 'misnamed')]: markdown('other-name', 'have another name'),
    [`${ALL_SORTS}/beside/SKILL.md`]: markdown('beside', 'be beside the Skills'),
    [`${ALL_SORTS}/tools/B.txt`]: 'Synthetic.',
    [`${ALL_SORTS}/tools/a.txt`]: 'Synthetic.',
    [`${ALL_SORTS}/tools/.system/keep.txt`]: 'Synthetic.',
    [stateOf(UNREAD[2] ?? '')]: JSON.stringify({ skillEnabledByName: {}, version: 2 }),
    [stateOf(UNREAD[3] ?? '')]: JSON.stringify({ skillEnabledByName: { one: true, two: 'yes' }, version: 1 }),
    [`${UNREAD[0]}/README.md`]: 'Synthetic.',
    [`${UNREAD[1]}/switches/state.json`]: JSON.stringify(stateWith({})),
    [`${OFF}/keep.txt`]: 'Synthetic.',
    [`${OWN}/switches/state.json`]: JSON.stringify(stateWith({})),
  }),
  [textOf(ALL_SORTS, 'marked')]: { content: MARKED.toString('base64'), encoding: 'base64' },
};

export const LIBRARY_FILES: Files = {
  ...ALL_SORTS_FILES,
  ...plain({
    '.config/ai-usage/config.json': `${JSON.stringify(configurationWith(settingsOf(LIBRARY)), null, 2)}\n`,
    [`${AGENTS}/of-nobody/SKILL.md`]: markdown('of-nobody', 'be of nobody'),
    [`${CLAUDE}/copied/SKILL.md`]: markdown('copied', 'be copied'),
    [`${CURSOR}/read-me.txt`]: 'Synthetic.\n',
    [`${LIBRARY}/README.md`]: 'Synthetic.\n',
    [textOf(LIBRARY, 'copied')]: markdown('copied', 'be copied'),
    [textOf(LIBRARY, 'misnamed')]: markdown('another-name', 'be called something else'),
    [textOf(LIBRARY, 'plan-work')]: markdown('plan-work', 'plan work', ['colour: blue']),
    [textOf(LIBRARY, 'switched-off')]: markdown('switched-off', 'be switched off'),
    [`${OWN}/plan-work/SKILL.md`]: markdown('plan-work', 'plan work otherwise'),
    [`${OWN}/outside/SKILL.md`]: markdown('outside', 'be outside of every library'),
    [stateOf(LEFT_BEHIND)]: '{"version": 1,',
    [textOf(LEFT_BEHIND, 'locked')]: markdown('locked', 'be locked'),
    [`${textOf(LEFT_BEHIND, 'announced')}.ai-usage.lock`]: OLD_LOCK,
    [`${SECOND}/README.md`]: 'Synthetic.\n',
    [textOf(SECOND, 'long')]: LONG,
    [textOf(SECOND, 'plan-work')]: markdown('plan-work', 'plan other work'),
    [textOf(SECOND, 'write-notes')]: OTHER_NOTES,
  }),
  ...INTERRUPTED,
  // Git gives every file this mode.
  [stateOf(LIBRARY)]: { content: `${JSON.stringify(stateWith({ 'switched-off': false }))}\n`, mode: '644' },
  // Its owner lets others read it.
  [textOf(LIBRARY, 'write-notes')]: { content: FIRST_NOTES, mode: '640' },
};

const atHome = (place: string): string => `<home>/${place}`;

const ALL_SORTS_LINKS: Links = {
  'by-name': { to: atHome(ALL_SORTS) },
  [`${OFF}/windows`]: { to: atHome('by-name/skills/windows') },
  [`${ALL_SORTS}/tools/misnamed`]: { to: atHome('by-name/skills/misnamed') },
  // It leads to the Skill, but not by the name that the settings have.
  [`${ALL_SORTS}/tools/all-fields`]: { to: atHome(`${ALL_SORTS}/skills/all-fields`) },
  // It leads to itself.
  [`${ALL_SORTS}/tools/marked`]: { to: 'marked' },
  // Of somebody else, with the name of a Skill that will be off.
  [`${ALL_SORTS}/tools/windows`]: { to: atHome(`${OWN}/outside`) },
  // What a repair leaves that was ended in the middle.
  [`${ALL_SORTS}/tools/.windows.0f0e0d0c-0b0a-4908-8706-050403020100.old`]: { to: atHome(GONE) },
  [inAllSorts('all-fields', 'B-link')]: { to: 'SKILL.md' },
  [inAllSorts('all-fields', 'a-link')]: { to: 'SKILL.md' },
  // Whoever puts the library back finds it where it was.
  '.codex/skills/write-notes': { to: atHome(`${GONE}/skills/write-notes`) },
  [`${ALL_SORTS}/skills/again`]: { to: 'all-fields' },
  [`${ALL_SORTS}/skills/beside`]: { to: '../beside' },
  [stateOf(UNREAD[0] ?? '')]: { to: atHome(`${OWN}/switches/state.json`) },
  // It stays within the library, and is a link all the same.
  [`${UNREAD[1]}/.skill-tracker`]: { to: 'switches' },
};

export const LIBRARY_LINKS: Links = {
  ...ALL_SORTS_LINKS,
  // Another name of a text, which keeps the text that it had.
  [`${OWN}/notes-again`]: { sameFileAs: textOf(LIBRARY, 'write-notes') },
  // Made by hand, and as good as any other.
  [`${AGENTS}/write-notes`]: { to: `../../${LIBRARY}/skills/write-notes` },
  [`${CLAUDE}/plan-work`]: { to: atHome(`${OWN}/plan-work`) },
  [`${CLAUDE}/switched-off`]: { to: atHome(`${LIBRARY}/skills/switched-off`) },
  [`${CLAUDE}/to-somewhere`]: { to: atHome(OWN) },
  [`${CLAUDE}/write-notes`]: { to: atHome('gone/write-notes') },
  [LINKED]: { to: atHome(CLAUDE) },
  // Neither is a Skill of the library.
  [`${LIBRARY}/skills/outside`]: { to: atHome(`${OWN}/outside`) },
  [textOf(LIBRARY, 'text-elsewhere')]: { to: atHome(`${OWN}/outside/SKILL.md`) },
  // The new text has two names until the writer takes one away.
  [edited('placed')]: { sameFileAs: textOf(LEFT_BEHIND, 'placed') },
  [edited('published')]: { sameFileAs: textOf(LEFT_BEHIND, 'published') },
  [edited('noted')]: { sameFileAs: textOf(LEFT_BEHIND, 'noted') },
  [claimed('restored')]: { sameFileAs: textOf(LEFT_BEHIND, 'restored') },
  [claimed('put-back')]: { sameFileAs: textOf(LEFT_BEHIND, 'put-back') },
  [`${textOf(LEFT_BEHIND, 'locked')}.ai-usage.lock`]: { to: atHome(`${OWN}/lock`) },
};
