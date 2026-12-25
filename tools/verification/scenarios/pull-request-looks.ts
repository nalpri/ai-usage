import type { JsonValue } from '../digest';
import { type Conversation, type Observation, recordOf, valueAt } from '../replay/action';
import type { Case } from '../replay/replay';
import { ALL_SOURCES, reasonIn, sourceStateIn } from './collections';
import { pick, type Row, rowsOf } from './projections';
import { INDOOR, REED, TOKENS } from './synthetic-github';

export const SOURCE = 'github.pull-requests';
const TABLE = 'pull_request_observations';
/**
 * Once tasks follow pull requests: those that are found together are followed from one instant on, and which of them comes
 * first is drawn at random.
 */
export const LEFT_TO_CHANCE = [`${TABLE}.id`];

/** Five minutes after the action before it. */
export const pass = (number: number): string => new Date(Date.UTC(2026, 6, 15, 10, number * 5)).toISOString();

/** One of a repository that has the number of one of the first repository. */
export const ofReed = (number: number): string => `${number} of ${REED}`;
export const REEDS = ofReed(1);
export const INDOORS = `1 of ${INDOOR}`;
/** The same number means another pull request on another host, and in the repositories that have the numbers of others. */
const nameOf = ({ host, number, repository }: Row): string => {
  if (host !== 'github.com') {
    return `${number} of ${host}`;
  }
  return repository === REED || repository === INDOOR ? `${number} of ${repository}` : `${number}`;
};

/** What an action found of each pull request, by its number. */
export const foundIn = (observation: Observation, action: string): Readonly<Record<string, Row>> => {
  const { at } = recordOf(observation, action).clock;
  const found = rowsOf(observation, action, TABLE).filter(({ observed_at }) => observed_at === at);
  return Object.fromEntries(found.map((row) => [nameOf(row), row]));
};
export const keptOf = (observation: Observation, action: string, number: number): Row[] =>
  rowsOf(observation, action, TABLE)
    .filter((row) => row.number === number)
    .sort((left, right) => String(left.observed_at).localeCompare(String(right.observed_at)));

export const NOT_FOUND = 'not-found: GitHub returned HTTP 404 (not found or not visible to this account)';
export const OTHER_HOST = 'disabled: host not supported in this version';
export const REJECTION = 'GitHub rejected the credentials (HTTP 401)';
export const SILENCE = 'gh exited 1 without output (network failure or not found)';
export const ALL_SEARCHES = '--author=@me --review-requested=@me user-review-requested:@me';
export const EVERY_LOGIN = { secrets: 'Farmer Farmer gardener gardener of the login in use' };
export const each = <Value>(numbers: readonly number[], value: Value): Readonly<Record<string, Value>> =>
  Object.fromEntries(numbers.map((number) => [number, value]));

/** What it was given as a secret, by the name of the login that has it. */
export const loginOf = (call: Conversation): string => {
  const { GH_TOKEN: secret } = surroundingsOf(call);
  return Object.entries(TOKENS).find(([, token]) => token === secret)?.[0] ?? `${secret}`;
};
export const surroundingsOf = ({ requests }: Conversation): Row =>
  (requests.find(({ method }) => method === 'started')?.parameters ?? {}) as Row;

export const wordsOf = ({ arguments: given }: Conversation): string => given.join(' ');
/** What `gh` can be asked, each with the words of its arguments that say what is meant. */
const QUESTIONS = {
  refused: /^api repos\/(?<repository>\S+)\/pulls\/(?<number>\d+)(?= |$)/,
  searched: /^search prs (?<search>\S+)/,
  secrets: /^auth token (?:--user (?<login>\S+))?/,
  seen: /^pr view (?<number>\d+) --repo (?<repository>\S+)/,
  told: /^api graphql .*owner=(?<owner>\S+) -f name=(?<repository>\S+) -F number=(?<number>\d+)(?= |$)/,
};
/** What is asked about when it is this question: a search, a login or a pull request. */
const aboutOf = (asked: RegExp, words: string): string | undefined => {
  const groups = asked.exec(words)?.groups;
  if (groups === undefined) {
    return;
  }
  const { login = 'of the login in use', number, owner, repository = '', search = login } = groups;
  const whole = owner === undefined ? repository : `${owner}/${repository}`;
  return number === undefined ? search : nameOf({ host: 'github.com', number, repository: whole });
};
/** The pull request that a call is about, or nothing for a call about none. */
export const pullRequestOf = (call: Conversation): string | undefined =>
  [QUESTIONS.refused, QUESTIONS.seen, QUESTIONS.told].flatMap((asked) => aboutOf(asked, wordsOf(call)) ?? [])[0];
/** What one login asks. Whether it asks one thing after another is nobody's promise. */
const askedAs = (login: string, calls: readonly Conversation[]): Row => {
  const words = calls.filter((call) => loginOf(call) === login).map(wordsOf);
  return Object.fromEntries(
    Object.entries(QUESTIONS)
      .map(([question, asked]) => [
        question,
        words
          .flatMap((given) => aboutOf(asked, given) ?? [])
          .sort((left, right) => Number.parseInt(left, 10) - Number.parseInt(right, 10) || left.localeCompare(right))
          .join(' '),
      ])
      .filter(([, about]) => about !== ''),
  );
};
/** What each login asks in each action that asks anything. */
export const askedIn = (observation: Observation): JsonValue =>
  Object.fromEntries(
    observation.actions
      .filter(({ calls }) => calls.length > 0)
      .map(({ calls, name }) => {
        const logins = [...new Set(calls.map(loginOf))].sort();
        return [name, Object.fromEntries(logins.map((login) => [login, askedAs(login, calls)]))];
      }),
  );
/** Each value once, in the order of its text. */
export const eachOnce = <Value extends JsonValue>(values: readonly Value[]): Value[] =>
  [...new Set(values.map((value) => JSON.stringify(value)))].sort().map((text) => JSON.parse(text) as Value);

/** What a run found, in the order in which it was written, for those that could not be looked at. */
export const outcomesIn = (observation: Observation, action: string): JsonValue =>
  Object.fromEntries(
    Object.entries(foundIn(observation, action))
      .filter(([, { outcome }]) => outcome !== 'observed')
      .map(([number, { outcome, outcome_message }]) => [number, `${outcome}: ${outcome_message}`]),
  );

/** What is said of a run at an instant that looked at so many pull requests, of which some told something. */
export const told = (
  time: string,
  sessions: number,
  run: Row,
  warnings: Readonly<Record<string, string>> = {},
): Row => {
  const messages = Object.values(warnings);
  return {
    availability: 'detected',
    message: null,
    outcome: messages.length === 0 ? 'success' : 'warning',
    reason: 'none',
    run: [
      {
        disabled: 0,
        failed: 0,
        message: messages.length === 0 ? null : messages.join(' '),
        observed: 0,
        outcome_code: null,
        ran_at: `2026-07-15T${time}:00.000Z`,
        ...run,
      },
    ],
    sessions,
    warnings: Object.entries(warnings).map(([what, message]) => ({ code: `pull-request${what}`, message })),
  };
};
export const saidOf = (observation: Observation, action: string): JsonValue => {
  const source = valueAt(recordOf(observation, action).result, ALL_SOURCES);
  const own = (Array.isArray(source) ? source : []).find((entry) => valueAt(entry, ['id']) === SOURCE) as Row;
  return {
    ...sourceStateIn(observation, action, SOURCE, ALL_SOURCES),
    message: reasonIn(observation, action, SOURCE),
    run: rowsOf(observation, action, 'work_fact_run_state').map((row) =>
      pick(row, ['disabled', 'failed', 'message', 'observed', 'outcome_code', 'ran_at']),
    ),
    warnings: own.warnings ?? null,
  };
};

/** What is said of each action that has to do with pull requests. */
export const eachSaid = (observation: Observation): JsonValue =>
  Object.fromEntries(
    observation.actions
      .filter(({ name }) => !(name.startsWith('histories') || name.startsWith('registry')))
      .map(({ name }) => [name, saidOf(observation, name)]),
  );

/** The secrets that `gh` gives are in no file, output, log or cache, and in no argument that other programs can read. */
export const nobodyIsToldASecret = (scenario: string): Case => ({
  expected: [],
  id: `${scenario}/nobody-is-told-a-secret`,
  project: ({ actions }) =>
    actions.flatMap(({ betrays = [], calls, name }) => [
      ...betrays.map((where) => ({ action: name, where })),
      ...calls
        .filter((call) => Object.values(TOKENS).some((token) => wordsOf(call).includes(token)))
        .map((call) => ({ action: name, where: wordsOf(call) })),
    ]),
});
