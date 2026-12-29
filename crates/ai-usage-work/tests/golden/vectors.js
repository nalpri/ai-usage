/** How the programs of this directory write what the TypeScript application makes of their documents. */
import path from 'node:path';

const wellFormed = (_, value) => (typeof value === 'string' ? value.toWellFormed() : value);
const hasHalf = (value) => JSON.stringify(value) !== JSON.stringify(value, wellFormed);

/**
 * The id of a route is a list in JSON, where half of a character is an escape. Rust has another character for each half,
 * there as everywhere, so an id with one is not the same text in both applications.
 */
const withHalvesInIds = (_, value) =>
  typeof value === 'string' && value.startsWith('declared:[')
    ? value.replace(/(?<!\\)\\u(d[89a-f][0-9a-f]{2})/gu, (_escape, unit) =>
        String.fromCharCode(Number.parseInt(unit, 16)),
      )
    : value;

/**
 * A document with its kind before it and what came of it after it.
 *
 * Where the application cuts a text inside of a character it keeps half of it. No text of Rust holds a half: it has
 * U+FFFD there. Such a result is written with U+FFFD and has `true` after it, so that the difference shows and is in no
 * other vector. The halves that a document has itself are told apart on both sides, in it and in what came of it.
 */
const lineOf = (kind, document, result) =>
  hasHalf(document)
    ? JSON.stringify([kind, document, result], withHalvesInIds)
    : JSON.stringify([kind, document, result, ...(hasHalf(result) ? [true] : [])], wellFormed);

/** Each document once, as a program that reads JSON sees it. */
const distinct = (values) => [...new Set(values.map((value) => JSON.stringify(value)))].map((json) => JSON.parse(json));

/** Writes the lists of `documents` into `file` of this directory, or prints them without one. `read` has a function for each kind. */
export const writeVectors = async (documents, read, file) => {
  const lines = [];
  for (const [kind, values] of Object.entries(documents)) {
    for (const value of distinct(values)) {
      lines.push(lineOf(kind, value, await read[kind](value)));
    }
  }
  await Bun.write(file ? path.join(import.meta.dir, file) : Bun.stdout, `[\n${lines.join(',\n')}\n]\n`);
};
