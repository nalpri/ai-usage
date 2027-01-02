/**
 * Writes session-detail.json with the TypeScript handler, over a store and a home that are made for it:
 * bun crates/ai-usage-web/tests/golden/session-detail.js
 *
 * The home holds the histories of three harnesses. The report has the counters that these histories give, or others where a
 * case says so. Bun reads the home once, when it starts, and this application reads histories in it. So the answers are made
 * by a second process, which ends unless its home is the one that was made for it.
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

import {
  answer,
  at,
  calls,
  lines,
  ask as prompt,
  result,
  uses,
} from '../../../ai-usage-sources/tests/golden/claude-fixed-transcripts.js';
import { LIVE } from '../../../ai-usage-sources/tests/golden/opencode-records.js';
import { reportedAs } from './reported-session.js';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const REVISION = 'revision-current';
const EARLIER = 'revision-earlier';
const EXPIRED = 'revision-expired';
const HOME_PREFIX = 'ai-usage-web-golden-';
const MINUTE = 60_000;
const LONG = 'm'.repeat(257);
/** An answer this large is told by its digest. */
const MAXIMUM_WRITTEN_BYTES = 100_000;

const event = (seconds, type, payload) => ({ timestamp: at(seconds), type, payload });
const codex = (id, events) => ({
  [`.codex/sessions/rollout-${id}.jsonl`]: [[1, lines([event(0, 'session_meta', { id }), ...events])]],
});
const claude = (id, ...parts) => ({
  [`.claude/projects/p/${id}.jsonl`]: parts.map(([times, records]) => [times, lines(records)]),
});
const counted = (seconds, input, cached, output) =>
  event(seconds, 'event_msg', {
    type: 'token_count',
    info: {
      total_token_usage: {
        total_tokens: input + output,
        input_tokens: input,
        cached_input_tokens: cached,
        output_tokens: output,
      },
    },
  });
/** The parts of each file, with how often each one comes. `{n}` in a part is the number of the time. */
const files = {
  ...codex('codex-same', [
    event(1, 'event_msg', { type: 'task_started', turn_id: 't' }),
    event(2, 'turn_context', { model: 'gpt-5.5', effort: 'high', turn_id: 't' }),
    event(3, 'event_msg', { type: 'user_message', message: 'Run the checks 🚀' }),
    event(4, 'response_item', { type: 'function_call', name: 'shell' }),
    counted(5, 10, 3, 3),
    event(6, 'event_msg', { type: 'task_complete', turn_id: 't', duration_ms: 3700 }),
    event(8, 'event_msg', { type: 'task_started', turn_id: 'u' }),
    event(9, 'turn_context', { model: 'gpt-5.4', turn_id: 'u' }),
    event(10, 'event_msg', { type: 'user_message', message: 'And the rest' }),
    counted(12, 25, 4, 9),
  ]),
  // Nobody counted its tokens, and its prompt is longer than what a page is sent.
  ...codex('codex-uncounted', [
    event(1, 'event_msg', { type: 'task_started', turn_id: 't' }),
    event(2, 'turn_context', { model: 'gpt-5.5', turn_id: 't' }),
    event(3, 'event_msg', { type: 'user_message', message: 'x'.repeat(40_000) }),
    event(5, 'event_msg', { type: 'task_complete', turn_id: 't', duration_ms: 2000 }),
  ]),
  // The page takes no name that is so long.
  ...codex('codex-broken', [
    event(1, 'event_msg', { type: 'task_started', turn_id: 't' }),
    event(2, 'turn_context', { model: LONG, turn_id: 't' }),
    counted(5, 10, 3, 3),
  ]),
  ...claude('claude-other', [
    1,
    [
      prompt('q', 0),
      calls(
        'a',
        'q',
        2,
        uses('Agent', 'launch', { description: 'Review', subagent_type: 'tester' }),
        uses('SendMessage', 'message', { to: 'one', summary: 'Check' }),
      ),
      result('r', 'a', 3, 'launch', 'ok', { outcome: { agentId: 'one' } }),
      { type: 'system', subtype: 'turn_duration', parentUuid: 'a', timestamp: at(6), durationMs: 4000 },
      prompt('u', 10, 'And the rest'),
      calls('b', 'u', 12, uses('SendMessage', 'later', { to: 'two', summary: 'Go on' }), uses('Agent', 'lost', {})),
      answer('orphan', null, 13),
    ],
  ]),
  '.claude/projects/p/claude-other/subagents/agent-two.meta.json': [
    [1, '{"description":"Plan","agentType":"planner"}'],
  ],
  // One of its records is cut.
  '.claude/projects/p/claude-cut.jsonl': [
    [1, `{"type":\n${lines([prompt('q', 0), answer('a', 'q', 1, { model: 'other' })])}`],
  ],
  // More of everything than a page is sent.
  ...claude(
    'claude-long',
    [1025, [prompt('q{n}', 0, 'Prompt {n}')]],
    [2049, [calls('a{n}', 'q0', 1, uses('SendMessage', 'message-{n}', { to: 'nobody' }))]],
  ),
  ...claude('claude-broken', [1, [prompt('q', 0), answer('a', 'q', 1, { model: LONG })]]),
  [LIVE]: [
    [
      1,
      `
CREATE TABLE session_v2(id,parent_id,title,time_created,time_updated);
CREATE TABLE session_message(id,session_id,type,seq,time_created,data);
INSERT INTO session_v2 VALUES ('opencode-cost',NULL,NULL,1,100),('child','opencode-cost','Inspect',2,5),
 ('opencode-broken',NULL,NULL,1,100);
INSERT INTO session_message VALUES ('u','opencode-cost','user',1,5,'{"text":"Run tests"}'),
 ('a','opencode-cost','assistant',2,11,'{"providerID":"openai","modelID":"gpt-5.5","variant":"medium","tokens":{"input":10,"output":4,"cache":{"read":2,"write":1}},"time":{"completed":87},"cost":0.14,"content":[{"type":"tool"}]}'),
 ('b','opencode-broken','assistant',1,11,'{"providerID":"openai","modelID":"${LONG}","tokens":{"input":10},"time":{"completed":87}}');
`,
    ],
  ],
};

const writeHome = (home) => {
  // Bun may have made the home for a cache of its own, but not these.
  for (const name of ['.codex', '.claude', '.local']) {
    mkdirSync(path.join(home, name));
  }
  for (const [name, parts] of Object.entries(files)) {
    const target = path.join(home, name);
    const text = parts
      .flatMap(([times, part]) => Array.from({ length: times }, (_, n) => part.replaceAll('{n}', String(n))))
      .join('');
    mkdirSync(path.dirname(target), { recursive: true });
    if (name.endsWith('.db')) {
      const database = new Database(target);
      database.exec(text);
      database.close(true);
    } else {
      writeFileSync(target, text);
    }
  }
};

/** Every Session of the report: its harness, its machine, and what the report says otherwise than the history. */
const REPORTED = {
  'codex-same': {},
  'codex-uncounted': {},
  'codex-broken': {},
  'codex-gone': {},
  'claude-other': { change: { calls: 7, durationMs: 5, tools: 9, turns: 4, partial: true } },
  'claude-cut': {},
  'claude-long': {},
  'claude-broken': {},
  'claude-gone': {},
  'opencode-cost': { change: { tokIn: 11 } },
  'opencode-broken': {},
  'opencode-gone': {},
  'cursor-here': {},
  'cursor-elsewhere': { machineId: 'machine-b' },
  'codex-elsewhere': { machineId: 'machine-b' },
};
const harnessOf = (id) => id.split('-')[0];

const seen = (values, index) =>
  `('${[values.machine ?? 'machine-a', values.harness ?? 'claude', values.id ?? 'claude-gone'].join("','")}', 'fingerprint',
    '${values.authority ?? 'local-observed'}', 'row-${index}', 'hash', '{}', '${values.status ?? 'active'}', 'project',
    'model', 0, '2026-06-01T00:00:00.000Z', '${values.at}', '2026-07-14T00:00:00.000Z')`;
/** The rows of the engine. The last two of the Session that is gone count, and none of the others. */
const SEEN = `INSERT INTO usage_rows (origin_machine_id, harness_key, source_session_id, source_fingerprint,
    source_authority, row_key, content_hash, row_json, status, project, model, token_total, first_seen_at, last_seen_at,
    updated_at) VALUES ${[
      { at: '2026-07-14T01:00:00.000Z', machine: 'machine-b' },
      { at: '2026-07-14T02:00:00.000Z', harness: 'codex' },
      { at: '2026-07-14T03:00:00.000Z', id: 'claude-other' },
      { at: '2026-07-14T04:00:00.000Z', authority: 'portable-opaque' },
      { at: '2026-07-14T05:00:00.000Z', status: 'superseded' },
      { at: '2026-07-12T09:30:00.250Z' },
      { at: '2026-07-10T08:00:00.000Z' },
    ]
      .map(seen)
      .join(', ')}`;

/** Changes how the report holds one Session, in the revision that is asked about. */
const update = (expression, id = 'codex-same') =>
  `UPDATE served_report_rows SET source_row_json = ${expression}
    WHERE revision = '${REVISION}' AND json_extract(source_row_json, '$.source.sourceSessionId') = '${id}'`;
const set = (member, value, id) => update(`json_set(source_row_json, '$.${member}', ${value})`, id);
const without = (member, id) => update(`json_remove(source_row_json, '$.${member}')`, id);
const replace = (part, by, id) => update(`replace(source_row_json, '${part}', '${by}')`, id);
const context = (more) =>
  `json('${JSON.stringify({ branches: [], headCommit: null, partial: false, pullRequests: [], repository: null, ...more })}')`;
const repository = {
  host: 'github.com',
  ownerPath: 'fixture/project',
  provenance: 'local-derived',
  webUrl: 'https://github.com/fixture/project',
};
/** A context that is not whole, so that its branch may have no address. */
const branch = {
  firstObservedAt: null,
  lastObservedAt: null,
  name: 'topic',
  provenance: 'harness-recorded',
  webUrl: null,
};
const ofBranch = (name) => [
  `${set('source.vcs', context({ branches: [branch], partial: true, repository }))};
  ${replace('"name":"topic"', `"name":"${name}"`)}`,
];
/** The Session of one model with others. The first of them has all that was used. */
const segments = (...names) => {
  const counters = (index) =>
    ['tokCr', 'tokCw', 'tokIn', 'tokOut'].map(
      (name) => `'${name}', ${index === 0 ? `json_extract(source_row_json, '$.${name}')` : 0}`,
    );
  const list = names.map(
    (model, index) =>
      `json_object('costApprox', 0, 'costKnown', json('true'), 'model', '${model}', ${counters(index).join(', ')})`,
  );
  return [
    update(
      `json_set(source_row_json, '$.model', '${names[0]}', '$.modelSegments', json_array(${list.join(', ')}))`,
      'claude-other',
    ),
    'claude-other',
  ];
};
const models = (count) => Array.from({ length: count }, (_, n) => `model ${n}`);
const wide = (length) => `'${'🚀'.repeat(Math.floor(length / 2))}${'x'.repeat(length % 2)}'`;

/** What a store is changed into, the Session that is asked about, and the revision if it is another one. */
const CHANGES = {
  'a row that is no JSON': [update("'{'")],
  'a row that is no object': [update("'[]'")],
  'a row that is nothing': [update("'null'")],
  'a row without one of its members': [without('calls')],
  'a member that no report has': [set('surprise', 1)],
  'totals that do not add up': [set('tokenTotal', 1)],
  'an authority that is none': [
    `PRAGMA ignore_check_constraints = ON; UPDATE served_report_rows SET source_authority = 'somebody'`,
  ],
  'no source': [without('source')],
  'a source that is nothing': [set('source', 'NULL')],
  'a source that is a list': [set('source', "json('[1]')")],
  'a source that tells more': [set('source.surprise', 1)],
  'no harness': [without('source.harnessKey')],
  'an empty harness': [set('source.harnessKey', "''")],
  'a harness that is a number': [set('source.harnessKey', 7)],
  'no machine': [without('source.machineId')],
  'an empty machine': [set('source.machineId', "''")],
  'a Session without a name': [without('source.sourceSessionId')],
  'a Session with an empty name': [set('source.sourceSessionId', "''")],
  'a harness of another application': [set('source.harnessKey', "'claude-code'")],
  'the longest harness': [set('source.harnessKey', wide(256))],
  'a harness that is too long': [set('source.harnessKey', wide(257))],
  'the longest machine': [set('source.machineId', wide(512))],
  'a machine that is too long': [set('source.machineId', wide(513))],
  'the longest name of a Session': [set('source.sourceSessionId', wide(512))],
  'a name of a Session that is too long': [set('source.sourceSessionId', wide(513))],
  'a machine with half of a character, which is another one': [
    `UPDATE usage_local_machine SET machine_id = 'machine-a' || char(65533);
    ${replace('"machineId":"machine-a"', '"machineId":"machine-a\\ud800"')}`,
  ],
  'a context': [set('source.vcs', context({ repository }))],
  'a context that is nothing': [set('source.vcs', 'NULL')],
  'a context without a member': [set('source.vcs', context({ partial: undefined }))],
  'a context with an address of another repository': [
    set('source.vcs', context({ repository: { ...repository, webUrl: 'https://github.com/fixture/other' } })),
  ],
  'a branch without an address': ofBranch('topic'),
  'a branch whose name has half of a character, of which there is no address': ofBranch('\\ud800'),
  'the longest model': [set('model', `'${LONG.slice(1)}'`, 'claude-other'), 'claude-other'],
  'a model that is too long': [set('model', `'${LONG}'`, 'claude-other'), 'claude-other'],
  'a model that is too long beside another one': [
    `${set('model', `'${LONG}'`, 'claude-other')}; ${set('models', `json('["${LONG}","other"]')`, 'claude-other')}`,
    'claude-other',
  ],
  'segments in any order': segments('b', 'a', 'c'),
  'as many segments as a row may have': segments(...models(64)),
  'a segment more than a row may have': segments(...models(65)),
  'more models than a detail names, without a segment for any': [
    set('models', `json('${JSON.stringify(['claude-opus-4-6', ...models(256)])}')`, 'claude-other'),
    'claude-other',
  ],
  'segments that sort as one': segments('caf\u00e9', 'cafe\u0301'),
  'a segment whose model is too long': segments('a', LONG),
  'a machine that is not this one': [set('source.machineId', "'machine-b'")],
  'a row of a peer that says it is of this machine': [
    `UPDATE served_report_rows SET source_authority = 'portable-opaque'`,
  ],
  'a row of a peer without its machine': [
    `UPDATE served_report_rows SET source_authority = 'portable-opaque'; ${without('source.machineId')}`,
  ],
  'no machine of its own': ['DELETE FROM usage_local_machine'],
  'no machine of its own, and a harness without a chronology': ['DELETE FROM usage_local_machine', 'cursor-here'],
  'no machine of its own, and a row of a peer': ['DELETE FROM usage_local_machine', 'codex-elsewhere'],
  'a machine of its own that is broken': ["UPDATE usage_local_machine SET updated_at = 'broken'"],
  'an earlier read': ["DELETE FROM usage_rows WHERE last_seen_at = '2026-07-12T09:30:00.250Z'", 'claude-gone'],
  'a read at no instant': [
    "UPDATE usage_rows SET last_seen_at = '2026-07-10' WHERE last_seen_at = '2026-07-10T08:00:00.000Z'",
    'claude-gone',
  ],
  'no rows of the engine': ['DROP TABLE usage_rows', 'claude-gone'],
  'no current report': ['DELETE FROM served_report_current'],
  'a store of a newer version': ['PRAGMA user_version = 6'],
};

/** Adds what each member of a value holds to what it holds elsewhere, by its name. */
const addMembers = (value, name, found) => {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    for (const [member, inner] of Object.entries(value)) {
      addMembers(inner, `${name}.${member}`, found);
    }
    return;
  }
  for (const item of Array.isArray(value) ? value : []) {
    addMembers(item, `${name}[]`, found);
  }
  found[name] = (found[name] ?? new Set()).add(Array.isArray(value) ? value.length : value);
};
/** What is the same in every detail: the contract knows no other, the clock stands still, or it takes a megabyte more. */
const CONSTANT = ['.consistency.reason', '.detail.coverage.promptBodies.reasons[]', '.detail.observedAt', '.status'];

const tablesOf = (database) =>
  database
    .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .values()
    .flat();

const main = async () => {
  const home = homedir();
  const directory = path.dirname(home);
  if (!path.basename(directory).startsWith(HOME_PREFIX)) {
    throw new Error('This home was not made for these answers.');
  }
  const dbPath = path.join(directory, 'usage-store.sqlite');
  writeHome(home);
  const { CLOCK, makeSessions, publish } = await import('./sessions.js');
  const { inOrpc, shortened, telling, toldEvents, withoutOrpc } = await import('./orpc.js');
  const { createWebRpcHttpHandler, handleWebRpcRequest } = await load('apps/web/src/lib/server/rpc/handler.server.ts');
  const { getLocalSessionDetailForServer } = await load('apps/web/src/server/session-detail.server.ts');
  const { readLocalSessionAnalysis } = await load('packages/local-machine/src/session-detail.ts');
  const { canonicalJson } = await load('packages/report-core/src/delegation-request.ts');
  // The clock of the questions. Publication takes its instants as arguments.
  globalThis.Date = new Proxy(Date, {
    construct: (target, inputs, newTarget) =>
      Reflect.construct(target, inputs.length === 0 ? [CLOCK] : inputs, newTarget),
    get: (target, property, receiver) => (property === 'now' ? () => CLOCK : Reflect.get(target, property, receiver)),
  });
  // The causes of the refusals go to the output of a server.
  console.error = () => undefined;

  const [template] = makeSessions({ count: 1 });
  const nothing = { calls: 0, durationMs: null, modelSegments: [], partial: false, tokens: null, tools: 0, turns: 0 };
  const sessions = [];
  for (const [id, { change, machineId = 'machine-a' }] of Object.entries(REPORTED)) {
    const harnessKey = harnessOf(id);
    const analysis =
      harnessKey === 'cursor'
        ? null
        : await readLocalSessionAnalysis({ harnessKey, homePath: home, sourceSessionId: id });
    const projection = analysis?.projection ?? nothing;
    // The report takes no name that is so long either.
    const modelSegments = projection.modelSegments?.map((used) => ({
      ...used,
      model: used.model.slice(0, LONG.length - 1),
    }));
    sessions.push({
      ...reportedAs({ ...projection, modelSegments: modelSegments ?? null }, template),
      ...change,
      source: { harnessKey, machineId, machineLabel: machineId, sourceSessionId: id },
    });
  }
  // A report that says the same as the last one would only renew it.
  const earlier = sessions.slice(0, 2).map((session) => ({ ...session, turns: session.turns + 1 }));
  for (const [revision, publishedAt, expiresAt, published] of [
    [EXPIRED, CLOCK - 20 * MINUTE, CLOCK - 1, earlier.slice(1)],
    [EARLIER, CLOCK - 3 * MINUTE, CLOCK + MINUTE, earlier],
    [REVISION, CLOCK - MINUTE, CLOCK + 4 * MINUTE, sessions],
  ]) {
    await publish({ dbPath, expiresAt, publishedAt, revision, sessions: published });
  }
  const database = new Database(dbPath);
  database.exec(SEEN);
  const rows = [];
  for (const table of tablesOf(database)) {
    const statement = database.query(`SELECT * FROM ${table} ORDER BY 1, 2`);
    for (const row of statement.values()) {
      rows.push({ store: 'local', table, columns: statement.columnNames, row });
    }
  }
  const rowIds = Object.fromEntries(
    database
      .query("SELECT json_extract(source_row_json, '$.source.sourceSessionId'), row_id FROM served_report_rows")
      .values(),
  );
  const pristine = database.serialize();
  database.close(true);

  const requestOf = (input, signal) =>
    new Request(inOrpc('http://127.0.0.1:3000', '/session/detail', JSON.stringify(input)), { signal });
  const exchanges = [];
  const ask = telling(async (input, handle = handleWebRpcRequest) => {
    const response = await handle(requestOf(input));
    return { status: response.status, answer: await withoutOrpc(response) };
  });
  const record = async (name, input, change) => {
    // Each change has a store of its own. The engine would have it open too, without which nobody can only read it.
    const changed = path.join(directory, `${exchanges.length}.sqlite`);
    writeFileSync(changed, pristine, { mode: 0o600 });
    const store = new Database(changed);
    store.exec(change ?? 'PRAGMA user_version');
    process.env.AI_USAGE_DATABASE_PATH = changed;
    exchanges.push({ name, input, change, ...(await ask(input)) });
    store.close(true);
  };
  const question = (id, revision = REVISION) => ({ revision, rowId: rowIds[id] });
  for (const id of Object.keys(REPORTED)) {
    await record(id, question(id));
  }
  for (const [name, [change, id = 'codex-same']] of Object.entries(CHANGES)) {
    await record(name, question(id), change);
  }
  for (const [name, input] of Object.entries({
    'an earlier report': question('codex-same', EARLIER),
    'a report that expired': question('codex-uncounted', EXPIRED),
    'a report that never was': question('codex-same', 'absent'),
    'a row of another report': question('codex-gone', EARLIER),
    'no such row': { revision: REVISION, rowId: 'absent' },
    'the longest name of a row': { revision: REVISION, rowId: '🚀'.repeat(256) },
    'a name of a row that is too long': { revision: REVISION, rowId: '🚀'.repeat(257) },
    'no name of a row': { revision: REVISION, rowId: '' },
    'a revision that is none': { ...question('codex-same'), revision: ' padded ' },
    'a harness from the page': { ...question('codex-same'), harnessKey: 'claude' },
    'no members': {},
    'no object': null,
  })) {
    await record(name, input);
  }

  /** The application with another way to its answers. */
  const answering = (getDetail) =>
    createWebRpcHttpHandler({
      createDependencies: () => Promise.resolve({ report: {}, session: { getDetail }, skills: {}, sync: {} }),
    });
  const failed = await ask(
    question('codex-same'),
    answering(() => Promise.reject(new Error('private'))),
  );
  /** What it tells of a page that leaves while the history is read. */
  const leaving = new AbortController();
  const readAnalysis = (_harnessKey, _sourceSessionId, signal) =>
    new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
      leaving.abort();
    });
  const projection = { ...nothing, modelSegments: null };
  const anchor = {
    harnessKey: 'codex',
    machineId: 'machine-a',
    projection,
    sourceAuthority: 'local-observed',
    sourceSessionId: 'codex-same',
    vcs: null,
  };
  const dependencies = {
    readAnalysis,
    readLastSeen: () => Promise.resolve(null),
    readMachine: () => Promise.resolve({ id: 'machine-a' }),
    resolveAnchor: () => Promise.resolve({ data: { anchor }, ok: true }),
  };
  toldEvents();
  await answering((input, signal) => getLocalSessionDetailForServer(input, dependencies, { signal }))(
    requestOf(question('codex-same'), leaving.signal),
  ).catch(() => undefined);
  const abandoned = { events: toldEvents().map(shortened) };

  const answers = exchanges.map((exchange) => exchange.answer);
  const kinds = Object.groupBy(answers, (given) => given.reason ?? given.consistency?.status ?? given.error.code);
  console.log(Object.entries(kinds).map(([kind, { length }]) => `${kind} ${length}`));
  const found = {};
  for (const given of answers.filter(({ status }) => status === 'available')) {
    addMembers(given, '', found);
  }
  const constant = Object.keys(found).filter((name) => found[name].size < 2);
  const unexpected = constant.filter((name) => !CONSTANT.includes(name));
  if (unexpected.length > 0) {
    throw new Error(`A constant would do for ${unexpected.join(', ')}`);
  }
  const written = ({ answer: given, ...exchange }) => {
    const canonical = canonicalJson(given);
    const bytes = Buffer.byteLength(canonical);
    return bytes > MAXIMUM_WRITTEN_BYTES
      ? { ...exchange, bytes, digest: createHash('sha256').update(canonical).digest('hex') }
      : { ...exchange, answer: given };
  };
  const listed = (values) => `[\n${values.map((value) => JSON.stringify(value)).join(',\n')}\n]`;
  await Bun.write(
    path.join(import.meta.dir, 'session-detail.json'),
    `{\n"clock": ${JSON.stringify(new Date(CLOCK).toISOString())},\n"files": ${JSON.stringify(files)},\n"failed": ${JSON.stringify(failed)},\n"abandoned": ${JSON.stringify(abandoned)},\n"rows": ${listed(rows)},\n"exchanges": ${listed(exchanges.map(written))}\n}\n`,
  );
  console.log(`${rows.length} rows, ${exchanges.length} exchanges`);
};

if (process.argv[2] === '--in') {
  await main();
} else {
  const directory = await mkdtemp(path.join(tmpdir(), HOME_PREFIX));
  try {
    const inside = Bun.spawn([process.execPath, import.meta.path, '--in'], {
      env: { HOME: path.join(directory, 'home'), PATH: process.env.PATH, TMPDIR: directory },
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    process.exitCode = await inside.exited;
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
}
