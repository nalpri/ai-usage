/**
 * What the TypeScript application does with the files of other machines, for `../merges.rs` and `../rows_typescript.rs`:
 *
 * - `bun merges.js golden` writes `../golden/merges.jsonl`.
 * - `bun merges.js compare <directory> <seed> <sequences>` does it on many stores, beside the reader of its output.
 *
 * Both are as in `rows.js`, whose operations come between those with a file: a store holds what this machine read, what
 * other machines gave, and what a damage left. A file is previewed first. Most confirmations bring what the preview gave,
 * and some come too late, twice, for another file or with another proof.
 */
import {
  answerTo as answerToRows,
  below,
  chance,
  compare,
  load,
  nextOf as nextOfRows,
  PROJECTS,
  pick,
  rowOf,
  runPromise,
  several,
  usageContentHash,
  writeGolden,
} from './steps.js';

const { createUsageMergeBundle, isSerializedMergeRow, mergeRowIdentity } = await load(
  'packages/report-core/src/merge-bundle.ts',
);
const { createUsageFileMergeService } = await load('packages/usage-merge/src/index.ts');

const HERE = { id: 'machine-a', label: 'Desk' };
const PEERS = [
  { id: 'machine-b', label: 'Été “2”' },
  { id: 'machine-b', label: 'Été “2”' },
  { id: 'machine-b', label: 'Été “2”' },
  { id: 'machine-b', label: 'Été “2”' },
  { id: 'machine-b', label: 'Workshop' },
  { id: 'machine-b', label: 'Workshop' },
  { id: 'machine-c', label: '' },
  { id: 'machine-c', label: 'Laptop' },
  { id: 'machine-d', label: 'cut \ud83d' },
  { id: 'machine-\ud83d', label: 'Laptop' },
  { id: '../machine; $(e) \u2028', label: '-rf <b>\u0000</b>' },
  HERE,
];
const CUT = ['cut \ud83d', '\udc00', 'cut 🖥️', '\ufffd', 'cut \ufffd', 'cut \uff5e'];
const SAVINGS = { rtkCommandCount: 3, rtkInputTokens: 900, rtkOutputTokens: 100, rtkSavedTokens: 800 };
const VCS = {
  branches: [
    {
      firstObservedAt: '2026-06-01T10:00:00.000Z',
      lastObservedAt: '2026-06-01T10:01:00.000Z',
      name: 'main',
      provenance: 'harness-recorded',
      webUrl: 'https://github.com/fixture/project/tree/main',
    },
  ],
  headCommit: null,
  partial: false,
  pullRequests: [],
  repository: {
    host: 'github.com',
    ownerPath: 'fixture/project',
    provenance: 'harness-recorded',
    webUrl: 'https://github.com/fixture/project',
  },
};

const without = (value, names) => Object.fromEntries(Object.entries(value).filter(([name]) => !names.includes(name)));

/** With the key and the digests that the version of the file gives it. */
const sealed = (row, version) => {
  const content = without(row, ['contentHash', 'rowKey', 'sourceFingerprint']);
  const identity = mergeRowIdentity(content, content.source);
  if (version < 3) {
    identity.sourceFingerprint = usageContentHash({
      activeDate: row.activeDate,
      date: row.date,
      endDate: row.endDate,
      harness: row.harness,
      model: row.model,
      models: row.models ?? [],
      name: row.name,
      project: row.project,
      provider: row.provider,
      sourcePath: row.source.sourcePath ?? row.source.artifactPath ?? null,
      tokenTotal: row.tokenTotal,
    });
  }
  const whole = { ...content, ...identity };
  return { ...whole, contentHash: usageContentHash(whole) };
};

/** What the same Session can be in the next file. */
const CHANGES = [
  () => ({ status: 'superseded' }),
  () => ({ status: 'deleted' }),
  () => ({ status: 'deleted' }),
  () => ({ status: 'active' }),
  () => ({ status: 'active' }),
  () => ({ status: 'active' }),
  () => ({ calls: below(20) }),
  () => ({ calls: below(20) }),
  () => ({ name: pick(CUT) }),
  () => ({ project: pick([...PROJECTS.filter((project) => project !== null), ...CUT]) }),
  () => ({ freshTokens: 0, tokCr: 0, tokCw: 0, tokIn: 0, tokOut: 0, tokenTotal: 0, usageUnavailable: true }),
  () => ({ durationMs: pick([0.1, 1e21, 5e-7, 123_456_789.125]) }),
  () => SAVINGS,
  () => ({ ...SAVINGS, rtkSavedTokens: 1 + below(9) }),
  () => ({ ...SAVINGS, rtkSavedTokens: 0 }),
  () => ({ rtkSavedTokens: 7 }),
  ({ source }) => ({ source: { ...source, vcs: VCS } }),
  ({ source }) => ({ source: { ...source, sourcePath: pick(CUT) } }),
  ({ source }) => ({ source: { ...source, sourceSessionId: `${pick(CUT)}${below(3)}` } }),
];

/** The rows of a machine, of which the next file has most again. */
const rowsFor = (memory, peer, at) => {
  memory.given[peer.id] ??= [];
  const known = memory.given[peer.id];
  const fresh = several(4, () => {
    const row = without(rowOf(), Object.keys(SAVINGS));
    return createUsageMergeBundle({ generatedAt: new Date(at), machine: peer, rows: [row] }).rows[0];
  });
  const again = known.length === 0 ? [] : several(8, () => pick(known));
  const rows = [...again, ...fresh].map((row) => (chance(0.6) ? row : { ...row, ...pick(CHANGES)(row) }));
  const machine = { machineId: peer.id, machineLabel: peer.label };
  const named = rows.map((row) => ({ ...row, source: { ...row.source, ...machine } }));
  // A row that breaks a rule would refuse every later file as well.
  known.push(...named.filter((row) => isSerializedMergeRow(sealed(row, 3)) && !(row.rtkSavedTokens === 0)));
  return named;
};

const WARNINGS = [
  { message: 'Two\n\n\u0085 lines \u2028 and\ta tab ' },
  { harness: 'codex', message: `${'x'.repeat(511)}🖥️`, operation: 'read', path: '/fixture/a', sql: 'SELECT 1' },
  { message: `${'y'.repeat(505)}  \ud83d`, reason: 'broad-selector', selectors: [{ project: 'a' }] },
  { message: '' },
];

const bundleOf = (memory, at) => {
  const peer = pick(PEERS);
  const version = pick([1, 2, 3, 3, 3, 3]);
  const rows = rowsFor(memory, peer, at)
    .map((row) => (version < 3 ? { ...row, source: without(row.source, ['vcs']) } : row))
    .map((row) => (version < 2 ? without(row, ['modelSegments']) : row));
  return {
    generatedAt: at,
    machine: peer,
    rows: rows.map((row) => sealed(row, version)),
    version,
    warnings: chance(0.2) ? Array.from({ length: pick([1, 3, 25]) }, () => pick(WARNINGS)) : [],
  };
};

const CALLS = /"calls":(\d+)/;

/** What breaks a file, or only looks as if it did. */
const DAMAGES = [
  (bundle) => ({ ...bundle, more: 1 }),
  (bundle) => without(bundle, [pick(Object.keys(bundle))]),
  (bundle) => ({ ...bundle, version: pick([0, 4, '3', 3.5, null, bundle.version + 1]) }),
  (bundle) => ({ ...bundle, generatedAt: pick(['2026-06-01', '2026-06-01T10:00:00Z', 1, '']) }),
  (bundle) => ({ ...bundle, machine: pick([null, 'b', { id: '', label: 'b' }, { id: 'b' }, { id: 1, label: 'b' }]) }),
  (bundle) => ({ ...bundle, machine: { ...bundle.machine, more: 1 } }),
  (bundle) => ({ ...bundle, machine: { ...bundle.machine, label: 'Another' } }),
  (bundle) => ({ ...bundle, warnings: pick([null, {}, [{}], [{ message: 1 }], [{ message: '', more: 1 }], ['a']]) }),
  (bundle) => ({ ...bundle, rows: pick([null, {}, [null], [[]], [1], [{}]]) }),
  (bundle) => ({ ...bundle, rows: [...bundle.rows, ...bundle.rows] }),
  (bundle) => ({ ...bundle, rows: bundle.rows.map((row) => ({ ...row, contentHash: '0'.repeat(64) })) }),
  (bundle) => ({ ...bundle, rows: bundle.rows.map((row) => ({ ...row, calls: row.calls + 1 })) }),
  (bundle) => ({ ...bundle, rows: bundle.rows.map((row) => ({ ...row, calls: '1' })) }),
  (bundle) => ({ ...bundle, rows: bundle.rows.map((row) => sealed({ ...row, unknown: 1 }, bundle.version)) }),
  (bundle) => ({ ...bundle, rows: bundle.rows.map((row) => sealed({ ...row, tokenTotal: 1 }, bundle.version)) }),
];
const DAMAGES_OF_TEXT = [
  (text) => text.slice(0, below(text.length)),
  (text) => `${text}${pick([' \n', '}', ',', '\u0000', '\u00a0'])}`,
  (text) => `${pick([' \t\r\n', '\ufeff', '\u00a0', '//'])}${text}`,
  (text) => text.replace('{', '{"version":4,'),
  (text) => text.replace('{', `{"more":${'['.repeat(5000)}${']'.repeat(5000)},`),
  (text) => text.replace('"calls":', '"calls": '),
  (text) => text.replace(CALLS, '"calls":$1.0'),
  (text) => text.replace(CALLS, '"calls":1e999'),
  (text) => text.replace('"warnings":[', '"warnings":[],"warnings":['),
  (text) => {
    const place = below(text.length);
    return `${text.slice(0, place)}${pick(['"', '\\', '{', '0', '\u0001', ''])}${text.slice(place + 1)}`;
  },
  () => pick(['', ' ', 'null', '[]', '3', '"a"', '{}', '{"version":3}']),
];

const fileOf = (memory, at) => {
  const bundle = bundleOf(memory, at);
  const text = JSON.stringify(chance(0.15) ? pick(DAMAGES)(bundle) : bundle, null, chance(0.2) ? 2 : 0);
  return chance(0.12) ? pick(DAMAGES_OF_TEXT)(text) : text;
};

/** What the next confirmation brings: mostly what the last preview was of, and what it gave. */
const confirming = (step, answer, at) => {
  const token = chance(0.06) ? `v1.${'0'.repeat(64)}` : answer.confirmationToken;
  const machine = chance(0.04) ? pick(PEERS.slice(0, 3)) : step.machine;
  const file = chance(0.06) ? step.file.replace('"calls":', '"calls": ') : step.file;
  return { at, digest: answer.documentDigest, file, kind: 'confirm', machine, token };
};

const nextOf = (dbPath, memory, at) => {
  memory.given ??= {};
  const { answer, step } = memory.last ?? {};
  if (step?.kind === 'preview' && answer.confirmationToken !== undefined) {
    memory.previewed = memory.last;
  }
  if (memory.previewed !== undefined && chance(step?.kind === 'preview' ? 0.8 : 0.5)) {
    const { previewed } = memory;
    // Now and then the same confirmation comes again.
    memory.previewed = chance(0.15) ? previewed : undefined;
    return confirming(previewed.step, previewed.answer, at);
  }
  if (chance(0.6)) {
    const machine = chance(0.06) ? { id: 'machine-new', label: 'New' } : HERE;
    return { at, file: fileOf(memory, at), kind: 'preview', machine };
  }
  return nextOfRows(dbPath, memory, at);
};

const RealDate = Date;
/** The preview takes the time from the clock, so the clock says the time of the operation meanwhile. */
const atTime = async (now, work) => {
  globalThis.Date = class extends RealDate {
    constructor(...args) {
      super(...(args.length === 0 ? [now] : args));
    }
    static now() {
      return RealDate.parse(now);
    }
  };
  try {
    return await work();
  } finally {
    globalThis.Date = RealDate;
  }
};

/** The answer in the texts that a store and a line of UTF-8 can hold. */
const written = (answer) =>
  JSON.parse(JSON.stringify(answer), (_, value) => (typeof value === 'string' ? value.toWellFormed() : value));

const answerTo = async (dbPath, step) => {
  if (!['confirm', 'preview'].includes(step.kind)) {
    return await answerToRows(dbPath, step);
  }
  const { digest, file, kind, machine, token } = step;
  const service = createUsageFileMergeService({ dbPath, localMachine: machine, now: () => new Date(step.at) });
  const document = { bytes: new TextEncoder().encode(file), text: file };
  try {
    return written(
      await atTime(step.at, () =>
        runPromise(
          kind === 'preview'
            ? service.previewManualMergeBundle(document)
            : service.confirmManualMergeBundle({ ...document, confirmationToken: token, documentDigest: digest }),
        ),
      ),
    );
  } catch (error) {
    if (error._tag !== 'UsageMergeError') {
      throw error;
    }
    return { reason: error.reason };
  }
};

const PEER = PEERS[0];
const previewing = (at, rows) => {
  const bundle = { generatedAt: at, machine: PEER, rows, version: 3, warnings: [] };
  return { at, file: JSON.stringify(bundle), kind: 'preview', machine: HERE };
};
const portable = (rows, machine, at) => createUsageMergeBundle({ generatedAt: new Date(at), machine, rows }).rows;
/** So many Sessions with counters, each once. */
const sessions = (count, named = (index) => `session-${index}`) =>
  Array.from({ length: count }, (_, index) => {
    const row = without(rowOf(), [...Object.keys(SAVINGS), 'usageUnavailable']);
    return { ...row, source: { ...row.source, sourceSessionId: named(index) } };
  });
const confirmed = ({ answer, step }, at) => ({
  at,
  digest: answer.documentDigest,
  file: step.file,
  kind: 'confirm',
  machine: step.machine,
  token: answer.confirmationToken,
});
const previewedWith =
  (change) =>
  ({ step }, at) =>
    previewing(
      at,
      JSON.parse(step.file).rows.map((row) => sealed({ ...row, ...change }, 3)),
    );

/** What chance meets seldom or never. */
const SCRIPTS = [
  // Only what RTK saved is another number the second time, which a report shows.
  [
    (_, at) =>
      previewing(
        at,
        portable(sessions(1), PEER, at).map((row) => sealed({ ...row, ...SAVINGS }, 3)),
      ),
    confirmed,
    previewedWith({ rtkSavedTokens: 700 }),
    confirmed,
  ],
  // This machine had another identity before, and gets a file of that one.
  [
    (_, at) => ({ at, kind: 'rows', machine: PEER, rows: sessions(1) }),
    ({ step }, at) => previewing(at, portable(step.rows, PEER, at)),
  ],
  // The digests of the row are right, and it is of a machine that the file does not name.
  [(_, at) => previewing(at, portable(sessions(1), { ...PEER, id: 'machine-c' }, at))],
];
/**
 * The proof reads 400 Sessions at once, in the order of the bytes of their keys. All of them have the order of UTF-16, which
 * is another one for these two characters.
 */
const LARGE = [
  (_, at) =>
    previewing(
      at,
      portable(
        sessions(450, (index) => `${index % 2 === 0 ? '\u{1f5a5}' : '\uff5e'}${index}`),
        PEER,
        at,
      ),
    ),
  confirmed,
  previewedWith({ calls: 21 }),
  confirmed,
];

const operations = {
  compare: async (args) => await compare(args, { answerTo, nextOf, scripts: [...SCRIPTS, LARGE] }),
  golden: async ([seed = 'h']) =>
    await writeGolden({ name: 'merges.jsonl', seed, sequences: 10, steps: 16 }, { answerTo, nextOf, scripts: SCRIPTS }),
};

const [operation = '', ...rest] = process.argv.slice(2);
await operations[operation](rest);
