import type { JsonValue } from '../digest';
import { type Observation, recordOf, valueAt } from '../replay/action';
import { pick, type Row, rowsOf } from './projections';
import { engineRequest } from './synthetic';

/** One engine command in a process of its own. */
const asking = (sequence: number, command: JsonValue) =>
  ({ kind: 'engine-once', request: engineRequest(sequence, command) }) as const;

export const collecting = (sequence: number, harness: string) =>
  asking(sequence, { command: 'collect-fresh-report', harness, includeCursor: false });

/** The operator lets a source be read, or no longer. */
export const allowing = (sequence: number, sourceId: string, enabled: boolean) =>
  asking(sequence, { command: 'set-source-enabled', enabled, sourceId });

const sourceIn = (observation: Observation, action: string, sourceId: string): JsonValue => {
  const sources = valueAt(recordOf(observation, action).result, ['stdout', 'completion', 'output', 'sources']);
  return (Array.isArray(sources) ? sources : []).find((source) => valueAt(source, ['id']) === sourceId) ?? null;
};

/** What a collection says of a source: whether it was read, how, and how many Sessions it held. */
export const sourceStateIn = (observation: Observation, action: string, sourceId: string): Row => {
  const source = sourceIn(observation, action, sourceId);
  const told = (...keys: string[]): JsonValue => valueAt(source, keys) ?? null;
  return {
    availability: told('availability'),
    outcome: told('lastOutcome'),
    reason: told('reason', 'code'),
    sessions: told('outputCount'),
  };
};

/** The codes of what a collection says it left out of a source. */
export const warningsIn = (observation: Observation, action: string, sourceId: string): JsonValue[] => {
  const warnings = valueAt(sourceIn(observation, action, sourceId), ['warnings']);
  return (Array.isArray(warnings) ? warnings : []).map((warning) => valueAt(warning, ['code']) ?? null).sort();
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

/** The revision people read: how many Sessions it holds, and the term it is kept for. */
export const servedIn = (observation: Observation, action: string): Row | undefined =>
  rowsOf(observation, action, 'served_report_revisions').find(
    ({ revision }) => revision === servedRevision(observation, action),
  );

/** What a second collection of the same histories changed of what people read and of the stored Sessions. */
export const changedBetween = (observation: Observation, [before, after]: readonly [string, string]): Row => {
  const [first, second] = [before, after].map((action) => ({
    revision: servedRevision(observation, action),
    sessions: JSON.stringify(rowsOf(observation, action, 'usage_rows')),
    term: Number(servedIn(observation, action)?.expires_at),
  }));
  return {
    published: rowsOf(observation, after, 'served_report_revisions').length,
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
