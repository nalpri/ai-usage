import path from 'node:path';
import { canonicalJson, type JsonValue } from '../digest';
import { INNER } from '../sandbox/environment';
import type { CapturedTree } from '../sandbox/world';
import type { Places } from './adapter';
import { labelPlaces } from './places';
import type { StoreDump } from './store-content';

/** How the host tells files apart: a device and a number on it, which no two files hold at one time. */
export type FileIdentities = CapturedTree['identities'];

/** A file by its path, and whether it is gone: something else is at its path since, or nothing. */
interface Pointed {
  readonly file: string;
  readonly isGone: boolean;
  /** The numbers of the host. */
  readonly numbers: string;
}

const isObject = (value: JsonValue): value is { readonly [key: string]: JsonValue } =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The numbers of the file that `value` points to. One past 2^53 is not read as a number, and no host gave one yet. */
const numbersIn = (value: { readonly [key: string]: JsonValue }): string | undefined =>
  typeof value.dev === 'number' && typeof value.ino === 'number' ? `${value.dev}:${value.ino}` : undefined;

/**
 * `value` with the file that a `dev` and an `ino` side by side point to, instead of the two numbers. The host gives
 * them, so they differ in every run. A pair that points to no known file stays as it is, and so do two texts.
 */
const nameFiles = (value: JsonValue, nameOf: (numbers: string) => string | undefined): JsonValue => {
  if (Array.isArray(value)) {
    return value.map((entry) => nameFiles(entry, nameOf));
  }
  if (!isObject(value)) {
    return value;
  }
  const entries = Object.entries(value).map(([key, entry]) => [key, nameFiles(entry, nameOf)]);
  const numbers = numbersIn(value);
  const name = numbers === undefined ? undefined : nameOf(numbers);
  return { ...Object.fromEntries(entries), ...(name === undefined ? {} : { dev: '<device>', ino: name }) };
};

export interface StoredFiles {
  /** Names the files that the rows of a store point to. */
  readonly named: (content: StoreDump) => StoreDump;
  /** Tells which files there are now, each time one may have come or gone. */
  readonly seen: (identities: FileIdentities) => void;
}

/**
 * The files that the rows of a store point to, from one look at it to the next. The host gives the number of a file
 * that is gone to the next new one, or to none, as it happens. So a row that is the same as before points to the file
 * that it pointed to then, and is told apart from a row that points to what is at that path now.
 */
export const storedFiles = (places: Places): StoredFiles => {
  let present: FileIdentities = new Map();
  /** By the text of a row, and once for each row with that text. */
  let earlier: ReadonlyMap<string, readonly (readonly Pointed[])[]> = new Map();
  const namedRow = (row: JsonValue, before: readonly Pointed[]) => {
    const pointed: Pointed[] = [];
    const named = nameFiles(row, (numbers) => {
      const file = present.get(numbers);
      const known =
        before.find((one) => one.numbers === numbers) ??
        (file === undefined ? undefined : { file, isGone: false, numbers });
      if (known === undefined) {
        return;
      }
      pointed.push(known);
      const place = labelPlaces(path.posix.join(INNER.work, known.file), places);
      return known.isGone ? `<file that was ${place}>` : `<file ${place}>`;
    });
    return { named, pointed };
  };
  return {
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
      present = identities;
      const now = (one: Pointed): Pointed => ({
        ...one,
        isGone: one.isGone || identities.get(one.numbers) !== one.file,
      });
      earlier = new Map([...earlier].map(([key, rows]) => [key, rows.map((pointed) => pointed.map(now))]));
    },
  };
};
