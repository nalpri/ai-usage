import { Database } from 'bun:sqlite';
import type { JsonValue } from '../digest';
import type { Fixture } from '../sandbox/fixture';

/** The two databases of OpenCode: the one of its daily releases, and the one of its stable releases. */
export const LIVE = '.local/share/opencode/opencode.db';
export const STABLE = '.local/share/opencode/opencode-stable.db';

/** A layout has the messages with their parts apart, and the later one has records with a type and parts within them. */
export const FIRST_TABLES = `CREATE TABLE session (
  id TEXT PRIMARY KEY, parent_id TEXT, title TEXT, directory TEXT, summary_additions INTEGER, summary_deletions INTEGER,
  time_created INTEGER, time_updated INTEGER
);
CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT);`;
export const LATER_TABLES = `CREATE TABLE session_v2 (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, parent_id TEXT, slug TEXT NOT NULL, directory TEXT NOT NULL,
  title TEXT, version TEXT NOT NULL, summary_additions INTEGER, summary_deletions INTEGER, model TEXT,
  time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL
);
CREATE TABLE session_message (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL,
  time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL
);
CREATE TABLE session_part (
  message_id TEXT NOT NULL, session_id TEXT NOT NULL, ordinal INTEGER NOT NULL, type TEXT NOT NULL, call_id TEXT,
  time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (message_id, ordinal)
);`;

const literal = (value: number | string | null): string =>
  typeof value === 'string' ? `'${value.replaceAll("'", "''")}'` : String(value);

const insert = (table: string, row: Readonly<Record<string, number | string | null>>): string =>
  `INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.values(row).map(literal).join(', ')});`;

/** What is left out here is not said in the database either. An answer that failed counts no tokens at all. */
export interface OpenCodeCall {
  /** What OpenCode says that it cost. */
  readonly cost?: number;
  readonly input?: number;
  readonly model?: string;
  readonly output?: number;
  readonly provider?: string;
  readonly read?: number;
  readonly reasoning?: number;
  /** How long the answer took, or `null` for one that has not ended. */
  readonly seconds?: number | null;
  /** How many tools the answer used. */
  readonly tools?: number;
  readonly write?: number;
}

interface Session {
  readonly at: string;
  readonly directory: string;
  readonly id: string;
  /** Whether OpenCode counted the lines that changed. */
  readonly isMeasured: boolean;
  readonly parent?: string;
  readonly title: string;
}

/** A Session in one of the two layouts, and what is said in it from one minute to the next. */
export interface OpenCodeLayout {
  /** What a person asks. */
  readonly asked: (session: string, at: string) => string;
  readonly call: (session: string, at: string, call: OpenCodeCall) => string;
  /** A record that ends in the middle of what it says. */
  readonly cut: (session: string, at: string) => string;
  /** What OpenCode says itself where a person would ask. */
  readonly prompted: (session: string, at: string) => string;
  readonly record: (session: string, at: string, type: string, call: OpenCodeCall) => string;
  readonly session: (session: Session) => string;
}

/** JSON leaves out what is undefined. */
const saidOf = (at: string, { cost, input, output, read, reasoning, seconds = 5, write }: OpenCodeCall) => {
  const created = Date.parse(at);
  const cache = read === undefined && write === undefined ? undefined : { read, write };
  return {
    cost,
    time: { completed: seconds === null ? undefined : created + seconds * 1000, created },
    tokens: input === undefined ? undefined : { cache, input, output, reasoning },
  };
};

const named = ({ model = 'claude-sonnet-4-5', provider = 'anthropic' }: OpenCodeCall) => ({ model, provider });

/** The layouts name the tool in fields of their own. */
const FIRST_TOOL = { state: { status: 'completed' }, tool: 'read', type: 'tool' };
const LATER_TOOL = { name: 'read', state: { status: 'completed' }, type: 'tool' };
const times = <Tool>({ tools = 0 }: OpenCodeCall, tool: Tool): Tool[] => Array.from({ length: tools }, () => tool);

const CUT = '{"role":"assistant","tokens":{"inp';

/** What both layouts say of a Session. */
const sessionOf = ({ at, directory, id, isMeasured, parent, title }: Session) => ({
  directory,
  id,
  parent_id: parent ?? null,
  summary_additions: isMeasured ? 3 : null,
  summary_deletions: isMeasured ? 1 : null,
  time_created: Date.parse(at),
  time_updated: Date.parse(at),
  title,
});

/** A record is named after its Session and its instant, so that the same one is itself in any database. */
const nameOf = (session: string, at: string): string => `msg_${session}_${Date.parse(at)}`;

const firstMessage = (session: string, at: string, data: string): string =>
  insert('message', { data, id: nameOf(session, at), session_id: session, time_created: Date.parse(at) });

const firstPart = (session: string, at: string, part: JsonValue, index: number): string =>
  insert('part', {
    data: JSON.stringify(part),
    id: `${nameOf(session, at)}_${index}`,
    message_id: nameOf(session, at),
    session_id: session,
    time_created: Date.parse(at),
  });

const firstQuestion = (session: string, at: string, part: { readonly synthetic?: true }): string =>
  [
    firstMessage(session, at, JSON.stringify({ role: 'user' })),
    firstPart(session, at, { ...part, text: 'Go on', type: 'text' }, 0),
  ].join('\n');

const firstRecord: OpenCodeLayout['record'] = (session, at, role, call) => {
  const { model, provider } = named(call);
  return [
    firstMessage(session, at, JSON.stringify({ ...saidOf(at, call), modelID: model, providerID: provider, role })),
    ...times(call, FIRST_TOOL).map((tool, index) => firstPart(session, at, tool, index)),
  ].join('\n');
};

export const FIRST_LAYOUT: OpenCodeLayout = {
  asked: (session, at) => firstQuestion(session, at, {}),
  call: (session, at, call) => firstRecord(session, at, 'assistant', call),
  cut: (session, at) => firstMessage(session, at, CUT),
  prompted: (session, at) => firstQuestion(session, at, { synthetic: true }),
  record: firstRecord,
  session: (session) => insert('session', sessionOf(session)),
};

const laterMessage = (session: string, at: string, type: string, data: string): string => {
  const time = Date.parse(at);
  const id = nameOf(session, at);
  return insert('session_message', {
    data,
    id,
    seq: time,
    session_id: session,
    time_created: time,
    time_updated: time,
    type,
  });
};

const laterRecord: OpenCodeLayout['record'] = (session, at, type, call) => {
  const { model, provider } = named(call);
  const content = [{ text: 'Done', type: 'text' }, ...times(call, LATER_TOOL)];
  const said = { ...saidOf(at, call), content, model: { id: model, providerID: provider } };
  return laterMessage(session, at, type, JSON.stringify(said));
};

const GO_ON = JSON.stringify({ text: 'Go on' });

export const LATER_LAYOUT: OpenCodeLayout = {
  asked: (session, at) => laterMessage(session, at, 'user', GO_ON),
  call: (session, at, call) => laterRecord(session, at, 'assistant', call),
  cut: (session, at) => laterMessage(session, at, 'assistant', CUT),
  prompted: (session, at) => laterMessage(session, at, 'synthetic', GO_ON),
  record: laterRecord,
  session: (session) =>
    insert('session_v2', { ...sessionOf(session), project_id: 'project', slug: `slug-${session.id}`, version: '1' }),
};

/** What the migration leaves where a summary was made before. No model was asked for it. */
export const summaryMark = (session: string, at: string): string => laterMessage(session, at, 'compaction', '{}');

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
