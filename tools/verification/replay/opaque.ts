import { byCodeUnit, canonicalJson, type JsonValue } from '../digest';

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
        .sort(([left], [right]) => byCodeUnit(left, right))
        .map(([key, entry]) => [rewrite(key), mapStrings(entry, rewrite)]),
    );
  }
  return value;
};

export const identifiersIn = (value: JsonValue): ReadonlySet<string> =>
  new Set(canonicalJson(value).match(OPAQUE) ?? []);

export interface Labeller {
  readonly label: (value: JsonValue) => JsonValue;
  /**
   * The rows of a table, which are a set. They are ordered by what is known of them: an identifier that appeared
   * before by its label, and one that never did by nothing at all.
   */
  readonly labelRows: (rows: readonly JsonValue[]) => JsonValue[];
}

/**
 * Identifiers an implementation draws at random, replaced by their order of appearance. The mapping is one to one
 * over everything one labeller sees: two uses of one identifier stay equal, two identifiers stay different, and a
 * stored reference to a revision no response named keeps a label of its own. An identifier the scenario chose is data.
 */
export const createLabeller = (declared: ReadonlySet<string>): Labeller => {
  const labels = new Map<string, string>();
  const nameOf = (identifier: string): string => {
    if (declared.has(identifier)) {
      return identifier;
    }
    const label = labels.get(identifier) ?? `<id ${labels.size + 1}>`;
    labels.set(identifier, label);
    return label;
  };
  const label = (value: JsonValue): JsonValue => mapStrings(value, (text) => text.replaceAll(OPAQUE, nameOf));
  const known = (identifier: string): string =>
    declared.has(identifier) ? identifier : (labels.get(identifier) ?? '<id>');
  return {
    label,
    labelRows: (rows) =>
      rows
        .map((row) => ({ key: canonicalJson(row).replaceAll(OPAQUE, known), row }))
        .sort((left, right) => byCodeUnit(left.key, right.key))
        .map(({ row }) => label(row)),
  };
};
