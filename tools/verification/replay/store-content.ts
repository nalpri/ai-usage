import { byCodeUnit, canonicalJson, type JsonValue } from '../digest';
import { valueAt } from './action';
import type { Labeller } from './opaque';
import { readWire } from './wire';

type Row = Readonly<Record<string, JsonValue>>;

/** What `store-dump.ts` read, before anything in it was named or put in order. */
export interface StoreDump {
  readonly exists: boolean;
  readonly integrity?: string;
  readonly objects?: readonly Row[];
  readonly tables?: Readonly<Record<string, readonly Row[]>>;
  readonly userVersion?: number;
}

const JSON_CONTAINER = /^\s*[[{]/;
const SQL_COMMENT = /--[^\n]*|\/\*[\s\S]*?\*\//;
/** Quoted text as it is, words, and every other visible character. A comment is a token of its own. */
const SQL_TOKEN = new RegExp(`${SQL_COMMENT.source}|'(?:[^']|'')*'|"(?:[^"]|"")*"|[\\w$]+|[^\\s\\w]`, 'g');

/** A statement whatever its spacing and its comments. SQLite keeps the text a table was created with. */
const readStatement = (sql: string): string =>
  (sql.match(SQL_TOKEN) ?? []).filter((token) => !(token.startsWith('--') || token.startsWith('/*'))).join(' ');

/** JSON kept in a text column is the value it spells, as it is on the wire. Any other text is itself. */
const readCell = (cell: JsonValue): JsonValue => {
  if (typeof cell !== 'string' || !JSON_CONTAINER.test(cell)) {
    return cell;
  }
  const value = readWire(cell);
  return typeof value === 'string' ? cell : { json: value };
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
      .map((row) => Object.fromEntries(Object.entries(row).map(([column, cell]) => [column, readCell(cell)])))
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

/** The content with its random identifiers named, a table at a time in the order of the table names. */
export const labelContent = ({ tables, ...rest }: StoreDump, labeller: Labeller): JsonValue => {
  const described = labeller.label(rest as unknown as JsonValue) as { readonly [key: string]: JsonValue };
  if (tables === undefined) {
    return described;
  }
  const names = Object.keys(tables).sort(byCodeUnit);
  return {
    ...described,
    tables: Object.fromEntries(names.map((name) => [name, labeller.labelRows(tables[name] ?? [])])),
  };
};
