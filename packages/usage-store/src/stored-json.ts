import { UsageStoreError } from './errors';

/**
 * One decoder for JSON held in a durable usage-store fact column, with a named policy per column.
 * Text that does not parse is a failed decode, never the same as SQL `NULL`.
 *
 * Policies, chosen by the caller:
 * - skip-and-count: branch on `ok` and count the refused record in the caller's existing counter;
 * - refuse the record: return the record decoder's invalid value (`null`) on `ok === false`;
 * - degrade a field: keep the record and mark the field visibly incomplete;
 * - fail-read: `storedJsonOrFail` throws a typed `corrupt` that names the column, never its value.
 *
 * Excluded on purpose, each keeps its own `JSON.parse`:
 * - JSON built in memory as map keys (`executor-observation-store.ts`, `executor-observation-schema.ts`);
 * - the client cursor in `work-thread-reads.ts`, an input already validated as such;
 * - the legacy row rewrites inside `migration.ts`;
 * - SQL-produced JSON from `json_extract` in `work-thread-branches.ts`, guarded by `json_array_length`;
 * - served-revision projection content (`served-report-store.ts`, `focused-report-query-sqlite.ts`,
 *   `session-query-sqlite.ts`): derived, validated at publication, already failing typed `corrupt`, and on
 *   hot paths of up to 50,001 rows;
 * - the backup manifest read in `backup.ts`, a file beside the store rather than a store column.
 */
export type StoredJsonFailure = 'unparseable' | 'invalid';

export type StoredJson<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly column: string; readonly failure: StoredJsonFailure; readonly ok: false };

/**
 * Decodes one stored column. `parse` returns `null` for a value of the wrong shape (`invalid`); text that is not
 * JSON is `unparseable`; a value that is not text at all is `invalid`.
 */
export const decodeStoredJson = <T>(
  column: string,
  text: unknown,
  parse: (value: unknown) => T | null,
): StoredJson<T> => {
  if (typeof text !== 'string') {
    return { column, failure: 'invalid', ok: false };
  }
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    return { column, failure: 'unparseable', ok: false };
  }
  const parsed = parse(value);
  return parsed === null ? { column, failure: 'invalid', ok: false } : { ok: true, value: parsed };
};

/**
 * The parse step for a column whose shape the record decoder checks afterwards. JSON `null` text decodes as
 * `invalid`: writers store SQL `NULL` for an absent value, never the text `null`.
 */
export const anyJsonValue = (value: unknown): unknown => value;

/** Policy fail-read: throws UsageStoreError reason 'corrupt' naming the column (never the value). */
export const storedJsonOrFail = <T>(decoded: StoredJson<T>, operation: string): T => {
  if (decoded.ok) {
    return decoded.value;
  }
  throw new UsageStoreError({
    message: `${operation}: stored JSON column ${decoded.column} is ${decoded.failure}`,
    operation,
    reason: 'corrupt',
  });
};

/**
 * Policy refuse-the-record, around a record decoder that fail-reads its columns: a column that throws the typed
 * `corrupt` reads as the refused record (`null`), as a value of the wrong shape does. Every other failure propagates.
 */
export const refusedWhenCorrupt = <T>(decode: () => T | null): T | null => {
  try {
    return decode();
  } catch (cause) {
    if (cause instanceof UsageStoreError && cause.reason === 'corrupt') {
      return null;
    }
    throw cause;
  }
};

/** Policy nullable: SQL NULL reads as null; corrupt text is a failed decode, never null. */
export const decodeNullableStoredJson = <T>(
  column: string,
  text: unknown,
  parse: (value: unknown) => T | null,
): StoredJson<T | null> => (text === null ? { ok: true, value: null } : decodeStoredJson(column, text, parse));
