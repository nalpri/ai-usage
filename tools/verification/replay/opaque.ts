import { canonicalJson, type JsonValue } from '../digest';

/**
 * The only two spellings of a value drawn at random that may differ between two runs: a UUID, and the digest inside
 * a Session page cursor, which is computed from the random identifier of the revision.
 */
const OPAQUE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|(?<=\bsq1\.)[0-9a-f]{16}(?=\.)/g;

/** `value` with every string, object keys included, rewritten. */
export const mapStrings = (value: JsonValue, rewrite: (text: string) => string): JsonValue => {
  if (typeof value === 'string') {
    return rewrite(value);
  }
  if (Array.isArray(value)) {
    return value.map((entry) => mapStrings(entry, rewrite));
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .map(([key, entry]): [string, JsonValue] => [key, entry])
        .sort(([left], [right]) => (left < right ? -1 : 1))
        .map(([key, entry]) => [rewrite(key), mapStrings(entry, rewrite)]),
    );
  }
  return value;
};

/**
 * Identifiers an implementation draws at random, replaced by their order of appearance. The mapping is one to one
 * over the whole observation: two uses of one identifier stay equal, two identifiers stay different, and a stored
 * reference to a revision no response named keeps a label of its own. An identifier the fixture declares is data.
 */
export const labelOpaqueIdentifiers = (value: JsonValue, declared: ReadonlySet<string>): JsonValue => {
  const labels = new Map<string, string>();
  return mapStrings(value, (text) =>
    text.replaceAll(OPAQUE, (identifier) => {
      if (declared.has(identifier)) {
        return identifier;
      }
      const label = labels.get(identifier) ?? `<id ${labels.size + 1}>`;
      labels.set(identifier, label);
      return label;
    }),
  );
};

export const identifiersIn = (value: JsonValue): ReadonlySet<string> =>
  new Set(canonicalJson(value).match(OPAQUE) ?? []);

/** Rows of a table are a set. Their order must not depend on an identifier drawn at random. */
export const sortRows = (rows: readonly JsonValue[]): JsonValue[] => {
  const keyed = rows.map((row) => ({ key: canonicalJson(row).replaceAll(OPAQUE, '<id>'), row }));
  return keyed.sort((left, right) => (left.key < right.key ? -1 : Number(left.key > right.key))).map(({ row }) => row);
};
