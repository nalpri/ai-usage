/**
 * Writes session-vcs.json with the TypeScript handler and a private gh:
 * bun crates/ai-usage-web/tests/golden/session-vcs.js
 */
import { Database } from 'bun:sqlite';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const application = path.resolve(import.meta.dir, '../../../..', 'apps/web/src');
const directory = await mkdtemp(path.join(tmpdir(), 'session-vcs-'));
const file = (name) => path.join(directory, name);
// Not every system has them in `/bin`.
const [cat, sleep] = [Bun.which('cat'), Bun.which('sleep')];
const revision = 'revision-current';
const ownerPath = 'fixture/project';
const webUrl = `https://github.com/${ownerPath}`;
const repository = { host: 'github.com', ownerPath, provenance: 'local-derived', webUrl };
const branch = (name) => ({
  firstObservedAt: null,
  lastObservedAt: null,
  name,
  provenance: 'harness-recorded',
  webUrl: null,
});
const vcs = {
  branches: [branch('first'), branch('--web')],
  headCommit: null,
  partial: true,
  pullRequests: [],
  repository,
};

const pr = (number) => ({ number, url: `${webUrl}/pull/${number}` });
const list = (count) => Array.from({ length: count }, (_, index) => pr(10 + index));
const cases = {
  'canonical order': [pr(9), pr(10), { number: 9, url: `${pr(9).url}?` }, pr(10)],
  'empty result': [],
  'extra field': [pr(9), { ...pr(10), title: 'private' }],
  'missing url': [{ number: 9 }],
  'missing number': [{ url: pr(9).url }],
  'wrong entry': [null],
  'list entry': [[9, pr(9).url]],
  'no output': '',
  'null output': null,
  'escaped field': [{ ...pr(9), constructor: 0 }],
  'wrong type': [{ ...pr(9), number: '9' }],
  'fractional number': [pr(9.5)],
  zero: [pr(0)],
  negative: [pr(-1)],
  'largest safe integer': [pr(Number.MAX_SAFE_INTEGER)],
  'unsafe number': [pr(2 ** 53)],
  'at limit': list(16),
  'past limit before deduplication': Array.from({ length: 17 }, () => pr(1)),
  'not JSON': 'private diagnostics',
  'not a list': {},
  'nested object': [{ ...pr(9), url: { toString: 1 } }],
  'integral decimal': '[{"number":9.0,"url":"https://github.com/fixture/project/pull/9"}]',
};
const urls = {
  'other repository': 'https://github.com/fixture/another/pull/9',
  'different case': 'https://github.com/Fixture/project/pull/9',
  'other host': 'https://example.invalid/fixture/project/pull/9',
  'other number': pr(10).url,
  'plain HTTP': 'http://github.com/fixture/project/pull/9',
  'invalid URL': 'github.com/fixture/project/pull/9',
  'user only': 'https://user@github.com/fixture/project/pull/9',
  'password only': 'https://:private@github.com/fixture/project/pull/9',
  credentials: 'https://user:private@github.com/fixture/project/pull/9',
  query: `${pr(9).url}?private`,
  fragment: `${pr(9).url}#private`,
  'empty fragment': `${pr(9).url}#`,
  'trailing slash': `${pr(9).url}/`,
  'default port': 'https://GitHub.com:443/fixture/other/../project/pull/9',
  port: 'https://github.com:8443/fixture/project/pull/9',
};

const main = async () => {
  const dbPath = file('usage-store.sqlite');
  process.env.HOME = directory;
  process.env.PATH = directory;
  process.env.AI_USAGE_DATABASE_PATH = dbPath;
  const { CLOCK, makeSessions, publish } = await import('./sessions.js');
  const { inOrpc, telling, withoutOrpc } = await import('./orpc.js');
  const { handleWebRpcRequest, createWebRpcHttpHandler } = await import(
    path.join(application, 'lib/server/rpc/handler.server.ts')
  );
  const [session] = makeSessions({ count: 1 });
  Object.assign(session.source, { machineId: 'machine-a', machineLabel: 'Machine A', vcs });
  await publish({ dbPath, sessions: [session], revision, publishedAt: CLOCK, expiresAt: CLOCK + 60_000 });
  const database = new Database(dbPath);
  const rows = [];
  const tables = database
    .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all();
  for (const { name: table } of tables) {
    const statement = database.query(`SELECT * FROM ${table} ORDER BY 1`);
    for (const row of statement.values()) {
      rows.push({ store: 'local', table, columns: statement.columnNames, row });
    }
  }
  const { row_id: rowId, source_row_json: original } = database
    .query('SELECT row_id, source_row_json FROM served_report_rows')
    .get();
  const question = { revision, rowId };
  await writeFile(file('gh'), `#!/bin/sh\necho private >&2\n${cat} "$HOME/output"\n`, { mode: 0o700 });
  const exchanges = [];
  const ask = telling(async (input, handle = handleWebRpcRequest) => {
    const request = inOrpc('http://127.0.0.1:3000', '/session/vcs', JSON.stringify(input));
    const response = await handle(request);
    return { status: response.status, answer: await withoutOrpc(response) };
  });
  const record = async (name, options = {}) => {
    const input = 'input' in options ? options.input : question;
    const stdout = options.stdout ?? '[]';
    await writeFile(file('output'), stdout.padEnd(options.bytes ?? 0));
    if (options.change) {
      database.exec(options.change);
    }
    const result = await ask(input);
    exchanges.push({ name, ...options, ...result });
    database
      .query("UPDATE served_report_rows SET source_row_json = ?, source_authority = 'local-observed'")
      .run(original);
  };
  for (const [name, value] of Object.entries(cases)) {
    await record(name, { stdout: typeof value === 'string' ? value : JSON.stringify(value) });
  }
  for (const [name, url] of Object.entries(urls)) {
    await record(name, { stdout: JSON.stringify([{ number: 9, url }]) });
  }
  await record('at byte limit', { bytes: 256 * 1024 });
  await record('over byte limit', { bytes: 256 * 1024 + 1 });
  for (const [name, input] of Object.entries({
    'missing row': { revision, rowId: 'absent' },
    'row id at its bound': { revision, rowId: '🚀'.repeat(256) },
    'spaces count': { revision, rowId: ' ' },
    'missing revision': { revision: 'absent', rowId },
    'empty identity': { revision, rowId: '' },
    'long identity': { revision, rowId: '🚀'.repeat(257) },
    'invalid revision': { revision: ' padded ', rowId },
    'unexpected branch': { ...question, branch: '--web' },
    'no members': {},
    'no object': null,
  })) {
    await record(name, { input });
  }
  // Only the time allowed to the process differs from the production resolver.
  const { createGhSessionVcsProviderResolver } = await import(path.join(application, 'server/session-vcs.server.ts'));
  const { runBoundedStdoutProcess } = await import(path.join(application, 'server/bounded-stdout-process.server.ts'));
  const resolver = createGhSessionVcsProviderResolver({
    findExecutable: () => Promise.resolve(file('gh')),
    run: (options) => runBoundedStdoutProcess({ ...options, timeoutMs: 200 }),
  });
  const resolveVcs = () => resolver.resolve({ branch: '--web', repository });
  await writeFile(file('gh'), `#!/bin/sh\nexec ${sleep} 15\n`);
  const timedOut = await ask(
    question,
    createWebRpcHttpHandler({
      createDependencies: () => Promise.resolve({ report: {}, session: { resolveVcs }, skills: {}, sync: {} }),
    }),
  );
  await writeFile(file('gh'), `#!/bin/sh\n${cat} "$HOME/output"\n`);
  const update = (expression) => `UPDATE served_report_rows SET source_row_json = ${expression}`;
  const used = JSON.parse(original);
  const nothing = { costApprox: 0, costKnown: true, tokCr: 0, tokCw: 0, tokIn: 0, tokOut: 0 };
  /** Segments of these models. The first one has all of the usage. */
  const segmentsOf = (...models) => {
    const segments = models.map((model, index) => {
      const { costApprox, costKnown, tokCr, tokCw, tokIn, tokOut } = index === 0 ? used : nothing;
      return { costApprox, costKnown, model, tokCr, tokCw, tokIn, tokOut };
    });
    const text = JSON.stringify(segments);
    return update(`json_set(source_row_json, '$.model', '${models[0]}', '$.modelSegments', json('${text}'))`);
  };
  const setRepository = (told) =>
    `json_set(source_row_json, '$.source.vcs.repository', json('${JSON.stringify({ ...repository, ...told })}'))`;
  /** An address may be written with characters that its canonical text encodes. */
  const inCharacters = (name) => update(setRepository({ ownerPath: name, webUrl: `https://github.com/${name}` }));
  /** As many branches as there may be, whose name and address SQL makes of a number. */
  const setBranches = (name, address) =>
    update(
      `json_set(source_row_json, '$.source.vcs.branches', json((
        WITH RECURSIVE places(place) AS (SELECT 10 UNION ALL SELECT place + 1 FROM places WHERE place < 41),
          names(name) AS (SELECT ${name} FROM places)
        SELECT json_group_array(json_object('firstObservedAt', NULL, 'lastObservedAt', NULL, 'name', name,
          'provenance', 'harness-recorded', 'webUrl', ${address})) FROM names)))`,
    );
  const long = 'm'.repeat(257);
  // Its canonical text is far longer.
  const far = `a/${'\u754c'.repeat(200)}`;
  const hash = 'a'.repeat(40);
  // Whoever has these models is asked about.
  for (const [name, change] of Object.entries({
    'longest model': update(`json_set(source_row_json, '$.model', '${long.slice(1)}')`),
    'long model among several': update(
      `json_set(source_row_json, '$.model', '${long}', '$.models', json('["${long}","o3"]'))`,
    ),
    'half of a character in the longest model': update(
      `replace(source_row_json, '"model":"${used.model}"', '"model":"${long.slice(2)}\\ud800"')`,
    ),
    'segments out of order': segmentsOf('o3', 'gpt-5'),
    'source that tells more': update("json_set(source_row_json, '$.source.surprise', 1)"),
  })) {
    await record(name, { change, stdout: '[]' });
  }
  await record('address that is not canonical', {
    change: inCharacters('\u00e9quipe/projet'),
    stdout: JSON.stringify([{ number: 9, url: 'https://github.com/%C3%A9quipe/projet/pull/9' }]),
  });
  for (const [name, change] of Object.entries({
    portable: "UPDATE served_report_rows SET source_authority = 'portable-opaque'",
    'other machine': update("json_set(source_row_json, '$.source.machineId', 'machine-b')"),
    'long machine identity': update("json_set(source_row_json, '$.source.machineId', hex(zeroblob(257)))"),
    'missing identity': update("json_remove(source_row_json, '$.source.machineId')"),
    'no context': update("json_remove(source_row_json, '$.source.vcs')"),
    'no repository': update("json_set(source_row_json, '$.source.vcs.repository', NULL)"),
    'no branch': update("json_set(source_row_json, '$.source.vcs.branches', json('[]'))"),
    unsupported: update("replace(source_row_json, 'github.com', 'gitlab.com')"),
    'malformed context': update("json_set(source_row_json, '$.source.vcs.extra', 1)"),
    // The application makes an address of the name.
    'half of a character in a branch': update(`replace(source_row_json, '"name":"first"', '"name":"\\ud800"')`),
    // Of a host without pages there is no address to make.
    'half of a character that ends the longest branch': update(
      `replace(${setRepository({ host: 'example.invalid', webUrl: null })},
        '"name":"first"', '"name":"${'b'.repeat(255)}\\ud800"')`,
    ),
    'address that is too long once it is canonical': inCharacters(`a/${'\u754c'.repeat(230)}`),
    'context that is too large until the addresses of its branches are canonical': setBranches(
      "'b' || place",
      `'https://github.com' || replace(hex(zeroblob(330)), '00', '/up/..') || '/${ownerPath}/tree/' || name`,
    ),
    'context that is too large once the addresses of its branches are canonical': setBranches(
      "place || replace(hex(zeroblob(200)), '00', '\u754c')",
      `'${webUrl}/tree/' || name`,
    ),
    'context that is too large once the address of its commit is canonical': update(
      `json_set(${setRepository({ ownerPath: far, webUrl: `https://github.com/${far}` })},
        '$.source.vcs.headCommit', json('${JSON.stringify({
          hash,
          observedAt: null,
          provenance: 'harness-recorded',
          webUrl: `https://github.com/${far}/commit/${hash}`,
        })}'),
        '$.source.vcs.pullRequests', json((
          WITH RECURSIVE places(place) AS (SELECT 10 UNION ALL SELECT place + 1 FROM places WHERE place < 19)
          SELECT json_group_array(json_object('number', NULL, 'observedAt', NULL, 'repository', NULL,
            'url', 'https://x/' || place || replace(hex(zeroblob(2019)), '00', '\u754c'))) FROM places)))`,
    ),
    'no source': update("json_remove(source_row_json, '$.source')"),
    'source that is nothing': update("json_set(source_row_json, '$.source', NULL)"),
    'long model': update(`json_set(source_row_json, '$.model', '${long}')`),
    'long model of a segment': segmentsOf('o3', long),
    'models that sort as one': segmentsOf('caf\u00e9', 'cafe\u0301'),
    // The local machine stays as these two leave it.
    'half of a character in the machine identity': `UPDATE usage_local_machine SET machine_id = 'machine-a' || char(65533);
      ${update(`replace(source_row_json, '"machineId":"machine-a"', '"machineId":"machine-a\\ud800"')`)}`,
    'missing local machine': 'DELETE FROM usage_local_machine',
  })) {
    await record(name, { change });
  }
  database.close(true);
  if (exchanges[0].answer.status !== 'available') {
    throw new Error('The local fixture did not reach the private gh.');
  }
  const lines = (values) => values.map((value) => JSON.stringify(value)).join(',\n');
  await Bun.write(
    path.join(import.meta.dir, 'session-vcs.json'),
    `{\n"question": ${JSON.stringify(question)},\n"timedOut": ${JSON.stringify(timedOut)},\n"rows": [\n${lines(rows)}\n],\n"exchanges": [\n${lines(exchanges)}\n]\n}\n`,
  );
  console.log(`${rows.length} rows, ${exchanges.length + 1} exchanges`);
};

try {
  await main();
} finally {
  await rm(directory, { force: true, recursive: true });
}
