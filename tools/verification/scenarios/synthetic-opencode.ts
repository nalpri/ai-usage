import { Database } from 'bun:sqlite';
import type { JsonValue } from '../digest';
import type { Fixture } from '../sandbox/fixture';

/** The two databases of OpenCode: the one of its daily releases, and the one of its stable releases. */
export const LIVE = '.local/share/opencode/opencode.db';
export const STABLE = '.local/share/opencode/opencode-stable.db';

const SESSION_COLUMNS =
  'id TEXT PRIMARY KEY, parent_id TEXT, title TEXT, directory TEXT, summary_additions INTEGER, summary_deletions INTEGER';

/** A layout has the messages with their parts apart, and the later one has records with a type. */
export const FIRST_TABLES = `CREATE TABLE session (${SESSION_COLUMNS});
CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT);`;
export const LATER_TABLES = `CREATE TABLE session_v2 (${SESSION_COLUMNS});
CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, time_created INTEGER, data TEXT);`;

const quoted = (value: string | null): string => (value === null ? 'NULL' : `'${value.replaceAll("'", "''")}'`);

export interface OpenCodeCall {
  /** What OpenCode says that it cost. Left out, it does not say. */
  readonly cost?: number;
  readonly input: number;
  readonly model?: string;
  readonly output: number;
  readonly provider?: string;
  readonly read?: number;
  /** How many tools the answer used. */
  readonly tools?: number;
}

interface Session {
  readonly directory: string;
  readonly id: string;
  readonly parent?: string;
  readonly title: string;
}

/** A Session in one of the two layouts, and what is said in it from one minute to the next. */
export interface OpenCodeLayout {
  /** What a person asks. */
  readonly asked: (session: string, at: string) => string;
  readonly call: (session: string, at: string, call: OpenCodeCall) => string;
  readonly record: (session: string, at: string, type: string, call: OpenCodeCall) => string;
  readonly session: (session: Session) => string;
}

const saidOf = (at: string, { cost, input, output, read = 0 }: OpenCodeCall) => {
  const created = Date.parse(at);
  return {
    ...(cost === undefined ? {} : { cost }),
    time: { completed: created + 5000, created },
    tokens: { cache: { read, write: 0 }, input, output, reasoning: 0 },
  };
};

const named = ({ model = 'claude-sonnet-4-5', provider = 'anthropic' }: OpenCodeCall) => ({ model, provider });

const TOOL = { name: 'read', state: { status: 'completed' }, tool: 'read', type: 'tool' };
const toolsOf = ({ tools = 0 }: OpenCodeCall) => Array.from({ length: tools }, () => TOOL);

const sessionIn =
  (table: string) =>
  ({ directory, id, parent, title }: Session): string =>
    `INSERT INTO ${table} VALUES (${[id, parent ?? null, title, directory].map(quoted).join(', ')}, 3, 1);`;

/** A record is named after its Session and its instant, so that the same one is itself in any database. */
const nameOf = (session: string, at: string): string => `msg_${session}_${Date.parse(at)}`;

const firstMessage = (session: string, at: string, data: JsonValue): string => {
  const values = [quoted(nameOf(session, at)), quoted(session), Date.parse(at), quoted(JSON.stringify(data))];
  return `INSERT INTO message VALUES (${values.join(', ')});`;
};

const firstPart = (session: string, at: string, part: JsonValue, index: number): string => {
  const message = nameOf(session, at);
  const ids = [`${message}_${index}`, message, session].map(quoted).join(', ');
  return `INSERT INTO part VALUES (${ids}, ${Date.parse(at)}, ${quoted(JSON.stringify(part))});`;
};

const firstRecord: OpenCodeLayout['record'] = (session, at, role, call) => {
  const { model, provider } = named(call);
  const parts = toolsOf(call).map((tool, index) => firstPart(session, at, tool, index));
  return [
    firstMessage(session, at, { ...saidOf(at, call), modelID: model, providerID: provider, role }),
    ...parts,
  ].join('\n');
};

export const FIRST_LAYOUT: OpenCodeLayout = {
  asked: (session, at) =>
    [firstMessage(session, at, { role: 'user' }), firstPart(session, at, { text: 'Go on', type: 'text' }, 0)].join(
      '\n',
    ),
  call: (session, at, call) => firstRecord(session, at, 'assistant', call),
  record: firstRecord,
  session: sessionIn('session'),
};

const laterMessage = (session: string, at: string, type: string, data: JsonValue): string => {
  const values = [...[nameOf(session, at), session, type].map(quoted), Date.parse(at), quoted(JSON.stringify(data))];
  return `INSERT INTO session_message VALUES (${values.join(', ')});`;
};

const laterRecord: OpenCodeLayout['record'] = (session, at, type, call) => {
  const { model, provider } = named(call);
  const said = { ...saidOf(at, call), content: toolsOf(call), model: { id: model, providerID: provider } };
  return laterMessage(session, at, type, said);
};

export const LATER_LAYOUT: OpenCodeLayout = {
  asked: (session, at) => laterMessage(session, at, 'user', { text: 'Go on' }),
  call: (session, at, call) => laterRecord(session, at, 'assistant', call),
  record: laterRecord,
  session: sessionIn('session_v2'),
};

/** A database that nobody has open, and that never had a log. */
export const databaseOf = (statements: string): Uint8Array => {
  const database = new Database(':memory:');
  database.exec(statements);
  const bytes = database.serialize();
  database.close();
  return bytes;
};

export const databaseFile = (file: string, bytes: Uint8Array, modifiedAt: string): Fixture['files'] => ({
  [file]: { content: Buffer.from(bytes).toString('base64'), encoding: 'base64', modifiedAt },
});
