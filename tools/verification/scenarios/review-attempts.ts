import type { JsonValue } from '../digest';
import { type Awaited, type Conversation, type Observation, type Step, valueAt } from '../replay/action';
import type { Player } from '../replay/replay';
import type { Fixture } from '../sandbox/fixture';
import { page, pageAnswer } from './delegations';
import { listIn, type Row } from './projections';
import { checkoutFiles, gitTool } from './reviews';
import { stepsOf } from './step-results';
import { claudeTranscript, machineFiles } from './synthetic';
import {
  CANDIDATE,
  claudeQuota,
  OTHER_CANDIDATE,
  reviewerFiles,
  reviewerSettings,
  reviewingClaude,
} from './synthetic-reviewer';
import { collectWork, WORK, workHistoryFiles } from './work-history';

export const instant = (minute: number): string => new Date(Date.UTC(2026, 6, 15, 10, minute)).toISOString();
const RESETS_AT = new Date(Date.UTC(2026, 6, 15, 13)).toISOString();

const SLOW_SESSION = '40000000-0000-4000-8000-000000000003';
const SESSION_ELSEWHERE = '40000000-0000-4000-8000-000000000004';

/** Sessions whose work somebody wants to have reviewed. */
export const SESSION = {
  /** Of another tool, in the checkout of the first one. */
  beside: { harness: 'codex', sourceSessionId: WORK.otherSession },
  /** In a checkout whose review comes to its end. */
  done: { harness: 'claude', sourceSessionId: WORK.session },
  /** In a checkout that the owner of the machine did not name. */
  elsewhere: { harness: 'claude', sourceSessionId: SESSION_ELSEWHERE },
  /** In a checkout whose review goes on until somebody stops it. */
  slow: { harness: 'claude', sourceSessionId: SLOW_SESSION },
  unknown: { harness: 'claude', sourceSessionId: '40000000-0000-4000-8000-000000000009' },
} as const;
type Target = (typeof SESSION)[keyof typeof SESSION];

/** A review that nobody ever asked for. */
export const NOBODYS = '50000000-0000-4000-8000-000000000001';

const transcript = (id: string, project: string): Fixture['files'] =>
  claudeTranscript({ at: WORK.stoppedAt, id, inputTokens: 100, outputTokens: 10, project });

/** A machine whose owner allows one Claude account to review two checkouts. */
export const reviewFixture = (id: string): Fixture => ({
  files: {
    ...machineFiles,
    ...checkoutFiles,
    ...reviewerFiles,
    ...workHistoryFiles,
    ...transcript(SLOW_SESSION, 'slow'),
    // No directory: the second one of two replays has its own places below /work/elsewhere.
    ...transcript(SESSION_ELSEWHERE, 'unlisted'),
    '.config/ai-usage/config.json': { content: `${JSON.stringify(reviewerSettings, null, 2)}\n` },
  },
  id,
  tools: { claude: reviewingClaude, git: gitTool },
  version: 1,
});

/** What a review rests on: the Sessions, and what is left of the subscription. */
export const prepareReviews = async (play: Player['play']): Promise<void> => {
  await play('collected', collectWork, instant(1));
  const quota = claudeQuota(instant(2), RESETS_AT);
  await play('quota', { events: [quota], importedAt: instant(2), kind: 'import-quota' }, instant(2));
};

export const starting = (target: Target, candidateId = CANDIDATE) =>
  ['workAttempts.start', { action: 'read-only-review', candidateId, target }] as const;
export const start = (target: Target, candidateId?: string): Step => page(starting(target, candidateId));
export const qualifying = (target: Target) => ['workRouting.qualify', { target }] as const;
export const attemptsOn = (target: Target): Step => page(['workAttempts.list', { target }]);

/** The review that an earlier step was given, one of an earlier action by its name too. */
const attemptOf = (started: string): string => `<from ${started}: answers/0/value/data/attemptId>`;
export const stopping = (started: string) => ['workAttempts.stop', { attemptId: attemptOf(started) }] as const;
export const releasing = (started: string) => ['workAttempts.release', { attemptId: attemptOf(started) }] as const;

const LATEST_STATE = 'answers/0/value/attempts/0/state';
const BEFORE_IT_RUNS = ['requested', 'starting'];
const once = (target: Target, { holds, meanwhile }: Awaited): Step => ({
  ...attemptsOn(target),
  until: { holds, meanwhile },
});
export const isRunning = (target: Target): Step =>
  once(target, { holds: { [LATEST_STATE]: 'running' }, meanwhile: { [LATEST_STATE]: BEFORE_IT_RUNS } });
export const hasEnded = (target: Target, state = 'finished'): Step =>
  once(target, { holds: { [LATEST_STATE]: state }, meanwhile: { [LATEST_STATE]: [...BEFORE_IT_RUNS, 'running'] } });

/** A review that goes on, once its reviewer is at work. */
export const unendedReview = { started: start(SESSION.slow), running: isRunning(SESSION.slow) };

const CANDIDATES: Readonly<Record<string, string>> = { [CANDIDATE]: 'first model', [OTHER_CANDIDATE]: 'other model' };
export const candidateOf = (id: JsonValue | undefined): JsonValue => CANDIDATES[String(id)] ?? id ?? null;

/** What a page is told of a review: how far it is, what came of it, and whether it keeps others from starting. */
export const factsOf = (attempt: Row): JsonValue => ({
  candidate: candidateOf(attempt.candidateId),
  ended: attempt.endedAt ?? null,
  isReserved: valueAt(attempt, ['reservation', 'held']) ?? null,
  reason: attempt.failureReason ?? null,
  released: valueAt(attempt, ['reservation', 'releaseEvidence']) ?? null,
  result: attempt.resultKind ?? null,
  state: attempt.state ?? null,
  stopAsked: attempt.stopRequestedAt ?? null,
});

/** The reviews that a step lists, the latest one first. */
export const attemptsIn = (observation: Observation, action: string, step: string): Row[] =>
  listIn(stepsOf(observation, action)[step] ?? null, ['answers', '0', 'value', 'attempts']);

/** The starts of a reviewer among what the fake tools were asked. */
export const reviewersAmong = (calls: readonly Conversation[]): Conversation[] =>
  calls.filter(({ arguments: [option], tool }) => tool === 'claude' && option === '-p');

/** What came of asking for a review: its state, or why there is none. */
export const outcomeOf = (observation: Observation, action: string, step: string, question = 0): JsonValue => {
  const answer = pageAnswer(stepsOf(observation, action)[step], question);
  const at = (...keys: readonly string[]): JsonValue => valueAt(answer, keys) ?? null;
  return at('ok') === true ? { reused: at('data', 'reused'), state: at('data', 'state') } : at('error', 'reason');
};

/** What came of asking to stop a review, or to let go of its place. */
export const resultOf = (observation: Observation, action: string, step: string, question = 0): JsonValue =>
  valueAt(pageAnswer(stepsOf(observation, action)[step], question), ['result']) ?? null;
