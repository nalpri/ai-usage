/** How the programs of this directory write what the TypeScript application makes of their documents. */
import path from 'node:path';

const wellFormed = (_, value) => (typeof value === 'string' ? value.toWellFormed() : value);

/**
 * A document with its kind before it and what came of it after it.
 *
 * Where the application cuts a text inside of a character it keeps half of it. No text of Rust holds a half: it has
 * U+FFFD there. Such a result is written with U+FFFD and has `true` after it, so that the difference shows and is in no
 * other vector. A document has to be the same text on both sides, so none may hold a half or U+FFFD.
 */
const lineOf = (kind, document, result) => {
  const json = JSON.stringify(document);
  if (json !== JSON.stringify(document, wellFormed) || json.includes('\ufffd')) {
    throw new Error(`Rust reads another text in this ${kind}: ${json}`);
  }
  const isCut = JSON.stringify(result) !== JSON.stringify(result, wellFormed);
  return JSON.stringify([kind, document, result, ...(isCut ? [true] : [])], wellFormed);
};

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
