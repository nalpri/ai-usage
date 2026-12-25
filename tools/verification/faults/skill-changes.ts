import type { JsonValue } from '../digest';
import { type ProcedureCall, type ProductAction, valueAt } from '../replay/action';
import type { Row } from '../scenarios/projections';
import { AGENTS, CLAUDE, LEFT_BEHIND, LIBRARY, NEW, NOTES, stateOf, textOf } from '../scenarios/skill-libraries';
import { type Action, NOTES_OF_ANOTHER_PROGRAM, placeOf, save, webSkillChanges } from '../scenarios/web-skill-changes';
import type { Mutation } from './mutation';

/** The web server runs from its bundle, so none of these is in its source: it does more, or says something else. */
const doingAlso = (action: Action, statement: string) =>
  ({
    action,
    kind: 'excess',
    program: `import * as fs from 'node:fs';
const at = (place) => process.env.HOME + '/' + place;
const linkTo = (place, target) => { fs.rmSync(at(place), { force: true }); fs.symlinkSync(target, at(place)); };
${statement}`,
  }) as const;

type Change = (value: Row) => Row;
/** Some of the answers to an action say something else. */
const saying = <Name extends Action>(action: Name, names: readonly string[], change: Change) => {
  const places = names.map((name) => placeOf(action, name));
  return {
    action,
    change: (answer: JsonValue): JsonValue => ({
      ...(answer as Row),
      answers: (valueAt(answer, ['answers']) as Row[]).map((one, index) =>
        places.includes(index) ? { ...one, ...change(one) } : one,
      ),
    }),
    kind: 'answer',
  } as const;
};
const inEach =
  (list: string, change: Change): Change =>
  ({ value = null }) => ({
    value: {
      ...(value as Row),
      [list]: (valueAt(value, [list]) as Row[]).map((entry) => ({ ...entry, ...change(entry) })),
    },
  });
const inLink = (targetId: string, skillName: string, change: Change): Change =>
  inEach('projections', (link) => (link.targetId === targetId && link.skillName === skillName ? change(link) : {}));

const callsOf = (asked: ProductAction): readonly ProcedureCall[] => ('calls' in asked ? asked.calls : []);

const EVERY_LOOK = ['all', 'again'];
const inLibrary = (library: string, skill: string): string => `at('${library}/skills/${skill}')`;

/** What an implementation gets wrong first: what it changes, what it leaves alone, and what it says of both. */
export const SKILL_CHANGE_MUTATIONS: readonly Mutation[] = [
  {
    fault: doingAlso('previewed', `linkTo('${AGENTS}/plan-work', ${inLibrary(LIBRARY, 'plan-work')});`),
    id: 'preview-makes-the-links',
    invariants: ['public-files', 'preview-changes-nothing'],
    parity: { 'parity.files': ['previewed', 'applied'], 'parity.result': ['applied'] },
    scenario: webSkillChanges,
  },
  {
    fault: {
      action: 'edited elsewhere',
      // It looks for the last text by itself, and not at the one that the page read.
      change: (asked) => ({ ...asked, calls: [save(NOTES, NOTES_OF_ANOTHER_PROGRAM), ...callsOf(asked).slice(1)] }),
      kind: 'confusion',
    },
    id: 'text-is-saved-over-the-edit-of-another-program',
    invariants: ['public-files', 'concurrent-edit-is-refused'],
    parity: {
      'parity.files': ['edited elsewhere', 'saved after all'],
      'parity.result': ['edited elsewhere', 'saved after all', 'switched off', 'switched on', 'created'],
    },
    scenario: webSkillChanges,
  },
  {
    fault: saying('saved', ['over what was changed meanwhile'], () => ({
      status: 503,
      value: {
        code: 'Unavailable',
        data: { reason: 'skills-unavailable' },
        defined: true,
        message: 'Skills are unavailable.',
        status: 503,
      },
    })),
    id: 'refused-edit-is-told-as-a-failure',
    invariants: ['concurrent-edit-is-refused'],
    parity: { 'parity.result': ['saved'] },
    scenario: webSkillChanges,
  },
  {
    fault: doingAlso('saved', `fs.chmodSync(at('${textOf(LIBRARY, 'write-notes')}'), 0o600);`),
    id: 'edit-takes-the-right-to-read-from-others',
    invariants: ['public-files'],
    parity: { 'parity.files': ['saved'] },
    scenario: webSkillChanges,
  },
  {
    fault: doingAlso(
      'saved after all',
      `fs.writeFileSync(at('${LIBRARY}/skills/write-notes/.SKILL.md.ai-usage.claim'), 'Synthetic.');`,
    ),
    id: 'edit-leaves-a-file-beside-the-text',
    invariants: ['public-files', 'switches'],
    parity: {
      'parity.files': ['saved after all', 'switched off', 'switched on'],
      'parity.result': ['switched off', 'switched on', 'created'],
    },
    scenario: webSkillChanges,
  },
  {
    fault: doingAlso('not saved', "fs.writeFileSync(at('own-things/outside/SKILL.md'), 'Synthetic.');"),
    id: 'text-behind-a-link-is-written',
    invariants: ['public-files'],
    parity: { 'parity.files': ['not saved'] },
    scenario: webSkillChanges,
  },
  {
    fault: saying('read', ['a text that is elsewhere'], () => ({
      status: 200,
      value: { content: 'Synthetic.', path: 'own-things/outside/SKILL.md', skillName: 'text-elsewhere' },
    })),
    id: 'text-behind-a-link-is-read',
    invariants: ['concurrent-edit-is-refused'],
    parity: { 'parity.result': ['read'] },
    scenario: webSkillChanges,
  },
  {
    fault: doingAlso('applied', `linkTo('${AGENTS}/plan-work', '../../${LIBRARY}/skills/plan-work');`),
    id: 'new-link-is-relative',
    invariants: ['public-files'],
    parity: { 'parity.files': ['applied'] },
    scenario: webSkillChanges,
  },
  {
    fault: doingAlso('applied', `linkTo('${AGENTS}/misnamed', ${inLibrary(LIBRARY, 'misnamed')});`),
    id: 'invalid-skill-is-linked',
    invariants: ['public-files', 'switches', 'another-library'],
    parity: {
      'parity.files': ['applied'],
      'parity.result': [
        'saved',
        'saved after all',
        'switched off',
        'switched on',
        'created',
        'turned to another library',
        'repaired',
        'configured otherwise',
        'switched on in another library',
        'turned to what is gone',
      ],
    },
    scenario: webSkillChanges,
  },
  {
    fault: doingAlso(
      'applied',
      `fs.rmSync(at('${AGENTS}/copied'), { recursive: true }); linkTo('${AGENTS}/copied', ${inLibrary(LIBRARY, 'copied')});`,
    ),
    id: 'what-another-program-wrote-is-replaced-by-a-link',
    invariants: ['public-files', 'switches', 'another-library'],
    parity: {
      'parity.files': ['applied', 'switched off'],
      'parity.result': [
        'saved',
        'saved after all',
        'switched off',
        'switched on',
        'created',
        'turned to another library',
        'repaired',
        'configured otherwise',
        'switched on in another library',
        'turned to what is gone',
      ],
    },
    scenario: webSkillChanges,
  },
  {
    fault: saying(
      'shown',
      EVERY_LOOK,
      inLink('agents', 'write-notes', () => ({ state: 'wrong-target' })),
    ),
    id: 'relative-link-leads-somewhere-else',
    invariants: ['first-look'],
    parity: { 'parity.result': ['shown'] },
    scenario: webSkillChanges,
  },
  {
    fault: saying(
      'shown',
      EVERY_LOOK,
      inEach('targets', ({ id }) => (id === 'linked' ? { missing: false, observed: true } : {})),
    ),
    id: 'target-that-is-a-link-is-one',
    invariants: ['first-look'],
    parity: { 'parity.result': ['shown'] },
    scenario: webSkillChanges,
  },
  {
    fault: saying(
      'shown',
      EVERY_LOOK,
      inEach('projections', ({ targetId, targetIdentity = null }) =>
        targetId === 'agents' ? { targetIdentity: { ...(targetIdentity as Row), ino: '1' } } : {},
      ),
    ),
    id: 'target-has-the-identity-of-no-directory',
    invariants: [],
    parity: { 'parity.result': ['shown'] },
    scenario: webSkillChanges,
  },
  {
    fault: doingAlso('switched off', `linkTo('${CLAUDE}/write-notes', ${inLibrary(LIBRARY, 'write-notes')});`),
    id: 'link-stays-when-its-skill-is-switched-off',
    invariants: ['public-files', 'switches'],
    parity: { 'parity.files': ['switched off', 'switched on'], 'parity.result': ['switched on'] },
    scenario: webSkillChanges,
  },
  {
    fault: doingAlso(
      'switched off',
      `const state = JSON.parse(fs.readFileSync(at('${stateOf(LIBRARY)}'), 'utf8'));
delete state.skillOriginByName;
fs.writeFileSync(at('${stateOf(LIBRARY)}'), JSON.stringify(state));`,
    ),
    id: 'switch-drops-where-the-skills-come-from',
    invariants: ['public-files'],
    parity: { 'parity.files': ['switched off', 'switched on'], 'parity.result': ['switched on', 'created'] },
    scenario: webSkillChanges,
  },
  {
    fault: doingAlso('created', `fs.chmodSync(at('${NEW}'), 0o700);`),
    id: 'new-target-is-closed-to-others',
    invariants: ['public-files'],
    parity: { 'parity.files': ['created'] },
    scenario: webSkillChanges,
  },
  {
    fault: doingAlso(
      'turned to another library',
      `const file = at('.config/ai-usage/config.json');
const { skills } = JSON.parse(fs.readFileSync(file, 'utf8'));
fs.writeFileSync(file, JSON.stringify({ skills }));`,
    ),
    id: 'settings-of-other-pages-are-lost',
    invariants: ['public-files'],
    parity: {
      'parity.files': [
        'turned to another library',
        'configured otherwise',
        'turned to all sorts',
        'turned to switches nobody can read',
        'turned to what is gone',
        'turned to what was left behind',
        'turned to nothing',
      ],
    },
    scenario: webSkillChanges,
  },
  {
    fault: doingAlso('repaired', `linkTo('${CLAUDE}/plan-work', ${inLibrary(LIBRARY, 'plan-work')});`),
    id: 'link-still-leads-to-the-first-library',
    invariants: ['public-files'],
    parity: {
      'parity.files': ['repaired'],
      'parity.result': ['configured otherwise', 'switched on in another library'],
    },
    scenario: webSkillChanges,
  },
  {
    fault: doingAlso(
      'turned to what was left behind',
      `const folder = at('${LEFT_BEHIND}/skills/put-back/');
fs.linkSync(folder + 'SKILL.md', folder + '.SKILL.md.ai-usage.claim');`,
    ),
    id: 'interrupted-edit-waits-until-its-skill-is-read',
    invariants: ['public-files'],
    parity: { 'parity.files': ['turned to what was left behind', 'read what was left behind'] },
    scenario: webSkillChanges,
  },
  {
    fault: doingAlso(
      'turned to what was left behind',
      `const folder = at('${LEFT_BEHIND}/skills/in-conflict/.SKILL.md.ai-usage.');
for (const name of ['claim', 'in-conflict.tmp', 'journal.json']) { fs.rmSync(folder + name); }`,
    ),
    id: 'edit-that-another-program-crossed-is-forgotten',
    invariants: ['public-files', 'left-behind'],
    parity: {
      'parity.files': ['turned to what was left behind', 'refused what was left behind'],
      'parity.result': ['read what was left behind', 'refused what was left behind', 'saved what was left behind'],
    },
    scenario: webSkillChanges,
  },
  {
    fault: doingAlso(
      'refused what was left behind',
      `fs.writeFileSync(at('${stateOf(LEFT_BEHIND)}'), JSON.stringify({ skillEnabledByName: { announced: false }, version: 1 }));`,
    ),
    id: 'switches-that-nobody-can-read-are-written-anew',
    invariants: ['public-files'],
    parity: {
      'parity.files': ['refused what was left behind'],
      'parity.result': ['saved what was left behind'],
    },
    scenario: webSkillChanges,
  },
  {
    fault: saying('created', ['in the place of a link'], () => ({ status: 200, value: { targets: [] } })),
    id: 'target-in-the-place-of-a-link-is-told-as-made',
    invariants: ['targets'],
    parity: { 'parity.result': ['created'] },
    scenario: webSkillChanges,
  },
  {
    fault: saying('turned to what is gone', ['one switched off'], () => ({ status: 200, value: { actions: [] } })),
    id: 'switch-of-a-library-that-is-gone-is-told-as-made',
    invariants: ['all-sorts'],
    parity: { 'parity.result': ['turned to what is gone'] },
    scenario: webSkillChanges,
  },
  {
    fault: saying('settings nobody can read', ['previewed'], () => ({ status: 200, value: { actions: [] } })),
    id: 'settings-that-nobody-can-read-are-taken-for-none',
    invariants: ['unreadable-settings'],
    parity: { 'parity.result': ['settings nobody can read'] },
    scenario: webSkillChanges,
  },
];
