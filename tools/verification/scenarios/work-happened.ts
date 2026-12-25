import type { JsonValue } from '../digest';
import type { Observation } from '../replay/action';
import { type Row, rowsOf } from './projections';

/** Of a key only what tells it from others: `#4`, `@change-4`, `SHOP-9` or `Session 31`. */
const SHOP = /^(?:branch:)?github\.com\/example\/shop/;
const SESSION = /^session:.*-0*(?<number>\d+)$/;
export const shortly = (key: JsonValue | undefined): string =>
  `${key}`.replace(SHOP, '').replace('jira:default/', '').replace(SESSION, 'Session $<number>');

export const tasksIn = (observation: Observation, action: string): Row[] => rowsOf(observation, action, 'work_threads');
export const linksIn = (observation: Observation, action: string): Row[] =>
  rowsOf(observation, action, 'work_thread_links');
const eventsIn = (observation: Observation, action: string): Row[] =>
  rowsOf(observation, action, 'work_thread_events').map(
    ({ event_json }) => (event_json as { readonly json: Row }).json,
  );

/** The titles of the tasks, by their identifiers. */
const titlesIn = (observation: Observation, action: string): ((thread: JsonValue | undefined) => string) => {
  const tasks = tasksIn(observation, action);
  return (thread) => String(tasks.find(({ thread_id }) => thread_id === thread)?.title);
};

/** What happened to each task that was there, and to those that were made, from one action on. */
export const toldFrom = (
  observation: Observation,
  action: string,
  recorded: ReadonlySet<JsonValue | undefined>,
  isMade: boolean,
): JsonValue => {
  const since = observation.actions.find(({ name }) => name === action)?.clock.at ?? '';
  const titleOf = titlesIn(observation, action);
  const happened = eventsIn(observation, action)
    .filter(({ at, threadId }) => at === since && recorded.has(threadId) !== isMade)
    .map((event) => {
      const { kind, linkKey, reason, threadId, toState } = event;
      const about = linkKey === null ? '' : ` ${shortly(linkKey)}`;
      const why = reason === null ? '' : ` (${`${reason}`.replaceAll('github.com/example/shop', '')})`;
      return `${titleOf(threadId)}: ${kind}${about}${toState === null ? '' : `, ${toState}`}${why}`;
    });
  return happened.sort();
};

/** Where each task that waited stands after these runs, with the number of changes to its state. */
export const waitsIn = (observation: Observation, before: string, runs: readonly string[]): JsonValue =>
  Object.fromEntries(
    tasksIn(observation, before)
      .filter(({ follow_state }) => follow_state === 'waiting')
      .map(({ thread_id, title }) => [
        `${title}`,
        runs.map((action) => {
          const task = tasksIn(observation, action).find((other) => other.thread_id === thread_id) ?? {};
          return `${task.follow_state} ${task.follow_revision}${task.waiting_on_json === null ? '' : ', for something'}`;
        }),
      ]),
  );

/** The recorded store knows how far a rollout was read by its path, which begins with the home directory of that time. */
export const WITHOUT_A_HOME = "DELETE FROM provider_quota_source_state WHERE source_key = 'codex-rollout'";
