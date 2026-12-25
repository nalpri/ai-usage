import path from 'node:path';
import { canonicalJson, type JsonValue } from '../digest';
import { INNER } from '../sandbox/environment';
import type { CapturedTree } from '../sandbox/world';
import type { Places } from './adapter';
import { labelPlaces } from './places';
import type { StoreDump } from './store-content';

/** How the host tells files apart: a device and a number on it, which no two files hold at one time. */
export type FileIdentities = CapturedTree['identities'];

const isObject = (value: JsonValue): value is { readonly [key: string]: JsonValue } =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * `value` with the file that a `dev` and an `ino` side by side point to, instead of the two numbers. The host gives
 * them, so they differ in every run. A pair that points to no file of the sandbox stays as it is, and so do two texts.
 */
export const nameFileIdentities = (value: JsonValue, identities: FileIdentities, places: Places): JsonValue => {
  if (Array.isArray(value)) {
    return value.map((entry) => nameFileIdentities(entry, identities, places));
  }
  if (!isObject(value)) {
    return value;
  }
  const entries = Object.entries(value).map(([key, entry]) => [key, nameFileIdentities(entry, identities, places)]);
  const areNumbers = typeof value.dev === 'number' && typeof value.ino === 'number';
  const file = areNumbers ? identities.get(`${value.dev}:${value.ino}`) : undefined;
  const named =
    file === undefined
      ? {}
      : { dev: '<device>', ino: `<file ${labelPlaces(path.posix.join(INNER.work, file), places)}>` };
  return { ...Object.fromEntries(entries), ...named };
};

/**
 * Names the files that the rows of a store point to, at one look after the other. A row that is the same as before
 * keeps its names: its file may be gone, and the host gives the number of such a one to the next new file.
 */
export const namesOfStoredFiles = (places: Places) => {
  let earlier: ReadonlyMap<string, JsonValue> = new Map();
  return (content: StoreDump, identities: FileIdentities): StoreDump => {
    if (content.tables === undefined) {
      return content;
    }
    const latest = new Map<string, JsonValue>();
    const named = Object.entries(content.tables).map(([table, rows]) => {
      const told = rows.map((row) => {
        const key = `${table} ${canonicalJson(row)}`;
        const name = earlier.get(key) ?? nameFileIdentities(row, identities, places);
        latest.set(key, name);
        return name;
      });
      return [table, told];
    });
    earlier = latest;
    return { ...content, tables: Object.fromEntries(named) };
  };
};
