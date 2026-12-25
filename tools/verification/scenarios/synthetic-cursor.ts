import type { JsonValue } from '../digest';
import type { Fixture } from '../sandbox/fixture';
import { databaseFile, databaseOf, insert } from './synthetic-database';

/** Where Cursor keeps its conversations, on this platform and on another one. */
export const STATE = '.config/Cursor/User/globalStorage/state.vscdb';
export const STATE_ELSEWHERE = 'Library/Application Support/Cursor/User/globalStorage/state.vscdb';
/** A directory for each folder that was opened. */
export const WORKSPACES = '.config/Cursor/User/workspaceStorage';

export const STATE_TABLES = `CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);
CREATE TABLE cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);`;

type Json = Readonly<Record<string, JsonValue>>;
/** A text is kept as it is, damaged or not, and bytes stay bytes. */
const keep = (table: string, key: string, value: Json | string | Uint8Array): string =>
  value instanceof Uint8Array
    ? `INSERT INTO ${table} (key, value) VALUES ('${key}', X'${Buffer.from(value).toString('hex')}');`
    : insert(table, { key, value: typeof value === 'string' ? value : JSON.stringify(value) });
/** Cursor's columns take bytes as well as a text. */
export const asBytes = (value: Json): Uint8Array => new TextEncoder().encode(JSON.stringify(value));

/** What Cursor knows of a conversation as a whole. */
export const conversation = (id: string, about: Json | string | Uint8Array): string =>
  keep('cursorDiskKV', `composerData:${id}`, about);

/** One message of a conversation: `1` is written by a person and `2` by a model. */
export const message = (id: string, name: string, content: Json | string | Uint8Array): string =>
  keep('cursorDiskKV', `bubbleId:${id}:${name}`, content);
export const question = (id: string, name: string, text: string): string => message(id, name, { type: 1, text });

/** What Cursor keeps for itself, whoever is signed in among it. */
export const setting = (key: string, value: string): string => keep('ItemTable', key, value);

export interface CursorUse {
  readonly cached?: JsonValue;
  readonly input: JsonValue;
  readonly kept?: JsonValue;
  readonly output?: JsonValue;
  readonly text?: string;
}
export const answer = (
  id: string,
  name: string,
  { cached = 0, input, kept = 0, output = 0, text = 'So be it' }: CursorUse,
): string =>
  message(id, name, {
    text,
    type: 2,
    tokenCount: { cacheReadTokens: cached, cacheWriteTokens: kept, inputTokens: input, outputTokens: output },
  });

/** A folder that was opened, and in which nothing was asked. */
export const workspaceWithoutDatabase = (
  workspace: string,
  description: Json | string,
  modifiedAt: string,
): Fixture['files'] => ({
  [`${WORKSPACES}/${workspace}/workspace.json`]: {
    content: typeof description === 'string' ? description : JSON.stringify(description),
    modifiedAt,
  },
});
export const workspaceDatabase = (
  workspace: string,
  content: string | Uint8Array,
  modifiedAt: string,
): Fixture['files'] =>
  databaseFile(
    `${WORKSPACES}/${workspace}/state.vscdb`,
    typeof content === 'string' ? databaseOf(content) : content,
    modifiedAt,
  );

/** What Cursor knows of the conversations that were held in a folder. */
export const composersOf = (known: Json | Uint8Array): string => keep('ItemTable', 'composer.composerData', known);

/** Which conversations belong to a folder that was opened. */
export const conversationsOf = (
  workspace: string,
  ids: readonly string[],
  modifiedAt: string,
  { areBytes = false } = {},
): Fixture['files'] => {
  const composers = { allComposers: ids.map((composerId) => ({ composerId, type: 'head' })) };
  const known = composersOf(areBytes ? asBytes(composers) : composers);
  return workspaceDatabase(workspace, `${STATE_TABLES} ${known}`, modifiedAt);
};

export const workspaceOf = (
  workspace: string,
  description: Json | string,
  ids: readonly string[],
  modifiedAt: string,
): Fixture['files'] => ({
  ...workspaceWithoutDatabase(workspace, description, modifiedAt),
  ...conversationsOf(workspace, ids, modifiedAt),
});
