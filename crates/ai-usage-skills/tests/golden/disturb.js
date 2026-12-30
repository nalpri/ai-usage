/**
 * Writes `disturbances.json`: `bun crates/ai-usage-skills/tests/golden/disturb.js`. It has the TypeScript code edit a
 * `SKILL.md`, and recover one from everything that an edit leaves when the disk fails or the process ends. Before each
 * call that this code makes to the disk, by its number, one thing happens: the call fails, the process ends, or somebody
 * changes one of the files. A write also breaks off half way. At three moments of an edit somebody changes two files.
 * When the new text breaks off, each call that follows fails too, with another error.
 *
 * An end is the calls that were made, the answer, and the state of the files. With every state goes the end of a recovery
 * from it, and so those of all recoveries after that. A row has one end for each call, as `[end, how often]`.
 */
import { createHash } from 'node:crypto';
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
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
const markdownName = 'SKILL.md';
const operationInJournal = /"operationId":"[^"]*"/;
const temporaryName = /^\.SKILL\.md\.ai-usage\.[0-9a-f-]{36}\.tmp$/;
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

/** Longer than a document may be, and than a journal. */
const long = 'x'.repeat(262_145);
const shownLong = '<262145 times x>';

const source = await realpath(await mkdtemp(path.join(tmpdir(), 'ai-usage-skills-')));
const directory = path.join(source, 'skills', 'one');
const at = (name) => path.join(directory, name);
const textOf = (file) => readFile(file, 'utf8').catch(() => undefined);

/** Another file, with the mode of an owner only so that it is the same everywhere. */
const replace = async (file, text) => {
  await writeFile(at('other'), text);
  await chmod(at('other'), 0o500);
  await rename(at('other'), file);
};

const rewritten = (change) => async (file, text) => {
  const journal = { ...JSON.parse(text), ...change };
  journal.tempName = `.SKILL.md.ai-usage.${journal.operationId}.tmp`;
  await replace(file, `${JSON.stringify(journal)}\n`);
};

const theirsIn = (file) => `theirs: ${path.basename(file).split('.').at(-1)}`;
const anotherOperation = '00000000-0000-0000-0000-000000000002';

/** What somebody does where there may be nothing. */
const acts = {
  directory: async (file) => {
    await mkdir(at('other'), { mode: 0o700 });
    await rm(file, { force: true });
    await rename(at('other'), file);
  },
  long: (file) => replace(file, long),
  /** Another file takes the name. */
  text: (file) => replace(file, theirsIn(file)),
};
/** What somebody does to a file that is there. */
const changes = {
  closed: (file) => chmod(file, 0),
  copy: replace,
  delete: (file) => rm(file),
  /** They had it open. */
  typed: (file) => writeFile(file, theirsIn(file)),
};
const changesOfJournal = {
  cut: (file, text) => replace(file, text.slice(0, 100)),
  elsewhere: rewritten({ baseSha256: sha256('elsewhere'), operationId: anotherOperation }),
  empty: (file) => replace(file, ''),
  /** The first line comes back. */
  older: rewritten({ phase: 'prepared' }),
  other: rewritten({ operationId: anotherOperation }),
  reworded: rewritten({ newSha256: sha256('reworded') }),
};

const files = ['journal', 'claim', 'temporary', 'markdown'];
const actsOn = (file) => Object.keys({ ...acts, ...changes, ...(file === 'journal' ? changesOfJournal : {}) });
const everyAct = files.flatMap((file) => actsOn(file).map((name) => `${file} ${name}`));

const act = async (what) => {
  const [file, name] = what.split(' ');
  const temporary = (await readdir(directory)).find((other) => temporaryName.test(other));
  const place = { claim: claimName, journal: journalName, markdown: markdownName, temporary }[file];
  // Only the journal tells its name.
  if (place === undefined) {
    return;
  }
  const text = await textOf(at(place));
  if (name in acts) {
    await acts[name](at(place));
  } else if (text !== undefined) {
    await { ...changes, ...changesOfJournal }[name](at(place), text);
  }
};

/** Everything is told once, and has a number from then on. */
const numbered = () => {
  const all = [];
  const numbers = new Map();
  const numberOf = (value) => {
    const key = JSON.stringify(value);
    if (!numbers.has(key)) {
      numbers.set(key, all.length);
      all.push(value);
    }
    return numbers.get(key);
  };
  return { all, numberOf };
};
const texts = numbered();
const calls = numbered();
const states = numbered();
const ends = numbered();
const recoveries = [];

const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** An operation has one number wherever it is told. An edit that finds the rest of another one has two of them. */
const withoutNumbers = (made, there) => {
  const everyName = [...made.flatMap((call) => call.split(' ')), ...there.map(({ name }) => name)];
  const told = [
    ...everyName.filter((name) => temporaryName.test(name)),
    ...there.map(({ text }) => text?.match(operationInJournal)?.[0] ?? ''),
  ];
  const operations = [...new Set(told.flatMap((name) => name.match(uuid) ?? []))];
  const [first, second, third] = operations.filter((number) => number !== anotherOperation);
  if (third !== undefined) {
    throw new Error(`three operations: ${JSON.stringify(told)}`);
  }
  const names = new Map([
    [first, '<operation>'],
    [second, '<later>'],
    [anotherOperation, anotherOperation],
  ]);
  return (value) => value.replaceAll(uuid, (number) => names.get(number) ?? '<id>');
};

const letters = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+-*/=<>()[]{}!?.,:;_|~^&%$#@';

const filesThere = async () => {
  const there = [];
  for (const name of await readdir(directory)) {
    const stat = await lstat(at(name));
    const mode = stat.mode % 0o1000;
    if (stat.isDirectory()) {
      there.push({ inode: stat.ino, mode, name });
      continue;
    }
    await chmod(at(name), 0o600);
    const text = await readFile(at(name), 'utf8');
    await chmod(at(name), mode);
    there.push({ inode: stat.ino, mode, name, text: text === long ? shownLong : text });
  }
  return there;
};

/** A file has its text, or the first other name that it has. A directory has nothing. */
const stateOf = (there, plain) => {
  const state = [];
  const shown = there.map((file) => ({ ...file, name: plain(file.name) }));
  for (const file of shown.toSorted((one, other) => (one.name < other.name ? -1 : 1))) {
    const { inode, mode, name, text } = file;
    const same = state.find((other) => other.inode === inode)?.name;
    const number = text === undefined ? null : texts.numberOf(plain(text));
    state.push({ inode, name, shown: [name, mode.toString(8), same ?? number] });
  }
  return state.map((file) => file.shown);
};

const nameOf = (error) => {
  if (error instanceof AggregateError) {
    return error.errors.map(nameOf).join(', ');
  }
  // One system says EPERM of a directory where the other one says EISDIR.
  const code = error.code === 'EPERM' ? 'EISDIR' : error.code;
  return code ?? error.message.replaceAll(directory, '<directory>');
};

/** Runs `work` while `meet` says before each call what happens then. */
const endOf = async (work, meet) => {
  const made = [];
  let isDead = false;
  const fail = (code) => {
    throw Object.assign(new Error('the disk failed'), { code });
  };
  on.call = async (call, writeHalf) => {
    const what = isDead ? 'dies' : await meet(made.length, call);
    if (what === 'dies') {
      isDead = true;
      fail('EIO');
    }
    made.push(call);
    if (what === undefined) {
      return;
    }
    if (what === 'is refused') {
      fail('ENOTSUP');
    }
    if (what === 'fails') {
      fail('EIO');
    }
    await writeHalf();
    isDead = what === 'half dies';
    fail('ENOSPC');
  };
  let answer;
  try {
    answer = await work();
  } catch (error) {
    answer = `failed: ${nameOf(error)}`;
  }
  on.call = async () => undefined;
  const there = await filesThere();
  const plain = withoutNumbers(made, there);
  const written = made.map((call) => letters[calls.numberOf(plain(call))]).join('');
  if (written.length !== made.length) {
    throw new Error('there are more calls than letters');
  }
  return [written, isDead ? 'dead' : answer, states.numberOf(stateOf(there, plain))];
};

const nothing = () => undefined;
const edit = async () => {
  const input = { baseSha256: sha256('before'), content: 'after', skillName: 'one', sourceRepoPath: source };
  const result = await writeSkillMarkdownWithHooks(input, {});
  return result.ok ? 'saved' : result.reason;
};
const recover = () => recoverSkillMarkdownWrite(recoveryPathsForMarkdown(at(markdownName)));

/** Goes on with recoveries until one leaves everything as it was. The same state always comes to the same end. */
const recoverFrom = async (state) => {
  const end = ends.numberOf(await endOf(recover, nothing));
  if ((recoveries[state] ?? end) !== end) {
    throw new Error(`state ${state} has two ends`);
  }
  recoveries[state] = end;
  const next = ends.all[end][2];
  if (next !== state) {
    await recoverFrom(next);
  }
};

const operation = '00000000-0000-4000-8000-000000000001';

const plant = async (state) => {
  await rm(directory, { force: true, recursive: true });
  await mkdir(directory, { recursive: true });
  for (const [name, mode, holds] of states.all[state]) {
    const file = at(name.replace('<operation>', operation));
    if (typeof holds === 'string') {
      await link(at(holds.replace('<operation>', operation)), file);
    } else if (holds === null) {
      await mkdir(file, { mode: Number.parseInt(mode, 8) });
    } else {
      const text = texts.all[holds].replaceAll('<operation>', operation);
      await writeFile(file, text === shownLong ? long : text);
      await chmod(file, Number.parseInt(mode, 8));
    }
  }
};

/** What comes of `work` from this state. */
const caseOf = async (state, work, meet) => {
  await plant(state);
  const end = await endOf(work, meet);
  await recoverFrom(end[2]);
  return ends.numberOf(end);
};

/** One end after the other, and how often it comes. */
const row = (all) => {
  const runs = [];
  for (const end of all) {
    if (runs.at(-1)?.[0] === end) {
      runs.at(-1)[1] += 1;
    } else {
      runs.push([end, 1]);
    }
  }
  return runs;
};

const callsOf = (end) => [...ends.all[end][0]].map((letter) => calls.all[letters.indexOf(letter)]);

const tableOf = async (state, work) => {
  const usual = await caseOf(state, work, nothing);
  const made = callsOf(usual);
  const atEach = async (meet) => {
    const all = [];
    for (const index of made.keys()) {
      all.push(await caseOf(state, work, async (number) => (number === index ? await meet() : undefined)));
    }
    return row(all);
  };
  const rows = { dies: await atEach(() => 'dies'), fails: await atEach(() => 'fails') };
  for (const what of everyAct) {
    rows[what] = await atEach(() => act(what));
  }
  const cuts = [];
  for (const [index, call] of made.entries()) {
    if (call.startsWith('write ')) {
      for (const what of ['half dies', 'half fails']) {
        const end = await caseOf(state, work, (number) => (number === index ? what : undefined));
        cuts.push([index, what, end]);
      }
    }
  }
  const refused = await caseOf(state, work, (_, call) => (call.startsWith('link ') ? 'is refused' : undefined));
  return { state, usual, without_links: refused, cuts, rows };
};

const first = states.numberOf([[markdownName, '700', texts.numberOf('before')]]);
const table = await tableOf(first, edit);

/** What people and tools do to two files at once, right after the file is claimed, the text is written or it has its name. */
const inPairs = {
  journal: ['delete', 'copy', 'directory', 'text', 'empty', 'cut', 'older', 'other', 'elsewhere', 'reworded'],
  claim: ['delete', 'copy', 'directory', 'text', 'typed'],
  temporary: ['delete', 'copy', 'text', 'typed'],
  markdown: ['text', 'typed', 'delete'],
};
const usualCalls = callsOf(table.usual);

/** The text cannot be written, and what takes the edit back fails as well. */
const writing = usualCalls.indexOf('write .SKILL.md.ai-usage.<operation>.tmp');
const [, , brokenOff] = table.cuts.find(([index, what]) => index === writing && what === 'half fails');
const failures = [];
for (const index of callsOf(brokenOff).keys()) {
  if (index > writing) {
    const both = { [writing]: 'half fails', [index]: 'fails' };
    failures.push([index, await caseOf(first, edit, (number) => both[number])]);
  }
}
const claimed = usualCalls.findIndex((call) => call.startsWith('rename ') && call.endsWith(claimName)) + 1;
const published = usualCalls.findIndex((call) => call.startsWith('link '));
const moments = [
  { at: claimed, temporary: [], markdown: ['text'] },
  { at: published, markdown: ['text'] },
  { at: published + 1 },
];
const pairs = [];
for (const { at: index, ...there } of moments) {
  const all = { ...inPairs, ...there };
  const found = {};
  for (const [position, one] of files.entries()) {
    for (const other of files.slice(position + 1)) {
      for (const what of all[one]) {
        for (const second of all[other]) {
          const both = [`${one} ${what}`, `${other} ${second}`];
          found[both.join(', ')] = await caseOf(first, edit, async (number) => {
            if (number === index) {
              await act(both[0]);
              await act(both[1]);
            }
          });
        }
      }
    }
  }
  pairs.push({ at: index, ends: found });
}

/** What is left when nobody else is at the files. A journal that never got its name is of no interest to a reader. */
const beside = '..SKILL.md.ai-usage.journal.json.<id>.tmp';
const statesLeft = ({ usual, without_links: refused, cuts, rows }) => {
  const failed = [...rows.dies, ...rows.fails].map(([end]) => end);
  const all = [usual, refused, ...cuts.map((cut) => cut[2]), ...failed];
  return all.map((end) => states.numberOf(states.all[ends.all[end][2]].filter(([name]) => name !== beside)));
};

/** Everything that an edit leaves then, and a recovery that is broken off itself. */
const starts = new Set(statesLeft(table));
const tables = [];
for (const state of starts) {
  const recovered = { edit: await caseOf(state, edit, nothing), ...(await tableOf(state, recover)) };
  tables.push(recovered);
  for (const next of statesLeft(recovered)) {
    starts.add(next);
  }
}

await rm(source, { force: true, recursive: true });
const lines = (all) => `[\n${all.map((value) => JSON.stringify(value)).join(',\n')}\n]`;
const written = {
  texts: lines(texts.all),
  calls: lines(calls.all.map((call, index) => [letters[index], call])),
  states: lines(states.all.map((state, index) => [recoveries[index], state])),
  ends: lines(ends.all),
  edit: JSON.stringify(table),
  failures: JSON.stringify({ at: writing, ends: failures }),
  pairs: lines(pairs),
  recoveries: lines(tables),
};
const body = Object.entries(written).map(([name, value]) => `${JSON.stringify(name)}: ${value}`);
await Bun.write(path.join(import.meta.dir, 'disturbances.json'), `{\n${body.join(',\n')}\n}\n`);
