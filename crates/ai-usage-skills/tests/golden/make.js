/**
 * Writes the golden files of this directory from the TypeScript code: `bun crates/ai-usage-skills/tests/golden/make.js`.
 * Synthetic data only, in throwaway directories. The trees are random and always the same ones; `trees.js` makes them, and
 * another number of them comes with `make.js <trees> <seed>`.
 */
import { lstat, mkdtemp, readdir, readFile, readlink, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { changes, listing, plant, uproot } from './disk.js';
import { randomFrom } from './random.js';
import { everyRest } from './recoveries.js';
import { changingTrees, textsOfMarkdown, treeFrom } from './trees.js';

const root = path.resolve(import.meta.dir, '../../../..');
const source = (file) => import(path.join(root, 'packages/skills/src', file));
const { createSkillsApplication } = await source('application.ts');
const { approximateTokenCount, parseSkillMarkdown } = await source('skill-markdown.ts');
const { recoverSkillMarkdownWrite, recoveryPathsForMarkdown } = await source('skill-markdown-io.ts');

const write = (name, value) => Bun.write(path.join(import.meta.dir, name), `${JSON.stringify(value, null, 2)}\n`);

const writeLines = (name, values) =>
  Bun.write(path.join(import.meta.dir, name), `[\n${values.map((value) => JSON.stringify(value)).join(',\n')}\n]\n`);

/** What the host says of a file that it cannot use is not the same text in both languages. */
const ownMessages = new Set([
  'source skill state must be readable JSON before projections can be reconciled',
  'source skill state must be readable JSON before it can be updated',
  'source skill state directory must not be a symlink',
  'source skill state file must not be a symlink',
  'Unknown skill target: unknown',
  'project path is not allowed',
  'project skill markdown is not readable',
  'project skill markdown resolves outside the allowed project',
  'skill markdown has an unresolved recovery conflict',
  'skill markdown is too large',
  'skill markdown not found',
  'skills.sourceRepoPath is required',
]);

const operations = {
  all: (application) => application.reconcileAll(),
  create: (application, { id }) => application.createTarget(id),
  reconcile: (application, { skill }) => application.reconcileSkill(skill),
  toggle: (application, { skill, enabled }) => application.toggleSkill({ skillName: skill, enabled }),
  write: (application, { skill, base, content, times }) =>
    application.writeMarkdown({ baseSha256: base, content: content.repeat(times), skillName: skill }),
  inventories: (application) => application.readProjectInventories(),
  markdown: (application, { skill }) => application.readMarkdown(skill),
  preview: (application) => application.previewReconcile(),
  projectMarkdown: (application, { directory, project, skill }) =>
    application.readProjectMarkdown({ projectPath: project, runtimeDirId: directory, skillName: skill }),
  snapshot: (application) => application.readSnapshot(),
};

/** The number of a file is another one in every tree, so only that it is told right is of interest. */
const withoutIdentity = async (answer) => {
  for (const part of [...(answer.actions ?? []), ...((answer.snapshot ?? answer).projections ?? [])]) {
    const identity = part.targetIdentity;
    if (identity !== undefined) {
      const stat = await lstat(identity.canonicalPath);
      if (identity.dev !== String(stat.dev) || identity.ino !== String(stat.ino)) {
        throw new Error('the directory is another one');
      }
      part.targetIdentity = { ...identity, dev: '<dev>', ino: '<ino>' };
    }
  }
  return answer;
};

const answerOf = async (application, operation, place) => {
  try {
    const answer = await operations[operation.name](application, operation);
    // As text: the reader of this file must not change the numbers.
    const value = JSON.stringify(await withoutIdentity(answer)).replaceAll(place, '<root>');
    // The largest text that is read is of no interest itself.
    return { value: value.replaceAll('x'.repeat(262_144), '<262144 times x>') };
  } catch (error) {
    const message = error.message.replaceAll(place, '<root>');
    const known =
      ownMessages.has(message) ||
      message.startsWith('Skill target ancestor must be a non-symlink directory: ') ||
      message.startsWith('Skills projection lock directory is unsafe: ');
    return { refusal: known ? message : 'the host' };
  }
};

const answersFor = async (tree, recordDisk = false) => {
  const place = await realpath(await mkdtemp(path.join(tmpdir(), 'ai-usage-skills-')));
  try {
    await plant(place, tree.entries);
    const before = await listing(place);
    const within = (value) => JSON.parse(JSON.stringify(value).replaceAll('<root>', place));
    const application = createSkillsApplication({
      homePath: path.join(place, 'home'),
      projectPaths: async () => within(tree.projects),
      readConfig: async () => ({ skills: within(tree.settings) }),
      writeConfig: async () => undefined,
    });
    const answers = [];
    const disk = recordDisk ? [] : undefined;
    for (const operation of tree.operations) {
      const answer = await answerOf(application, within(operation), place);
      const same = answers.findIndex((earlier) => earlier.value !== undefined && earlier.value === answer.value);
      disk?.push((await listing(place)).toSorted());
      answers.push(same === -1 ? answer : { same });
    }
    return { ...tree, answers, disk, changes: changes(before, await listing(place)) };
  } finally {
    await uproot(place);
  }
};

const recovered = async (entries) => {
  const place = await mkdtemp(path.join(tmpdir(), 'ai-usage-skills-'));
  try {
    await plant(place, entries);
    const recovery = await recoverSkillMarkdownWrite(recoveryPathsForMarkdown(path.join(place, 'SKILL.md')));
    const left = {};
    for (const name of (await readdir(place)).toSorted()) {
      const file = path.join(place, name);
      const isLink = (await lstat(file)).isSymbolicLink();
      left[name] = isLink ? `-> ${await readlink(file)}` : await readFile(file, 'utf8');
    }
    return { entries, is_ready: recovery === 'ready', left };
  } finally {
    await uproot(place);
  }
};

const changed = [];
for (const tree of changingTrees()) {
  changed.push(await answersFor(tree, true));
}
await writeLines('changes.json', changed);
if (Bun.argv.includes('--changes')) {
  process.exit(0);
}

const recoveries = [];
for (const entries of everyRest()) {
  recoveries.push(await recovered(entries));
}
await writeLines('recoveries.json', recoveries);

const [trees = '48', seed = '3'] = Bun.argv.slice(2);
const random = randomFrom(Number(seed));
const planted = [];
for (let index = 0; index < Number(trees); index += 1) {
  planted.push(await answersFor(treeFrom(random)));
}
await writeLines('trees.json', planted);
await write(
  'markdown.json',
  textsOfMarkdown(random).map((text) => ({
    text,
    answer: JSON.stringify(parseSkillMarkdown('example-skill', text)),
    tokens: approximateTokenCount(text),
  })),
);
