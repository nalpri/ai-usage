import { byCodeUnit, canonicalJson, type JsonValue, sha256 } from '../digest';
import { type Observation, type ProcedureCall, recordOf, valueAt } from '../replay/action';
import { contentOf, isPrivateFile } from '../replay/files';
import type { Scenario } from '../replay/replay';
import { listIn, type Row } from './projections';
import { sharedCases } from './shared-cases';
import {
  AGENTS,
  ALL_SETTINGS,
  ALL_SORTS,
  BYTES_TAKEN,
  CLAUDE,
  configurationWith,
  FIRST_NOTES,
  GONE,
  LEFT_BEHIND,
  LIBRARY,
  LIBRARY_FILES,
  LIBRARY_LINKS,
  lockOfTheDead,
  MARKED,
  markdown,
  NEW,
  NOTES,
  ONE_TARGET,
  SECOND,
  settingsOf,
  stateOf,
  stateWith,
  TAKEN,
  TAKEN_AND_NOTED,
  textAfter,
  textBefore,
  textOf,
  UNKNOWN_TARGET,
  UNREAD,
} from './skill-libraries';

const instant = (minute: number): string => new Date(Date.UTC(2026, 6, 15, 10, minute)).toISOString();

export const NOTES_CHANGED = `${NOTES}Shorter — 短い.\n`;
export const NOTES_OF_ANOTHER_PROGRAM = `${NOTES}Changed in an editor.\n`;
const NOTES_AFTER_ALL = `${NOTES_OF_ANOTHER_PROGRAM}Changed on the page.\n`;
/** One byte more than a Skill may have, and one letter less. */
const TOO_LONG = `${'é'.repeat(131_072)}.`;

const ask = (procedure: string, input: ProcedureCall['input'] = {}): ProcedureCall => ({
  input,
  procedure: `skills.${procedure}`,
});
const read = (skillName: string): ProcedureCall => ask('managedMarkdown', { skillName });
/** As many bytes as a text may have. */
const LONGEST = 'a'.repeat(262_144);

export const save = (content: string, before: string, skillName = 'write-notes'): ProcedureCall =>
  ask('saveManagedMarkdown', { baseSha256: sha256(before), content, skillName });
const toggle = (skillName: string, enabled: boolean): ProcedureCall => ask('toggleProjection', { enabled, skillName });
const reconcile = (skillName: string): ProcedureCall => ask('reconcileOne', { skillName });
const create = (targetId: string): ProcedureCall => ask('createTargetDirectory', { targetId });

type Calls = Readonly<Record<string, ProcedureCall>>;

const at = (path: string): string => `<home>/${path}`;

const ACTIONS = {
  shown: { all: ask('snapshot'), again: ask('refreshSnapshot') },
  'before anything was linked': {
    saved: save(NOTES, FIRST_NOTES),
    // The place of its link has one to somewhere else.
    'switched off': toggle('plan-work', false),
    'switched on': toggle('plan-work', true),
  },
  previewed: { once: ask('previewReconcileAll'), twice: ask('previewReconcileAll') },
  // Another program was faster than whoever looked at the preview.
  applied: { once: ask('reconcileAll'), twice: ask('reconcileAll') },
  read: {
    'a Skill': read('write-notes'),
    'a text that is elsewhere': read('text-elsewhere'),
    'no name of a Skill': read('../plan-work'),
    'one outside of the library': read('outside'),
    'one that is not there': read('no-such'),
  },
  saved: {
    first: save(NOTES_CHANGED, NOTES),
    'over what was changed meanwhile': save(NOTES, NOTES),
    'what is there already': save(NOTES_CHANGED, NOTES_CHANGED),
  },
  'edited elsewhere': { 'over the edit': save(NOTES, NOTES_CHANGED), read: read('write-notes') },
  'saved after all': { 'with the edit': save(NOTES_AFTER_ALL, NOTES_OF_ANOTHER_PROGRAM) },
  'not saved': {
    'a digest that is none': ask('saveManagedMarkdown', { baseSha256: 'x', content: NOTES, skillName: 'write-notes' }),
    'a text that is elsewhere': save(NOTES, markdown('outside', 'be outside of every library'), 'text-elsewhere'),
    'one outside of the library': save(NOTES, markdown('outside', 'be outside of every library'), 'outside'),
    'one that is not there': save(NOTES, NOTES, 'no-such'),
    'too long': save(TOO_LONG, NOTES_AFTER_ALL),
  },
  'switched off': {
    linked: toggle('write-notes', false),
    'one that was copied': toggle('copied', false),
    'one that was off and has a link': reconcile('switched-off'),
  },
  'switched on': {
    // The links come with the next one.
    on: toggle('write-notes', true),
    linked: reconcile('write-notes'),
    'no Skill of the library': toggle('no-such', true),
    'one that has another name': reconcile('misnamed'),
  },
  created: {
    new: create('new'),
    'new once more': create('new'),
    'below a file': create('below-a-file'),
    'in the place of a link': create('linked'),
    unknown: create('no-such'),
  },
  'turned to another library': { saved: ask('saveConfig', settingsOf(SECOND)), previewed: ask('previewReconcileAll') },
  repaired: { all: ask('reconcileAll') },
  'configured otherwise': {
    'a kind of target that nobody knows': ask('saveConfig', settingsOf(LIBRARY, UNKNOWN_TARGET)),
    'a member that nobody knows': ask('saveConfig', { ...settingsOf(SECOND), note: 'synthetic' }),
    'an empty path': ask('saveConfig', { sourceRepoPath: ' ' }),
  },
  // The first switch of a library makes the file of them.
  'switched on in another library': { 'one that is on': toggle('write-notes', true) },
  'turned to all sorts': { saved: ask('saveConfig', ALL_SETTINGS), 'one switched off': toggle('windows', false) },
  'changed all sorts': {
    all: ask('reconcileAll'),
    'an invalid one': reconcile('misnamed'),
    'an invalid one switched off': toggle('misnamed', false),
    'below a link': create('behind'),
    'by another name': read('again'),
    'beside the Skills': read('beside'),
    marked: read('marked'),
    'marked and saved': ask('saveManagedMarkdown', {
      baseSha256: new Bun.CryptoHasher('sha256').update(MARKED).digest('hex'),
      content: '\uFEFFSynthetic.\n',
      skillName: 'marked',
    }),
    'one that is too long': save(NOTES, `${LONGEST}a`, 'too-long'),
    'one that is too long to be read': read('too-long'),
    'as long as it may be': save(LONGEST, markdown('new', 'be linked'), 'new'),
  },
  'turned to switches nobody can read': {
    ...Object.fromEntries(
      UNREAD.map((library) => [library, ask('saveConfig', { sourceRepoPath: `<home>/${library}`, targets: {} })]),
    ),
    'one switched off': toggle('two', false),
  },
  'turned to what is gone': {
    saved: ask('saveConfig', { sourceRepoPath: `<home>/${GONE}` }),
    'all links': ask('reconcileAll'),
    'one that nobody has': reconcile('no-such'),
    'one switched off': toggle('write-notes', false),
  },
  // What each interrupted edit left is brought to an end by the first look at the library.
  'turned to what was left behind': { saved: ask('saveConfig', settingsOf(LEFT_BEHIND, ONE_TARGET)) },
  'read what was left behind': Object.fromEntries(
    [
      'announced',
      'claimed',
      'half-written',
      'taken',
      'placed',
      'restored',
      'copied-since',
      'published',
      'put-back',
      'in-conflict',
      'locked',
    ].map((skill) => [skill, read(skill)]),
  ),
  'refused what was left behind': {
    'one in conflict': save(NOTES, markdown('in-conflict', 'be written by another program'), 'in-conflict'),
    'one that is locked': save(NOTES, markdown('locked', 'be locked'), 'locked'),
    // Nobody can read which Skills are off.
    'all links': ask('reconcileAll'),
    'one switched off': toggle('announced', false),
    previewed: ask('previewReconcileAll'),
  },
  // Its first look ends the edit that was taken, and a text is no switch.
  'saved what was left behind': { taken: save(NOTES, textBefore('taken'), 'taken') },
  'turned to nothing': {
    saved: ask('saveConfig', {}),
    previewed: ask('previewReconcileAll'),
    read: read('write-notes'),
  },
  // Somebody wrote what is no path there.
  'settings nobody can read': {
    all: ask('snapshot'),
    again: ask('refreshSnapshot'),
    'all links': ask('reconcileAll'),
    'a link': reconcile('write-notes'),
    'a new target': create('new'),
    previewed: ask('previewReconcileAll'),
    saved: ask('saveConfig', settingsOf(LIBRARY)),
    'a text': read('write-notes'),
    'a new text': save(NOTES, NOTES_AFTER_ALL),
    'one switched off': toggle('write-notes', false),
  },
} satisfies Readonly<Record<string, Calls>>;

export type Action = keyof typeof ACTIONS;

/** Which of the calls of an action has this name. */
export const placeOf = (action: Action, name: string): number => Object.keys(ACTIONS[action]).indexOf(name);

const linkTo = (action: Action, change: 'added' | 'modified', target: string, library: string) => (skill: string) => ({
  action,
  change,
  kind: 'symlink',
  leadsTo: at(`${library}/skills/${skill}`),
  path: at(`${target}/${skill}`),
});
const removed = (action: Action, ...paths: readonly string[]) =>
  paths.map((path) => ({ action, change: 'removed', path: at(path) }));
const written = (action: Action, path: string, content: JsonValue, mode = '600') => ({
  action,
  change: 'modified',
  content,
  kind: 'file',
  mode,
  path: at(path),
});
const made = (action: Action, path: string, mode: string) => ({
  action,
  change: 'added',
  kind: 'directory',
  mode,
  path: at(path),
});
const SETTINGS = '.config/ai-usage/config.json';
const BOTH = ['plan-work', 'write-notes'];
const traces = (action: Action, skill: string, ...names: readonly string[]) =>
  removed(action, ...names.map((name) => `${LEFT_BEHIND}/skills/${skill}/.SKILL.md.ai-usage.${name}`));
const leftIn = (skill: string, ...names: readonly string[]) =>
  traces('turned to what was left behind', skill, ...names);
/** A text that is in its place again. */
const inItsPlace = (action: Action, skill: string, text = textBefore(skill)) => ({
  ...written(action, textOf(LEFT_BEHIND, skill), text),
  change: 'added',
});
/** The path is made of the one in the settings, written plainly. */
const repairedThrough = (skill: string) => ({
  action: 'changed all sorts',
  change: 'modified',
  kind: 'symlink',
  leadsTo: at(`by-name/skills/${skill}`),
  path: at(`${ALL_SORTS}/tools/${skill}`),
});

/** The text of an interrupted edit, at its place again. */
const back = (skill: string, content: JsonValue = textBefore(skill)) => ({
  ...written('turned to what was left behind', textOf(LEFT_BEHIND, skill), content),
  change: 'added',
});

/** Whatever else an action does is none of its business: no other file is touched, and no trace of an edit stays. */
const CHANGED_FILES = [
  written(
    'before anything was linked',
    stateOf(LIBRARY),
    stateWith({ 'plan-work': true, 'switched-off': false }),
    '644',
  ),
  written('before anything was linked', textOf(LIBRARY, 'write-notes'), NOTES, '640'),
  linkTo('applied', 'added', AGENTS, LIBRARY)('plan-work'),
  ...BOTH.map(linkTo('applied', 'modified', CLAUDE, LIBRARY)),
  made('applied', '.config/ai-usage/skills-projection-locks', '700'),
  written('saved', textOf(LIBRARY, 'write-notes'), NOTES_CHANGED, '640'),
  // The other program wrote a file of its own, which has another mode.
  written('saved after all', textOf(LIBRARY, 'write-notes'), NOTES_AFTER_ALL),
  ...removed('switched off', `${AGENTS}/write-notes`, `${CLAUDE}/switched-off`, `${CLAUDE}/write-notes`),
  // Others may still read it.
  written(
    'switched off',
    stateOf(LIBRARY),
    stateWith({ copied: false, 'plan-work': true, 'switched-off': false, 'write-notes': false }),
    '644',
  ),
  ...[AGENTS, CLAUDE].map((target) => linkTo('switched on', 'added', target, LIBRARY)('write-notes')),
  written(
    'switched on',
    stateOf(LIBRARY),
    stateWith({ copied: false, 'no-such': true, 'plan-work': true, 'switched-off': false, 'write-notes': true }),
    '644',
  ),
  ...['.new', '.new/deep', NEW].map((path) => made('created', path, '755')),
  written('turned to another library', SETTINGS, configurationWith(settingsOf(SECOND))),
  ...[AGENTS, CLAUDE].flatMap((target) => [
    linkTo('repaired', 'added', target, SECOND)('long'),
    ...BOTH.map(linkTo('repaired', 'modified', target, SECOND)),
  ]),
  ...['long', ...BOTH].map(linkTo('repaired', 'added', NEW, SECOND)),
  made('repaired', `${SECOND}/.skill-tracker`, '700'),
  // Written once more, with what it says already.
  { action: 'configured otherwise', change: 'touched', path: at(SETTINGS) },
  {
    ...written('switched on in another library', stateOf(SECOND), {
      skillEnabledByName: { 'write-notes': true },
      version: 1,
    }),
    change: 'added',
  },
  written('turned to all sorts', SETTINGS, configurationWith(ALL_SETTINGS)),
  // A name that nobody may give, and an origin that is none, are gone, and so is what nobody knows.
  written('turned to all sorts', stateOf(ALL_SORTS), {
    ...stateWith({ windows: false }),
    skillOriginByName: { 'all-fields': 'own' },
  }),
  written('changed all sorts', stateOf(ALL_SORTS), {
    ...stateWith({ misnamed: false, windows: false }),
    skillOriginByName: { 'all-fields': 'own' },
  }),
  written('changed all sorts', textOf(ALL_SORTS, 'marked'), '\uFEFFSynthetic.\n'),
  written('changed all sorts', textOf(ALL_SORTS, 'new'), contentOf(LONGEST)),
  ...['all-fields', 'marked'].map(repairedThrough),
  ...removed('changed all sorts', `${ALL_SORTS}/tools/misnamed`),
  { ...repairedThrough('new'), change: 'added' },
  written(
    'turned to switches nobody can read',
    SETTINGS,
    configurationWith({ sourceRepoPath: at(UNREAD.at(-1) ?? ''), targets: {} }),
  ),
  written('turned to what is gone', SETTINGS, configurationWith({ sourceRepoPath: at(GONE) })),
  written('turned to what was left behind', SETTINGS, configurationWith(settingsOf(LEFT_BEHIND, ONE_TARGET))),
  ...leftIn('announced', 'journal.json'),
  ...removed('turned to what was left behind', `${textOf(LEFT_BEHIND, 'announced')}.ai-usage.lock`),
  ...leftIn('claimed', 'claim', 'journal.json'),
  back('claimed', { sha256: sha256(BYTES_TAKEN), text: BYTES_TAKEN.toString('utf8') }),
  ...leftIn('named', 'journal.json'),
  ...leftIn('noted', 'claim', 'journal.json', 'noted.tmp'),
  ...leftIn('placed', 'claim', 'journal.json', 'placed.tmp'),
  ...leftIn('published', 'journal.json', 'published.tmp'),
  ...leftIn('put-back', 'claim'),
  ...leftIn('restored', 'claim', 'journal.json', 'restored.tmp'),
  ...leftIn('taken', 'claim', 'journal.json', 'taken.tmp'),
  inItsPlace('turned to what was left behind', 'taken'),
  // Whoever held it lived on this machine, and is no more.
  ...removed('turned to what was left behind', `${textOf(LEFT_BEHIND, 'taken')}.ai-usage.lock`),
  ...leftIn('without-text', 'claim', 'journal.json'),
  inItsPlace('turned to what was left behind', 'without-text'),
  // Without a look at the whole library before it.
  ...traces('read what was left behind', 'announced', 'claim', 'journal.json'),
  inItsPlace('read what was left behind', 'announced'),
  ...traces('saved what was left behind', 'taken', 'claim', 'journal.json'),
  inItsPlace('saved what was left behind', 'taken', NOTES),
  written('turned to nothing', SETTINGS, configurationWith({})),
];

/** What each call of an action was answered, by its name. */
const answersIn = (observation: Observation, action: Action): readonly (readonly [string, Row])[] => {
  const answers = listIn(recordOf(observation, action).result, ['answers']) as Row[];
  return Object.keys(ACTIONS[action]).map((name, index) => [name, answers[index] ?? {}]);
};
const byName = (
  observation: Observation,
  action: Action,
  describe: (value: JsonValue, status: JsonValue) => JsonValue,
): Row =>
  Object.fromEntries(
    answersIn(observation, action).map(([name, { status = null, value = null }]) => [name, describe(value, status)]),
  );

const textsIn = (value: JsonValue, place: readonly string[], fields: readonly string[]): string[] =>
  (listIn(value, place) as Row[]).map((entry) =>
    fields.flatMap((field) => (entry[field] === undefined ? [] : [String(entry[field])])).join(' '),
  );

/** What a change makes of each entry of a target, or why it leaves it alone. */
const actionsIn = (value: JsonValue): JsonValue =>
  textsIn(value, ['actions'], ['type', 'targetId', 'skillName', 'reason']).map((text) =>
    text.replace('refuse-unmanaged-mutation', 'refuse'),
  );

/** The entries that a target has, and where those that are links lead. The rest are not there. */
const entriesIn = (snapshot: JsonValue): JsonValue => [
  ...(listIn(snapshot, ['projections']) as Row[])
    .filter(({ state }) => state !== 'missing' && state !== 'missing-target')
    .map(({ actualPath, skillName, state, targetId }) => `${targetId}/${skillName} ${state} ${actualPath}`),
  ...textsIn(snapshot, ['unmanagedEntries'], ['targetId', 'entryName', 'state']),
];
const entriesAfter = (value: JsonValue): JsonValue => entriesIn(valueAt(value, ['snapshot']) ?? null);

/** Each comes as the file system names the files, which no two do in the same order. */
const diagnosticsIn = (snapshot: JsonValue): JsonValue =>
  textsIn(snapshot, ['diagnostics'], ['code', 'skillName', 'targetId'])
    .filter((text) => !text.startsWith('MissingTarget'))
    .sort(byCodeUnit);

/** Each with what its text says of it, as the page lists it. */
const skillIn = (skill: Row): string =>
  [
    ...['name', 'enabled', 'validationStatus'].map((member) => skill[member]),
    ...['skillMd', 'references'].map((member) => valueAt(skill, ['tokenCount', member])),
    ...(listIn(skill, ['manifest', 'fields']) as Row[]).map(({ key, value }) => `${key}=${value}`),
  ].join(' ');

const missingTargetsIn = (snapshot: JsonValue): JsonValue =>
  (listIn(snapshot, ['targets']) as Row[]).filter(({ missing }) => missing === true).map(({ id = null }) => id);

const changed = (observation: Observation, action: Action): number =>
  recordOf(observation, action).files.filter((file) => !isPrivateFile(file)).length;

/** The text that a page shows next, or why it shows none. */
const documentIn = (value: JsonValue, status: JsonValue): JsonValue => {
  const document = valueAt(value, ['document']) ?? value;
  const content = valueAt(document, ['content']);
  return content ?? [status, valueAt(value, ['reason']) ?? valueAt(value, ['code']) ?? null];
};
const statusOf = (value: JsonValue, status: JsonValue): JsonValue => [
  status,
  valueAt(value, ['reason']) ?? valueAt(value, ['code']) ?? null,
];

export const webSkillChanges: Scenario = {
  cases: [
    ...sharedCases('web.skill-changes', { files: CHANGED_FILES }),
    {
      expected: {
        diagnostics: [
          'SkillNameMismatch misnamed',
          'UnknownFrontmatterField plan-work',
          'UnreadableSkillMarkdown text-elsewhere',
          'UnreadableTarget below-a-file',
        ],
        entries: [
          'agents/write-notes linked <home>/library/skills/write-notes',
          'claude/copied unmanaged-copy <home>/.claude/skills/copied',
          'claude/plan-work wrong-target <home>/own-things/plan-work',
          'claude/switched-off disabled-exposed <home>/library/skills/switched-off',
          'claude/write-notes broken-link <home>/gone/write-notes',
          'agents of-nobody unmanaged-copy',
          'claude to-somewhere unmanaged-symlink',
          'cursor read-me.txt unmanaged-copy',
        ],
        missing: ['linked', 'new'],
        skills: [
          'copied true valid',
          'misnamed true invalid',
          'plan-work true warning',
          'switched-off false valid',
          'write-notes true valid',
        ],
        summary: {
          activeSkillCount: 4,
          diagnosticCount: 19,
          healthyProjectionCount: 1,
          skillCount: 5,
          targetCount: 6,
          unhealthyProjectionCount: 29,
          unmanagedEntryCount: 3,
        },
        withoutChange: true,
      },
      id: 'web.skill-changes/first-look',
      project: (observation) => {
        const { again = null, all = null } = byName(observation, 'shown', (value) => value);
        return {
          diagnostics: diagnosticsIn(all),
          entries: entriesIn(all),
          missing: missingTargetsIn(all),
          skills: textsIn(all, ['skills'], ['name', 'enabled', 'validationStatus']),
          summary: valueAt(all, ['summary']) ?? null,
          withoutChange: canonicalJson(all) === canonicalJson(again),
        };
      },
    },
    {
      expected: {
        applied: {
          once: [
            'refuse agents copied refusing to mutate unmanaged-copy',
            'refuse claude copied refusing to mutate unmanaged-copy',
            'refuse linked copied refusing to mutate missing-target',
            'refuse new copied refusing to mutate missing-target',
            'create-symlink agents plan-work',
            'repair-symlink claude plan-work',
            'refuse linked plan-work refusing to mutate missing-target',
            'refuse new plan-work refusing to mutate missing-target',
            'repair-symlink claude write-notes',
            'refuse linked write-notes refusing to mutate missing-target',
            'refuse new write-notes refusing to mutate missing-target',
          ],
          twice: [
            'refuse agents copied refusing to mutate unmanaged-copy',
            'refuse claude copied refusing to mutate unmanaged-copy',
            'refuse linked copied refusing to mutate missing-target',
            'refuse new copied refusing to mutate missing-target',
            'refuse linked plan-work refusing to mutate missing-target',
            'refuse new plan-work refusing to mutate missing-target',
            'refuse linked write-notes refusing to mutate missing-target',
            'refuse new write-notes refusing to mutate missing-target',
          ],
        },
        changed: 0,
        entries: [
          'agents/copied unmanaged-copy <home>/.agents/skills/copied',
          'agents/plan-work linked <home>/library/skills/plan-work',
          'agents/write-notes linked <home>/library/skills/write-notes',
          'claude/copied unmanaged-copy <home>/.claude/skills/copied',
          'claude/plan-work linked <home>/library/skills/plan-work',
          'claude/switched-off disabled-exposed <home>/library/skills/switched-off',
          'claude/write-notes linked <home>/library/skills/write-notes',
          'agents of-nobody unmanaged-copy',
          'claude to-somewhere unmanaged-symlink',
          'cursor read-me.txt unmanaged-copy',
        ],
        previewed: {
          once: [
            'create-symlink agents copied',
            'refuse claude copied refusing to mutate unmanaged-copy',
            'refuse linked copied refusing to mutate missing-target',
            'refuse new copied refusing to mutate missing-target',
            'create-symlink agents plan-work',
            'repair-symlink claude plan-work',
            'refuse linked plan-work refusing to mutate missing-target',
            'refuse new plan-work refusing to mutate missing-target',
            'repair-symlink claude write-notes',
            'refuse linked write-notes refusing to mutate missing-target',
            'refuse new write-notes refusing to mutate missing-target',
          ],
          twice: [
            'create-symlink agents copied',
            'refuse claude copied refusing to mutate unmanaged-copy',
            'refuse linked copied refusing to mutate missing-target',
            'refuse new copied refusing to mutate missing-target',
            'create-symlink agents plan-work',
            'repair-symlink claude plan-work',
            'refuse linked plan-work refusing to mutate missing-target',
            'refuse new plan-work refusing to mutate missing-target',
            'repair-symlink claude write-notes',
            'refuse linked write-notes refusing to mutate missing-target',
            'refuse new write-notes refusing to mutate missing-target',
          ],
        },
      },
      id: 'web.skill-changes/preview-changes-nothing',
      project: (observation) => ({
        applied: byName(observation, 'applied', actionsIn),
        changed: changed(observation, 'previewed'),
        entries: byName(observation, 'applied', entriesAfter).once ?? null,
        previewed: byName(observation, 'previewed', actionsIn),
      }),
    },
    {
      expected: {
        read: {
          'a Skill': NOTES,
          'a text that is elsewhere': [503, 'Unavailable'],
          'no name of a Skill': [400, 'BAD_REQUEST'],
          'one outside of the library': [503, 'Unavailable'],
          'one that is not there': [503, 'Unavailable'],
        },
        saved: {
          first: NOTES_CHANGED,
          'over what was changed meanwhile': [200, 'conflict'],
          'what is there already': NOTES_CHANGED,
        },
        'edited elsewhere': {
          'over the edit': [200, 'conflict'],
          read: NOTES_OF_ANOTHER_PROGRAM,
        },
        'saved after all': {
          'with the edit': NOTES_AFTER_ALL,
        },
        'not saved': {
          'a digest that is none': [400, 'BAD_REQUEST'],
          'a text that is elsewhere': [200, 'not-found'],
          'one outside of the library': [200, 'not-found'],
          'one that is not there': [200, 'not-found'],
          'too long': [400, 'BAD_REQUEST'],
        },
      },
      id: 'web.skill-changes/concurrent-edit-is-refused',
      project: (observation) =>
        Object.fromEntries(
          (['read', 'saved', 'edited elsewhere', 'saved after all', 'not saved'] as const).map((action) => [
            action,
            byName(observation, action, documentIn),
          ]),
        ),
    },
    {
      expected: {
        'before anything was linked': [
          'claude/plan-work wrong-target <home>/own-things/plan-work',
          'claude/plan-work wrong-target <home>/own-things/plan-work',
        ],
        'switched off': {
          linked: {
            actions: ['unlink-managed-symlink agents write-notes', 'unlink-managed-symlink claude write-notes'],
            entries: [
              'agents/copied unmanaged-copy <home>/.agents/skills/copied',
              'agents/plan-work linked <home>/library/skills/plan-work',
              'claude/copied unmanaged-copy <home>/.claude/skills/copied',
              'claude/plan-work linked <home>/library/skills/plan-work',
              'claude/switched-off disabled-exposed <home>/library/skills/switched-off',
              'agents of-nobody unmanaged-copy',
              'claude to-somewhere unmanaged-symlink',
              'cursor read-me.txt unmanaged-copy',
            ],
          },
          'one that was copied': {
            actions: [
              'refuse agents copied disabled skill remains exposed by unmanaged content',
              'refuse claude copied disabled skill remains exposed by unmanaged content',
            ],
            entries: [
              'agents/copied disabled-exposed <home>/.agents/skills/copied',
              'agents/plan-work linked <home>/library/skills/plan-work',
              'claude/copied disabled-exposed <home>/.claude/skills/copied',
              'claude/plan-work linked <home>/library/skills/plan-work',
              'claude/switched-off disabled-exposed <home>/library/skills/switched-off',
              'agents of-nobody unmanaged-copy',
              'claude to-somewhere unmanaged-symlink',
              'cursor read-me.txt unmanaged-copy',
            ],
          },
          'one that was off and has a link': {
            actions: ['unlink-managed-symlink claude switched-off'],
            entries: [
              'agents/copied disabled-exposed <home>/.agents/skills/copied',
              'agents/plan-work linked <home>/library/skills/plan-work',
              'claude/copied disabled-exposed <home>/.claude/skills/copied',
              'claude/plan-work linked <home>/library/skills/plan-work',
              'agents of-nobody unmanaged-copy',
              'claude to-somewhere unmanaged-symlink',
              'cursor read-me.txt unmanaged-copy',
            ],
          },
        },
        'switched on': {
          on: {
            actions: [],
            entries: [
              'agents/copied disabled-exposed <home>/.agents/skills/copied',
              'agents/plan-work linked <home>/library/skills/plan-work',
              'claude/copied disabled-exposed <home>/.claude/skills/copied',
              'claude/plan-work linked <home>/library/skills/plan-work',
              'agents of-nobody unmanaged-copy',
              'claude to-somewhere unmanaged-symlink',
              'cursor read-me.txt unmanaged-copy',
            ],
          },
          linked: {
            actions: [
              'create-symlink agents write-notes',
              'create-symlink claude write-notes',
              'refuse linked write-notes refusing to mutate missing-target',
              'refuse new write-notes refusing to mutate missing-target',
            ],
            entries: [
              'agents/copied disabled-exposed <home>/.agents/skills/copied',
              'agents/plan-work linked <home>/library/skills/plan-work',
              'agents/write-notes linked <home>/library/skills/write-notes',
              'claude/copied disabled-exposed <home>/.claude/skills/copied',
              'claude/plan-work linked <home>/library/skills/plan-work',
              'claude/write-notes linked <home>/library/skills/write-notes',
              'agents of-nobody unmanaged-copy',
              'claude to-somewhere unmanaged-symlink',
              'cursor read-me.txt unmanaged-copy',
            ],
          },
          'no Skill of the library': {
            actions: [],
            entries: [
              'agents/copied disabled-exposed <home>/.agents/skills/copied',
              'agents/plan-work linked <home>/library/skills/plan-work',
              'agents/write-notes linked <home>/library/skills/write-notes',
              'claude/copied disabled-exposed <home>/.claude/skills/copied',
              'claude/plan-work linked <home>/library/skills/plan-work',
              'claude/write-notes linked <home>/library/skills/write-notes',
              'agents of-nobody unmanaged-copy',
              'claude to-somewhere unmanaged-symlink',
              'cursor read-me.txt unmanaged-copy',
            ],
          },
          'one that has another name': {
            actions: [
              'refuse agents misnamed invalid skills cannot be projected',
              'refuse claude misnamed invalid skills cannot be projected',
              'refuse linked misnamed invalid skills cannot be projected',
              'refuse new misnamed invalid skills cannot be projected',
            ],
            entries: [
              'agents/copied disabled-exposed <home>/.agents/skills/copied',
              'agents/plan-work linked <home>/library/skills/plan-work',
              'agents/write-notes linked <home>/library/skills/write-notes',
              'claude/copied disabled-exposed <home>/.claude/skills/copied',
              'claude/plan-work linked <home>/library/skills/plan-work',
              'claude/write-notes linked <home>/library/skills/write-notes',
              'agents of-nobody unmanaged-copy',
              'claude to-somewhere unmanaged-symlink',
              'cursor read-me.txt unmanaged-copy',
            ],
          },
        },
      },
      id: 'web.skill-changes/switches',
      project: (observation) => {
        const { 'switched off': off = null, 'switched on': on = null } = byName(
          observation,
          'before anything was linked',
          entriesAfter,
        );
        return {
          'before anything was linked': [...(off as string[]), ...(on as string[])].filter((entry) =>
            entry.startsWith('claude/plan-work'),
          ),
          ...Object.fromEntries(
            (['switched off', 'switched on'] as const).map((action) => [
              action,
              byName(observation, action, (value) => ({ actions: actionsIn(value), entries: entriesAfter(value) })),
            ]),
          ),
        };
      },
    },
    {
      expected: {
        new: { missing: ['linked'] },
        'new once more': { missing: ['linked'] },
        'below a file': [503, 'Unavailable'],
        'in the place of a link': [503, 'Unavailable'],
        unknown: [503, 'Unavailable'],
      },
      id: 'web.skill-changes/targets',
      project: (observation) =>
        byName(observation, 'created', (value, status) =>
          status === 200 ? { missing: missingTargetsIn(value) } : statusOf(value, status),
        ),
    },
    {
      expected: {
        'configured otherwise': {
          'a kind of target that nobody knows': [400, 'BAD_REQUEST'],
          'a member that nobody knows': [200, null],
          'an empty path': [400, 'BAD_REQUEST'],
        },
        repaired: {
          all: {
            actions: [
              'create-symlink agents long',
              'create-symlink claude long',
              'refuse linked long refusing to mutate missing-target',
              'create-symlink new long',
              'repair-symlink agents plan-work',
              'repair-symlink claude plan-work',
              'refuse linked plan-work refusing to mutate missing-target',
              'create-symlink new plan-work',
              'repair-symlink agents write-notes',
              'repair-symlink claude write-notes',
              'refuse linked write-notes refusing to mutate missing-target',
              'create-symlink new write-notes',
            ],
            diagnostics: ['SkillMarkdownTokenHigh long', 'UnreadableTarget below-a-file'],
            entries: [
              'agents/long linked <home>/second-library/skills/long',
              'agents/plan-work linked <home>/second-library/skills/plan-work',
              'agents/write-notes linked <home>/second-library/skills/write-notes',
              'claude/long linked <home>/second-library/skills/long',
              'claude/plan-work linked <home>/second-library/skills/plan-work',
              'claude/write-notes linked <home>/second-library/skills/write-notes',
              'new/long linked <home>/second-library/skills/long',
              'new/plan-work linked <home>/second-library/skills/plan-work',
              'new/write-notes linked <home>/second-library/skills/write-notes',
              'agents copied unmanaged-copy',
              'agents of-nobody unmanaged-copy',
              'claude copied unmanaged-copy',
              'claude to-somewhere unmanaged-symlink',
              'cursor read-me.txt unmanaged-copy',
            ],
            skills: ['long warning', 'plan-work valid', 'write-notes valid'],
          },
        },
        'turned to nothing': {
          saved: { actions: [], configured: false },
          previewed: { actions: [], configured: null },
          read: 503,
        },
      },
      id: 'web.skill-changes/another-library',
      project: (observation) => ({
        'configured otherwise': byName(observation, 'configured otherwise', statusOf),
        repaired: byName(observation, 'repaired', (value) => ({
          actions: actionsIn(value),
          diagnostics: diagnosticsIn(valueAt(value, ['snapshot']) ?? null),
          entries: entriesAfter(value),
          skills: textsIn(value, ['snapshot', 'skills'], ['name', 'validationStatus']),
        })),
        'turned to nothing': byName(observation, 'turned to nothing', (value, status) =>
          status === 200 ? { actions: actionsIn(value), configured: valueAt(value, ['configured']) ?? null } : status,
        ),
      }),
    },
    {
      expected: {
        shown: {
          skills: [
            'all-fields true warning 45 5 name=all-fields description=Use when: there is a colon disable-model-invocation=true allowed-tools=Read,Write hooks= metadata= # of nobody=this description=again',
            'marked true warning 18 0',
            'misnamed true invalid 19 0 name=other-name description=To have another name',
            'new true warning 17 0 name=new description=To be linked',
            'windows false warning 19 0',
          ],
          targets: [
            'through Through custom false true <home>/by-name/tools',
            'off Off native false false <home>/own-things/off',
            'behind Behind native true false <home>/by-name/not-there/skills',
          ],
          entries: [
            'through/all-fields wrong-target <home>/library-of-all-sorts/skills/all-fields',
            'through/marked broken-link <home>/by-name/tools/marked',
            'through/misnamed linked <home>/by-name/skills/misnamed',
            'through/windows wrong-target <home>/own-things/outside',
            // It is off, and the target is as well, so its owner has to see to it.
            'off/windows disabled-exposed <home>/by-name/skills/windows',
            'through .system unmanaged-copy',
            'through .windows.0f0e0d0c-0b0a-4908-8706-050403020100.old unmanaged-symlink',
            'through a.txt unmanaged-copy',
            'through B.txt unmanaged-copy',
            'off keep.txt unmanaged-copy',
          ],
          diagnostics: [
            'BinarySkillFileSkipped all-fields',
            'InvalidSkillDirectoryName',
            'MissingSkillDescription marked',
            'MissingSkillDescription windows',
            'MissingSkillMarkdown without-text',
            'SkillFileTooLarge all-fields',
            'SkillMarkdownTokenHigh all-fields',
            'SkillMarkdownTokenWarning marked',
            'SkillMarkdownTokenWarning misnamed',
            'SkillMarkdownTokenWarning new',
            'SkillMarkdownTokenWarning windows',
            'SkillMarkdownTooLarge too-long',
            'SkillNameMismatch misnamed',
            'SkillReferenceTokenWarning all-fields',
            'SkillTotalTokenWarning all-fields',
            'UnknownFrontmatterField all-fields',
            'UnsupportedSkillFile all-fields',
            'UnsupportedSkillFile all-fields',
          ],
        },
        changed: {
          // The link of one that is invalid stays until it is switched off.
          all: ['repair-symlink through all-fields', 'repair-symlink through marked', 'create-symlink through new'],
          'an invalid one': ['refuse through misnamed invalid skills cannot be projected'],
          'an invalid one switched off': ['unlink-managed-symlink through misnamed'],
          'below a link': [503, 'Unavailable'],
          'beside the Skills': [503, 'Unavailable'],
          marked: '\uFEFF---\nname: marked\ndescription: To be marked\n---\n# To be marked\nf\uFFFD\n',
          'marked and saved': '\uFEFFSynthetic.\n',
          'one that is too long': [200, 'too-large'],
          'one that is too long to be read': [503, 'Unavailable'],
          'as long as it may be': LONGEST,
        },
        unread: {
          ...Object.fromEntries(UNREAD.map((library) => [library, ['InvalidSourceState']])),
          'one switched off': [503, 'Unavailable'],
        },
        gone: {
          saved: [
            'standard-agents standard-interop true <home>/.agents/skills',
            'claude-code standard-interop true <home>/.claude/skills',
            'codex standard-interop true <home>/.codex/skills',
            'opencode standard-interop true <home>/.config/opencode/skills',
            'github-copilot standard-interop false <home>/.config/github-copilot/skills',
            'cursor standard-interop false <home>/.cursor/skills',
          ],
          'all links': [],
          'one that nobody has': [],
          'one switched off': [503, 'Unavailable'],
        },
      },
      id: 'web.skill-changes/all-sorts',
      project: (observation) => {
        const [, [, { value: shown = null } = {}] = []] = answersIn(observation, 'turned to all sorts');
        const snapshot = valueAt(shown, ['snapshot']) ?? null;
        const { 'by another name': _, ...changedThere } = byName(observation, 'changed all sorts', (value, status) =>
          valueAt(value, ['actions']) === undefined ? documentIn(value, status) : actionsIn(value),
        );
        return {
          shown: {
            skills: (listIn(snapshot, ['skills']) as Row[]).map(skillIn),
            targets: textsIn(snapshot, ['targets'], ['id', 'label', 'kind', 'missing', 'enabled', 'path']),
            entries: entriesIn(snapshot),
            diagnostics: diagnosticsIn(snapshot),
          },
          changed: changedThere,
          unread: byName(observation, 'turned to switches nobody can read', (value, status) =>
            status === 200 ? diagnosticsIn(value) : statusOf(value, status),
          ),
          gone: byName(observation, 'turned to what is gone', (value, status) => {
            if (status !== 200) {
              return statusOf(value, status);
            }
            return valueAt(value, ['actions']) === undefined
              ? textsIn(value, ['targets'], ['id', 'kind', 'enabled', 'path'])
              : actionsIn(value);
          }),
        };
      },
    },
    {
      expected: {
        diagnostics: {
          saved: [
            'InvalidSourceState',
            ...['copied-since', 'cut-short', 'half-written', 'in-conflict', 'other-text', 'without-note'].map(
              (skill) => `SkillMarkdownRecoveryConflict ${skill}`,
            ),
            'UnreadableSkillMarkdown locked',
          ],
        },
        read: {
          announced: textBefore('announced'),
          claimed: BYTES_TAKEN.toString('utf8'),
          'half-written': [503, 'Unavailable'],
          taken: textBefore('taken'),
          placed: textAfter('placed'),
          restored: textBefore('restored'),
          'copied-since': [503, 'Unavailable'],
          published: textAfter('published'),
          'put-back': textBefore('put-back'),
          'in-conflict': [503, 'Unavailable'],
          locked: [503, 'Unavailable'],
        },
        refused: {
          'one in conflict': [200, 'conflict'],
          'one that is locked': [503, 'Unavailable'],
          'all links': [503, 'Unavailable'],
          'one switched off': [503, 'Unavailable'],
          // It changes nothing, and says so.
          previewed: [200, null],
        },
      },
      id: 'web.skill-changes/left-behind',
      project: (observation) => ({
        diagnostics: byName(observation, 'turned to what was left behind', diagnosticsIn),
        read: byName(observation, 'read what was left behind', documentIn),
        refused: byName(observation, 'refused what was left behind', statusOf),
      }),
    },
    {
      expected: {
        all: [503, 'Unavailable'],
        again: [503, 'Unavailable'],
        'all links': [503, 'Unavailable'],
        'a link': [503, 'Unavailable'],
        'a new target': [503, 'Unavailable'],
        previewed: [503, 'Unavailable'],
        saved: [503, 'Unavailable'],
        'a text': [503, 'Unavailable'],
        'a new text': [503, 'Unavailable'],
        'one switched off': [503, 'Unavailable'],
      },
      id: 'web.skill-changes/unreadable-settings',
      project: (observation) => byName(observation, 'settings nobody can read', statusOf),
    },
  ],
  fixture: { files: LIBRARY_FILES, id: 'web.skill-changes', links: LIBRARY_LINKS, tools: {}, version: 1 },
  id: 'web.skill-changes',
  perform: async ({ play, remove, write }) => {
    /** What another program writes before an action. */
    const meanwhile = (now: string) => ({
      applied: { [`${AGENTS}/copied/SKILL.md`]: { content: markdown('copied', 'be in the way') } },
      'edited elsewhere': { [textOf(LIBRARY, 'write-notes')]: { content: NOTES_OF_ANOTHER_PROGRAM } },
      'settings nobody can read': { [SETTINGS]: { content: JSON.stringify(configurationWith({ sourceRepoPath: 5 })) } },
      'read what was left behind': TAKEN,
      'saved what was left behind': TAKEN_AND_NOTED,
      'turned to what was left behind': lockOfTheDead(now),
    });
    const gone: Readonly<Record<string, readonly string[]>> = {
      'read what was left behind': [textOf(LEFT_BEHIND, 'announced')],
      'saved what was left behind': [textOf(LEFT_BEHIND, 'taken')],
    };
    let minute = 0;
    for (const [name, calls] of Object.entries(ACTIONS)) {
      const now = instant(minute);
      const brought = Object.entries(meanwhile(now)).find(([action]) => action === name)?.[1];
      if (brought !== undefined) {
        await write(brought);
      }
      if (gone[name] !== undefined) {
        await remove(gone[name]);
      }
      await play(name, { calls: Object.values(calls), kind: 'procedures' }, now);
      minute += 1;
    }
  },
};
