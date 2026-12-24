/**
 * Writes what `report --stored` of the TypeScript command line says, for the Rust one to say the same:
 * `bun crates/ai-usage-cli/tests/golden/make-report.js`.
 *
 * `report.json` holds what the reference published in synthetic stores, some of them damaged afterwards, and for each line
 * of arguments the exit code and the bytes of both outputs at a stated instant. Synthetic data only, in a directory made
 * for the run and removed after it.
 */
import { Database } from 'bun:sqlite';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  DATABASE,
  groupsOf,
  MEASURED,
  NOW,
  publish,
  REFERENCE,
  randomOf,
  randomStore,
  run,
  session,
  supportOf,
  withoutSource,
} from './report-stores.js';

const PRIVATE = 0o700;
const ZONES = ['Europe/Paris', 'America/St_Johns', 'UTC'];

const THREE = [
  session('root', 90, {
    linesAdded: 120,
    linesDeleted: 30,
    name: 'Fix the parser',
    project: 'atlas',
    provider: 'OpenAI',
  }),
  session('child', 60, {
    name: 'Read the grammar',
    project: 'atlas',
    source: { parentSourceSessionId: 'root' },
    subagent: true,
  }),
  session('other', 3, { harnessKey: 'claude', name: '=1+1, "quoted"', provider: 'Anthropic API' }),
];

/** Changes the text of the rows, and what the revision says of their length, so that only the change itself is wrong. */
const rewriteRows = (from, to) =>
  `UPDATE served_report_rows SET source_row_json = replace(source_row_json, '${from}', '${to}'); ${MEASURED}`;

const damaged = (damage, content = {}) => ({ damage, rows: THREE, ...content });

const MODEL = 'gpt-5.4';
const UNPRICED = 'unheard-of-1';
const NOTHING = { cr: 0, cw: 0, in: 0, out: 0 };
const UNMEASURED = { tokens: NOTHING, usageUnavailable: true };
const IN_A_GROUP = { extra: { projectGroupId: 'group', projectSourceId: 'source' } };

const STORES = {
  // Nothing was ever read here, not even by an engine.
  missing: null,
  unpublished: {},
  empty: { rows: [] },
  three: { rows: THREE },
  'three with warnings': {
    rows: THREE,
    support: supportOf({
      warnings: [
        { harness: 'codex', message: 'Codex said so.' },
        { harness: 'cursor', message: 'No key.' },
        { message: `All of it ${'🦀'.slice(0, 1)}` },
      ],
    }),
  },
  ...Object.fromEntries([11, 15, 23, 24, 31].map((seed) => [`random ${seed}`, randomStore(randomOf(seed))])),
  'rows without a source': {
    damage: withoutSource('ordinal > 0'),
    isReadable: true,
    rows: [...THREE, session('unmeasured', 2, UNMEASURED)],
  },
  // A negative zero is no less than another one.
  'a negative zero': {
    damage: `UPDATE served_report_rows SET source_row_json = replace(source_row_json, '"tokenTotal":0', '"tokenTotal":-0')
      WHERE ordinal = 0`,
    isReadable: true,
    rows: ['negative', 'zero'].map((id) => session(id, 5, UNMEASURED)),
  },
  // No number holds their sum exactly, so it tells the order in which they were added. Nothing publishes so many.
  'very large counters': {
    damage: rewriteRows(':1000001', `:${Number.MAX_SAFE_INTEGER}`),
    isReadable: true,
    rows: [
      session('large', 5, { ...IN_A_GROUP, tokens: { ...NOTHING, in: 1_000_001 } }),
      session('small', 4, { ...IN_A_GROUP, tokens: { cr: 1, cw: 1, in: 1, out: 1 } }),
    ],
    support: supportOf({ projectGroups: groupsOf({ group: ['source'] }) }),
  },
  'an older version': damaged('PRAGMA user_version = 4'),
  'the first version': damaged('PRAGMA user_version = 1'),
  'a newer version': damaged('PRAGMA user_version = 99'),
  'no version': damaged('PRAGMA user_version = 0'),
  'an older projection': damaged('UPDATE served_report_revisions SET projection_schema_version = 17'),
  'a row that is gone': damaged('DELETE FROM served_report_rows WHERE ordinal = 1'),
  'a count that is wrong': damaged('UPDATE served_report_revisions SET row_count = 4'),
  'a length of rows that is wrong': damaged('UPDATE served_report_revisions SET rows_bytes = rows_bytes + 1'),
  'a length of the support that is wrong': damaged(
    'UPDATE served_report_support SET support_bytes = support_bytes + 1; UPDATE served_report_revisions SET support_bytes = support_bytes + 1',
  ),
  'no support': damaged('DELETE FROM served_report_support'),
  'a member nobody knows': damaged(rewriteRows('"tools":', '"utensils":')),
  'a date that is none': damaged(rewriteRows('2026-07-15T11:', '2026-07-15 11:')),
  'a counter that is negative': damaged(rewriteRows('"turns":', '"turns":-')),
  'a total that is wrong': damaged(rewriteRows('"tokenTotal":', '"tokenTotal":1')),
  'a digest that is none': damaged("UPDATE served_report_revisions SET capture_fingerprint = 'x'"),
  'no current revision': damaged('DELETE FROM served_report_current'),
  // Nothing has a price, and the group that was published first has fewer fresh tokens.
  'groups of the same cost': {
    rows: [
      session('few', 6, { ...IN_A_GROUP, model: UNPRICED, tokens: { ...NOTHING, cr: 900, in: 10 } }),
      session('many', 7, { extra: { projectGroupId: 'larger' }, model: UNPRICED, tokens: { ...NOTHING, in: 700 } }),
    ],
    support: supportOf({ projectGroups: groupsOf({ group: ['source'], larger: [] }) }),
  },
  // Only the fork that has a price is in the counters of its root.
  'forks without counters': {
    rows: [
      session('root', 30),
      ...[MODEL, UNPRICED].map((model) =>
        session(`fork of ${model}`, 20, { model, source: { parentSourceSessionId: 'root' }, ...UNMEASURED }),
      ),
    ],
  },
  'a Session at the edge of the recent ones': { rows: [session('edge', 5), session('older', 5.001)] },
};

const VIEWS = [
  [],
  ['--color'],
  ['--wide', '--color', '--limit', '2'],
  ['--json'],
  ['--csv', '--color'],
  ['--payload-json', '--limit', '1'],
  ['--harness', 'codex', '--sort', 'cost'],
  ['--no-cursor', '--sort', 'tokens', '--json'],
];
const FILTERS = [
  ['--since', '1h', '--csv'],
  // The root of a Session that is left is not among them.
  ['--since', '1h', '--payload-json'],
  ['--since', '99999999999w'],
  ['--since', '99999999999w', '--json'],
  ['--project', 'ATLAS', '--payload-json'],
  ['--project', 'nothing'],
  ['--project', 'nothing', '--json'],
  ['--project', 'nothing', '--csv'],
  ['--min-tokens', '100000000', '--payload-json'],
  ['--harness', 'CLAUDE', '--payload-json', '--wide'],
  ['--harness', 'cursor'],
  ['--limit', '100000000000000000000'],
  ['--no-color', '--color', '--limit', '1'],
];
/** They are refused before the store is looked for. */
const REFUSED = [
  ['--since'],
  ['--since', ''],
  ['--since', '--json'],
  ['--since', '7D'],
  ['--since', '1.5h'],
  ['--harness', 'gemini'],
  ['--project'],
  ['--limit', '0'],
  ['--limit', '1e3'],
  ['--limit', '9007199254740993'],
  ['--min-tokens', '-1'],
  ['--sort', 'name'],
  ['--sort', 'DATE'],
  ['--json', '--csv'],
  ['--json', '--json'],
  ['--payload-json', '--stored', '--csv'],
  ['--json=true'],
  ['--limit=3'],
  ['now'],
  ['report'],
  ['-x'],
  ['--since', '24', '--help'],
];
/** The runtime of the reference takes a first `--` away, whatever comes after it. Only the first one. */
const WHOLE_LINES = [
  ['--', 'report', '--stored', '--limit', '1'],
  ['--', '--stored', '--limit', '1'],
  ['--', '--', '--stored'],
  ['report', '--', '--stored'],
  ['--', '--help'],
];
const OF_A_DAMAGED_STORE = [[], ['--json'], ['--payload-json']];

const optionsOf = (store, content) => {
  if (store === 'three') {
    return [...VIEWS, ...FILTERS, ...REFUSED];
  }
  const isReadable = content?.rows !== undefined && (content.damage === undefined || content.isReadable);
  return isReadable ? VIEWS : OF_A_DAMAGED_STORE;
};

const linesOf = (store, content) => [
  ...optionsOf(store, content).map((options) => ['report', '--stored', ...options]),
  ...(store === 'three' ? WHOLE_LINES : []),
];

/** What the reference left in the tables of its reports, as statements for a store of the same version. */
const contentOf = (file) => {
  const database = new Database(file, { readonly: true });
  try {
    const [{ user_version: version }] = database.query('PRAGMA user_version').all();
    const tables = database
      .query("SELECT name FROM sqlite_schema WHERE type = 'table' AND name GLOB 'served_*' ORDER BY name")
      .all();
    const statements = tables.flatMap(({ name }) => {
      const columns = database.query('SELECT name FROM pragma_table_info(?) ORDER BY cid').all(name);
      const values = columns.map((column) => `quote("${column.name}")`).join(" || ',' || ");
      const rows = database.query(`SELECT ${values} AS row FROM "${name}"`).all();
      return rows.map(({ row }) => `INSERT INTO "${name}" VALUES (${row})`);
    });
    return { statements, version };
  } finally {
    database.close();
  }
};

const directory = await mkdtemp(path.join(tmpdir(), 'cli-golden-'));
try {
  const answers = [];
  const stores = {};
  for (const [index, [store, content]] of Object.entries(STORES).entries()) {
    const home = path.join(directory, String(index));
    const file = path.join(home, DATABASE);
    const zone = ZONES[index % ZONES.length];
    await mkdir(home, { mode: PRIVATE });
    if (content !== null) {
      await publish(file, content);
    }
    stores[store] = content === null ? null : contentOf(file);
    for (const line of linesOf(store, content)) {
      answers.push({ arguments: line, ...(await run(REFERENCE, home, line, zone)), store, zone });
    }
  }
  await Bun.write(path.join(import.meta.dir, 'report.json'), `${JSON.stringify({ now: NOW, stores, answers })}\n`);
} finally {
  await rm(directory, { force: true, recursive: true });
}
