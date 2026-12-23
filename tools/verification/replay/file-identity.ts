import path from 'node:path';
import type { JsonValue } from '../digest';
import { INNER } from '../sandbox/environment';
import type { CapturedTree } from '../sandbox/world';
import type { Places } from './adapter';
import { labelPlaces } from './places';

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
