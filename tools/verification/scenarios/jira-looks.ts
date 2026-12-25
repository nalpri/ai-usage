import type { JsonValue } from '../digest';
import { type Conversation, type Observation, recordOf, valueAt } from '../replay/action';
import type { Case } from '../replay/replay';
import { ALL_SOURCES, reasonIn, sourceStateIn } from './collections';
import { pick, type Row, rowsOf } from './projections';
import { eachOnce, surroundingsOf, wordsOf } from './pull-request-looks';
import { MINE } from './synthetic-jira';

export const SOURCE = 'jira.issues';
const TABLE = 'jira_issue_observations';

/** What an action found of each ticket, in the order in which it was stored. */
export const foundIn = (observation: Observation, action: string): Row[] => {
  const { at } = recordOf(observation, action).clock;
  return rowsOf(observation, action, TABLE)
    .filter(({ observed_at }) => observed_at === at)
    .sort((left, right) => Number(left.id) - Number(right.id));
};
export const keyed = (rows: readonly Row[], what: (row: Row) => JsonValue): Readonly<Record<string, JsonValue>> =>
  Object.fromEntries(rows.map((row) => [`${row.issue_key}`, what(row)]));
export const keptOf = (observation: Observation, action: string, key: string): Row[] =>
  rowsOf(observation, action, TABLE)
    .filter(({ issue_key }) => issue_key === key)
    .sort((left, right) => String(left.observed_at).localeCompare(String(right.observed_at)));
/** What a run found of those that it could not look at. */
export const outcomesIn = (observation: Observation, action: string): JsonValue =>
  keyed(
    foundIn(observation, action).filter(({ outcome }) => outcome !== 'observed'),
    ({ outcome, outcome_message }) => `${outcome}: ${outcome_message}`,
  );

const SOUGHT = /--jql (?<question>.*) --json/;
const VIEWED = /^jira workitem view (?<key>\S+)/;
const byProject = (left: string, right: string): number => {
  const [project = '', number = ''] = left.split('-');
  const [other = '', another = ''] = right.split('-');
  return project.localeCompare(other) || Number(number) - Number(another);
};
/** The questions of a call for tickets, with the tickets of a question for each of them. */
const askedIn = (calls: readonly Conversation[]): Row => {
  const words = calls.map(wordsOf);
  return {
    changes: words
      .flatMap((given) => SOUGHT.exec(given)?.groups?.question ?? [])
      .filter((question) => question !== MINE),
    // Three are asked about at once, so which of them is first is nobody's promise.
    seen: words
      .flatMap((given) => VIEWED.exec(given)?.groups?.key ?? [])
      .sort(byProject)
      .join(' '),
    sites: words.filter((given) => given.startsWith('jira auth')).length,
  };
};
export const eachAsked = (observation: Observation): JsonValue =>
  Object.fromEntries(
    observation.actions.filter(({ calls }) => calls.length > 0).map(({ calls, name }) => [name, askedIn(calls)]),
  );
/** The words of every question once, and the variables with which they are asked. */
export const wayOfAsking = (observation: Observation, action: string): JsonValue => {
  const { calls } = recordOf(observation, action);
  const isExample = (words: string): boolean => (VIEWED.exec(words)?.groups?.key ?? 'TEND-1') === 'TEND-1';
  return {
    questions: eachOnce(calls.map(wordsOf).filter(isExample)),
    surroundings: eachOnce(calls.map(surroundingsOf)),
  };
};

/** What is left to do and since when, as the store has it for the next run. */
export const checkpointIn = (observation: Observation, action: string): JsonValue =>
  rowsOf(observation, action, 'jira_sync_state').map(({ state_json }) => (state_json as { readonly json: Row }).json);
export const intakeIn = (observation: Observation, action: string): JsonValue =>
  Object.fromEntries(
    rowsOf(observation, action, 'work_jira_intake').map(
      ({ assigned, assigned_at, dismissed_at, first_seen_at, link_key }) => [
        `${link_key}`,
        `${assigned === 1 ? 'ours' : 'no longer ours'}, seen ${`${first_seen_at}`.slice(11, 23)} to ${`${assigned_at}`.slice(11, 23)}${dismissed_at === null ? '' : ', dismissed'}`,
      ],
    ),
  );

interface Run {
  /** So many are not there, which is no failure. */
  readonly absent?: number;
  readonly left?: number;
  readonly looked?: number;
  readonly missed?: number;
  /** What it did in another way than usual, which is no failure. */
  readonly notices?: Readonly<Record<string, string>>;
  /** Jira found more than it gave. */
  readonly omitted?: boolean;
  readonly outcomeCode?: string;
  /** What went wrong before the tickets were looked at. */
  readonly problems?: Readonly<Record<string, string>>;
  /** So many tasks still wait for a ticket of which nobody can tell whether it changed. */
  readonly unproven?: number;
}
const OMITTED = 'Jira candidate discovery is incomplete; additional issues may be omitted.';
/** What is said of a run at an instant. Its sentence and its warnings have not the same order. */
export const ran = (
  at: string,
  {
    absent = 0,
    left = 0,
    looked = 0,
    missed = 0,
    notices = {},
    omitted = false,
    outcomeCode,
    problems = {},
    unproven = 0,
  }: Run,
): Row => {
  const before = omitted ? [OMITTED] : [];
  const pending = left === 0 ? [] : [`${left} Jira ticket${left === 1 ? '' : 's'} awaiting details.`];
  const details = missed === 0 ? [] : [`Jira detail reads failed: ${missed}.`];
  const waits =
    unproven === 0
      ? []
      : [`Stored observations cannot prove a status change for ${unproven} identified waits; they remain waiting.`];
  const named = Object.entries({ ...problems, ...notices });
  const messages = [...before, ...pending, ...named.map(([, message]) => message), ...details, ...waits];
  const warned = (code: string, texts: readonly string[]): readonly Row[] =>
    texts.map((message) => ({ code: `jira-${code}`, message }));
  return {
    availability: 'detected',
    message: null,
    outcome: messages.length === 0 ? 'success' : 'warning',
    reason: 'none',
    run: [
      {
        disabled: 0,
        failed: Object.keys(problems).length + missed,
        message: messages.length === 0 ? null : messages.join(' '),
        observed: looked - missed - absent,
        outcome_code: outcomeCode ?? null,
        ran_at: `2026-07-15T${at}.000Z`,
      },
    ],
    sessions: looked,
    warnings: [
      ...named.flatMap(([code, message]) => warned(code, [message])),
      ...warned('details-incomplete', details),
      ...warned('wait-unproven', waits),
      ...warned('sync-pending', pending),
      ...warned('issues-truncated', before),
    ],
  };
};
export const saidOf = (observation: Observation, action: string): JsonValue => {
  const source = valueAt(recordOf(observation, action).result, ALL_SOURCES);
  const own = (Array.isArray(source) ? source : []).find((entry) => valueAt(entry, ['id']) === SOURCE) as Row;
  return {
    ...sourceStateIn(observation, action, SOURCE, ALL_SOURCES),
    message: reasonIn(observation, action, SOURCE),
    run: rowsOf(observation, action, 'work_fact_run_state')
      .filter(({ source_id }) => source_id === SOURCE)
      .map((row) => pick(row, ['disabled', 'failed', 'message', 'observed', 'outcome_code', 'ran_at'])),
    warnings: own.warnings ?? null,
  };
};
/** These read what the source needs, and ask nothing of it. */
const NOT_ASKED = /^(?:histories|registry)/;
/** What is said of each action that has to do with tickets. */
export const eachSaid = (observation: Observation): JsonValue =>
  Object.fromEntries(
    observation.actions
      .filter(({ name }) => !NOT_ASKED.test(name))
      .map(({ name }) => [name, saidOf(observation, name)]),
  );

/** An address of a person is in no file, output, log or cache. */
export const nobodyIsToldAnAddress = (scenario: string): Case => ({
  expected: [],
  id: `${scenario}/nobody-is-told-an-address`,
  project: ({ actions }) =>
    actions.flatMap(({ betrays = [], name }) => betrays.map((where) => ({ action: name, where }))),
});
