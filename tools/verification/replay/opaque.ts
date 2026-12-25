import { byCodeUnit, canonicalJson, digestJson, type JsonValue } from '../digest';

/**
 * The only two spellings of a value drawn at random that may differ between two runs: a UUID, and the digest inside
 * a Session page cursor, which is computed from the random identifier of the revision.
 */
const OPAQUE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|(?<=\bsq1\.)[0-9a-f]{16}(?=\.)/g;

/** What stands for such a value in an observation. */
export const LABEL = /<id (\d+)>/g;
const LABEL_WIDTH = 9;
/** Enough for an identifier that only a row two references away tells apart. */
const DESCRIPTION_ROUNDS = 3;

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

/** What a text says whichever identifiers were drawn. */
export const textWithoutIdentifiers = (text: string): string => text.replaceAll(OPAQUE, '');

export const identifiersIn = (value: JsonValue): ReadonlySet<string> =>
  new Set(canonicalJson(value).match(OPAQUE) ?? []);

export interface Labeller {
  /**
   * Names the identifiers that appear here for the first time, in an order that does not depend on how they were
   * drawn: by everything that is said of each, over all the tables. Only two that nothing tells apart are left to
   * chance, and exchanging those changes nothing.
   */
  readonly introduce: (tables: Readonly<Record<string, readonly JsonValue[]>>) => void;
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
  const label = (value: JsonValue): JsonValue =>
    mapStrings(value, (text) => text.replaceAll(LABEL, '<literal id $1>').replaceAll(OPAQUE, nameOf));
  // By number, as `<id 10>` comes after `<id 9>`, and one that never appeared after them all.
  const known = (identifier: string): string => {
    const number = labels.get(identifier)?.replace(LABEL, '$1');
    const place = number === undefined ? '~' : number.padStart(LABEL_WIDTH, '0');
    return declared.has(identifier) ? identifier : `<id ${place}>`;
  };
  const introduce = (tables: Readonly<Record<string, readonly JsonValue[]>>): void => {
    const said = Object.entries(tables).flatMap(([table, rows]) =>
      rows.map((row) => {
        const text = `${table} ${canonicalJson(row)}`;
        const met = new Set(text.match(OPAQUE) ?? []);
        return { met: [...met].filter((identifier) => !(declared.has(identifier) || labels.has(identifier))), text };
      }),
    );
    const drawn = said.flatMap(({ met }) => met);
    let descriptions = new Map(drawn.map((identifier): [string, string] => [identifier, '<new>']));
    // Each round tells an identifier apart by what the round before said of those beside it.
    for (let round = 0; round < DESCRIPTION_ROUNDS; round += 1) {
      const lines = new Map([...descriptions.keys()].map((identifier): [string, string[]] => [identifier, []]));
      for (const { met, text } of said) {
        for (const self of met) {
          const describe = (other: string): string =>
            other === self ? '<self>' : (descriptions.get(other) ?? known(other));
          lines.get(self)?.push(text.replaceAll(OPAQUE, describe));
        }
      }
      descriptions = new Map([...lines].map(([identifier, found]) => [identifier, digestJson(found.sort(byCodeUnit))]));
    }
    for (const [identifier] of [...descriptions].sort(([, left], [, right]) => byCodeUnit(left, right))) {
      nameOf(identifier);
    }
  };
  return {
    introduce,
    label,
    labelRows: (rows) =>
      rows
        .map((row) => ({ key: canonicalJson(row).replaceAll(OPAQUE, known), row }))
        .sort((left, right) => byCodeUnit(left.key, right.key))
        .map(({ row }) => label(row)),
  };
};
