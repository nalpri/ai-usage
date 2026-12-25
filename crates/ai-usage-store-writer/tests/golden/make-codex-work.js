/**
 * What the TypeScript store does with the questions of some passes over the rollouts of Codex, for `../codex_work.rs`:
 * the answer to each step of a pass, and the rows after it. The first steps are always the same, the others are random. `docs/development.md` has the commands.
 *
 * - `bun make-codex-work.js` writes `codex-work.json`.
 * - `bun make-codex-work.js <seed> <steps>` prints other ones.
 *
 * Synthetic data only, in a directory made for the run and removed after it.
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const [{ importCodexWorkObservations }, { initializeUsageStore }, { runPromise }] = await Promise.all([
  load('packages/usage-store/src/writer.ts'),
  load('packages/usage-store/src/testing.ts'),
  load('node_modules/effect/dist/Effect.js'),
]);

const [seed = '1', count = '50'] = process.argv.slice(2);
let state = seed;
const random = () => {
  state = createHash('sha256').update(state).digest('hex');
  return Number.parseInt(state.slice(0, 12), 16) / 2 ** 48;
};
const below = (limit) => Math.floor(random() * limit);
const pick = (values) => values[below(values.length)];
const several = (limit, make) => Array.from({ length: below(limit + 1) }, make);
/** Seldom sound when every value is taken at random, so nearly all are taken from the good ones. */
const usually = (good, bad) => (random() < 0.98 ? pick(good) : pick(bad));

const at = (minute) => new Date(Date.UTC(2026, 6, 15, 10, minute)).toISOString();
const NOT_SAID = ['', ' ', '\ufeff', 'a\u0007b', 'a\u0085b', 'é'.repeat(257)];
const IDS = ['one', 'one', 'one', 'two', 'with a gap', 'été 🖥️'];
/** The longest ones there may be, seldom taken: they stay in the rows after each step. */
const withLongest = (values, longest) => (random() < 0.03 ? longest : pick(values));
const maybeSaid = () => (random() < 0.4 ? null : usually(['cli', 'Codex Desktop', '{"subagent":"review"}'], NOT_SAID));
const TEXTS = ['Which limit?', ' "Quoted" \\ back ', '🖥️ or 😀?', 'two\u2028lines </script>'];

const question = (tool, minute, isRefused) => {
  const id = tool === 'request_user_input' ? usually(['q1', 'q2', 'q3'], [null, '', 'é'.repeat(257)]) : null;
  const isAnswered = random() < (id === null || isRefused ? 0.02 : 0.4);
  return {
    id: id ?? usually([null], ['q1']),
    text: usually([withLongest(TEXTS, '😀'.repeat(256))], ['', ' ', 'a\tb', 'é'.repeat(513)]),
    textTruncated: random() < 0.3,
    answeredAt: isAnswered ? at(minute + usually([0, 1, 2], [-1])) : null,
  };
};
const request = (_, index) => {
  const tool = pick(['request_user_input', 'request_user_input_async']);
  const minute = below(40);
  const isRefused = random() < 0.2;
  const outcome = () => at(minute + usually([0, 1, 2], [-1]));
  const questions = Array.from({ length: usually([1, 1, 2, 3], [0, 4]) }, () => question(tool, minute, isRefused));
  const ids = new Set(questions.map(({ id }) => id));
  return {
    callId: usually([`call-${index}`], ['call-0', '', 'a\nb']),
    tool,
    askedAt: at(minute),
    acknowledgedAt: !isRefused && random() < 0.5 ? outcome() : usually([null], [at(minute)]),
    rejectedAt: isRefused ? outcome() : null,
    // The same question twice makes the whole Session unsound, which is left to be seldom.
    questions:
      tool === 'request_user_input' && ids.size < questions.length && random() < 0.95 ? [questions[0]] : questions,
  };
};
const session = () => ({
  format: 'codex-work-v1',
  sourceSessionId: usually([withLongest(IDS, 'é'.repeat(256))], NOT_SAID),
  originator: maybeSaid(),
  source: maybeSaid(),
  threadSource: maybeSaid(),
  forkedFromId: maybeSaid(),
  lastEventAt: at(usually([45, 46, 50, 59], [20])),
  latestUserMessageAt: random() < 0.3 ? null : at(usually([0, 20, 45], [59])),
  requests: random() < 0.03 ? Array.from({ length: pick([16, 17]) }, request) : several(3, request),
  omittedRequests: below(3),
  rejectedRecords: below(3),
});

const named = { id: 'q1', text: 'Which limit?', textTruncated: false, answeredAt: null };
const nameless = { ...named, id: null };
const asked = {
  callId: 'call',
  tool: 'request_user_input',
  askedAt: at(10),
  acknowledgedAt: null,
  rejectedAt: null,
  questions: [named],
};
const askedAsync = { ...asked, tool: 'request_user_input_async', questions: [nameless] };
const saying = (change) => ({ requests: [{ ...asked, questions: [{ ...named, ...change }] }] });
const THREE_AND_FOUR = [3, 4].map((length) => Array.from({ length }, (_, index) => ({ ...named, id: `q${index}` })));
const IDS_AT_THE_LIMIT = ['é'.repeat(256), 'é'.repeat(257), ' ', 'a\nb'];
/** What makes a Session differ from a sound one that asked nothing: most limits, from both sides. */
const EDGES = [
  {},
  { requests: [asked] },
  ...IDS_AT_THE_LIMIT.map((sourceSessionId) => ({ sourceSessionId })),
  ...['originator', 'source', 'threadSource', 'forkedFromId'].flatMap((name) =>
    IDS_AT_THE_LIMIT.map((id) => ({ [name]: id })),
  ),
  ...[60, 61].map((minute) => ({ lastEventAt: at(minute) })),
  ...[45, 46].map((minute) => ({ latestUserMessageAt: at(minute) })),
  ...[16, 17].map((length) => ({
    requests: Array.from({ length }, (_, index) => ({ ...asked, callId: `call-${index}` })),
  })),
  { requests: [asked, asked] },
  ...IDS_AT_THE_LIMIT.map((callId) => ({ requests: [{ ...asked, callId }] })),
  ...[45, 46].map((minute) => ({ requests: [{ ...asked, askedAt: at(minute) }] })),
  ...['acknowledgedAt', 'rejectedAt'].flatMap((name) =>
    [9, 10, 45, 46].map((minute) => ({ requests: [{ ...asked, [name]: at(minute) }] })),
  ),
  { requests: [{ ...asked, acknowledgedAt: at(11), rejectedAt: at(11) }] },
  ...[[], ...THREE_AND_FOUR, [named, named]].map((questions) => ({ requests: [{ ...asked, questions }] })),
  ...IDS_AT_THE_LIMIT.map((id) => saying({ id })),
  ...['é'.repeat(512), 'é'.repeat(513), ' ', 'a\nb'].map((words) => saying({ text: words })),
  ...[9, 10, 45, 46].map((minute) => saying({ answeredAt: at(minute) })),
  { requests: [{ ...asked, rejectedAt: at(11), questions: [{ ...named, answeredAt: at(11) }] }] },
  saying({ id: null }),
  { requests: [askedAsync] },
  { requests: [{ ...askedAsync, questions: [nameless, nameless] }] },
  { requests: [{ ...askedAsync, questions: [named] }] },
  { requests: [{ ...askedAsync, questions: [{ ...nameless, answeredAt: at(11) }] }] },
  { omittedRequests: Number.MAX_SAFE_INTEGER, rejectedRecords: Number.MAX_SAFE_INTEGER },
  { omittedRequests: Number.MAX_SAFE_INTEGER + 1 },
  { rejectedRecords: Number.MAX_SAFE_INTEGER + 1 },
].map((change, index) => ({
  format: 'codex-work-v1',
  sourceSessionId: `edge-${index}`,
  originator: null,
  source: null,
  threadSource: null,
  forkedFromId: null,
  lastEventAt: at(45),
  latestUserMessageAt: null,
  requests: [],
  omittedRequests: 0,
  rejectedRecords: 0,
  ...change,
}));
const [first, second] = EDGES;
const ofOthers = "WHERE source_session_id NOT IN ('', 'edge-0', 'edge-1')";
const FIXED = [
  { pass: 'edges', phase: 'start', sessions: [] },
  { pass: 'edges', phase: 'observations', observed_at: at(60), sessions: EDGES },
  {
    pass: 'later',
    phase: 'start',
    sessions: [],
    before: `DELETE FROM codex_work_observations ${ofOthers}; DELETE FROM codex_work_collection_coverage ${ofOthers}`,
  },
  // Another pass began since, and ends on its own.
  { pass: 'edges', phase: 'complete', sessions: [] },
  // The same words, but the digest beside them is none.
  {
    pass: 'later',
    phase: 'observations',
    observed_at: at(61),
    sessions: [first, second],
    before:
      "UPDATE codex_work_observations SET content_hash = CAST(content_hash AS BLOB) WHERE source_session_id = 'edge-0'",
  },
  // Whether a Session was covered is not what the end of a pass says.
  {
    pass: 'later',
    phase: 'complete',
    sessions: [],
    before: "UPDATE codex_work_collection_coverage SET complete = 0 WHERE source_session_id = 'edge-0'",
  },
].map((input) => ({ ...input, machine_id: 'machine-of-edges' }));

/** What somebody else may have left in the store. */
const DAMAGE = [
  "UPDATE codex_work_observations SET content_hash = 'other' WHERE source_session_id = 'one'",
  "UPDATE codex_work_observations SET last_event_at = '2026-07-15T10:58:00.000Z' WHERE source_session_id = 'one'",
  "UPDATE codex_work_observations SET last_event_at = CAST('2099' AS BLOB) WHERE source_session_id = 'one'",
  "UPDATE codex_work_observations SET last_event_at = '2099-01-01T00:00:00.000Z', content_hash = CAST(content_hash AS BLOB)",
  "DELETE FROM codex_work_collection_coverage WHERE source_session_id = ''",
  'DELETE FROM codex_work_observations',
];
/** The ones that did not end, of which only the last one counts. */
let passes = [];
let begun = 0;
const step = (_, index) => {
  const before = random() < 0.15 ? pick(DAMAGE) : undefined;
  const known = random() < 0.85 ? passes.at(-1) : pick(passes);
  if (known === undefined || random() < 0.2) {
    begun += 1;
    const started = { pass: `pass-${begun}`, machine_id: pick(['machine-one', 'machine-one', 'machine-two']) };
    passes.push(started);
    return { ...started, before, phase: 'start', sessions: [] };
  }
  if (random() < 0.2) {
    passes = passes.filter((pass) => pass !== known);
    return { ...known, before, phase: 'complete', sessions: [] };
  }
  const observed_at = at(usually([60 + index], [45]));
  return { ...known, before, observed_at, phase: 'observations', sessions: several(4, session) };
};

const TABLES = ['codex_work_collection_coverage', 'codex_work_observations'];
/** Each row as SQL writes its columns, so that a blob is told from a text. */
const rowsOf = (database, table) => {
  const columns = database.query(`SELECT name FROM pragma_table_info('${table}')`).values().flat();
  const row = columns.map((column) => `quote(${column})`).join(` || ', ' || `);
  return database.query(`SELECT ${row} FROM ${table} ORDER BY machine_id, source_session_id`).values().flat();
};
const home = await mkdtemp(path.join(tmpdir(), 'codex-work-'));
const steps = [];
try {
  const dbPath = path.join(home, 'store', 'usage-store.sqlite');
  await runPromise(initializeUsageStore({ dbPath }));
  for (const input of [...FIXED, ...Array.from({ length: Number(count) }, step)]) {
    if (input.before) {
      const store = new Database(dbPath);
      store.run(input.before);
      store.close(true);
    }
    const { rejected } = await runPromise(
      importCodexWorkObservations({
        collection: { id: input.pass, phase: input.phase },
        dbPath,
        machineId: input.machine_id,
        observations: input.sessions,
        observedAt: input.observed_at ?? at(0),
      }),
    );
    const database = new Database(dbPath, { readonly: true });
    const tables = Object.fromEntries(TABLES.map((table) => [table, rowsOf(database, table)]));
    database.close(true);
    steps.push({ ...input, rejected, tables });
  }
} finally {
  await rm(home, { force: true, recursive: true });
}
const text = `[\n${steps.map((made) => JSON.stringify(made)).join(',\n')}\n]\n`;
await (process.argv.length > 2
  ? Bun.write(Bun.stdout, text)
  : Bun.write(path.join(import.meta.dir, 'codex-work.json'), text));
