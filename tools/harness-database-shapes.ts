import { Database } from 'bun:sqlite';
import { closeSync, openSync, readSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import {
  createShapeScrubber,
  EARLIEST_PLAUSIBLE_INSTANT_MS,
  isIsoTimestamp,
  isJsonObject,
  isKeptModelName,
  type JsonValue,
  monthStartShiftMs,
  parseJsonObject,
  placeholders,
  type ShapeRules,
} from './harness-record-shapes';

/**
 * Prints the shape of one OpenCode session or one Cursor composer, read from a copy of the
 * harness's SQLite database, as a SQL script that recreates the scrubbed rows; or the shape of a
 * Cursor usage CSV export, as CSV (plan 159, packet N). It extends `harness-record-shapes.ts`, whose
 * scrubbing core it shares: the same closed allowlists, time shift and placeholders, here keyed by
 * `<table>.<column>` for a plain column and `<table>.<column>.<json path>` inside a JSON column.
 * Usage:
 *   bun tools/harness-database-shapes.ts --harness opencode --session <id> <opencode.db>
 *   bun tools/harness-database-shapes.ts --harness cursor --composer <id> <state.vscdb>
 *   bun tools/harness-database-shapes.ts --harness cursor --csv <export.csv>
 * The database is opened read-only and must not be in WAL mode (run the tool on a `VACUUM INTO`
 * copy); the tool writes only to stdout.
 *
 * What a database sample holds:
 * - only the tables the collectors read (OpenCode: `session`/`message`/`part` and
 *   `session_v2`/`session_message`, whichever exist; Cursor: `cursorDiskKV`), and only the rows of
 *   the selected session or composer, in their stored order;
 * - every column of those tables: a column the collectors or the session analysis read keeps its
 *   name, any other prints as `k<n>` with its values scrubbed as unknown; no type or constraint is
 *   copied;
 * - a value keeps its storage class: a blob stays a blob, holding the scrubbed text.
 * A selection the database does not hold fails the run without naming the selection.
 *
 * What a CSV sample holds: the nine columns the reader requires keep their names, any other prints
 * as `k<n>` and its cells as `s<n>`; a non-blank `User` prints as `user-<n>`; `Date` moves by the time shift;
 * `Model` stays only when the price catalogue knows it; `Kind` stays only as `On-Demand` or
 * `Included`; the token and `Cost` cells stay when they are numbers the reader accepts; every other
 * cell prints as `s<n>`, and a blank cell stays blank.
 */

export type DatabaseShapeHarness = 'cursor' | 'opencode';

const OPENCODE_SESSION_TABLES = ['session', 'session_v2'] as const;
const OPENCODE_MESSAGE_TABLES = ['message', 'session_message'] as const;
const OPENCODE_TABLES = ['session', 'message', 'part', 'session_v2', 'session_message'] as const;
const CURSOR_TABLE = 'cursorDiskKV';

const TOKEN_PATHS = ['tokens.input', 'tokens.output', 'tokens.reasoning', 'tokens.cache.read', 'tokens.cache.write'];
/** A message payload's usage paths, in both schemas (`OPENCODE_MESSAGE_METRIC_COLUMNS`). */
const OPENCODE_MESSAGE_PATHS = [
  'cost',
  'model',
  'model.id',
  'model.providerID',
  'model.variant',
  'modelID',
  'parentID',
  'providerID',
  'role',
  'time',
  'time.completed',
  'time.created',
  'tokens',
  'tokens.cache',
  ...TOKEN_PATHS,
  'variant',
];
/** A tool part (legacy `part.data`) or tool item (`session_message.data.content[]`): what the skill reader reads. */
const OPENCODE_TOOL_PATHS = [
  'callID',
  'id',
  'name',
  'state',
  'state.input',
  'state.input.name',
  'state.metadata',
  'state.metadata.dir',
  'state.metadata.name',
  'state.status',
  'state.time',
  'state.time.end',
  'state.time.start',
  'synthetic',
  'text',
  'time',
  'time.created',
  'tool',
  'type',
];
const OPENCODE_SESSION_COLUMNS = [
  'directory',
  'id',
  'parent_id',
  'summary_additions',
  'summary_deletions',
  'time_created',
  'time_updated',
  'title',
];
// From packages/local-collectors/src/collectors/opencode.ts, packages/local-machine/src/opencode-schema.ts,
// opencode-session-facts.ts and opencode-session-analysis.ts. The provider ids are the ones the collector
// names or treats as another harness's usage.
const OPENCODE_PROVIDERS = new Set(['anthropic', 'claude-agent', 'cursor', 'openai', 'opencode', 'opencode-go']);
const OPENCODE_SKILL_STATUSES = new Set(['completed', 'error']);

const under = (prefix: string, paths: readonly string[]): string[] => paths.map((item) => `${prefix}.${item}`);

const OPENCODE_RULES: ShapeRules = {
  epochMillis: new Set([
    ...OPENCODE_SESSION_TABLES.flatMap((table) => under(table, ['time_created', 'time_updated'])),
    ...['message', 'part', 'session_message'].map((table) => `${table}.time_created`),
    ...OPENCODE_MESSAGE_TABLES.flatMap((table) => under(`${table}.data`, ['time.created', 'time.completed'])),
    ...['part.data', 'session_message.data.content[]'].flatMap((prefix) =>
      under(prefix, ['state.time.end', 'state.time.start', 'time.created']),
    ),
  ]),
  epochSeconds: new Set<string>(),
  exactNumbers: new Set([
    ...OPENCODE_SESSION_TABLES.flatMap((table) => under(table, ['summary_additions', 'summary_deletions'])),
    'session_message.seq',
    ...OPENCODE_MESSAGE_TABLES.flatMap((table) => under(`${table}.data`, ['cost', ...TOKEN_PATHS])),
  ]),
  jsonStrings: new Set(['message.data', 'part.data', 'session_message.data']),
  kept: new Map<string, ReadonlySet<string>>([
    ['message.data.role', new Set(['assistant', 'user'])],
    ...OPENCODE_MESSAGE_TABLES.flatMap((table) =>
      under(`${table}.data`, ['providerID', 'model.providerID']).map((item): [string, ReadonlySet<string>] => [
        item,
        OPENCODE_PROVIDERS,
      ]),
    ),
    ['part.data.type', new Set(['file', 'text', 'tool'])],
    ['part.data.tool', new Set(['skill'])],
    ['part.data.state.status', OPENCODE_SKILL_STATUSES],
    ['session_message.type', new Set(['assistant', 'user'])],
    ['session_message.data.content[].type', new Set(['tool'])],
    ['session_message.data.content[].name', new Set(['skill'])],
    ['session_message.data.content[].state.status', OPENCODE_SKILL_STATUSES],
  ]),
  keptPatterns: new Map(),
  keys: new Set([
    ...OPENCODE_SESSION_TABLES.flatMap((table) => under(table, OPENCODE_SESSION_COLUMNS)),
    ...under('message', ['data', 'id', 'session_id', 'time_created']),
    ...under('message.data', OPENCODE_MESSAGE_PATHS),
    ...under('part', ['data', 'id', 'message_id', 'session_id', 'time_created']),
    ...under('part.data', OPENCODE_TOOL_PATHS),
    ...under('session_message', ['data', 'id', 'seq', 'session_id', 'time_created', 'type']),
    ...under('session_message.data', [...OPENCODE_MESSAGE_PATHS, 'content', 'text']),
    ...under('session_message.data.content[]', OPENCODE_TOOL_PATHS),
  ]),
  modelKeys: new Set<string>(),
  models: new Set(OPENCODE_MESSAGE_TABLES.flatMap((table) => under(`${table}.data`, ['model.id', 'modelID']))),
  prefixedIds: new Map(),
  texts: new Set(['part.data.text', 'session_message.data.text', 'session_message.data.content[].text']),
};

const CURSOR_TOKEN_COUNTERS = ['cacheReadTokens', 'cacheWriteTokens', 'inputTokens', 'outputTokens'];
const CURSOR_PREFIXES = ['composerData:', 'bubbleId:'] as const;

// From packages/local-collectors/src/collectors/cursor.ts. Composer and bubble values share the
// `value` column, so their paths share one prefix. A bubble's numeric `type` (1 for a prompt) is
// kept exact: the user-bubble query matches `"type":1` in the stored text.
const CURSOR_RULES: ShapeRules = {
  epochMillis: new Set(['cursorDiskKV.value.createdAt']),
  epochSeconds: new Set<string>(),
  exactNumbers: new Set([
    ...under('cursorDiskKV.value', ['totalLinesAdded', 'totalLinesRemoved', 'type']),
    ...under('cursorDiskKV.value.tokenCount', CURSOR_TOKEN_COUNTERS),
    ...under('cursorDiskKV.value.usageData.*', ['amount', 'costInCents']),
  ]),
  jsonStrings: new Set(['cursorDiskKV.value']),
  kept: new Map(),
  keptPatterns: new Map(),
  keys: new Set([
    ...under('cursorDiskKV', ['key', 'value']),
    ...under('cursorDiskKV.value', [
      'createdAt',
      'modelConfig',
      'modelConfig.model',
      'modelConfig.modelName',
      'name',
      'text',
      'tokenCount',
      ...under('tokenCount', CURSOR_TOKEN_COUNTERS),
      'totalLinesAdded',
      'totalLinesRemoved',
      'type',
      'usageData',
      'usageData.*.amount',
      'usageData.*.costInCents',
    ]),
  ]),
  modelKeys: new Set(['cursorDiskKV.value.usageData']),
  models: new Set(['cursorDiskKV.value.modelConfig.model', 'cursorDiskKV.value.modelConfig.modelName']),
  prefixedIds: new Map([['cursorDiskKV.key', CURSOR_PREFIXES]]),
  texts: new Set(['cursorDiskKV.value.text']),
};

type SqliteValue = bigint | number | string | null | Uint8Array;
type SqliteRow = Record<string, SqliteValue>;

interface SelectedTable {
  readonly columns: readonly string[];
  readonly name: string;
  readonly rows: readonly SqliteRow[];
}

const quoteIdentifier = (name: string): string => `"${name.replaceAll('"', '""')}"`;

const tableNames = (database: Database): Set<string> =>
  new Set(
    database
      .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => row.name),
  );

const columnNames = (database: Database, table: string): string[] =>
  database
    .query<{ name: string }, []>(`SELECT name FROM pragma_table_info(${`'${table.replaceAll("'", "''")}'`})`)
    .all()
    .map((row) => row.name);

const selectRows = (database: Database, table: string, where: string, parameters: readonly string[]): SqliteRow[] =>
  database.query<SqliteRow, string[]>(`SELECT * FROM ${quoteIdentifier(table)} WHERE ${where}`).all(...parameters);

const selectOpenCodeSession = (database: Database, sessionId: string): SelectedTable[] => {
  const present = tableNames(database);
  const selected = OPENCODE_TABLES.filter((table) => present.has(table)).map((table) => ({
    columns: columnNames(database, table),
    name: table,
    rows: selectRows(
      database,
      table,
      (OPENCODE_SESSION_TABLES as readonly string[]).includes(table) ? 'id = ?' : 'session_id = ?',
      [sessionId],
    ),
  }));
  const sessionRows = selected.filter((table) => (OPENCODE_SESSION_TABLES as readonly string[]).includes(table.name));
  if (!sessionRows.some((table) => table.rows.length > 0)) {
    throw new Error('The selected session is in none of the session tables.');
  }
  return selected;
};

const selectCursorComposer = (database: Database, composerId: string): SelectedTable[] => {
  if (!tableNames(database).has(CURSOR_TABLE)) {
    throw new Error(`The database has no ${CURSOR_TABLE} table.`);
  }
  const composerKey = `composerData:${composerId}`;
  const bubblePrefix = `bubbleId:${composerId}:`;
  const rows = selectRows(database, CURSOR_TABLE, 'key = ? OR substr(key, 1, length(?)) = ?', [
    composerKey,
    bubblePrefix,
    bubblePrefix,
  ]);
  if (!rows.some((row) => row.key === composerKey)) {
    throw new Error(`The selected composer is not in ${CURSOR_TABLE}.`);
  }
  return [{ columns: columnNames(database, CURSOR_TABLE), name: CURSOR_TABLE, rows }];
};

const TEXT_DECODER = new TextDecoder();

/** A stored value as the scrubber reads it: a blob is read as the text it holds. */
const jsonValueOf = (value: SqliteValue): JsonValue => {
  if (value instanceof Uint8Array) {
    return TEXT_DECODER.decode(value);
  }
  return typeof value === 'bigint' ? Number(value) : value;
};

/**
 * An instant that may anchor the shift, or infinity. An implausible one (`EARLIEST_PLAUSIBLE_INSTANT_MS`)
 * never anchors: the shift would come out near zero and leave every real day and hour in place.
 */
const anchorInstant = (ms: number): number =>
  Number.isFinite(ms) && ms >= EARLIEST_PLAUSIBLE_INSTANT_MS ? ms : Number.POSITIVE_INFINITY;

/**
 * The shift that starts the anchor at its month. A sample with no plausible instant fails: a zero
 * shift would print every date inside its values at its real day and hour.
 */
const anchoredShiftMs = (earliestMs: number, refusal: string): number => {
  if (!Number.isFinite(earliestMs)) {
    throw new Error(refusal);
  }
  return monthStartShiftMs(earliestMs);
};

/** The earliest instant at a time path of the rules: epoch milliseconds, or an ISO string there. */
const earliestRuleInstant = (value: JsonValue, path: string, rules: ShapeRules): number => {
  if (typeof value === 'number') {
    return rules.epochMillis.has(path) ? anchorInstant(value) : Number.POSITIVE_INFINITY;
  }
  if (typeof value === 'string') {
    if (rules.epochMillis.has(path) && isIsoTimestamp(value)) {
      return anchorInstant(Date.parse(value));
    }
    const encoded = rules.jsonStrings.has(path) ? parseJsonObject(value) : null;
    return encoded ? earliestRuleInstant(encoded, path, rules) : Number.POSITIVE_INFINITY;
  }
  let earliest = Number.POSITIVE_INFINITY;
  if (Array.isArray(value)) {
    for (const item of value) {
      earliest = Math.min(earliest, earliestRuleInstant(item, `${path}[]`, rules));
    }
  } else if (isJsonObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      earliest = Math.min(earliest, earliestRuleInstant(item, `${path}.${key}`, rules));
    }
  }
  return earliest;
};

/** A scrubbed value as SQL; a blob is written as its text cast to a blob, so the operator can read it. */
const sqlLiteral = (value: JsonValue, blob: boolean): string => {
  if (value === null) {
    return 'NULL';
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : 'NULL';
  }
  const text = `'${(typeof value === 'string' ? value : JSON.stringify(value)).replaceAll("'", "''")}'`;
  return blob ? `CAST(${text} AS BLOB)` : text;
};

/** The selected rows of every table, scrubbed, as a SQL script that recreates them. */
const scriptOf = (tables: readonly SelectedTable[], rules: ShapeRules): string => {
  const cellOf = (row: SqliteRow, column: string): JsonValue => jsonValueOf(row[column] ?? null);
  let earliest = Number.POSITIVE_INFINITY;
  for (const table of tables) {
    for (const row of table.rows) {
      for (const column of table.columns) {
        earliest = Math.min(earliest, earliestRuleInstant(cellOf(row, column), `${table.name}.${column}`, rules));
      }
    }
  }
  const scrub = createShapeScrubber(
    rules,
    anchoredShiftMs(earliest, 'The selection holds no instant after 2000 to anchor the time shift.'),
  );
  /** One column of a row, read at `<table>.<column>`: a name the collectors read stays, any other is `k<n>`. */
  const scrubColumn = (table: string, column: string, value: JsonValue): [string, JsonValue] => {
    const scrubbed = scrub({ [column]: value }, table);
    const [entry] = isJsonObject(scrubbed) ? Object.entries(scrubbed) : [];
    if (entry === undefined) {
      throw new Error(`The scrubber dropped a column of ${table}.`);
    }
    return entry;
  };
  const statements: string[] = [];
  for (const table of tables) {
    const columnList = table.columns
      .map((column) => quoteIdentifier(scrubColumn(table.name, column, null)[0]))
      .join(', ');
    statements.push(`CREATE TABLE ${quoteIdentifier(table.name)} (${columnList});`);
    for (const row of table.rows) {
      const literals = table.columns.map((column) =>
        sqlLiteral(scrubColumn(table.name, column, cellOf(row, column))[1], row[column] instanceof Uint8Array),
      );
      statements.push(`INSERT INTO ${quoteIdentifier(table.name)} (${columnList}) VALUES (${literals.join(', ')});`);
    }
  }
  return `${statements.join('\n')}\n`;
};

// The SQLite header's file format write and read versions (bytes 18 and 19): 2 means WAL mode.
const SQLITE_HEADER_VERSION_OFFSET = 18;
const SQLITE_WAL_VERSION = 2;

/**
 * Refuses a database in WAL mode: even a read-only connection creates `-wal` and `-shm` files beside
 * it. Opening it as immutable would avoid that but silently skip what a live `-wal` file still holds.
 */
const assertRollbackJournal = (databasePath: string): void => {
  const versions = new Uint8Array(2);
  const descriptor = openSync(databasePath, 'r');
  try {
    readSync(descriptor, versions, 0, versions.length, SQLITE_HEADER_VERSION_OFFSET);
  } finally {
    closeSync(descriptor);
  }
  if (versions.includes(SQLITE_WAL_VERSION)) {
    throw new Error(
      'The database is in WAL mode, and opening it would write -wal and -shm files beside it. Run the tool on a copy made with VACUUM INTO.',
    );
  }
};

/** One session (OpenCode) or composer (Cursor) of a harness database, scrubbed, as a SQL script. */
export const scrubHarnessDatabase = (
  harness: DatabaseShapeHarness,
  databasePath: string,
  selection: string,
): string => {
  assertRollbackJournal(databasePath);
  const database = new Database(databasePath, { readonly: true });
  try {
    return harness === 'opencode'
      ? scriptOf(selectOpenCodeSession(database, selection), OPENCODE_RULES)
      : scriptOf(selectCursorComposer(database, selection), CURSOR_RULES);
  } finally {
    database.close();
  }
};

// From packages/local-collectors/src/collectors/cursor-csv.ts (`REQUIRED_HEADERS`, `rowToTurn`).
const CSV_REQUIRED_HEADERS = [
  'Date',
  'User',
  'Kind',
  'Model',
  'Input (w/ Cache Write)',
  'Input (w/o Cache Write)',
  'Cache Read',
  'Output Tokens',
  'Cost',
] as const;
const CSV_TOKEN_HEADERS = new Set(['Input (w/ Cache Write)', 'Input (w/o Cache Write)', 'Cache Read', 'Output Tokens']);
const CSV_KEPT_KINDS = new Set(['Included', 'On-Demand']);
const CSV_INTEGER_PATTERN = /^\s*(?:\d+|\d{1,3}(?:,\d{3})+)\s*$/;
const CSV_COST_PATTERN = /^\s*\$?\d+(?:\.\d+)?\s*$/;
const CSV_QUOTED_CELL_PATTERN = /[",]/;
const LINE_BREAK_PATTERN = /\r?\n/;

/** The reader's cell split: commas outside double quotes, `""` for a quote inside them. */
const parseCsvLine = (line: string): string[] => {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    if (char === '"' && quoted && line[index + 1] === '"') {
      cell += '"';
      index++;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === ',' && !quoted) {
      cells.push(cell);
      cell = '';
    } else {
      cell += char;
    }
  }
  cells.push(cell);
  return cells;
};

const csvCell = (value: string): string =>
  CSV_QUOTED_CELL_PATTERN.test(value) ? `"${value.replaceAll('"', '""')}"` : value;

const csvDateMs = (value: string): number => {
  const parsed = new Date(value).getTime();
  return value.trim() === '' ? Number.NaN : parsed;
};

/** A Cursor usage CSV export, scrubbed, with the reader's columns and the same order of rows. */
export const scrubCursorUsageCsv = (text: string): string => {
  const lines = text.split(LINE_BREAK_PATTERN).filter((line) => line.length > 0);
  const [headerLine, ...rowLines] = lines;
  const headers = parseCsvLine(headerLine ?? '');
  const missing = CSV_REQUIRED_HEADERS.filter((header) => !headers.includes(header));
  if (missing.length > 0) {
    throw new Error(`The export lacks the columns ${missing.join(', ')}.`);
  }
  const rows = rowLines.map(parseCsvLine);
  const dateIndex = headers.indexOf('Date');
  const earliest = rows.reduce(
    (first, row) => Math.min(first, anchorInstant(csvDateMs(row[dateIndex] ?? ''))),
    Number.POSITIVE_INFINITY,
  );
  const shiftMs = anchoredShiftMs(earliest, 'The export holds no date after 2000 to anchor the time shift.');
  const columnPlaceholder = placeholders('k');
  const cellPlaceholder = placeholders('s');
  const userPlaceholder = placeholders('user-');
  const required = new Set<string>(CSV_REQUIRED_HEADERS);

  const scrubCell = (header: string, value: string): string => {
    if (value.trim() === '') {
      return value;
    }
    if (header === 'User') {
      return userPlaceholder(value);
    }
    const kept =
      (header === 'Date' && Number.isFinite(csvDateMs(value))) ||
      (header === 'Kind' && CSV_KEPT_KINDS.has(value)) ||
      (header === 'Model' && isKeptModelName(value.trim())) ||
      (CSV_TOKEN_HEADERS.has(header) && CSV_INTEGER_PATTERN.test(value)) ||
      (header === 'Cost' && CSV_COST_PATTERN.test(value));
    if (!(kept && required.has(header))) {
      return cellPlaceholder(value);
    }
    return header === 'Date' ? new Date(csvDateMs(value) + shiftMs).toISOString() : value.trim();
  };

  const scrubbedHeaders = headers.map((header) => (required.has(header) ? header : columnPlaceholder(header)));
  const scrubbedRows = rows.map((row) =>
    headers.map((header, index) => csvCell(scrubCell(header, row[index] ?? ''))).join(','),
  );
  return `${[scrubbedHeaders.map(csvCell).join(','), ...scrubbedRows].join('\n')}\n`;
};

const USAGE_TEXT = [
  'Usage: bun tools/harness-database-shapes.ts --harness opencode --session <id> <opencode.db>',
  '       bun tools/harness-database-shapes.ts --harness cursor --composer <id> <state.vscdb>',
  '       bun tools/harness-database-shapes.ts --harness cursor --csv <export.csv>',
].join('\n');

type ShapeRequest =
  | { readonly file: string; readonly kind: 'csv' }
  | {
      readonly file: string;
      readonly harness: DatabaseShapeHarness;
      readonly kind: 'database';
      readonly selection: string;
    };

const parseArguments = (argv: readonly string[]): ShapeRequest => {
  const [flag, harness, mode, ...rest] = argv;
  if (flag === '--harness' && harness === 'cursor' && mode === '--csv' && rest.length === 1 && rest[0]) {
    return { file: rest[0], kind: 'csv' };
  }
  const [selection, file, ...extra] = rest;
  const expectedMode = harness === 'opencode' ? '--session' : '--composer';
  const known = harness === 'opencode' || harness === 'cursor';
  if (flag !== '--harness' || !known || mode !== expectedMode || !selection || !file || extra.length > 0) {
    throw new Error(USAGE_TEXT);
  }
  return { file, harness, kind: 'database', selection };
};

if (import.meta.main) {
  const request = parseArguments(process.argv.slice(2));
  const output =
    request.kind === 'csv'
      ? scrubCursorUsageCsv(await readFile(request.file, 'utf8'))
      : scrubHarnessDatabase(request.harness, request.file, request.selection);
  process.stdout.write(output);
}
