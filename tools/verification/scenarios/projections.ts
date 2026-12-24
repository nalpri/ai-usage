import type { JsonValue } from '../digest';
import { effectsOf, type Observation, recordOf, valueAt } from '../replay/action';

export type Row = Readonly<Record<string, JsonValue>>;

/** The rows of one table after an action that read or changed the store. */
export const rowsOf = (observation: Observation, action: string, table: string): Row[] =>
  (valueAt(recordOf(observation, action).written ?? null, ['tables', table]) ?? []) as unknown as Row[];

/** The list at a path, or an empty one when the path leads to none. */
export const listIn = (value: JsonValue, keys: readonly string[]): Row[] => {
  const found = valueAt(value, keys);
  return (Array.isArray(found) ? found : []) as Row[];
};

/** Chosen fields only. An absent one reads as absent, never as null. */
export const pick = (row: Row, keys: readonly string[]): Row =>
  Object.fromEntries(keys.map((key) => [key, row[key] === undefined ? '<absent>' : row[key]]));

export const effectsOfActions = (observation: Observation, names: readonly string[]): JsonValue =>
  names.map((name) => effectsOf(recordOf(observation, name)));

/** What each procedure call of an action was answered. */
export const answersOf = (observation: Observation, action: string): Row[] => {
  const answers = valueAt(recordOf(observation, action).result, ['answers']);
  // Without a server there is no list: the case then differs, and says so with what it found.
  return (Array.isArray(answers) ? answers : []) as Row[];
};

/** The status and body of every response of an HTTP action. */
export const responsesOf = (
  observation: Observation,
  action: string,
): { readonly body: JsonValue; readonly status: number }[] => {
  const responses = valueAt(recordOf(observation, action).result, ['responses']);
  return (Array.isArray(responses) ? responses : []) as { body: JsonValue; status: number }[];
};
