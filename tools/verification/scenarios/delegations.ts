import type { JsonValue } from '../digest';
import {
  type Awaited,
  type Conversation,
  type Observation,
  type Step,
  type StepsAction,
  valueAt,
} from '../replay/action';
import { BEGUN } from '../replay/begun-reviews';
import { EARLIER_REVISIONS } from '../replay/store-content';
import type { Fixture } from '../sandbox/fixture';
import { checkoutFiles, gitTool, reviewingCodex, reviewSettings } from './reviews';
import { cli, stepsOf } from './step-results';
import { machineFiles } from './synthetic';

export interface Fields {
  readonly [key: string]: JsonValue;
}

const RESETS_AT = new Date(Date.UTC(2026, 6, 15, 13)).toISOString();
const USED = 20;

/**
 * The report is published again for each quota that is read, several times in one instant: which of those are kept is not
 * held here.
 */
const LEFT_TO_CHANCE = [EARLIER_REVISIONS];

/** The same for each of these actions, as a scenario declares it. */
export const leftToChance = (...actions: readonly string[]): Readonly<Record<string, readonly string[]>> =>
  Object.fromEntries(actions.map((action) => [action, LEFT_TO_CHANCE]));

/** What is said of a review that nobody judged yet, once it no longer keeps others from starting. */
export const PENDING = { accepted: 'pending', isReserved: false, verified: 'not-verified' };
/** What the caller hears once a review was handed over. */
export const NEW_JOB = { reason: null, reused: false, state: BEGUN };

/** A machine whose owner allows one Codex account to review two checkouts. */
export const delegationFixture = (id: string, files: Fixture['files'] = {}): Fixture => ({
  files: {
    ...files,
    ...machineFiles,
    ...checkoutFiles,
    '.config/ai-usage/config.json': { content: `${JSON.stringify(reviewSettings(), null, 2)}\n` },
  },
  id,
  tools: { codex: reviewingCodex(USED, RESETS_AT), git: gitTool },
  version: 1,
});

/** Questions of a page one after the other, as one step beside others: a page server is started once for all. */
export const page = (...questions: readonly (readonly [procedure: string, input?: Fields])[]): Step => ({
  calls: questions.map(([procedure, input = {}]) => ({ input, procedure })),
  kind: 'procedures',
});

/** What a page was told, or the error it got: its code and what comes with it. */
export const pageAnswer = (result: JsonValue | undefined, question = 0): JsonValue => {
  const value = valueAt(result ?? null, ['answers', question, 'value']) ?? null;
  const code = valueAt(value, ['code']);
  return code === undefined ? value : { code, data: valueAt(value, ['data']) ?? null };
};

export const qualify = (request: JsonValue, ...options: readonly string[]): Step => ({
  ...cli('delegation', 'qualify', '--request', '-', '--json', ...options),
  input: request,
});

/** Asks for a review under the qualification that an earlier step was answered, one of an earlier action by its name too. */
export const start = (request: JsonValue, qualified: string, key: string, ...choice: readonly string[]): Step => {
  const cited = `<from ${qualified}: stdout/qualificationId>`;
  const route = ['--route', `<from ${qualified}: stdout/admissibleRouteIds/0>`];
  const chosen = choice.length === 0 ? route : choice;
  return {
    ...cli('delegation', 'start', '--request', '-', '--qualification', cited, '--key', key, '--json', ...chosen),
    input: request,
  };
};

/** The job that an earlier step was given. */
export const jobOf = (started: string): string => `<from ${started}: stdout/job/jobId>`;

export const jobStatus = (started: string) => cli('delegation', 'status', jobOf(started), '--json');

const BEFORE_IT_RUNS = ['requested', 'starting'];

/** What to wait for in what is said of a job, once its reviewer is at work. `job` is where an answer has the job. */
export const untilItRuns = (job: string): Awaited => ({
  holds: { [`${job}/state`]: 'running' },
  meanwhile: { [`${job}/state`]: BEFORE_IT_RUNS },
});

/**
 * The same, once it ended as said and the application looked at the form of what came of it, which it does last. The
 * reference reads the job before what was said of it, so that one answer may hold the check of a job that still runs.
 */
export const untilItEnds = (job: string, state: string): Awaited => ({
  holds: {
    [`${job}/evaluations/automatedChecks/0/author`]: 'automated-check',
    [`${job}/reservation/held`]: false,
    [`${job}/state`]: state,
  },
  meanwhile: { [`${job}/state`]: [...BEFORE_IT_RUNS, 'running', state] },
});

/** Only a command that succeeded may be asked again. One that failed on the way is what the scenario then holds. */
const askedAgain = (command: Step, { holds, meanwhile }: Awaited): Step => ({
  ...command,
  until: { holds, meanwhile: { ...meanwhile, ending: ['exited'], exitCode: [0], stderr: [''] } },
});

export const jobIsRunning = (started: string): Step => askedAgain(jobStatus(started), untilItRuns('stdout'));

export const jobHasEnded = (started: string, state = 'finished'): Step =>
  askedAgain(jobStatus(started), untilItEnds('stdout', state));

export const besideEngine = (
  steps: Readonly<Record<string, Step>>,
  ending: Pick<StepsAction, 'engineIsKilled' | 'leavesRunning'> = {},
): StepsAction => ({ besideEngine: true, kind: 'steps', steps, ...ending });

/** The reviews among what the fake tools were asked, the questions aside that a caller asks before it trusts a tool. */
export const reviewsAmong = (calls: readonly Conversation[]): Conversation[] =>
  calls.filter(({ arguments: [command, option] }) => command === 'exec' && option === '-C');

/** The five separate things a job says of itself. */
export const factsOf = (job: JsonValue | undefined): JsonValue => {
  const at = (...keys: readonly string[]): JsonValue => valueAt(job ?? null, keys) ?? null;
  return {
    accepted: at('status', 'accepted'),
    executed: at('status', 'executed'),
    isReserved: at('reservation', 'held'),
    state: at('state'),
    verified: at('status', 'verified'),
  };
};

/** The same, of the job a step looked at. */
export const factsIn = (observation: Observation, action: string, step: string): JsonValue =>
  factsOf(valueAt(stepsOf(observation, action)[step] ?? null, ['stdout']));

/** What came of asking for a review: the state of the job, and why it was refused. */
export const startOf = (answer: JsonValue): JsonValue => ({
  reason: valueAt(answer, ['refusal', 'reason']) ?? null,
  reused: valueAt(answer, ['job', 'reused']) ?? null,
  state: valueAt(answer, ['job', 'state']) ?? null,
});

/** The same, of the command that a step was. */
export const startIn = (observation: Observation, action: string, step: string): JsonValue =>
  startOf(valueAt(stepsOf(observation, action)[step] ?? null, ['stdout']) ?? null);
