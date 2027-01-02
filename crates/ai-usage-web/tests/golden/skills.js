/**
 * Writes `skills.json`, one item per line, from the TypeScript application:
 * `bun crates/ai-usage-web/tests/golden/skills.js`.
 *
 * Each course begins with files of its own, in a directory made for it and removed after it: a home with its settings, a
 * library of Skills, the directories that it is linked into, and projects. Then its handler of `/rpc` is asked, and other
 * programs change files. A step has what was asked and answered, and what became of the files.
 *
 * In all texts `<root>` is the directory. `long` says what stands for the texts that are too long to be written there, as
 * they are in the JSON of a request or of an answer.
 *
 * `bounds` has what the reader of the projects tells of a store with too many Sessions, or with nearly as many, and of one
 * with a Session that is none. The message is `null` when it is the one of `JSON.parse`, which each engine words its way.
 *
 * `meanwhile` has other settings, and what is answered when they are saved while it is looked up where Sessions ran.
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { lstat, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { changes, listing, plant, uproot } from '../../../ai-usage-skills/tests/golden/disk.js';
import { inOrpc, telling, withoutOrpc } from './orpc.js';
import { CLOCK, damaged, makeSessions, publish } from './sessions.js';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (name) => import(path.join(root, name));
const [
  Effect,
  { handleWebRpcRequest },
  { createSkillsServerAdapter, createSkillsServerDependencies },
  { queryCurrentServedLocalProjectSources },
] = await Promise.all([
  load('node_modules/effect/dist/Effect.js'),
  load('apps/web/src/lib/server/rpc/handler.server.ts'),
  load('apps/web/src/server/skills.server.ts'),
  load('packages/usage-store/src/reader.ts'),
]);

const ORIGIN = 'http://127.0.0.1:3000';
/** The longest text of a Skill of the library. */
const LONGEST = '<262144 times x>';
/** As short as a text can be whose JSON is longer than a request may be. */
const ESCAPED = '<60000 times an escape>';
const LONG_PATH = '/<4096 times p>';
/** As many as fit into the JSON of a save, and not into the one of what was saved, which has the path of the file too. */
const QUOTES = '<as many quotes as fit>';
/** Each of them is short enough, and together they are not. */
const LONG_PATHS = '<131 long paths>';
/** One more than an answer tells of a Skill. */
const FIELDS = '<4097 fields>';
/** Each is a text, and how many times it is there. */
const LONG = {
  [LONGEST]: ['x', 262_144],
  // As much as is shown of the text of a project.
  '<65536 times y>': ['y', 65_536],
  [ESCAPED]: ['\\u0001', 60_000],
  [QUOTES]: [
    '\\"',
    Math.floor((320 * 1024 - '{"baseSha256":"","content":"","skillName":"plan-work"}'.length - 64) / 2),
  ],
  '<4096 times p>': ['p', 4096],
  '<4096 paths>': ['"/p",', 4096],
  [LONG_PATHS]: [`"/${'p'.repeat(4000)}",`, 131],
  [FIELDS]: ['a: b\\n', 4097],
};

const markdown = (name, purpose, ...more) =>
  ['---', `name: ${name}`, `description: To ${purpose}`, ...more, '---', `# To ${purpose}`, ''].join('\n');
const digest = (text) => createHash('sha256').update(text).digest('hex');
const file = (place, text, more = {}) => ({ path: place, text, ...more });
const json = (place, value) => file(place, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
const directory = (place, more = {}) => ({ path: place, ...more });
const link = (place, to) => ({ path: place, link: to });

const SETTINGS = 'home/.config/ai-usage/config.json';
const STATE = 'library/.skill-tracker/state.json';
const LIBRARY = '<root>/library';
const CLAUDE = 'home/.claude/skills';
const AGENTS = 'home/.agents/skills';
const target = (place, more = {}) => ({
  enabled: true,
  kind: 'native',
  path: `<root>/${place}`,
  scope: 'system',
  ...more,
});
const configured = (skills) => [
  directory('home/.config/ai-usage', { mode: 0o700 }),
  json(SETTINGS, {
    campaignLabelOverrides: [{ campaignKey: 'one', label: 'First' }],
    skills,
    unknown: { kept: [1.0] },
  }),
];

const NOTES = markdown('write-notes', 'write notes');
const NOTES_ELSEWHERE = `${NOTES}Changed in an editor.\n`;
const NOTES_CHANGED = `${NOTES}Shorter — 短い.\n`;
const ALL_FIELDS = `---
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
const TARGETS = {
  claude: target(CLAUDE),
  agents: target(AGENTS, { kind: 'standard-interop' }),
  new: target('home/.new/deep/skills', { kind: 'custom', scope: 'project' }),
  'below-a-file': target('library/README.md/skills', { enabled: false, kind: 'custom' }),
};
const THRESHOLDS = {
  referenceFile: { high: 50, warn: 30 },
  skillMd: { high: 40, warn: 20 },
  totalSkill: { high: 60, warn: 10 },
};
const ALL_SETTINGS = {
  connectors: { tool: { consumesTargets: ['claude'], enabled: true } },
  ignoredTargetFindings: ['synthetic'],
  projectPaths: ['<root>/project'],
  projectsRootPath: '<root>',
  sourceRepoPath: LIBRARY,
  targets: TARGETS,
  tokenThresholds: THRESHOLDS,
};
const A_LIBRARY = [
  file('library/README.md', 'Synthetic.\n'),
  json(STATE, {
    skillEnabledByName: { 'switched-off': false },
    skillOriginByName: { copied: 'own' },
    version: 1,
  }),
  file('library/skills/all-fields/SKILL.md', ALL_FIELDS),
  file('library/skills/all-fields/references/one.md', 'Some words of a reference. '.repeat(9)),
  file('library/skills/copied/SKILL.md', markdown('copied', 'be copied')),
  file('library/skills/misnamed/SKILL.md', markdown('another-name', 'be called something else')),
  file('library/skills/plan-work/SKILL.md', markdown('plan-work', 'plan work', 'colour: blue', 'count: 3')),
  file('library/skills/switched-off/SKILL.md', markdown('switched-off', 'be switched off')),
  file('library/skills/write-notes/SKILL.md', NOTES, { mode: 0o640 }),
];
const directoriesOf = (entries) => {
  const directories = new Set();
  for (const { path: place } of entries) {
    const names = place.split('/').slice(0, -1);
    for (let length = 1; length <= names.length; length += 1) {
      directories.add(names.slice(0, length).join('/'));
    }
  }
  const given = new Set(entries.map(({ path: place }) => place));
  return [...directories].filter((place) => !given.has(place)).map((place) => directory(place));
};
/** With every directory that an entry is in, which comes before it. */
const whole = (entries) => {
  const all = [...directoriesOf(entries), ...entries];
  const depth = ({ path: place }) => place.split('/').length;
  const isMade = (entry) => ['text', 'bytes', 'link', 'same'].every((member) => entry[member] === undefined);
  const directories = all.filter(isMade).toSorted((one, other) => depth(one) - depth(other));
  return [...directories, ...all.filter((entry) => !isMade(entry))];
};

const ask = (procedure, input = {}) => ({
  ask: procedure,
  body: typeof input === 'string' ? input : JSON.stringify(input),
});
/** Another program writes these, or removes the ones that are only named. */
const change = (...entries) => ({ change: entries });
const save = (content, before, skillName = 'write-notes') =>
  ask('saveManagedMarkdown', { baseSha256: digest(before), content, skillName });
const read = (skillName) => ask('managedMarkdown', { skillName });
const toggle = (skillName, enabled) => ask('toggleProjection', { enabled, skillName });
const reconcile = (skillName) => ask('reconcileOne', { skillName });
const create = (targetId) => ask('createTargetDirectory', { targetId });
const configure = (skills) => ask('saveConfig', skills);
const ofProject = (projectPath, skillName, runtimeDirId = 'claude-project') =>
  ask('projectMarkdown', { projectPath, runtimeDirId, skillName });
const SHOW = ask('snapshot');
const OBSERVATIONS = ask('observations');
const EVERY_LOOK = [
  'snapshot',
  'refreshSnapshot',
  'previewReconcileAll',
  'projectInventories',
  'knownProjectPaths',
].map((procedure) => ask(procedure));
/** One of each that is for something of its own, which is well formed. */
const EVERY_CHANGE = [
  ask('reconcileAll'),
  reconcile('write-notes'),
  toggle('write-notes', false),
  create('new'),
  read('write-notes'),
  save(NOTES_CHANGED, NOTES),
  ofProject('<root>/project', 'of-the-project'),
];

/** What is no input of the operations that take one, whatever is on the disk. */
const REFUSED = [
  ...['', 'null', '[]', '7', '"text"', '{"extra":true}'].map((body) => ask('snapshot', body)),
  ...['null', '[]', '{}', '{"skillName":null}', '{"skillName":7}', '{"skillName":"write-notes","extra":true}'].map(
    (body) => ask('managedMarkdown', body),
  ),
  ...['', '../plan-work', 'Write-notes', 'write--notes', '-notes', 'notes-', '7-notes', 'write-notes\n', 'é'].map(read),
  reconcile('../plan-work'),
  ...['{}', '{"enabled":1,"skillName":"write-notes"}', '{"enabled":"true","skillName":""}'].map((body) =>
    ask('toggleProjection', body),
  ),
  ...['{}', '{"targetId":7}', '{"targetId":""}', '{"targetId":"Claude"}', '{"targetId":"a/b"}'].map((body) =>
    ask('createTargetDirectory', body),
  ),
  ask('saveManagedMarkdown', '{}'),
  ask('saveManagedMarkdown', { baseSha256: 'x', content: 7, more: 1, skillName: 'x y' }),
  ask('saveManagedMarkdown', { baseSha256: digest(NOTES).toUpperCase(), content: '', skillName: 'write-notes' }),
  save(`${LONGEST}x`, NOTES),
  save(ESCAPED, NOTES),
  ask('projectMarkdown', '{}'),
  ofProject('', 'of-the-project'),
  ofProject(' \n\u{a0}', 'of-the-project'),
  ofProject('<root>/project', 'of-the-project', 'cursor-project'),
  ofProject(7, 'Of', null),
  ofProject(LONG_PATH, 'of-the-project'),
  ...['null', '[]', '7', '""', '{"sourceRepoPath":7}'].map(configure),
  configure({ note: 'synthetic', sourceRepoPath: LIBRARY }),
  configure({ sourceRepoPath: ' ' }),
  configure({ sourceRepoPath: LIBRARY, targets: { claude: target(CLAUDE, { kind: 'none' }) } }),
  configure({ targets: { Claude: target(CLAUDE) } }),
  configure({ targets: { claude: { ...target(CLAUDE), more: true } } }),
  configure({ tokenThresholds: { skillMd: THRESHOLDS.skillMd } }),
  configure({ tokenThresholds: { ...THRESHOLDS, skillMd: { high: 0, warn: 0 } } }),
  configure({ projectPaths: 'one' }),
  configure({ connectors: { tool: { consumesTargets: [7], enabled: true } } }),
  configure({ sourceRepoPath: LONG_PATH }),
  configure('{"projectPaths":[<4096 paths>"/p"]}'),
  configure(`{"projectPaths":[${LONG_PATHS}"/p"]}`),
];

/** As the writer of a text leaves it when it dies at one of its steps. */
const noteOf = (skill, before, after, phase) =>
  `${JSON.stringify({
    baseSha256: digest(before),
    newSha256: digest(after),
    operationId: skill,
    phase,
    tempName: `.SKILL.md.ai-usage.${skill}.tmp`,
    version: 1,
  })}\n`;
const edited = (skill, phase, { isTaken, isThere, isWritten }) => {
  const [before, after] = [markdown(skill, 'be edited'), markdown(skill, 'have been edited')];
  const beside = (name) => `library/skills/${skill}/.SKILL.md.ai-usage.${name}`;
  return [
    file(beside('journal.json'), noteOf(skill, before, after, phase), { mode: 0o600 }),
    ...(isTaken ? [file(beside('claim'), before)] : []),
    ...(isWritten ? [file(beside(`${skill}.tmp`), after)] : []),
    ...(isThere ? [file(`library/skills/${skill}/SKILL.md`, isThere === 'other' ? 'Another text.\n' : before)] : []),
  ];
};

const SESSIONS_IN = [
  // How the report shows the project, its directory, how many Sessions there were, and what else is unusual.
  ['shop', '<root>/projects/shop', 2],
  ['shop — Machine A', '<root>/projects/shop/', 1],
  ['Shop of a friend', '<root>/projects/other/../shop', 1, { rawProject: 'shop-raw' }],
  // With the name of the machine it stands behind the next one, and without it before.
  ['zeta — Machine A', '<root>/projects/zeta', 2],
  ['zeta - old', '<root>/projects/zeta-old', 2],
  ['élan', '<root>/projects/elan', 2, { machineLabel: null }],
  ['Alpha', '<root>/projects/alpha', 2, { machineLabel: ' Desk ' }],
  ['grouped', '<root>/projects/grouped', 1, { projectGroupId: 'group:one', rawProject: 'part-of-it' }],
  ['by a link', '<root>/projects/linked', 1],
  ['a home', '<root>/home', 1],
  ['below a home', '<root>/home/project', 1],
  ['a copy of an agent', '<root>/projects/shop/.claude/worktrees/one', 1],
  ['all copies', '<root>/projects/shop/.claude/worktrees', 1],
  ['nearly copies', '<root>/projects/shop/.claude/worktrees-of-mine', 1],
  ['of a tool', '<root>/home/.local/share/tool/copy', 1],
  ['nearly of a tool', '<root>/home/.local/shared', 1],
  ['a cache', '<root>/home/.cache', 1],
  ['nothing of it', '<root>/projects/plain', 1],
  ['gone', '<root>/projects/gone', 1],
  ['a file', '<root>/projects/a-file', 1],
  ['nowhere', null, 1],
  ['blank', '  ', 1],
  ['relative', 'crates', 1],
  ['of another machine', '<root>/projects/other-machine', 1, { machineId: 'machine-b', machineLabel: 'machine b' }],
];
const [SESSION] = makeSessions({ count: 1 });
const SESSIONS = SESSIONS_IN.flatMap(([project, sourcePath, count, more = {}]) =>
  Array.from({ length: count }, (_, index) => {
    const { machineId = 'machine-a', machineLabel = 'Machine A', ...members } = more;
    const { projectGroupId: _group, rawProject: _raw, ...session } = SESSION;
    const sourceSessionId = `${project}-${index}`;
    return {
      ...session,
      project,
      ...members,
      source: {
        ...SESSION.source,
        machineId,
        ...(machineLabel === null ? {} : { machineLabel }),
        rootSourceSessionId: sourceSessionId,
        ...(sourcePath === null ? {} : { sourcePath }),
        sourceSessionId,
      },
    };
  }),
);
const ofShop = (name) => `projects/shop/${name}`;
const PROJECTS = [
  directory(ofShop('.git')),
  file(ofShop('.claude/skills/of-the-project/SKILL.md'), markdown('of-the-project', 'help here')),
  file(
    ofShop('.claude/skills/by-hand/SKILL.md'),
    markdown('by-hand', 'be asked for', 'disable-model-invocation: true'),
  ),
  file(ofShop('.claude/skills/long/SKILL.md'), 'y', { times: 65_537 }),
  // The last letter that is shown is cut. What takes its place makes the text longer than it may be, so there is no answer.
  file(ofShop('.claude/skills/cut/SKILL.md'), '短', { times: 21_846 }),
  file(ofShop('.claude/skills/zero/SKILL.md'), 'a\0b'),
  file(ofShop('.claude/skills/no name/SKILL.md'), NOTES),
  directory(ofShop('.claude/skills/without-text')),
  link(ofShop('.claude/skills/to-the-library'), '<root>/library/skills/plan-work'),
  link(ofShop('.claude/skills/gone'), '<root>/gone'),
  link(ofShop('.agents/skills/outside'), '<root>/projects/plain'),
  file(ofShop('.agents/skills/of-the-project/SKILL.md'), markdown('of-the-project', 'help other programs')),
  directory(ofShop('.claude/worktrees/one/.git')),
  directory(ofShop('.claude/worktrees/.git')),
  directory(ofShop('.claude/worktrees-of-mine/.git')),
  directory('projects/other'),
  file('projects/zeta/.git', 'gitdir: elsewhere\n'),
  directory('projects/zeta-old/.git'),
  directory('projects/elan/.claude/skills'),
  directory('projects/alpha/.agents/skills'),
  directory('projects/grouped/.git'),
  link('projects/linked', '<root>/projects/grouped'),
  directory('projects/other-machine/.git'),
  file('projects/plain/SKILL.md', markdown('outside', 'be outside')),
  file('projects/a-file', 'Synthetic.\n'),
  directory('home/.git'),
  directory('home/project/.git'),
  directory('home/.local/share/tool/copy/.git'),
  directory('home/.local/shared/.git'),
  directory('home/.cache/.git'),
  file('project/.agents/skills/of-the-settings/SKILL.md', markdown('of-the-settings', 'be found by the settings')),
];
const SHOP = '<root>/projects/shop';
const LOOKS_AT_PROJECTS = [
  ask('knownProjectPaths'),
  ask('projectInventories'),
  ofProject(SHOP, 'of-the-project'),
  ofProject('<root>/project', 'of-the-settings', 'agents-project'),
];

const INSTALLED = {
  sourceRepoPath: LIBRARY,
  projectPaths: ['<root>/project'],
  targets: { claude: TARGETS.claude, agents: { ...TARGETS.agents, enabled: false } },
};
const OBSERVED = [
  ...configured(INSTALLED),
  ...A_LIBRARY,
  ...PROJECTS,
  link(`${CLAUDE}/write-notes`, '<root>/library/skills/write-notes'),
  link(`${CLAUDE}/plan-work`, '<root>/library/skills/plan-work'),
  // Everywhere and never used, but first of all wrong.
  link(`${CLAUDE}/misnamed`, '<root>/library/skills/misnamed'),
  file(`${CLAUDE}/installed/SKILL.md`, markdown('installed', 'be installed')),
];
const BROKEN = configured({ sourceRepoPath: 7 });

const COURSES = {
  'a library with all that there can be': {
    entries: [
      ...configured(ALL_SETTINGS),
      ...A_LIBRARY,
      file('library/skills/Not_A_Name/SKILL.md', markdown('not-a-name', 'have no name')),
      file('library/skills/without-text/notes.md', 'Synthetic.\n'),
      link('library/skills/text-elsewhere/SKILL.md', '<root>/own/outside/SKILL.md'),
      file('own/outside/SKILL.md', markdown('outside', 'be outside of every library')),
      file('own/plan-work/SKILL.md', markdown('plan-work', 'plan work otherwise')),
      link(`${CLAUDE}/all-fields`, '<root>/gone/all-fields'),
      file(`${CLAUDE}/copied/SKILL.md`, markdown('copied', 'be copied')),
      link(`${CLAUDE}/plan-work`, '<root>/own/plan-work'),
      link(`${CLAUDE}/switched-off`, '<root>/library/skills/switched-off'),
      link(`${CLAUDE}/to-somewhere`, '<root>/own'),
      link(`${AGENTS}/plan-work`, '../../../library/skills/plan-work'),
      file(`${AGENTS}/of-nobody/SKILL.md`, markdown('of-nobody', 'be of nobody')),
      file(`${AGENTS}/switched-off/SKILL.md`, markdown('switched-off', 'be a copy')),
      file(`${AGENTS}/read-me.txt`, 'Synthetic.\n'),
      file('project/.agents/skills/of-the-settings/SKILL.md', markdown('of-the-settings', 'be found')),
    ],
    steps: [
      SHOW,
      ask('refreshSnapshot'),
      ask('previewReconcileAll'),
      ask('reconcileAll'),
      ask('reconcileAll'),
      toggle('plan-work', false),
      toggle('plan-work', true),
      reconcile('plan-work'),
      toggle('copied', false),
      reconcile('switched-off'),
      reconcile('misnamed'),
      toggle('no-such', true),
      reconcile('no-such'),
      create('new'),
      create('new'),
      create('below-a-file'),
      create('no-such'),
      ...['write-notes', 'no-such', 'without-text', 'text-elsewhere'].map(read),
      save(NOTES_CHANGED, NOTES),
      save(NOTES_CHANGED, NOTES),
      save(NOTES_CHANGED, NOTES_CHANGED),
      change(file('library/skills/write-notes/SKILL.md', NOTES_ELSEWHERE)),
      save(NOTES, NOTES_CHANGED),
      read('write-notes'),
      save('', NOTES_ELSEWHERE),
      save(NOTES, NOTES, 'no-such'),
      save(NOTES, markdown('outside', 'be outside of every library'), 'text-elsewhere'),
      save(LONGEST, markdown('copied', 'be copied'), 'copied'),
      read('copied'),
      change(file('library/skills/copied/SKILL.md', 'x', { times: 262_145 })),
      read('copied'),
      save(NOTES, 'x'.repeat(262_144), 'copied'),
      ask('projectInventories'),
      SHOW,
    ],
  },
  'what is no input': { entries: [...configured(ALL_SETTINGS), ...A_LIBRARY], steps: REFUSED },
  'settings that are saved': {
    entries: [...configured({ sourceRepoPath: '<root>/gone', targets: {} }), ...A_LIBRARY, directory(CLAUDE)],
    steps: [
      SHOW,
      configure(ALL_SETTINGS),
      configure({ sourceRepoPath: ` ${LIBRARY}/ `, targets: { new: TARGETS.new, claude: TARGETS.claude } }),
      configure({ sourceRepoPath: LIBRARY, tokenThresholds: { ...THRESHOLDS, skillMd: { high: 3, warn: 2.5 } } }),
      configure(
        `{"targets":{},"sourceRepoPath":"${LIBRARY}","tokenThresholds":{"totalSkill":{"warn":9.0,"high":6e2},` +
          '"skillMd":{"high":5e2,"warn":4.0},"referenceFile":{"high":0.5e3,"warn":3e2}}}',
      ),
      configure({ sourceRepoPath: 'library' }),
      configure({ projectPaths: ['<root>/project', '<root>/project'], targets: {} }),
      configure({}),
      SHOW,
      ...EVERY_CHANGE,
    ],
  },
  'no settings': {
    entries: [...A_LIBRARY, directory('home')],
    steps: [
      ...EVERY_LOOK,
      ...EVERY_CHANGE,
      configure({ sourceRepoPath: LIBRARY, targets: { claude: TARGETS.claude } }),
    ],
  },
  'settings nobody can read': {
    entries: [directory('home/.config/ai-usage', { mode: 0o700 }), json(SETTINGS, '{"skills":'), ...A_LIBRARY],
    steps: [...EVERY_LOOK, ...EVERY_CHANGE, ...REFUSED.filter((step) => step.ask === 'saveConfig')],
  },
  'settings of Skills that are none': {
    entries: [...configured({ sourceRepoPath: 7 }), ...A_LIBRARY],
    steps: [SHOW, ...EVERY_CHANGE.slice(0, 2), configure({ sourceRepoPath: LIBRARY }), SHOW],
  },
  'an installation nobody can read': {
    entries: [
      ...configured({ sourceRepoPath: LIBRARY }),
      ...A_LIBRARY,
      file('installation/ai-usage.config.ts', 'export default 7;\n'),
    ],
    steps: [SHOW, configure({ sourceRepoPath: LIBRARY, targets: {} })],
  },
  'settings of a later version': {
    entries: [
      ...configured({
        later: true,
        sourceRepoPath: LIBRARY,
        targets: { claude: { ...target(CLAUDE), later: [1] } },
        tokenThresholds: { ...THRESHOLDS, later: {}, skillMd: { ...THRESHOLDS.skillMd, later: 1 } },
      }),
      ...A_LIBRARY,
    ],
    steps: [SHOW, configure({ later: true, sourceRepoPath: LIBRARY, targets: {} })],
  },
  'switches nobody can read': {
    entries: [...configured({ sourceRepoPath: LIBRARY, targets: { claude: TARGETS.claude } }), ...A_LIBRARY],
    steps: [
      change(json(STATE, '{"version":2,"skillEnabledByName":{}}')),
      SHOW,
      ask('previewReconcileAll'),
      ask('reconcileAll'),
      toggle('write-notes', false),
      read('write-notes'),
      change(
        json(STATE, {
          later: 1,
          skillEnabledByName: { 'no-such': false, 'write-notes': false },
          skillOriginByName: { 'write-notes': 'own' },
          version: 1,
        }),
      ),
      toggle('write-notes', true),
    ],
  },
  'edits that were cut off': {
    entries: [
      ...configured({ sourceRepoPath: LIBRARY, targets: {} }),
      ...edited('announced', 'prepared', { isThere: true }),
      ...edited('taken', 'claimed', { isTaken: true, isWritten: true }),
      ...edited('read-first', 'claimed', { isTaken: true }),
      ...edited('in-conflict', 'claimed', { isTaken: true, isThere: 'other', isWritten: true }),
      ...edited('without-library', 'prepared', { isTaken: true }),
    ],
    steps: [
      read('read-first'),
      save(NOTES, markdown('without-library', 'be edited'), 'without-library'),
      SHOW,
      read('in-conflict'),
      save(NOTES, 'Another text.\n', 'in-conflict'),
      read('taken'),
    ],
  },
  'numbers and texts that no answer has': {
    entries: [
      ...configured({
        sourceRepoPath: LIBRARY,
        targets: { claude: TARGETS.claude },
        tokenThresholds: { ...THRESHOLDS, skillMd: { high: 1000, warn: 10.5 } },
      }),
      file('library/skills/plan-work/SKILL.md', 'Plan.\n'),
      directory(CLAUDE),
    ],
    steps: [
      SHOW,
      // Now it is told that the text is as long as a threshold which is no whole number.
      change(file('library/skills/plan-work/SKILL.md', markdown('plan-work', 'plan work and all else there is'))),
      SHOW,
      read('plan-work'),
      save(
        markdown('plan-work', 'plan it with many more words than before'),
        markdown('plan-work', 'plan work and all else there is'),
        'plan-work',
      ),
      // In JSON each byte of it is two.
      change(file('library/skills/plan-work/SKILL.md', '"', { times: 170_000 })),
      read('plan-work'),
      save(QUOTES, '"'.repeat(170_000), 'plan-work'),
      save(`${QUOTES}"`, '"'.repeat(170_000), 'plan-work'),
      change(file('library/skills/plan-work/SKILL.md', markdown('plan-work', 'plan'))),
      save(`---\n${FIELDS}---\n`, markdown('plan-work', 'plan'), 'plan-work'),
      SHOW,
      read('plan-work'),
    ],
  },
  'names that no answer has': {
    entries: [
      ...configured({ sourceRepoPath: LIBRARY, targets: { claude: TARGETS.claude } }),
      file('library/skills/plan-work/SKILL.md', markdown('plan-work', 'plan')),
      directory(CLAUDE),
    ],
    steps: [
      SHOW,
      change(file('library/skills/plan-work/SKILL.md', markdown('plan-work', 'pl\u0001an', 'other: a\u007fb'))),
      SHOW,
      read('plan-work'),
      ...['back\\slash', 'a line\nmore', 'a\u0085b', '.system', 'é', 'n'.repeat(255)].flatMap((name) => [
        change(directory(`${CLAUDE}/${name}`)),
        SHOW,
        change({ gone: `${CLAUDE}/${name}` }),
      ]),
    ],
  },
  projects: {
    store: 'sessions',
    entries: [...configured({ ...ALL_SETTINGS, targets: {} }), ...A_LIBRARY, ...PROJECTS],
    steps: [
      ...LOOKS_AT_PROJECTS,
      ...['long', 'cut', 'zero', 'by-hand', 'without-text', 'to-the-library', 'gone', 'no-such'].map((skill) =>
        ofProject(SHOP, skill),
      ),
      ofProject(SHOP, 'outside', 'agents-project'),
      ofProject(`  ${SHOP}/  `, 'of-the-project'),
      ofProject(`${SHOP}/../shop`, 'of-the-project', 'agents-project'),
      ofProject('<root>/projects/plain', 'of-the-project'),
      ofProject('<root>/projects/linked', 'of-the-project'),
      ofProject('<root>/projects', 'shop'),
      ofProject('project', 'of-the-settings', 'agents-project'),
    ],
  },
  ...Object.fromEntries(
    ['without a revision', 'expired', 'with a Session that is none', 'of a later version', 'with too much'].map(
      (store) => [`projects of a store ${store}`, { store, steps: LOOKS_AT_PROJECTS }],
    ),
  ),
  'observations of this machine': {
    store: 'observed',
    entries: OBSERVED,
    steps: [
      OBSERVATIONS,
      change(json(SETTINGS, { skills: INSTALLED, sourcePolicies: { 'codex.sessions': { enabled: false } } })),
      OBSERVATIONS,
      change(json(SETTINGS, { skills: INSTALLED, sourcePolicies: { 'cursor.sessions': { enabled: false } } })),
      OBSERVATIONS,
      change(json(SETTINGS, '{')),
      OBSERVATIONS,
    ],
  },
  // An edit that was interrupted is finished by whoever reads the library next.
  'observations after an edit': {
    store: 'observed',
    entries: [
      ...configured(INSTALLED),
      ...edited('announced', 'prepared', { isThere: true }),
      ...edited('taken', 'claimed', { isTaken: true, isWritten: true }),
    ],
    steps: [OBSERVATIONS],
  },
  'observations without a store': { steps: [OBSERVATIONS, SHOW] },
  'a broken inventory': { store: 'sessions', entries: BROKEN, steps: [OBSERVATIONS] },
  'a broken inventory and no store': { entries: BROKEN, steps: [OBSERVATIONS] },
  ...Object.fromEntries(
    [
      'empty file',
      'busy',
      'damaged',
      'old',
      'of a later version',
      'no machine',
      'no table',
      'without a revision',
      'expired before the read',
      'with a Session that is none',
      'absent producer',
      'stale',
      'incomplete',
      'short read',
    ].map((store) => [`observations: ${store}`, { store, steps: [OBSERVATIONS] }]),
  ),
  'projects without a store': { steps: LOOKS_AT_PROJECTS },
};
const FEW_PROJECTS = [
  ...configured({ projectPaths: ['<root>/project'], sourceRepoPath: LIBRARY, targets: {} }),
  ...PROJECTS.filter(({ path: place }) => place.startsWith('project/') || place.startsWith(ofShop('.git'))),
  file(ofShop('.claude/skills/of-the-project/SKILL.md'), markdown('of-the-project', 'help here')),
];
/** A Skill that is linked into the library of then, in a project that only the settings of before name. */
const MEANWHILE = {
  store: 'sessions',
  entries: [
    ...configured({
      projectPaths: ['<root>/project'],
      sourceRepoPath: LIBRARY,
      targets: {},
      tokenThresholds: THRESHOLDS,
    }),
    file('library/skills/of-before/SKILL.md', markdown('of-before', 'be of the library of before, with many words')),
    file('later/skills/of-then/SKILL.md', markdown('of-then', 'be of the library of then')),
    link('project/.claude/skills/of-before', '<root>/library/skills/of-before'),
    link('project/.claude/skills/of-then', '<root>/later/skills/of-then'),
    directory(ofShop('.git')),
    file(ofShop('.agents/skills/of-the-project/SKILL.md'), markdown('of-the-project', 'help here')),
  ],
  settings: configure({ projectPaths: ['<root>/later'], sourceRepoPath: '<root>/later', targets: {} }).body,
  steps: [ask('projectInventories'), ofProject('<root>/project', 'of-then')],
};

const FOR_EVER = Date.parse('2100-01-01T00:00:00.000Z');
/** What a store is changed into after its publication. */
const FRESH = `INSERT INTO skill_observation_collection_state VALUES
 ('machine-a','claude',0,0,0,0,'2026-07-15T11:56:00.000Z'),
 ('machine-a','codex',0,0,0,0,'2026-07-15T12:00:00.000Z'),
 ('machine-a','opencode',0,0,0,0,'2026-07-15T12:00:00.000Z');`;
const HISTORY = `INSERT INTO skill_observations VALUES
 (1,'claude','write-notes','declared','machine-a','s','1','2026-07-15',NULL,NULL,1,1,'first','last'),
 (2,'codex','plan-work','exposed','machine-a','s','2','2026-07-15',NULL,NULL,NULL,NULL,'first','last'),
 (3,'codex','plan-work','declared','machine-b','s','3','2026-07-15',NULL,NULL,NULL,NULL,'first','last'),
 (4,'opencode','installed','inferred','machine-a','s','4','2026-07-15',NULL,'<root>/project/a',NULL,NULL,'first','last'),
 (5,'codex','plugin:read','inferred','machine-a','s','5','2026-07-15',NULL,'<root>/projects/zeta/a',NULL,NULL,'first','last'),
 (6,'codex','external','exposed','machine-a','s','6','2026-07-15',NULL,'<root>/project-other',NULL,NULL,'first','last'),
 (7,'codex','in-project','declared','machine-a','s','7','2026-07-15',NULL,'<root>/project',NULL,NULL,'first','last');`;

const STORES = {
  sessions: null,
  observed: FRESH + HISTORY,
  old: 'PRAGMA user_version = 4',
  'no machine': 'DELETE FROM usage_local_machine',
  'no table': 'DROP TABLE skill_observations',
  'absent producer': `${FRESH} DELETE FROM skill_observation_collection_state WHERE harness_key='opencode'`,
  stale: `${FRESH} UPDATE skill_observation_collection_state SET collected_at='2026-07-15T11:55:59.999Z' WHERE harness_key='claude'`,
  incomplete: `${FRESH} UPDATE skill_observation_collection_state SET invocation_rejected=1 WHERE harness_key='codex'`,
  'short read': `${FRESH} WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<20001)
    INSERT INTO skill_observations SELECT i,'codex','one','declared','machine-a','s',i,'2026-07-15',NULL,NULL,NULL,NULL,'first','last' FROM n`,
  busy: 'PRAGMA journal_mode=DELETE',

  'without a revision': 'DELETE FROM served_report_revisions',
  'expired before the read':
    'UPDATE served_report_revisions SET published_at=published_at-1000,expires_at=published_at-1',
  expired: 'UPDATE served_report_revisions SET expires_at = published_at + 1',
  'with a Session that is none':
    "UPDATE served_report_rows SET source_row_json = json_set(source_row_json, '$.calls', 'three') WHERE ordinal = 1",
  'of a later version': 'PRAGMA user_version = 6',
  'with too much':
    "UPDATE served_report_rows SET source_row_json = json_set(source_row_json, '$.source.sourcePath', '/' || ordinal || hex(zeroblob(20000)))",
};
/** JSON of something else, what is no text, and no JSON. */
const NO_SESSIONS = ["'{}'", "X'7b7d'", `'{"calls":'`];
const withoutSession = (ordinal, value) =>
  `UPDATE served_report_rows SET source_row_json = ${value} WHERE ordinal = ${ordinal}`;
/** The added ones are all of one project. */
const withSessions = (count) =>
  [
    'CREATE TEMP TABLE more AS',
    `WITH RECURSIVE numbers (number) AS (SELECT 1 UNION ALL SELECT number + 1 FROM numbers WHERE number < ${count - 28})`,
    'SELECT served_report_rows.* FROM served_report_rows, numbers WHERE ordinal = 23;',
    "UPDATE more SET ordinal = 28 + rowid, row_id = 'more-' || rowid, row_json = '{}', search_text = '';",
    'INSERT INTO served_report_rows SELECT * FROM more;',
    'UPDATE served_report_revisions SET row_count = (SELECT COUNT(*) FROM served_report_rows)',
  ].join(' ');
const BOUNDS = [
  // Only the first 13 of these paths fit, and no Session is read after the next one.
  ...NO_SESSIONS.flatMap((value) =>
    [13, 14].map((ordinal) => `${STORES['with too much']}; ${withoutSession(ordinal, value)}`),
  ),
  withSessions(50_000),
  withSessions(50_001),
  // Two directories that differ in the half of a character that a cut left at the end of their paths.
  `UPDATE served_report_rows SET source_row_json = replace(json_set(source_row_json, '$.rawProject', 'cut', '$.source.sourcePath', '/cut<half>'), '<half>', '\\ud80' || (ordinal % 2)) WHERE ordinal < 13`,
];
/** One path is as long as this and ends with something else, as JSON has it. One project has 13 Sessions. */
const withPathOf = (length, end) =>
  [
    "UPDATE served_report_rows SET source_row_json = json_set(source_row_json, '$.rawProject', 'many', '$.source.sourcePath', '/many') WHERE ordinal < 13;",
    `UPDATE served_report_rows SET source_row_json = replace(json_set(source_row_json, '$.source.sourcePath', '/' || replace(hex(zeroblob(${length})), '00', 'p') || '<end>'), '<end>', '${end}') WHERE ordinal = 23`,
  ].join(' ');
/** Half of a character is written with six bytes, what takes its place elsewhere with three, and a whole one with four. */
const ENDS = ['', '\\ud800', '\u{fffd}', '\\ud83d\\ude00'];
const MOST_BYTES_OF_PROJECTS = 512 * 1024;
const withRoot = (place) =>
  `UPDATE served_report_rows SET source_row_json = replace(source_row_json, '<root>', '${place}')`;

/** The number of a directory is another one in every home, so only that it is told right is of interest. */
const withoutIdentity = async (answer) => {
  const parts = [...(answer.actions ?? []), ...((answer.snapshot ?? answer).projections ?? [])];
  for (const { targetIdentity: identity } of parts) {
    if (identity === undefined) {
      continue;
    }
    const stat = await lstat(identity.canonicalPath);
    if (identity.dev !== String(stat.dev) || identity.ino !== String(stat.ino)) {
      throw new Error('the directory is another one');
    }
    Object.assign(identity, { dev: '<dev>', ino: '<ino>' });
  }
  return answer;
};

const long = Object.entries(LONG).map(([name, [text, times]]) => [name, text.repeat(times)]);
const shortened = (text) => long.reduce((all, [name, full]) => all.replaceAll(full, name), text);
const expanded = (text) => long.reduce((all, [name, full]) => all.replaceAll(name, full), text);

const answered = telling(async (procedure, body) => {
  const request = inOrpc(ORIGIN, `/skills/${procedure}`, body);
  // As a page of this server sends it.
  request.headers.set('origin', ORIGIN);
  const response = await handleWebRpcRequest(request);
  return { status: response.status, answer: await withoutOrpc(response) };
});

const make = (place, entries) =>
  plant(
    place,
    entries.map(({ text, ...entry }) =>
      text === undefined ? entry : { ...entry, text: text.replaceAll('<root>', place) },
    ),
  );
/** The settings name the directory. Their digest is the one that they have with `<root>` in its place. */
const seen = async (place) => {
  const settings = await readFile(path.join(place, SETTINGS), 'utf8').catch(() => '');
  const lines = await listing(place);
  return lines.map((line) => line.replace(digest(settings), digest(settings.replaceAll(place, '<root>'))));
};

const done = async (place, step) => {
  if (step.change !== undefined) {
    for (const { gone } of step.change.filter((entry) => entry.gone !== undefined)) {
      await rm(path.join(place, gone), { recursive: true });
    }
    await make(
      place,
      step.change.filter((entry) => entry.gone === undefined),
    );
    return step;
  }
  const body = expanded(step.body.replaceAll('<root>', place));
  const host = Date;
  if (step.ask === 'observations') {
    globalThis.Date = new Proxy(host, {
      construct: (date, inputs, newTarget) =>
        Reflect.construct(date, inputs.length === 0 ? [CLOCK] : inputs, newTarget),
    });
  }
  const { answer, ...told } = await answered(step.ask, body);
  globalThis.Date = host;
  const text = JSON.stringify(await withoutIdentity(answer)).replaceAll(place, '<root>');
  return { ...step, body: shortened(step.body), ...told, answer: JSON.parse(shortened(text)) };
};

/** Does this with a directory that has these files, and that the application takes for its own until then. */
const inDirectory = async ({ entries, store }, databases, work) => {
  let another;
  const place = await realpath(await mkdtemp(path.join(tmpdir(), 'ai-usage-web-golden-')));
  try {
    await make(place, entries);
    process.env.AI_USAGE_HOME = path.join(place, 'home');
    process.env.AI_USAGE_ROOT_DIR = path.join(place, 'installation');
    process.env.AI_USAGE_DATABASE_PATH =
      store === null ? path.join(place, 'no-store.sqlite') : await databases(store, place);
    if (store === 'busy') {
      // Another program is in the middle of a change.
      another = new Database(process.env.AI_USAGE_DATABASE_PATH);
      another.run('BEGIN EXCLUSIVE');
    }
    return await work(place);
  } finally {
    another?.close(true);
    await uproot(place);
  }
};

const run = async (name, { entries = FEW_PROJECTS, steps, store = null }, databases) => {
  const planted = whole(entries);
  return await inDirectory({ entries: planted, store }, databases, async (place) => {
    const taken = [];
    let before = await seen(place);
    for (const step of steps) {
      const { answer, ...told } = await done(place, step);
      const same = taken.findIndex((earlier) => JSON.stringify(earlier.answer) === JSON.stringify(answer));
      const after = await seen(place);
      const disk = changes(before, after);
      before = after;
      const isChanged = step.ask !== undefined && disk.gone.length + disk.new.length > 0;
      taken.push({
        ...told,
        ...(answer === undefined || same === -1 ? { answer } : { same }),
        ...(isChanged ? { disk } : {}),
      });
    }
    return { name, store, entries: planted, steps: taken };
  });
};

/** What is asked in `step` when other settings are saved while it is looked up where Sessions ran. */
const askedMeanwhile = async ({ entries, settings, step, store }, databases) =>
  await inDirectory({ entries, store }, databases, async (place) => {
    const within = (text) => JSON.parse(text.replaceAll('<root>', place));
    const dependencies = createSkillsServerDependencies();
    const adapter = createSkillsServerAdapter({
      ...dependencies,
      readKnownProjectSources: async () => {
        await dependencies.updateSkills(within(settings));
        return await dependencies.readKnownProjectSources();
      },
    });
    const { data, error } = await (step.ask === 'projectInventories'
      ? adapter.readProjectInventories()
      : adapter.readProjectMarkdown(within(step.body)));
    if (error !== undefined) {
      throw new Error(error.message);
    }
    return { ...step, answer: JSON.parse(JSON.stringify(data).replaceAll(place, '<root>')) };
  });

// What goes wrong goes to the output of a server.
console.error = () => undefined;
const lines = (items) => `[\n${items.map((item) => JSON.stringify(item)).join(',\n')}\n]`;
const stores = await mkdtemp(path.join(tmpdir(), 'ai-usage-web-golden-'));
process.env.HOME = stores;
try {
  const published = path.join(stores, 'published', 'usage-store.sqlite');
  await publish({
    dbPath: published,
    expiresAt: FOR_EVER,
    publishedAt: CLOCK,
    revision: 'revision-current',
    sessions: SESSIONS,
  });
  const database = new Database(published, { readonly: true });
  const rows = [];
  const tables = database
    .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all();
  for (const { name: table } of tables) {
    const statement = database.query(`SELECT * FROM ${table} ORDER BY 1, 2`);
    for (const row of statement.values()) {
      rows.push({ store: 'sessions', table, columns: statement.columnNames, row });
    }
  }
  database.close(true);
  const databaseOf = async (name, place) => {
    const to = path.join(stores, String(Bun.nanoseconds()), 'usage-store.sqlite');
    await damaged({ from: published, row: 0, statement: withRoot(place), to });
    if (name === 'damaged' || name === 'empty file') {
      await Bun.write(to, name === 'damaged' ? 'Not SQLite' : '');
    } else if (STORES[name] !== null) {
      const copy = new Database(to);
      copy.exec(STORES[name].replaceAll('<root>', place));
      copy.close(true);
    }
    return to;
  };
  const projectsAfter = async (statement) => {
    const to = path.join(stores, String(Bun.nanoseconds()), 'usage-store.sqlite');
    await damaged({ from: published, row: 0, statement, to });
    const found = Effect.match(queryCurrentServedLocalProjectSources({ dbPath: to, now: CLOCK }), {
      onFailure: ({ cause, operation, reason }) => {
        const message = cause instanceof Error ? cause.message : cause;
        return { message: cause instanceof SyntaxError ? null : message, operation, reason };
      },
      onSuccess: (projects) => projects,
    });
    return Effect.runPromise(found);
  };
  const longest = [];
  for (const end of ENDS) {
    const found = await projectsAfter(withPathOf(1, end));
    const more = MOST_BYTES_OF_PROJECTS - Buffer.byteLength(JSON.stringify(found));
    longest.push(withPathOf(1 + more, end), withPathOf(2 + more, end));
  }
  const bounds = [];
  for (const statement of [...BOUNDS, ...longest]) {
    const { sources, ...refusal } = await projectsAfter(statement);
    const sessions = sources?.reduce((all, project) => all + project.sessions, 0);
    bounds.push({
      change: statement,
      answer: sources === undefined ? refusal : { projects: sources.length, sessions },
    });
  }
  const courses = [];
  for (const [name, course] of Object.entries(COURSES)) {
    courses.push(await run(name, course, databaseOf));
  }
  const planted = whole(MEANWHILE.entries);
  const answers = [];
  for (const step of MEANWHILE.steps) {
    answers.push(await askedMeanwhile({ ...MEANWHILE, entries: planted, step }, databaseOf));
  }
  const meanwhile = `{"settings": ${JSON.stringify(MEANWHILE.settings)},\n"entries": ${lines(planted)},\n"steps": ${lines(answers)}}`;
  const written = courses.map(
    ({ steps, entries, ...course }) =>
      `{${JSON.stringify(course).slice(1, -1)},\n"entries": ${lines(entries)},\n"steps": ${lines(steps)}}`,
  );
  await Bun.write(
    path.join(import.meta.dir, 'skills.json'),
    `{\n"clock": ${CLOCK},\n"long": ${JSON.stringify(LONG)},\n"stores": ${JSON.stringify(STORES)},\n"bounds": ${lines(bounds)},\n"meanwhile": ${meanwhile},\n"rows": ${lines(rows)},\n"courses": [\n${written.join(',\n')}\n]\n}\n`,
  );
  console.log(`${courses.length} courses, ${courses.flatMap(({ steps }) => steps).length} steps`);
} finally {
  await rm(stores, { force: true, recursive: true });
}
