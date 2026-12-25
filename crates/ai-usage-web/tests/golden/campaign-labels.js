/**
 * Writes `campaign-labels.json`, one item per line, from the TypeScript application:
 * `bun crates/ai-usage-web/tests/golden/campaign-labels.js`.
 *
 * Its handler of `/rpc` reads one configuration of the home after the other. The answers are written as the Rust
 * server sends them: without the envelope of oRPC. Bun reads the home once, when it starts, so the answers are made by
 * a second process that starts with a home of its own. That one replaces the configuration of its home, so it makes the
 * home itself and ends when the directory is there already. It removes what it made.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

import { telling } from './orpc.js';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const ORIGIN = 'http://127.0.0.1:3000';
const HOME_PREFIX = 'ai-usage-web-golden-';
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

const answered = telling(async (handleWebRpcRequest) => {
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
});

/** A long list is told by what it repeats, which the test repeats too. */
const written = (name, configuration) => {
  const text = configuration === null ? null : textOf(configuration);
  if (text === null || text.length <= MAXIMUM_WRITTEN_BYTES) {
    return { name, text };
  }
  const { campaignLabelOverrides } = configuration;
  return { name, count: campaignLabelOverrides.length, label: campaignLabelOverrides[0].label };
};

const makeAnswers = async () => {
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

/**
 * Makes the home of this process and nothing above it. It throws, and changes nothing, when anything has that name, or
 * when a path below the home could lead elsewhere: after a link, `..` is not the same for `mkdir` and for `path.join`.
 */
const inNewHome = async (use) => {
  const home = homedir();
  if (home !== path.resolve(home)) {
    throw new Error('The home is no plain absolute path. Nothing was changed. Run the script without arguments.');
  }
  await mkdir(home, { mode: 0o700 });
  try {
    await use();
  } finally {
    await rm(home, { force: true, recursive: true });
  }
};

if (process.argv[2] === '--in') {
  await inNewHome(makeAnswers);
} else {
  const inside = Bun.spawn([process.execPath, import.meta.path, '--in'], {
    // Bun would make the home by itself, for a cache of its own.
    env: {
      ...process.env,
      BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
      HOME: path.join(tmpdir(), `${HOME_PREFIX}${randomUUID()}`),
    },
    stderr: 'inherit',
    stdout: 'inherit',
  });
  process.exitCode = await inside.exited;
}
