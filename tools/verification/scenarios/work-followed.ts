import type { JsonValue } from '../digest';
import type { Observation } from '../replay/action';
import type { Case, Scenario } from '../replay/replay';
import type { Fixture } from '../sandbox/fixture';
import { asking, collecting } from './collections';
import { type Row, rowsOf } from './projections';
import { LEFT_TO_CHANCE, pass, SOURCE, told } from './pull-request-looks';
import { machineFiles } from './synthetic';
import { readingGithub } from './synthetic-github';
import { prepared, type RECORDED_WORK, tasksOf } from './work-stores';

type Files = Fixture['files'];

/** Of a key only what tells it from others: `#4`, `@change-4`, `SHOP-9` or `Session 31`. */
const SHOP = /^(?:branch:)?github\.com\/example\/shop/;
const SESSION = /^session:.*-0*(?<number>\d+)$/;
export const shortly = (key: JsonValue | undefined): string =>
  `${key}`.replace(SHOP, '').replace('jira:default/', '').replace(SESSION, 'Session $<number>');

const tasksIn = (observation: Observation, action: string): Row[] => rowsOf(observation, action, 'work_threads');
const eventsIn = (observation: Observation, action: string): Row[] =>
  rowsOf(observation, action, 'work_thread_events').map(
    ({ event_json }) => (event_json as { readonly json: Row }).json,
  );

/** The titles of the tasks, by their identifiers. */
export const titlesIn = (observation: Observation, action: string): ((thread: JsonValue | undefined) => string) => {
  const tasks = tasksIn(observation, action);
  return (thread) => String(tasks.find(({ thread_id }) => thread_id === thread)?.title);
};

const linkOf = ({ detached_at, link_key, provenance }: Row): string =>
  `${shortly(link_key)} ${provenance}${detached_at === null ? '' : ', taken away'}`;
/** The links of a task, with the reason for each. */
export const linksOf = (observation: Observation, action: string, thread: JsonValue | undefined): string[] =>
  rowsOf(observation, action, 'work_thread_links')
    .filter(({ thread_id }) => thread_id === thread)
    .map(linkOf)
    .sort();

/** What became of the tasks that a recorded store has, and of those that were made since. */
export const followedIn = (store: keyof typeof RECORDED_WORK) => {
  const recorded: ReadonlySet<JsonValue | undefined> = new Set(tasksOf(store));
  const madeIn = (observation: Observation, action: string): Row[] =>
    tasksIn(observation, action).filter(({ thread_id }) => !recorded.has(thread_id));
  /** What happened to each task that was there, or to those that were made, from one action on. */
  const toldFrom = (observation: Observation, action: string, isMade: boolean): string[] => {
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
  return { madeIn, toldFrom };
};

/** Where each task stands that waited at first, after both runs, with the number of changes to that. */
export const waitsIn = (observation: Observation): Readonly<Record<string, readonly string[]>> =>
  Object.fromEntries(
    tasksIn(observation, 'histories')
      .filter(({ follow_state }) => follow_state === 'waiting')
      .map(({ thread_id, title }) => [
        `${title}`,
        ['first', 'later'].map((action) => {
          const task = tasksIn(observation, action).find((other) => other.thread_id === thread_id) ?? {};
          return `${task.follow_state} ${task.follow_revision}${task.waiting_on_json === null ? '' : ', for something'}`;
        }),
      ]),
  );

export const MANY_BRANCHES = {
  'work-branches-truncated': 'Some branches exceeded the bounded branch reconciliation.',
};
export const notProven = (waits: number) => ({
  'pull-request-wait-unproven': `Stored observations cannot prove a new review decision for ${waits} identified waits; they remain waiting.`,
});
/** What a run says that asked about so many requests. The run that is stored has nothing about branches. */
export const saying = (
  time: string,
  asked: number,
  failed: number,
  warnings: Readonly<Record<string, string>>,
): Row => ({
  ...told(time, asked, {
    failed,
    message: Object.entries(warnings)
      .filter(([code]) => !(code in MANY_BRANCHES))
      .map(([, message]) => message)
      .join(' '),
    observed: asked - failed,
  }),
  outcome: 'warning',
  warnings: Object.entries(warnings).map(([code, message]) => ({ code, message })),
});

/** The recorded store knows how far a rollout was read by its path, which begins with the home directory of that time. */
export const WITHOUT_A_HOME = "DELETE FROM provider_quota_source_state WHERE source_key = 'codex-rollout'";

/** GitHub is asked twice about the requests of such a store, and says something else the second time. */
export const askedTwice = ({
  cases,
  confidential,
  files,
  id,
  later,
  store,
}: {
  readonly cases: readonly Case[];
  readonly confidential: readonly string[];
  readonly files: Files;
  readonly id: string;
  readonly later: Files;
  readonly store: keyof typeof RECORDED_WORK;
}): Scenario => ({
  cases,
  collects: [`collection.source/${SOURCE}`],
  confidential,
  fixture: {
    files: { ...machineFiles, ...prepared(store, WITHOUT_A_HOME), ...files },
    id,
    tools: { gh: readingGithub },
    version: 1,
  },
  id,
  perform: async ({ play, write }) => {
    const run = (name: string, number: number): Promise<unknown> =>
      play(name, asking(number, { command: 'run-source', sourceId: SOURCE }), pass(number));
    await play('histories', collecting(0, 'claude'), pass(0));
    await run('first', 1);
    await write(later);
    await run('later', 2);
  },
  undecided: { first: LEFT_TO_CHANCE, later: LEFT_TO_CHANCE },
});
