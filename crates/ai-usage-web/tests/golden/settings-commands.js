/**
 * Writes `settings-commands.json`, one item per line, from the TypeScript application:
 * `bun crates/ai-usage-web/tests/golden/settings-commands.js`.
 *
 * It holds what the handler of `/rpc` makes of a page that names a campaign, and of one that saves its project groups:
 * what it hands to the engine, or what it says is wrong with the request. Then what it answers when the engine did it,
 * when it did not, and when it told nothing. The client of the engine is the one of the application and what it hears is
 * played, so no file changes: the names that campaigns have after a command are those that a file of this script says.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { clientOf } from './engine.js';
import { inOrpc, telling, withoutOrpc } from './orpc.js';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (module) => import(path.join(root, module));
const [
  { createWebRpcHttpHandler },
  { setCampaignLabelOverrideForServer },
  { saveProjectGroupsForServer },
  { executeUsageEngineCommandToCompletion },
  { parseWebUsageEngineCommand },
  { createLocalHistoryStorage, LocalHistoryStorage },
  { readAiUsageConfig },
  { provideService, runPromise },
] = await Promise.all([
  load('apps/web/src/lib/server/rpc/handler.server.ts'),
  load('apps/web/src/server/campaign-labels.server.ts'),
  load('apps/web/src/server/report-payload.server.ts'),
  load('apps/web/src/server/usage-engine-command.server.ts'),
  load('packages/usage-engine-control/src/contracts.ts'),
  load('packages/local-machine/src/local-history.ts'),
  load('packages/local-machine/src/machine-config.ts'),
  load('node_modules/effect/dist/Effect.js'),
]);

const ORIGIN = 'http://127.0.0.1:3000';

/** In a body, `~` stands for so many copies of a text, and `%` in that text for the number of the copy. */
const filled = ({ body, fill }) =>
  fill === undefined
    ? body
    : body.replace('~', () =>
        Array.from({ length: fill.count }, (_, index) => fill.text.replaceAll('%', String(index))).join(''),
      );
const asJson = (request) => ({ body: JSON.stringify(request) });

const NAMING = { campaignKey: 'machine-a:codex:root', label: 'A name' };
const source = (digit) => `project-source:${digit.repeat(64)}`;
const GROUP = { id: 'garden', name: 'The garden', sources: [source('a'), source('0')] };
const SAVING = {
  command: 'replace-project-groups-by-reference',
  projectGroups: [GROUP],
  revision: '10000000-0000-4000-8000-000000000001',
};
const saving = (changes) => ({ ...SAVING, ...changes });
const grouped = (changes) => saving({ projectGroups: [{ ...GROUP, ...changes }] });

/** What is no text of a member that needs one. */
const NO_TEXTS = [undefined, null, 7, [], {}, ''];
/** What is no request of either operation. */
const NOTHING = ['', 'null', '[]', '7', '"one"', '{}', '{"json":{}}'].map((body) => ({ body }));
const NAMINGS = [
  ...[
    NAMING,
    { ...NAMING, label: null },
    { ...NAMING, label: '\u{feff}  Été 🚀 "quoted" \\ <b>\n' },
    { ...NAMING, campaignKey: ' a key with spaces\n' },
    { ...NAMING, label: '\u{85}' },
    { ...NAMING, label: ` ${'🚀'.repeat(128)} ` },
    { ...NAMING, label: `${'🚀'.repeat(128)}.` },
    { ...NAMING, label: ' \n\u{a0}\u{feff}' },
    ...NO_TEXTS.map((campaignKey) => ({ ...NAMING, campaignKey })),
    ...NO_TEXTS.map((label) => ({ ...NAMING, label })),
    { ...NAMING, more: 1 },
    { campaignKey: 7, label: 7 },
    { campaignKey: 7, more: 1 },
    { campaignKey: 'one', labels: 'One' },
  ].map(asJson),
  { body: '{"label":"One","campaignKey":"one"}' },
  { body: '{"campaignKey":"one","label":1e999}' },
  { body: '{"campaignKey":"one","label":"One","label":"Two"}' },
  { body: '{"campaignKey":"~","label":null}', fill: { count: 65_536, text: 'x' } },
  { body: '{"campaignKey":"~","label":null}', fill: { count: 65_537, text: 'x' } },
  { body: '{"campaignKey":"x~","label":null}', fill: { count: 32_768, text: 'é' } },
  // The JSON of such a key is longer than a command may be.
  { body: '{"campaignKey":"~","label":null}', fill: { count: 40_000, text: '\\"' } },
  ...NOTHING,
];

/** So many groups after a first one. */
const listed = (count, name, first = GROUP.name) => ({
  body: JSON.stringify(grouped({ name: first })).replace(']}]', ']}~]'),
  fill: { count, text: `,{"id":"%","name":"${name}","sources":["${source('b')}"]}` },
});
/** A request of so many bytes. The first name is as long as it takes. */
const ofBytes = (bytes) => {
  const missing = (count, name) => bytes - Buffer.byteLength(filled(listed(count, name, '')));
  for (let length = 200; length <= 240; length += 1) {
    const name = 'x'.repeat(length);
    for (let count = 0; missing(count, name) > 0; count += 1) {
      if (missing(count, name) <= 240) {
        return listed(count, name, 'x'.repeat(missing(count, name)));
      }
    }
  }
  throw new Error(`No request has ${bytes} bytes.`);
};
const MAXIMUM_BYTES = 68 * 1024;
/** A command goes to the engine with a name of its own, and all of it together has no more room than a request has. */
const AROUND = JSON.stringify({ command: 0, commandId: SAVING.revision, protocolVersion: 5 }).length - 1;
const SAVINGS = [
  ...[
    SAVING,
    saving({ projectGroups: [] }),
    saving({ projectGroups: [GROUP, { ...GROUP, id: 'Garden' }] }),
    saving({ projectGroups: [GROUP, { ...GROUP, sources: [source('b')] }] }),
    ...[undefined, null, {}, 'garden', [null], [7], [Object.values(GROUP)], [GROUP, []]].map((projectGroups) =>
      saving({ projectGroups }),
    ),
    ...['id', 'name'].flatMap((member) =>
      // The engine counts the bytes of a text, and takes 240 of them.
      [...NO_TEXTS, ' ', 'x'.repeat(240), 'x'.repeat(241), 'é'.repeat(120), 'é'.repeat(121), 'é'.repeat(240)].map(
        (text) => grouped({ [member]: text }),
      ),
    ),
    ...[
      undefined,
      null,
      [],
      {},
      source('a'),
      [null],
      [source('a'), source('a')],
      [source('A')],
      [source('g')],
      [source('a').slice(1)],
      [source('a').slice(0, -1)],
      [`${source('a')}a`],
      [`${source('a')}\n`],
      ['/work/garden'],
      [{ sourcePath: '/work/garden' }],
    ].map((sources) => grouped({ sources })),
    grouped({ more: 1 }),
    saving({ more: 1 }),
    ...[undefined, null, 7, 'publish', 'replace-project-groups', ['replace-project-groups-by-reference']].map(
      (command) => saving({ command }),
    ),
    ...[...NO_TEXTS, 'x'.repeat(160), 'x'.repeat(161), 'a.b_c-1', '.a', 'a b', 'é', 'a\n'].map((revision) =>
      saving({ revision }),
    ),
  ].map(asJson),
  listed(255, 'Garden %'),
  listed(256, 'Garden %'),
  ...[-AROUND, 1 - AROUND, 0, 1].map((more) => ofBytes(MAXIMUM_BYTES + more)),
  ...NOTHING,
];

/** One that is not there is waited for, so it has no place here. */
const DONE = { output: { kind: 'none' } };
const ENGINES = {
  'an engine that did it': DONE,
  'an engine whose groups are others by now': { code: 'project-groups-stale' },
  'an engine that takes no such command': { refusal: 'project-groups-stale' },
  'an engine that answers something else': { output: { kind: 'other' } },
  'an engine of another store': { isOfAnotherStore: true },
  'an engine whose answer is none': { isUnreadable: true },
  'an engine that takes no command now': { refusal: 'engine-busy' },
  'an engine that fails at it': { code: 'command-failed' },
  'an engine that stopped before it did it': { code: 'aborted' },
  'an engine that is about to stop': { status: { readiness: 'stopping' } },
  'an engine of another version of the store': { status: { storeSchemaVersion: 6 } },
};

/** What the file may say once the engine is done. One that is long is told by what it repeats, which the test repeats too. */
const NAMED = [{ campaignKey: 'one', label: 'As the file has it' }];
const FILES = {
  'no file': { text: null },
  'no JSON': { text: '{' },
  'more than an answer holds': { count: 5000, label: 'x'.repeat(200) },
};
const textOf = ({ count, label, text }) => {
  const campaigns = Array.from({ length: count ?? 0 }, (_, index) => ({ campaignKey: `campaign-${index}`, label }));
  return count === undefined ? text : JSON.stringify({ campaignLabelOverrides: campaigns });
};

const home = await mkdtemp(path.join(tmpdir(), 'ai-usage-web-golden-'));
const file = path.join(home, '.config', 'ai-usage', 'config.json');
const save = async (text) => {
  await rm(file, { force: true });
  if (text !== null) {
    await writeFile(file, text, { mode: 0o600 });
  }
};
/** As `readLocalCampaignLabelOverrides` does it in the home of the process. */
const readOverrides = async () => {
  const storage = createLocalHistoryStorage(home);
  return (
    (await runPromise(provideService(readAiUsageConfig, LocalHistoryStorage, storage))).campaignLabelOverrides ?? []
  );
};

const answered = telling(async (procedure, engine, body, commands) => {
  const execute = (command, options) =>
    executeUsageEngineCommandToCompletion(clientOf(engine, commands), command, options);
  const report = {
    // As `context.server.ts` has it.
    saveProjectGroups: async (input) =>
      await saveProjectGroupsForServer(parseWebUsageEngineCommand(input), clientOf(engine, commands)),
    setCampaignLabelOverride: async (input) => await setCampaignLabelOverrideForServer(input, execute, readOverrides),
  };
  const handler = createWebRpcHttpHandler({
    // The router takes the skills apart when it is made.
    createDependencies: () => Promise.resolve({ report, session: {}, skills: {}, workThreads: {} }),
  });
  const request = inOrpc(ORIGIN, procedure, body);
  // As a page of this server sends it.
  request.headers.set('origin', ORIGIN);
  const response = await handler(request);
  return { answer: await withoutOrpc(response), status: response.status };
});

/** With the members of each object in one order. */
const sorted = (value) => {
  if (Array.isArray(value)) {
    return value.map(sorted);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  const members = Object.entries(value).toSorted(([one], [other]) => one.localeCompare(other));
  return Object.fromEntries(members.map(([name, member]) => [name, sorted(member)]));
};
const isSame = (one, other) => JSON.stringify(sorted(one)) === JSON.stringify(sorted(other));

/** What comes of each request with an engine that does what it is asked, and answers all of them with `done`. */
const questioned = async (procedure, questions, commandOf, done) => {
  const items = [];
  for (const question of questions) {
    const body = filled(question);
    const commands = [];
    const { answer, ...told } = await answered(procedure, DONE, body, commands);
    const [command] = commands;
    if (command === undefined) {
      items.push({ ...question, answer, ...told });
      continue;
    }
    if (told.status !== 200 || !isSame(answer, done)) {
      throw new Error(`${question.body} was answered with ${JSON.stringify(answer)}`);
    }
    // Most requests go to the engine as they are.
    items.push({ ...question, ...(isSame(command, commandOf(JSON.parse(body))) ? {} : { command }) });
  }
  return items;
};
const played = async (procedure, request) => {
  const items = [];
  for (const [name, engine] of Object.entries(ENGINES)) {
    const commands = [];
    const told = await answered(procedure, engine, JSON.stringify(request), commands);
    items.push({ name, engine, isAsked: commands.length === 1, ...told });
  }
  return items;
};
const readAgain = async () => {
  const items = [];
  for (const [name, says] of Object.entries(FILES)) {
    await save(textOf(says));
    items.push({ name, ...says, ...(await answered(LABEL, DONE, JSON.stringify(NAMING), [])) });
  }
  return items;
};

const LABEL = '/campaign/setLabelOverride';
const GROUPS = '/projectGroup/save';
const ofNaming = (request) => ({ command: 'set-campaign-label-override', ...request });
// The causes of the refusals go to the output of a server.
console.error = () => undefined;
try {
  await mkdir(path.dirname(file), { mode: 0o700, recursive: true });
  await save(JSON.stringify({ campaignLabelOverrides: NAMED }));
  const answers = {
    namings: await questioned(LABEL, NAMINGS, ofNaming, { campaignLabelOverrides: NAMED }),
    namingEngines: await played(LABEL, NAMING),
    namingFiles: await readAgain(),
    savings: await questioned(GROUPS, SAVINGS, (request) => request, { accepted: true }),
    savingEngines: await played(GROUPS, SAVING),
  };
  const lines = (items) => `[\n${items.map((item) => JSON.stringify(item)).join(',\n')}\n]`;
  const parts = Object.entries(answers).map(([name, items]) => `${JSON.stringify(name)}: ${lines(items)}`);
  await Bun.write(path.join(import.meta.dir, 'settings-commands.json'), `{\n${parts.join(',\n')}\n}\n`);
  console.log(parts.length, 'parts,', Object.values(answers).flat().length, 'items');
} finally {
  await rm(home, { force: true, recursive: true });
}
