import { type JsonValue, sha256 } from '../digest';
import type { Fixture } from '../sandbox/fixture';

type Files = Fixture['files'];
type Links = NonNullable<Fixture['links']>;

/** The library that the settings name at first, the one its owner turns to, and one whose writers died at their work. */
export const LIBRARY = 'library';
export const SECOND = 'second-library';
export const LEFT_BEHIND = 'library-left-behind';
/** Where the owner keeps what no library has. */
const OWN = 'own-things';

export const CLAUDE = '.claude/skills';
export const AGENTS = '.agents/skills';
const CURSOR = '.cursor/skills';
export const NEW = '.new/deep/skills';
const LINKED = '.linked-skills';

export const markdown = (name: string, purpose: string, more: readonly string[] = []): string =>
  ['---', `name: ${name}`, `description: To ${purpose}`, ...more, '---', `# To ${purpose}`, ''].join('\n');

export const NOTES = markdown('write-notes', 'write notes');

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

/** Of another page. */
const LABELS = [{ campaignKey: 'one', label: 'First' }];
export const configurationWith = (skills: Settings): Settings => ({ campaignLabelOverrides: LABELS, skills });

const plain = (texts: Readonly<Record<string, string>>): Files =>
  Object.fromEntries(Object.entries(texts).map(([file, content]) => [file, { content }]));

export const textBefore = (skill: string): string => markdown(skill, 'be edited');
export const textAfter = (skill: string): string => markdown(skill, 'have been edited');

/** What a writer notes before each step of an edit, so that the next one can bring it to an end. */
const noteOf = (skill: string, phase: 'claimed' | 'prepared' | 'published'): string =>
  `${JSON.stringify({
    baseSha256: sha256(textBefore(skill)),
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

/** An edit that ended at each of its steps, by the name of the Skill. */
const INTERRUPTED: Files = plain({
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
  // Put back, but for the last step.
  [textOf(LEFT_BEHIND, 'put-back')]: textBefore('put-back'),
  // Taken from its place, where another program wrote a new one meanwhile.
  [claimed('in-conflict')]: textBefore('in-conflict'),
  [edited('in-conflict')]: textAfter('in-conflict'),
  [noted('in-conflict')]: noteOf('in-conflict', 'claimed'),
  [textOf(LEFT_BEHIND, 'in-conflict')]: markdown('in-conflict', 'be written by another program'),
});

/** The lock of a writer on another host, which has not been heard of for a day. */
const OLD_LOCK = JSON.stringify({
  createdAt: '2026-07-14T09:00:00.000Z',
  heartbeatAt: '2026-07-14T09:00:01.000Z',
  hostname: 'another-host',
  ownerId: 'synthetic',
  pid: 1,
  version: 1,
});

export const LIBRARY_FILES: Files = {
  ...plain({
    '.config/ai-usage/config.json': `${JSON.stringify(configurationWith(settingsOf(LIBRARY)), null, 2)}\n`,
    [`${AGENTS}/of-nobody/SKILL.md`]: markdown('of-nobody', 'be of nobody'),
    [`${CLAUDE}/copied/SKILL.md`]: markdown('copied', 'be copied'),
    [`${CURSOR}/read-me.txt`]: 'Synthetic.\n',
    [`${LIBRARY}/README.md`]: 'Synthetic.\n',
    [stateOf(LIBRARY)]: `${JSON.stringify(stateWith({ 'switched-off': false }))}\n`,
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
    [textOf(SECOND, 'plan-work')]: markdown('plan-work', 'plan other work'),
    [textOf(SECOND, 'write-notes')]: markdown('write-notes', 'write other notes'),
  }),
  ...INTERRUPTED,
  // Its owner lets others read it.
  [textOf(LIBRARY, 'write-notes')]: { content: NOTES, mode: '640' },
};

const atHome = (place: string): string => `<home>/${place}`;

export const LIBRARY_LINKS: Links = {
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
  [claimed('put-back')]: { sameFileAs: textOf(LEFT_BEHIND, 'put-back') },
  [`${textOf(LEFT_BEHIND, 'locked')}.ai-usage.lock`]: { to: atHome(`${OWN}/lock`) },
};
