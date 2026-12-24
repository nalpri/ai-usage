/**
 * Writes `campaign-labels.json`, one item per line, from the TypeScript application:
 * `bun crates/ai-usage-web/tests/golden/campaign-labels.js`.
 *
 * Its handler of `/rpc` reads one configuration of the home after the other. The answers are written as the Rust
 * server sends them: without the envelope of oRPC. The home is a directory made for the run and removed after it. Bun
 * reads the home once, when it starts, so the answers are made by a second process that starts in that home. That one
 * replaces the configuration of its home, so it refuses every home but the one that this run has just made.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const ORIGIN = 'http://127.0.0.1:3000';
const HOME_PREFIX = 'ai-usage-web-golden-';
/** A file of the home that was just made. It holds what only the process that made it knows. */
const MARK = 'made-for-campaign-labels';
/** An answer this large is told by its digest. */
const MAXIMUM_WRITTEN_BYTES = 2000;

const saved = (...entries) => ({
  campaignLabelOverrides: entries.map(([campaignKey, label]) => ({ campaignKey, label })),
});
const numbered = (count, label) => saved(...Array.from({ length: count }, (_, index) => [`campaign-${index}`, label]));

/** `null` is a home without a file. A text is written as it is, and anything else as JSON. */
const CONFIGURATIONS = {
  'no file': null,
  'nothing about campaigns': { projectAliases: [] },
  'no label': saved(),
  'some labels': saved(
    ['machine-b:codex:root', 'Second to come, first here'],
    ['machine-a:claude-code:root', 'Été 🚀 "quoted" \\ <b>'],
    [' key with spaces ', 'line\nbreak'],
  ),
  'the longest label': saved(['long', 'x'.repeat(256)]),
  'the longest label in pairs of units': saved(['long', '🚀'.repeat(128)]),
  'as many labels as there may be': numbered(5000, 'A name'),
  'one label too many': numbered(5001, 'A name'),
  'more than an answer holds': numbered(5000, 'x'.repeat(200)),
  'a label that is too long': saved(['long', 'x'.repeat(257)]),
  'a label that is empty': saved(['empty', '']),
  'a label with a space after it': saved(['spaced', 'Name ']),
  'an empty key': saved(['', 'Name']),
  'a campaign twice': saved(['twice', 'One'], ['twice', 'Two']),
  'a member that nobody knows': { campaignLabelOverrides: [{ campaignKey: 'one', label: 'One', since: 1 }] },
  'no list': { campaignLabelOverrides: {} },
  'another section that is wrong': { ...saved(['one', 'One']), projectAliases: 'none' },
  'no JSON': '{',
};

const textOf = (configuration) => (typeof configuration === 'string' ? configuration : JSON.stringify(configuration));

const answered = async (handleWebRpcRequest) => {
  const data = encodeURIComponent('{"json":{}}');
  const response = await handleWebRpcRequest(
    new Request(`${ORIGIN}/rpc/campaign/labelOverrides?data=${data}`, { headers: { host: new URL(ORIGIN).host } }),
  );
  const { json: value } = await response.json();
  const answer = response.ok
    ? value
    : { error: { code: value.code, message: value.message, data: value.data ?? null } };
  const text = JSON.stringify(answer);
  const bytes = Buffer.byteLength(text);
  return {
    status: response.status,
    ...(bytes > MAXIMUM_WRITTEN_BYTES
      ? { bytes, digest: createHash('sha256').update(text).digest('hex') }
      : { answer }),
  };
};

/** A long list is told by what it repeats, which the test repeats too. */
const written = (name, configuration) => {
  const text = configuration === null ? null : textOf(configuration);
  if (text === null || text.length <= MAXIMUM_WRITTEN_BYTES) {
    return { name, text };
  }
  const { campaignLabelOverrides } = configuration;
  return { name, count: campaignLabelOverrides.length, label: campaignLabelOverrides[0].label };
};

/** Throws unless the home of this process is new, temporary, and made by the process that gave `mark`. */
const requireHomeOfThisRun = async (mark) => {
  const home = await realpath(homedir());
  const isTemporary = path.dirname(home) === (await realpath(tmpdir())) && path.basename(home).startsWith(HOME_PREFIX);
  const isNew = isTemporary && !(await readdir(home)).includes('.config');
  if (!(isNew && mark && (await readFile(path.join(home, MARK), 'utf8').catch(() => null)) === mark)) {
    throw new Error('This home was not made for this run. Nothing was changed. Run the script without arguments.');
  }
};

/** In a home of the run alone. */
const makeAnswers = async (mark) => {
  await requireHomeOfThisRun(mark);
  const { handleWebRpcRequest } = await load('apps/web/src/lib/server/rpc/handler.server.ts');
  // The causes of the refusals go to the output of a server.
  console.error = () => undefined;
  const file = path.join(homedir(), '.config', 'ai-usage', 'config.json');
  await mkdir(path.dirname(file), { mode: 0o700, recursive: true });
  const lines = [];
  for (const [name, configuration] of Object.entries(CONFIGURATIONS)) {
    await rm(file, { force: true });
    if (configuration !== null) {
      await writeFile(file, textOf(configuration), { mode: 0o600 });
    }
    lines.push(JSON.stringify({ ...written(name, configuration), ...(await answered(handleWebRpcRequest)) }));
  }
  await Bun.write(path.join(import.meta.dir, 'campaign-labels.json'), `[\n${lines.join(',\n')}\n]\n`);
  console.log(`${lines.length} configurations`);
};

if (process.argv[2] === '--in') {
  await makeAnswers(process.argv[3]);
} else {
  const home = await mkdtemp(path.join(tmpdir(), HOME_PREFIX));
  const mark = randomUUID();
  try {
    await writeFile(path.join(home, MARK), mark, { flag: 'wx', mode: 0o600 });
    const inside = Bun.spawn([process.execPath, import.meta.path, '--in', mark], {
      env: { ...process.env, HOME: home },
      stderr: 'inherit',
      stdout: 'inherit',
    });
    process.exitCode = await inside.exited;
  } finally {
    await rm(home, { force: true, recursive: true });
  }
}
