/**
 * Asks the TypeScript application and the Rust server for the chronology of Sessions whose histories chance decides:
 *
 *   SEED=<whole number> COUNT=<whole number> bun histories.js <directory> <the Rust server> <port>
 *
 * `make-session-analysis.js` makes homes with the histories. Each of them in turn is what both servers find in theirs,
 * beside a report that has the counters of these histories or others. What was seen and what differs goes to the output as
 * one line of JSON.
 *
 * Bun reads the home once, when it starts. So this has to be started in one below `directory`, where nothing is yet.
 */
import { Database } from 'bun:sqlite';
import { existsSync, lstatSync, mkdirSync, renameSync, rmdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { apply, closeAll } from '../../../ai-usage-sources/tests/golden/database-changes.js';
import { inOrpc, withoutOrpc } from '../golden/orpc.js';
import { reportedAs } from '../golden/reported-session.js';
import { makeSessions, publish } from '../golden/sessions.js';
import { randomOf } from './random.js';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));

const [directory, program, port] = process.argv.slice(2);
const home = homedir();
/** Where the harnesses keep their histories. */
const PLACES = ['.codex', '.claude', '.local/share/opencode'];
if (!(path.isAbsolute(directory) && home.startsWith(`${directory}${path.sep}`))) {
  throw new Error('This home was not made for a comparison.');
}
for (const place of PLACES) {
  if (existsSync(path.join(home, place))) {
    // It fails when anything is there.
    rmdirSync(path.join(home, place));
  }
}

const store = path.join(directory, 'report', 'usage-store.sqlite');
mkdirSync(path.dirname(store), { mode: 0o700 });
process.env.AI_USAGE_DATABASE_PATH = store;
const { handleWebRpcRequest } = await load('apps/web/src/lib/server/rpc/handler.server.ts');
const { serializeUsageRow } = await load('packages/report-core/src/report-data.ts');
// It tells the cause of every refusal.
console.error = () => undefined;

const HOUR = 3_600_000;
const HERE = 'machine-a';
const ELSEWHERE = 'machine-b';
const REVISION = 'revision-current';
/** Enough to see what is wrong. */
const TOLD = 8;

const [template] = makeSessions({ count: 1 });
const UNKNOWN = {
  calls: 0,
  durationMs: null,
  modelSegments: [],
  partial: false,
  tokens: null,
  tools: 0,
  turns: 0,
};
const more = (tokens) => ({ ...tokens, input: tokens.input + 1, total: tokens.total + 1 });
/** What a report can say otherwise than a history, which may have changed since. */
const CHANGES = [
  ({ calls }) => ({ calls: calls + 1 }),
  ({ durationMs }) => ({ durationMs: (durationMs ?? 0) + 1 }),
  () => ({ durationMs: null }),
  ({ partial }) => ({ partial: !partial }),
  ({ tools }) => ({ tools: tools + 1 }),
  ({ turns }) => ({ turns: turns + 1 }),
  () => ({ modelSegments: null }),
  ({ modelSegments }) => ({
    modelSegments: modelSegments?.map((used, n) => (n ? used : { ...used, model: `${used.model} again` })) ?? null,
  }),
  ({ modelSegments, tokens }) => ({
    modelSegments: modelSegments?.map((used, n) => (n ? used : { ...used, tokens: more(used.tokens) })) ?? null,
    tokens: tokens && more(tokens),
  }),
];

/** The Session of the report behind which this history is, or one that nobody finds, and what the report counts of it. */
const reportOf = (harnessKey, [id, analysis], index, { chance, pick }) => {
  const source = {
    harnessKey: chance(5) ? 'cursor' : harnessKey,
    machineId: chance(5) ? ELSEWHERE : HERE,
    machineLabel: 'the machine',
    sourceSessionId: chance(5) ? null : id,
  };
  const facts = analysis?.projection ?? UNKNOWN;
  const changed = { ...facts, ...(chance(40) ? pick(CHANGES)(facts) : {}) };
  // The name tells the ones apart that have no Session.
  return { facts: changed, session: { ...reportedAs(UNKNOWN, template), name: `Session ${index}`, source } };
};

/** Writes what the report counts. No publication takes the largest counters that a history can have. */
const count = (database, reported) => {
  const save = database.query(
    "UPDATE served_report_rows SET source_row_json = ? WHERE json_extract(source_row_json, '$.name') = ?",
  );
  for (const { facts, session } of reported) {
    const { name, source } = session;
    save.run(JSON.stringify(serializeUsageRow({ ...reportedAs(facts, template), name, source })), name);
  }
};

/** The engine saw some of the Sessions before. */
const remember = (database, harnessKey, ids, { chance }) => {
  const save = database.query(`INSERT INTO usage_rows (origin_machine_id, harness_key, source_session_id,
    source_fingerprint, source_authority, row_key, content_hash, row_json, status, project, model, token_total,
    first_seen_at, last_seen_at, updated_at) VALUES (?, ?, ?, 'fingerprint', 'local-observed', ?, 'hash', '{}', 'active',
    'project', 'model', 0, '2026-06-01T00:00:00.000Z', '2026-07-12T09:30:00.250Z', '2026-07-14T00:00:00.000Z')`);
  for (const [index, id] of ids.entries()) {
    if (chance(50)) {
      save.run(HERE, harnessKey, id, `row-${index}`);
    }
  }
};

const move = (from, to) => {
  for (const place of PLACES) {
    const history = path.join(from, place);
    if (lstatSync(history, { throwIfNoEntry: false })) {
      mkdirSync(path.dirname(path.join(to, place)), { recursive: true });
      renameSync(history, path.join(to, place));
    }
  }
};

const fromTypeScript = async (question) => {
  const asked = inOrpc('http://127.0.0.1:3000', '/session/detail', JSON.stringify(question));
  const response = await handleWebRpcRequest(asked);
  return { answer: await withoutOrpc(response), status: response.status };
};
const fromRust = async (question) => {
  const response = await fetch(`http://127.0.0.1:${port}/api/v1/session/detail`, {
    body: JSON.stringify(question),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  });
  return { answer: await response.json(), status: response.status };
};
/** With U+FFFD for each half of a character, as every answer of the Rust server has it. */
const whole = (value) => JSON.parse(JSON.stringify(value), (_, part) => part?.toWellFormed?.() ?? part);
/** The answer of a server, where the moment at which it read the history is told by what is right about it. */
const answered = async (ask, question) => {
  const before = Date.now();
  const { answer, status } = await ask(question);
  const after = Date.now();
  if (answer.detail) {
    const moment = answer.detail.observedAt;
    const read = Date.parse(moment);
    const isRight = new Date(read).toISOString() === moment && before <= read && read <= after;
    answer.detail.observedAt = isRight ? 'while it was asked' : moment;
  }
  return whole({ answer, status });
};

const verdictOf = ({ consistency, lastReadFromLocalHistoryAt, reason, status }) =>
  [status, reason ?? consistency?.status, ...(lastReadFromLocalHistoryAt ? ['with a date'] : [])].join(' ');
/** The first place where two answers differ, and what each has there. */
const differenceOf = (reference, candidate, place = '') => {
  if (Bun.deepEquals(reference, candidate)) {
    return null;
  }
  if ([reference, candidate].every((value) => value !== null && typeof value === 'object')) {
    const names = new Set([...Object.keys(reference), ...Object.keys(candidate)]);
    for (const name of names) {
      const difference = differenceOf(reference[name], candidate[name], `${place}.${name}`);
      if (difference) {
        return difference;
      }
    }
  }
  const [expected, given] = [reference, candidate].map((value) => JSON.stringify(value)?.slice(0, 200));
  return `${place}: TypeScript ${expected}, Rust ${given}`;
};

const homes = path.join(directory, 'histories');
mkdirSync(homes);
const made = Bun.spawnSync({
  cmd: [
    process.execPath,
    '--no-env-file',
    path.join(root, 'crates/ai-usage-sources/tests/golden/make-session-analysis.js'),
    process.env.SEED,
    process.env.COUNT,
    homes,
  ],
  stderr: 'inherit',
});
if (!made.success) {
  throw new Error('The histories were not made.');
}
const server = Bun.spawn([program], { env: { ...process.env, PORT: port }, stderr: 'inherit', stdout: 'pipe' });
const report = { asked: 0, seen: {}, told: [] };
try {
  // It says so when it listens.
  await server.stdout.getReader().read();
  for (const [number, { expected, locked, tool }] of (
    await Bun.file(path.join(homes, 'analysis.json')).json()
  ).entries()) {
    const random = randomOf(Number(process.env.SEED), number);
    // Nobody has this one.
    const histories = [...expected, [`gone-${number}`, null]];
    const reported = histories.map((history, index) => reportOf(tool, history, index, random));
    const sessions = reported.map(({ session }) => session);
    const now = Date.now();
    for (const ending of ['', '-wal', '-shm']) {
      rmSync(`${store}${ending}`, { force: true });
    }
    await publish({ dbPath: store, expiresAt: now + HOUR, publishedAt: now, revision: REVISION, sessions });
    // The engine would have the store open as well, without which nobody can only read it.
    const engine = new Database(store);
    count(engine, reported);
    remember(
      engine,
      tool,
      histories.map(([id]) => id),
      random,
    );
    const rowIds = engine.query('SELECT row_id FROM served_report_rows').values().flat();
    const questions = [
      ...rowIds.map((rowId) => ({ revision: REVISION, rowId })),
      { revision: REVISION, rowId: 'absent' },
      { revision: 'absent', rowId: rowIds[0] },
    ];
    move(path.join(homes, String(number)), home);
    for (const question of questions) {
      const answers = [];
      for (const ask of [fromRust, fromTypeScript]) {
        // A reader in this process that closes the file ends the locks that this process has on it.
        closeAll();
        for (const name of locked) {
          apply(home, { isLocked: true, path: name });
        }
        answers.push(await answered(ask, question));
      }
      closeAll();
      const [candidate, reference] = answers;
      const verdict = verdictOf(reference.answer);
      report.asked += 1;
      report.seen[verdict] = (report.seen[verdict] ?? 0) + 1;
      const difference = differenceOf(reference, candidate);
      if (difference && report.told.length < TOLD) {
        report.told.push(`${tool} ${number}, ${verdict}, ${difference}`);
      }
    }
    move(home, path.join(homes, String(number)));
    engine.close(true);
  }
} finally {
  server.kill();
  await server.exited;
}
console.log(JSON.stringify(report));
