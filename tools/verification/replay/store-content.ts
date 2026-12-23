import { byCodeUnit, canonicalJson, type JsonValue } from '../digest';
import { valueAt } from './action';
import type { Labeller } from './opaque';
import { readWire } from './wire';

type Row = Readonly<Record<string, JsonValue>>;

/** What `store-dump.ts` read, before anything in it was named or put in order. */
export interface StoreDump {
  /** Of a file that is no database, or a broken one: the digest of its bytes. */
  readonly bytes?: string;
  readonly exists: boolean;
  readonly integrity?: string;
  readonly objects?: readonly Row[];
  readonly tables?: Readonly<Record<string, readonly Row[]>>;
  readonly userVersion?: number;
}

/** The columns that hold JSON. Any other one holds the text it holds, whatever that text looks like. */
const JSON_COLUMN = /_json$/;
const SQL_COMMENT = /--[^\n]*|\/\*[\s\S]*?\*\//;
/** Quoted texts and names as they are, words, and every other visible character. A comment is a token of its own. */
const SQL_TOKEN = new RegExp(
  `${SQL_COMMENT.source}|'(?:[^']|'')*'|"(?:[^"]|"")*"|\`(?:[^\`]|\`\`)*\`|\\[[^\\]]*\\]|[\\w$]+|[^\\s\\w]`,
  'g',
);

/** A statement whatever its spacing and its comments. SQLite keeps the text a table was created with. */
const readStatement = (sql: string): string =>
  (sql.match(SQL_TOKEN) ?? []).filter((token) => !(token.startsWith('--') || token.startsWith('/*'))).join(' ');

/** JSON kept in a column is the value it spells, as it is on the wire. A text that is no JSON is itself. */
const readCell = (column: string, cell: JsonValue): JsonValue => {
  if (typeof cell !== 'string' || !JSON_COLUMN.test(column)) {
    return cell;
  }
  const value = readWire(cell);
  return value === cell ? cell : { json: value };
};

/**
 * Two readings of one content are equal, whatever the pages of the file look like: rows in the order of their text,
 * and neither the spelling of JSON nor the layout of a statement.
 */
export const readContent = (dump: StoreDump): StoreDump => {
  const { objects, tables, ...rest } = dump;
  if (objects === undefined || tables === undefined) {
    return dump;
  }
  const sorted = Object.entries(tables).map(([name, rows]) => {
    const keyed = rows
      .map((row) => Object.fromEntries(Object.entries(row).map(([column, cell]) => [column, readCell(column, cell)])))
      .map((row) => ({ key: canonicalJson(row), row }));
    return [name, keyed.sort((left, right) => byCodeUnit(left.key, right.key)).map(({ row }) => row)] as const;
  });
  return {
    ...rest,
    objects: objects.map((object) => {
      const sql = valueAt(object, ['sql']);
      return typeof sql === 'string' ? { ...object, sql: readStatement(sql) } : object;
    }),
    tables: Object.fromEntries(sorted),
  };
};

/**
 * Left to chance after an action that publishes twice in one instant: which of the earlier revisions of the report are
 * kept. The one that is served always is, and stays compared with everything that belongs to it.
 */
export const EARLIER_REVISIONS = 'earlier revisions of the report';
const REVISION_TABLE = /^served_/;

/** The rows of the revision that is served. */
const servedOf = (tables: Readonly<Record<string, readonly Row[]>>): Readonly<Record<string, readonly Row[]>> => {
  const served = tables.served_report_current?.[0]?.revision;
  return Object.fromEntries(
    Object.entries(tables).map(([table, rows]) => [
      table,
      REVISION_TABLE.test(table) ? rows.filter(({ revision }) => revision === undefined || revision === served) : rows,
    ]),
  );
};

/** The tables without what is left to chance: a `table`, one `table.column` of it, or the earlier revisions. */
export const decidedOf = (
  tables: Readonly<Record<string, readonly Row[]>>,
  undecided: readonly string[],
): Readonly<Record<string, readonly Row[]>> =>
  Object.fromEntries(
    Object.entries(undecided.includes(EARLIER_REVISIONS) ? servedOf(tables) : tables)
      .filter(([table]) => !undecided.includes(table))
      .map(([table, rows]) => [
        table,
        rows.map((row) =>
          Object.fromEntries(Object.entries(row).filter(([column]) => !undecided.includes(`${table}.${column}`))),
        ),
      ]),
  );

/** The content with its random identifiers named, a table at a time in the order of the table names. */
export const labelContent = ({ tables, ...rest }: StoreDump, labeller: Labeller): JsonValue => {
  const described = labeller.label(rest as unknown as JsonValue) as { readonly [key: string]: JsonValue };
  if (tables === undefined) {
    return described;
  }
  labeller.introduce(tables);
  const names = Object.keys(tables).sort(byCodeUnit);
  return {
    ...described,
    tables: Object.fromEntries(names.map((name) => [name, labeller.labelRows(tables[name] ?? [])])),
  };
};

/** `content` with its rows in the order of their text again, once its identifiers have other names. */
export const withRowsInOrder = (content: JsonValue): JsonValue => {
  const tables = valueAt(content, ['tables']);
  if (tables === undefined) {
    return content;
  }
  const sorted = Object.entries(tables as Readonly<Record<string, JsonValue>>).map(([name, rows]) => [
    name,
    Array.isArray(rows)
      ? rows
          .map((row) => ({ key: canonicalJson(row), row }))
          .sort((left, right) => byCodeUnit(left.key, right.key))
          .map(({ row }) => row)
      : rows,
  ]);
  return { ...(content as { readonly [key: string]: JsonValue }), tables: Object.fromEntries(sorted) };
};
