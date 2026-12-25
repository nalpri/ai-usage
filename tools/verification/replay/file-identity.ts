import path from 'node:path';
import { canonicalJson, type JsonValue } from '../digest';
import { INNER } from '../sandbox/environment';
import type { CapturedTree } from '../sandbox/world';
import type { Places } from './adapter';
import { labelPlaces } from './places';
import type { StoreDump } from './store-content';

/** How the host tells files apart: a device and a number on it, which no two files hold at one time. */
export type FileIdentities = CapturedTree['identities'];

/** What a pair of numbers in a row stood for when the row was written. */
interface Pointed {
  /** Its path, unless no file had these numbers. */
  readonly file: string | undefined;
  /** Which one it was of the files that went from this path, once something else is there, or nothing. */
  readonly gone: number | undefined;
  /** The numbers of the host. */
  readonly numbers: string;
}

const isObject = (value: JsonValue): value is { readonly [key: string]: JsonValue } =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** How the numbers of a file stand in a row, or in an answer. */
type Spelling = 'number' | 'string';

/**
 * The numbers of the file that `value` points to. One past 2^53 is not read as a number, and no host gave one yet. An
 * answer has the path beside them, which tells them from two texts that a person gave these names.
 */
const numbersIn = (value: { readonly [key: string]: JsonValue }, spelling: Spelling): string | undefined => {
  const isPointer = spelling === 'number' || typeof value.canonicalPath === 'string';
  return isPointer && typeof value.dev === spelling && typeof value.ino === spelling
    ? `${value.dev}:${value.ino}`
    : undefined;
};

/**
 * `value` with the file that a `dev` and an `ino` side by side point to, instead of the two numbers. The host gives
 * them, so they differ in every run. A pair that points to no known file stays as it is, and so does one that is spelled
 * otherwise.
 */
const nameFiles = (
  value: JsonValue,
  spelling: Spelling,
  nameOf: (numbers: string) => string | undefined,
): JsonValue => {
  if (Array.isArray(value)) {
    return value.map((entry) => nameFiles(entry, spelling, nameOf));
  }
  if (!isObject(value)) {
    return value;
  }
  const entries = Object.entries(value).map(([key, entry]) => [key, nameFiles(entry, spelling, nameOf)]);
  const numbers = numbersIn(value, spelling);
  const name = numbers === undefined ? undefined : nameOf(numbers);
  return { ...Object.fromEntries(entries), ...(name === undefined ? {} : { dev: '<device>', ino: name }) };
};

export interface StoredFiles {
  /** Names the files that an answer points to, which are there once it is given. It spells their numbers as texts. */
  readonly answered: (answer: JsonValue) => JsonValue;
  /** Names the files that the rows of a store point to. */
  readonly named: (content: StoreDump) => StoreDump;
  /** Tells which files there are now, each time one may have come or gone. */
  readonly seen: (identities: FileIdentities) => void;
}

/**
 * The files that the rows of a store point to, from one look at it to the next. The host gives the number of a file
 * that is gone to the next new one, or to none, as it happens. So a row that is the same as before points to what it
 * pointed to then, and is told apart from a row that points to what is at that path now, or was there at another time.
 *
 * A row is the same when its whole text is. One that keeps its pair while something else of it changes is looked up
 * among the files of now: the reference writes the pair anew each time it writes such a row. A file that was moved is
 * gone from its path, since it cannot be told from a new one that was given its numbers.
 */
export const storedFiles = (places: Places): StoredFiles => {
  let present: FileIdentities = new Map();
  /** How many files went from a path. */
  const gone = new Map<string, number>();
  /** By the text of a row, and once for each row with that text. */
  let earlier: ReadonlyMap<string, readonly (readonly Pointed[])[]> = new Map();
  const placeOf = (file: string): JsonValue => labelPlaces(path.posix.join(INNER.work, file), places);
  const namedRow = (row: JsonValue, before: readonly Pointed[]) => {
    const pointed: Pointed[] = [];
    const named = nameFiles(row, 'number', (numbers) => {
      const now: Pointed = { file: present.get(numbers), gone: undefined, numbers };
      const known = before.find((one) => one.numbers === numbers) ?? now;
      pointed.push(known);
      if (known.file === undefined) {
        return;
      }
      const place = placeOf(known.file);
      return known.gone === undefined ? `<file ${place}>` : `<file ${known.gone} that was ${place}>`;
    });
    return { named, pointed };
  };
  return {
    answered: (answer) =>
      nameFiles(answer, 'string', (numbers) => {
        const file = present.get(numbers);
        return file === undefined ? undefined : `<file ${placeOf(file)}>`;
      }),
    named: (content) => {
      if (content.tables === undefined) {
        return content;
      }
      const latest = new Map<string, (readonly Pointed[])[]>();
      const tables = Object.entries(content.tables).map(([table, rows]) => {
        const told = rows.map((row) => {
          const key = `${table} ${canonicalJson(row)}`;
          const same = latest.get(key) ?? [];
          const { named, pointed } = namedRow(row, earlier.get(key)?.[same.length] ?? []);
          latest.set(key, [...same, pointed]);
          return named;
        });
        return [table, told];
      });
      earlier = latest;
      return { ...content, tables: Object.fromEntries(tables) };
    },
    seen: (identities) => {
      const left = [...present].filter(([numbers, file]) => identities.get(numbers) !== file);
      for (const [, file] of left) {
        gone.set(file, (gone.get(file) ?? 0) + 1);
      }
      const leaving = new Map(left);
      present = identities;
      const now = (one: Pointed): Pointed =>
        one.gone === undefined && one.file !== undefined && leaving.get(one.numbers) === one.file
          ? { ...one, gone: gone.get(one.file) }
          : one;
      earlier = new Map([...earlier].map(([key, rows]) => [key, rows.map((pointed) => pointed.map(now))]));
    },
  };
};
