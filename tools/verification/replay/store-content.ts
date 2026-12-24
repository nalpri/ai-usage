import { byCodeUnit, canonicalJson, type JsonValue, sha256 } from '../digest';
import { valueAt } from './action';
import type { Labeller } from './opaque';
import { parsedWire } from './wire';

export type Row = Readonly<Record<string, JsonValue>>;

/** What `store-dump.ts` read, before anything in it was named or put in order. */
export interface StoreDump {
  /** The digest of its bytes, where nobody may change one: see `readContent`. */
  readonly bytes?: string;
  readonly exists: boolean;
  readonly integrity?: string;
  readonly objects?: readonly Row[];
  readonly tables?: Readonly<Record<string, readonly Row[]>>;
  readonly userVersion?: number;
}

/** The version the reference stamps on its store. It opens no store with another one. */
export const STORE_VERSION = 5;

/**
 * A store of another version and one that cannot be read are nobody's to change, not even their pages, so their bytes
 * are compared. How a store that the application uses lies on the disk is its own affair.
 */
const withBytesOfRefused = ({ bytes, ...described }: StoreDump): StoreDump =>
  bytes === undefined || (described.integrity === 'ok' && described.userVersion === STORE_VERSION)
    ? described
    : { bytes, ...described };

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
  const parsed = parsedWire(cell);
  return parsed === undefined ? cell : { json: parsed.value };
};

const SAVINGS = 'usage_row_enrichments';

/**
 * Whether the application reads these savings back: only when their hash is the one of the members in the order in which
 * they are stored. So here, and nowhere else, that order is a part of what is stored.
 */
const areReadBack = ({ content_hash, payload_json }: Row): boolean => {
  try {
    return sha256(JSON.stringify(JSON.parse(String(payload_json)))) === content_hash;
  } catch {
    return false;
  }
};

const readRow = (table: string, row: Row): Row => ({
  ...Object.fromEntries(Object.entries(row).map(([column, cell]) => [column, readCell(column, cell)])),
  ...(table === SAVINGS ? { areReadBack: areReadBack(row) } : {}),
});

/**
 * Two readings of one content are equal, whatever the pages of the file look like: rows in the order of their text,
 * and neither the spelling of JSON nor the layout of a statement. Only a store that the application has to refuse is
 * compared by its bytes too.
 */
export const readContent = (dump: StoreDump): StoreDump => {
  const described = withBytesOfRefused(dump);
  const { objects, tables, ...rest } = described;
  if (objects === undefined || tables === undefined) {
    return described;
  }
  const sorted = Object.entries(tables).map(([name, rows]) => {
    const keyed = rows.map((row) => readRow(name, row)).map((row) => ({ key: canonicalJson(row), row }));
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

type Tables = Readonly<Record<string, readonly Row[]>>;

/**
 * Left to chance after an action that publishes twice in one instant: which revision of the report is kept among those
 * that were published at the earliest instant of which any is kept. The latest ones are kept, so that only there does
 * the choice fall between revisions of one instant, and the reference then makes it by their random identifiers.
 */
export const EARLIER_REVISIONS = 'earlier revisions of the report';
const REVISION_TABLE = /^served_/;
const REVISIONS = 'served_report_revisions';
/** What a revision says it holds, by the table that holds it. */
const COUNTED_ROWS = {
  served_report_rows: 'row_count',
  served_session_model_filter_keys: 'filter_key_count',
  served_session_model_segments: 'segment_count',
} as const;

/** The revisions one of which may be there in place of another: never the one that is served. */
const interchangeableOf = (tables: Tables): ReadonlySet<JsonValue | undefined> => {
  const served = tables.served_report_current?.[0]?.revision;
  const earlier = (tables[REVISIONS] ?? []).filter(({ complete, revision }) => complete === 1 && revision !== served);
  const earliest = Math.min(...earlier.map((row) => Number(row.published_at)));
  return new Set(earlier.filter((row) => Number(row.published_at) === earliest).map(({ revision }) => revision));
};

/**
 * The tables with as many revisions as there are and everything in them. Of one that may stand for another, there
 * remain its instants and whether it is whole.
 */
const withoutChoiceOf = (tables: Tables): Tables => {
  const interchangeable = interchangeableOf(tables);
  const rowsOf = (table: string, wanted: JsonValue | undefined) =>
    (tables[table] ?? []).filter(({ revision }) => revision === wanted);
  const reduced = (row: Row): Row => ({
    expires_at: row.expires_at ?? null,
    isWhole: Object.entries(COUNTED_ROWS).every(
      ([table, column]) => rowsOf(table, row.revision).length === row[column],
    ),
    published_at: row.published_at ?? null,
  });
  return Object.fromEntries(
    Object.entries(tables).map(([table, rows]) => {
      if (!REVISION_TABLE.test(table)) {
        return [table, rows];
      }
      const [kept, others] = [
        rows.filter(({ revision }) => !interchangeable.has(revision)),
        rows.filter(({ revision }) => interchangeable.has(revision)),
      ];
      return [table, table === REVISIONS ? [...kept, ...others.map(reduced)] : kept];
    }),
  );
};

/** The tables without what is left to chance: a `table`, one `table.column` of it, or the choice of a revision. */
export const decidedOf = (tables: Tables, undecided: readonly string[]): Tables =>
  Object.fromEntries(
    Object.entries(undecided.includes(EARLIER_REVISIONS) ? withoutChoiceOf(tables) : tables)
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
