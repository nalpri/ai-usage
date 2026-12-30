/**
 * Writes `disturbances.json`: `bun crates/ai-usage-skills/tests/golden/disturb.js`. It says what comes of an edit of a
 * `SKILL.md` by the TypeScript code when somebody else is at its files: a tool deletes, copies, restores, cuts off or
 * replaces one or more of them, right after the file was claimed, the new text was written or this one got the name.
 *
 * Where at most two files change, the rest of the edit is also killed, refused one change and refused one read, at every
 * step. Where one does, it also changes before every look and every change that the code makes, and so do two when one of
 * them is a `SKILL.md` that goes.
 */
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { plugin } from 'bun';
import { on } from './failing-disk.js';

const root = path.resolve(import.meta.dir, '../../../..');
const readsTheDisk = /\/packages\/skills\/src\/(filesystem|skill-markdown-io)\.ts$/;
const failingDisk = JSON.stringify(path.join(import.meta.dir, 'failing-disk.js'));
plugin({
  name: 'failing disk',
  setup(build) {
    build.onLoad({ filter: readsTheDisk }, async (file) => {
      const source = await Bun.file(file.path).text();
      const contents = source.replace("'node:fs/promises'", failingDisk);
      if (contents === source) {
        throw new Error(`${file.path} reaches the disk by another way`);
      }
      return { contents, loader: 'ts' };
    });
  },
});
const { recoverSkillMarkdownWrite, recoveryPathsForMarkdown, writeSkillMarkdownWithHooks } = await import(
  path.join(root, 'packages/skills/src/skill-markdown-io.ts')
);

const claimName = '.SKILL.md.ai-usage.claim';
const journalName = '.SKILL.md.ai-usage.journal.json';
const temporaryName = /^\.SKILL\.md\.ai-usage\.[0-9a-f-]+\.tmp$/;
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

const replace = async (file, text) => {
  const other = path.join(path.dirname(file), 'other');
  await writeFile(other, text);
  await rename(other, file);
};

const rewritten = (change) => async (file, text) => {
  const journal = { ...JSON.parse(text), ...change };
  journal.tempName = `.SKILL.md.ai-usage.${journal.operationId}.tmp`;
  await replace(file, `${JSON.stringify(journal)}\n`);
};

const anotherOperation = '00000000-0000-0000-0000-000000000002';
const acts = {
  none: () => undefined,
  delete: (file) => rm(file),
  copy: replace,
  directory: async (file) => {
    await rm(file);
    await mkdir(file);
  },
  /** Another file takes the name. */
  text: (file) => replace(file, `theirs: ${path.basename(file).split('.').at(-1)}`),
  /** Somebody had the file open. */
  typed: (file) => writeFile(file, `theirs: ${path.basename(file).split('.').at(-1)}`),
  empty: (file) => replace(file, ''),
  cut: (file, text) => replace(file, text.slice(0, 200)),
  older: rewritten({ phase: 'prepared' }),
  other: rewritten({ operationId: anotherOperation }),
  elsewhere: rewritten({ baseSha256: sha256('elsewhere'), operationId: anotherOperation }),
  reworded: rewritten({ newSha256: sha256('reworded') }),
};
const whole = {
  journal: ['none', 'delete', 'copy', 'directory', 'text', 'empty', 'cut', 'older', 'other', 'elsewhere', 'reworded'],
  claim: ['none', 'delete', 'copy', 'directory', 'text', 'typed'],
  temporary: ['none', 'delete', 'copy', 'text', 'typed'],
  markdown: ['none', 'text', 'typed', 'delete'],
};
/** Until the new text is written there is no temporary file, and until it is linked no `SKILL.md`. */
const thereAt = (moment) => ({
  ...whole,
  temporary: moment === 'claimed' ? ['none'] : whole.temporary,
  markdown: moment === 'claimed' || moment === 'written' ? ['none', 'text'] : whole.markdown,
});

const files = ['journal', 'claim', 'temporary', 'markdown'];
const countOf = (disturbance) => files.filter((file) => disturbance[file] !== 'none').length;

/** How many files change at once. */
const mostOf = ({ markdown, moment }) => {
  if (moment === 'any') {
    return markdown === 'delete' ? 2 : 1;
  }
  return markdown === 'none' ? 3 : 2;
};

const disturbances = [];
for (const moment of ['claimed', 'written', 'linked', 'any']) {
  const there = thereAt(moment);
  for (const journal of there.journal) {
    for (const claim of there.claim) {
      for (const temporary of there.temporary) {
        for (const markdown of there.markdown) {
          const disturbance = { moment, journal, claim, temporary, markdown };
          if (countOf(disturbance) <= mostOf(disturbance)) {
            disturbances.push(disturbance);
          }
        }
      }
    }
  }
}

const moments = {
  claimed: (when, call, file) => when === 'after' && call === 'rename' && file.endsWith(claimName),
  written: (when, call, file) => when === 'before' && call === 'link' && file.endsWith('SKILL.md'),
  linked: (when, call, file) => when === 'after' && call === 'link' && file.endsWith('SKILL.md'),
};

const source = await realpath(await mkdtemp(path.join(tmpdir(), 'ai-usage-skills-')));
const directory = path.join(source, 'skills', 'one');
const markdownPath = path.join(directory, 'SKILL.md');
const textOf = (file) => readFile(file, 'utf8').catch(() => null);

const disturb = async (disturbance) => {
  const temporary = (await readdir(directory)).find((name) => temporaryName.test(name));
  const names = { claim: claimName, journal: journalName, temporary };
  for (const file of ['journal', 'claim', 'temporary']) {
    const text = names[file] === undefined ? null : await textOf(path.join(directory, names[file]));
    if (text !== null) {
      await acts[disturbance[file]](path.join(directory, names[file]), text);
    }
  }
  if (disturbance.markdown !== 'delete' || (await textOf(markdownPath)) !== null) {
    await acts[disturbance.markdown](markdownPath);
  }
};

/**
 * One edit. `fault` is what happens to it later, and at which step. `start` is the look or the change before which the files
 * are disturbed when that is at no moment of its own. The answer is none when the fault or the disturbance never came.
 */
const endOf = async (disturbance, fault, start) => {
  await rm(directory, { force: true, recursive: true });
  await mkdir(directory, { recursive: true });
  await writeFile(markdownPath, 'before');
  let isDisturbed = false;
  let hasFailed = fault === undefined;
  let [changes, reads, steps] = [0, 0, 0];
  const isNow = moments[disturbance.moment] ?? (() => false);
  const meet = async (isMet) => {
    if (isMet && !isDisturbed) {
      await disturb(disturbance);
      isDisturbed = true;
    }
  };
  const step = async (isMet) => {
    await meet(isMet || steps === start);
    steps += 1;
  };
  const fail = () => {
    hasFailed = true;
    throw Object.assign(new Error('the disk failed'), { code: 'EIO' });
  };
  on.beforeChange = async (call, file) => {
    await step(isNow('before', call, file));
    if (isDisturbed) {
      const isHit = fault?.kind === 'killed' ? changes >= fault.at : fault?.kind === 'refused' && changes === fault.at;
      changes += 1;
      if (isHit) {
        fail();
      }
    }
  };
  on.afterChange = async (call, file) => await meet(isNow('after', call, file));
  on.beforeRead = async () => {
    await step(false);
    if (isDisturbed) {
      reads += 1;
      if (fault?.kind === 'misread' && reads - 1 === fault.at) {
        fail();
      }
    }
  };
  let answer;
  try {
    const input = { baseSha256: sha256('before'), content: 'after', skillName: 'one', sourceRepoPath: source };
    const result = await writeSkillMarkdownWithHooks(input, {});
    answer = result.ok ? 'saved' : result.reason;
  } catch {
    answer = 'failed';
  }
  for (const call of Object.keys(on)) {
    on[call] = () => undefined;
  }
  if (!(hasFailed && isDisturbed)) {
    return;
  }
  const text = await textOf(markdownPath);
  const recovery = await recoverSkillMarkdownWrite(recoveryPathsForMarkdown(markdownPath)).catch(() => 'failed');
  return { answer, text, is_ready: recovery === 'ready', after: await textOf(markdownPath) };
};

/** Whether a whole text always has the name in the end, and whether nothing ever blocks the next reader. */
const always = async (end) => {
  const kept = { has_name: true, is_ready: true };
  for (let at = 0; ; at += 1) {
    const found = await end(at);
    if (found === undefined) {
      return at === 0 ? undefined : kept;
    }
    kept.has_name &&= found.after !== null;
    kept.is_ready &&= found.is_ready;
  }
};

const lines = [];
for (const disturbance of disturbances) {
  const line = { ...disturbance };
  if (disturbance.moment === 'any') {
    line.always = await always((start) => endOf(disturbance, undefined, start));
  } else {
    line.end = await endOf(disturbance);
    if (countOf(disturbance) <= 2) {
      for (const kind of ['killed', 'refused', 'misread']) {
        line[kind] = await always((at) => endOf(disturbance, { at, kind }));
      }
    }
  }
  lines.push(JSON.stringify(line));
}
await rm(source, { force: true, recursive: true });
await Bun.write(path.join(import.meta.dir, 'disturbances.json'), `[\n${lines.join(',\n')}\n]\n`);
