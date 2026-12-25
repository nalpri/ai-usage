import { canonicalJson, type JsonValue } from '../digest';
import { type Observation, recordOf, valueAt } from '../replay/action';
import { listIn, type Row } from './projections';

/** What a question of an action was answered, by the name of the question. */
export const answersByName = (
  names: Readonly<Record<string, unknown>>,
  observation: Observation,
  action: string,
): Readonly<Record<string, JsonValue>> => {
  const answers = valueAt(recordOf(observation, action).result, ['answers']);
  return Object.fromEntries(
    Object.keys(names).map((name, index) => [name, valueAt(answers ?? null, [index, 'value']) ?? null]),
  );
};

const at = (value: JsonValue, ...keys: readonly string[]): JsonValue => valueAt(value, keys) ?? null;

/** A moment of the month without what all of them have. Any other spelling stays as it is. */
const moment = (value: JsonValue | undefined): JsonValue =>
  typeof value === 'string' ? value.replace('2026-07-', '').replace(':00.000Z', '') : (value ?? null);

/** Short values in one line of text. */
export const line = (...told: readonly (JsonValue | undefined)[]): string =>
  told.map((value) => String(value ?? '-')).join(' ');

export const tasksIn = (list: JsonValue | undefined): Row[] => listIn(list ?? null, ['rows']);
export const titleOf = (task: Row): string => String(at(task, 'thread', 'title'));
export const titlesIn = (list: JsonValue | undefined): string[] => tasksIn(list).map(titleOf);

/** What each task tells, by its title. One that has nothing to tell is left out. */
export const byTitle = (list: JsonValue | undefined, describe: (task: Row) => JsonValue): Row =>
  Object.fromEntries(
    tasksIn(list)
      .map((task) => [titleOf(task), describe(task)] as const)
      .filter(([, told]) => !(told === null || (Array.isArray(told) && told.length === 0))),
  );

/** Which one it is, and the first and the last thing that happened in it. */
export const activityOf = (task: Row): string =>
  line(titleOf(task), moment(task.firstActivityAt), moment(task.lastActivityAt), at(task, 'thread', 'threadId'));

/** Where a task stands, what is next and since when it waits, and then everything that is left. */
export const readingOf = ({ reading = null }: Row): string[] => [
  line(at(reading, 'band'), ...['hint', 'reason', 'action'].map((field) => at(reading, 'situation', field))),
  line(moment(at(reading, 'waitSince', 'at')), at(reading, 'waitSince', 'basis')),
  ...listIn(reading, ['situation', 'remainders']).map(({ kind }) => line(kind)),
];

/** How the last read of a thing ended, and what the last one that ended well said. */
const factOf = (marker: Row, fields: readonly string[]): string =>
  line(at(marker, 'latest', 'outcome'), ...fields.map((field) => at(marker, 'latestSuccessful', field)));

export const markersOf = (task: Row): string[] => [
  ...listIn(task, ['markers', 'pullRequests']).map((marker) =>
    line(
      marker.key,
      factOf(marker, ['state', 'repository']),
      moment(at(marker, 'latestSuccessful', 'observedAt')),
      marker.role,
    ),
  ),
  ...listIn(task, ['markers', 'jiraIssues']).map((marker) => line(marker.key, factOf(marker, ['status']))),
  ...listIn(task, ['markers', 'local']).map((marker) =>
    line(
      marker.key,
      marker.via,
      marker.checkoutPath,
      factOf(marker, ['branch', 'ahead', 'dirty', 'modifiedCount', 'untrackedCount']),
    ),
  ),
];

export const requestsOf = (task: Row): string[] =>
  listIn(task, ['nativeRequests']).map((request) =>
    line(
      request.text,
      request.state,
      request.evidence,
      moment(request.askedAt),
      moment(request.answeredAt),
      request.detail,
    ),
  );

export const marksOf = (task: Row): string[] =>
  listIn(task, ['marks']).map((mark) =>
    line(moment(mark.at), mark.kind, mark.fact ?? mark.harness, mark.label, at(mark, 'source', 'key')),
  );

/** What the Sessions of a task used, and how many there are: its own, those below them, and those at work. */
export const figuresOf = ({ delegatedSessionCount, runningSessions, sessionCount, volume = null }: Row): JsonValue =>
  sessionCount === 0 && delegatedSessionCount === 0
    ? null
    : { sessions: line(sessionCount, delegatedSessionCount, runningSessions), ...(volume as Row) };

/** A Session of a task with what it takes to go on with it, and then those below it. */
const episodeOf = (episode: Row): string[] => [
  line(
    episode.title,
    episode.harness,
    episode.origin,
    at(episode, 'resume', 'command') ?? at(episode, 'resume', 'reason'),
    at(episode, 'resume', 'cwd'),
  ),
  line(moment(episode.startedAt), moment(episode.endedAt), episode.spanMs, episode.activeMs, episode.running),
  ...listIn(episode, ['children']).flatMap((child) =>
    episodeOf(child).map((told) => line('  below', at(child, 'launchedBy', 'title'), told)),
  ),
];

/** One task by itself. It says of the task what the list does, unless that is not in the list. */
export const detailIn = (detail: JsonValue | undefined, list: JsonValue | undefined): JsonValue => {
  if (detail === undefined || detail === null) {
    return null;
  }
  return {
    combinedInto: at(detail, 'combinedInto', 'title'),
    detached: listIn(detail, ['detachedLinks']).map(({ key }) => line(key)),
    events: listIn(detail, ['events']).map((event) => line(moment(event.at), event.kind, event.linkKey, event.reason)),
    facts: listIn(detail, ['factEvents']).map((fact) =>
      line(moment(fact.at), fact.kind, fact.actor, fact.label, fact.title),
    ),
    isAsListed: tasksIn(list).some((task) => canonicalJson(task) === canonicalJson(at(detail, 'row'))),
    sessions: listIn(detail, ['episodes']).map(episodeOf),
    skippedEvents: at(detail, 'skippedEvents'),
  };
};

/** Tasks that could be one, and why they cannot yet. */
export const suggestionsIn = (list: JsonValue | undefined): JsonValue[] =>
  listIn(list ?? null, ['combineSuggestions', 'items']).map((suggestion) => ({
    blockers: suggestion.blockers ?? null,
    issue: at(suggestion, 'issue', 'summary'),
    tasks: listIn(suggestion, ['participants']).map((task) =>
      line(
        task.threadId === suggestion.keptThreadId ? 'keeps' : 'goes',
        task.title,
        task.origin,
        task.sessionCount,
        ...((task.pullRequestKeys ?? []) as JsonValue[]),
      ),
    ),
  }));

export const intakeIn = (list: JsonValue | undefined): string[] =>
  listIn(list ?? null, ['jiraIntake', 'items']).map((item) =>
    line(item.key, moment(item.firstSeenAt), at(item, 'issue', 'summary')),
  );

/** Whether each source could be read, when it was last asked, and what it said. */
export const sourcesIn = (answer: JsonValue | undefined): string[] =>
  listIn(answer ?? null, ['sources']).map(({ lastRunAt, message, source, state }) =>
    line(source, state, moment(lastRunAt), message),
  );

/** What the one question of an action was answered, or the first of them. */
export const pageIn = (observation: Observation, action: string): JsonValue =>
  answersByName({ page: null }, observation, action).page ?? null;
