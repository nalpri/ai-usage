import type { JsonValue } from '../digest';
import { type Observation, recordOf, valueAt } from '../replay/action';
import { isPrivateFile } from '../replay/files';
import { pick, type Row, rowsOf } from './projections';
import { engineRequest } from './synthetic';

/** One engine command in a process of its own. */
export const asking = (sequence: number, command: JsonValue) =>
  ({ kind: 'engine-once', request: engineRequest(sequence, command) }) as const;

/** `null` asks for the histories of every harness, but for those of Cursor, which are read when somebody names them. */
export const collecting = (sequence: number, harness: string | null, { includeCursor = false } = {}) =>
  asking(sequence, { command: 'collect-fresh-report', harness, includeCursor });

/** The operator lets a source be read, or no longer. */
export const allowing = (sequence: number, sourceId: string, enabled: boolean) =>
  asking(sequence, { command: 'set-source-enabled', enabled, sourceId });

/** Where an engine command tells of the sources: a collection of those it read, and any command of all of them. */
const READ_SOURCES = ['stdout', 'completion', 'output', 'sources'];
export const ALL_SOURCES = ['stdout', 'status', 'sourceControl', 'sources'];

const sourceIn = (
  observation: Observation,
  action: string,
  sourceId: string,
  told: readonly string[] = READ_SOURCES,
): JsonValue => {
  const sources = valueAt(recordOf(observation, action).result, told);
  return (Array.isArray(sources) ? sources : []).find((source) => valueAt(source, ['id']) === sourceId) ?? null;
};

/** What a collection says of a source: whether it was read, how, and how many Sessions it held. */
export const sourceStateIn = (
  observation: Observation,
  action: string,
  sourceId: string,
  toldAt?: readonly string[],
): Row => {
  const source = sourceIn(observation, action, sourceId, toldAt);
  const told = (...keys: string[]): JsonValue => valueAt(source, keys) ?? '<absent>';
  return {
    availability: told('availability'),
    outcome: told('lastOutcome'),
    reason: told('reason', 'code'),
    sessions: told('outputCount'),
  };
};

/** The sentence with which any command says why a source cannot be read. */
export const reasonIn = (observation: Observation, action: string, sourceId: string): JsonValue =>
  valueAt(sourceIn(observation, action, sourceId, ALL_SOURCES), ['reason', 'message']) ?? null;

const FIRST_NUMBER = /\d+/;

/** What a collection says it left out of a source, in the order it says it, and how many times. */
export const warningsIn = (
  observation: Observation,
  action: string,
  sourceId: string,
  toldAt?: readonly string[],
): string[] => {
  const warnings = valueAt(sourceIn(observation, action, sourceId, toldAt), ['warnings']);
  return (Array.isArray(warnings) ? warnings : []).map((warning) => {
    const [count = 'no number'] = FIRST_NUMBER.exec(String(valueAt(warning, ['message']))) ?? [];
    return `${valueAt(warning, ['code'])}: ${count}`;
  });
};

/** Every Session as the store holds it, under the name a scenario gives it. */
export const storedSessions = (
  observation: Observation,
  action: string,
  nameOf: (session: JsonValue) => JsonValue,
): Row[] =>
  rowsOf(observation, action, 'usage_rows').map((row) => {
    const session = (valueAt(row.row_json ?? null, ['json']) ?? {}) as Row;
    return { ...session, session: nameOf(row.source_session_id ?? null), status: row.status ?? null };
  });

export const servedRevision = (observation: Observation, action: string): JsonValue =>
  rowsOf(observation, action, 'served_report_current')[0]?.revision ?? null;

/** Whether people read the same report after an action as after an earlier one, and whether the store has news. */
export const reportBetween = (observation: Observation, before: string, after: string): Row => {
  const same = (tell: (action: string) => JsonValue): string =>
    Bun.deepEquals(tell(before), tell(after)) ? 'the same' : 'another';
  return {
    revision: same((action) => servedRevision(observation, action)),
    store: same((action) => rowsOf(observation, action, 'usage_store_metadata')),
  };
};

/** The revision people read: how many Sessions it holds, and the term it is kept for. */
export const servedIn = (observation: Observation, action: string): Row | undefined =>
  rowsOf(observation, action, 'served_report_revisions').find(
    ({ revision }) => revision === servedRevision(observation, action),
  );

/** All that is stored of the revision people read, but for the two instants that extending its term moves. */
const reportServedIn = (observation: Observation, action: string): string => {
  const tables = Object.keys(valueAt(recordOf(observation, action).written ?? null, ['tables']) ?? {});
  const revision = servedRevision(observation, action);
  return JSON.stringify(
    tables
      .filter((table) => table.startsWith('served_'))
      .map((table) =>
        rowsOf(observation, action, table)
          .filter((row) => row.revision === revision)
          .map(({ expires_at: _, published_at: __, ...row }) => [table, row]),
      ),
  );
};

/** What a second collection of the same histories changed of what people read, of the stored Sessions and of files. */
export const changedBetween = (observation: Observation, [before, after]: readonly [string, string]): Row => {
  const [first, second] = [before, after].map((action) => ({
    report: reportServedIn(observation, action),
    revision: servedRevision(observation, action),
    sessions: JSON.stringify(rowsOf(observation, action, 'usage_rows')),
    term: Number(servedIn(observation, action)?.expires_at),
  }));
  return {
    // Whether an implementation keeps a cache or a log, and writes there, is its own affair.
    files: recordOf(observation, after)
      .files.filter((file) => !isPrivateFile(file))
      .map(({ path }) => path),
    published: rowsOf(observation, after, 'served_report_revisions').length,
    report: first?.report === second?.report ? 'the same' : 'another',
    revision: first?.revision === second?.revision ? 'the same' : 'another',
    sessions: first?.sessions === second?.sessions ? 'the same' : 'others',
    term: Number(first?.term) < Number(second?.term) ? 'later' : 'the same',
  };
};

/** Chosen measures of the Sessions that a command line report lists, from the oldest. */
export const reportedSessions = (
  observation: Observation,
  action: string,
  measures: readonly string[],
  nameOf: (session: JsonValue) => JsonValue,
): JsonValue[] => {
  const { stdout } = recordOf(observation, action).result as { readonly stdout?: JsonValue };
  return ((Array.isArray(stdout) ? stdout : []) as Row[])
    .map((session) => ({
      ...pick(session, measures),
      session: nameOf(valueAt(session.source ?? null, ['sourceSessionId']) ?? null),
    }))
    .reverse();
};
