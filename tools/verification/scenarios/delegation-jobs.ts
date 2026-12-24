import type { JsonValue } from '../digest';
import { type Observation, recordOf, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { CLIENT_NAME, talk, toldBy, usesTool } from './conversations';
import {
  besideEngine,
  delegationFixture,
  factsIn,
  jobHasEnded,
  jobOf,
  jobStatus,
  leftToChance,
  NEW_JOB,
  PENDING,
  page,
  pageAnswer,
  qualify,
  reviewsAmong,
  start,
  startIn,
} from './delegations';
import { CHECKOUT, FINDING, HEAD, MODEL, PARENT, REVIEW_SESSION, reviewRequest } from './reviews';
import { sharedCases } from './shared-cases';
import { stepsOf } from './step-results';

const instant = (minute: number): string => new Date(Date.UTC(2026, 6, 15, 10, minute)).toISOString();

const REQUEST = reviewRequest();
const SCOPE = { commit: 'HEAD', kind: 'commit' };

/** What each review was started with. */
const reviewsIn = (observation: Observation, action: string): JsonValue[] =>
  reviewsAmong(recordOf(observation, action).calls).map(({ arguments: given, requests }) => {
    const told = (method: string, key: string): JsonValue =>
      valueAt(requests.find((request) => request.method === method)?.parameters ?? null, [key]) ?? null;
    const prompt = told('read', 'text');
    return {
      checkout: given[2] ?? null,
      isDeep: valueAt(requests[0]?.parameters ?? null, ['AI_USAGE_DELEGATION_DEPTH']) ?? null,
      isReadOnly: given[given.indexOf('-s') + 1] === 'read-only',
      // The shape its answer must have is in a file, which only the owner of the machine can open.
      schemaMode: told('schema', 'mode'),
      startedIn: valueAt(requests[0]?.parameters ?? null, ['directory']) ?? null,
      // The change and what was asked reach the reviewer, and nobody who lists the processes.
      tellsTheChange:
        typeof prompt === 'string' && prompt.includes('+export const total = 1;') && prompt.includes(REQUEST.objective),
      tellsTheProcessTable: given.some((argument) => argument.includes(REQUEST.objective)),
    };
  });

const OTHER_WORK = reviewRequest(CHECKOUT, { objective: 'Other work' });

const statusOf = (observation: Observation, step: string): JsonValue =>
  valueAt(stepsOf(observation, 'reviewed')[step] ?? null, ['stdout']) ?? null;

/**
 * Who judged it, and whether each was answered with the judgment that is then told of the job, and with no refusal. An
 * answer that says so and is an error all the same is for the comparison to find.
 */
const judgmentsIn = (observation: Observation): JsonValue => {
  const { accept, verify } = stepsOf(observation, 'reviewed');
  const judgments: (readonly [readonly (number | string)[], JsonValue])[] = [
    [['verifications', 0], toldBy(verify, 1)],
    [['acceptance'], pageAnswer(accept)],
  ];
  return judgments.map(([which, answer]) => {
    const judgment = valueAt(statusOf(observation, 'accepted'), ['evaluations', ...which]) ?? null;
    const [recorded, answered] = [judgment, answer].map((said) => valueAt(said, ['evaluationId']));
    return {
      author: valueAt(judgment, ['author']) ?? null,
      isTheOneAnswered:
        typeof recorded === 'string' && recorded === answered && (valueAt(answer, ['refusal']) ?? null) === null,
      label: valueAt(judgment, ['authorLabel']) ?? null,
    };
  });
};

/** A review handed to another harness, from what would happen to what its owner thinks of it. */
export const delegationJobs: Scenario = {
  cases: [
    ...sharedCases('delegation.jobs'),
    {
      // It says who could do it, and nobody does, not even when it is taken for more than it is.
      expected: {
        jobs: { jobs: [], omitted: 0, skipped: 0 },
        outcomes: ['routes-available', 'routes-available'],
        reviews: [],
        start: { reason: 'qualification-mismatch', reused: false, state: 'refused' },
      },
      id: 'delegation.jobs/simulation-starts-nothing',
      project: (observation) => {
        const { command, page: asked } = stepsOf(observation, 'simulated');
        return {
          jobs: pageAnswer(asked, 2),
          outcomes: [pageAnswer(asked, 1), valueAt(command ?? null, ['stdout']) ?? null].map(
            (qualification) => valueAt(qualification, ['outcome']) ?? null,
          ),
          reviews: reviewsIn(observation, 'simulated'),
          start: startIn(observation, 'simulated', 'start'),
        };
      },
    },
    {
      expected: [
        {
          checkout: CHECKOUT,
          isDeep: '1',
          isReadOnly: true,
          schemaMode: '600',
          startedIn: CHECKOUT,
          tellsTheChange: true,
          tellsTheProcessTable: false,
        },
      ],
      id: 'delegation.jobs/one-read-only-review',
      project: (observation) => reviewsIn(observation, 'reviewed'),
    },
    {
      expected: {
        finding: FINDING,
        frozen: { baseSha: PARENT, headRef: 'HEAD', headSha: HEAD },
        model: { modelRequested: MODEL, modelResolved: 'unknown' },
        session: REVIEW_SESSION,
        tokens: { cachedInputTokens: 20, inputTokens: 100, outputTokens: 30 },
      },
      id: 'delegation.jobs/result',
      project: (observation) => {
        const job = statusOf(observation, 'finished');
        const parts = (key: string, names: readonly string[]): JsonValue =>
          Object.fromEntries(names.map((name) => [name, valueAt(job, [key, name]) ?? null]));
        return {
          finding: valueAt(job, ['result', 'findings', 0]) ?? null,
          frozen: parts('frozenScope', ['baseSha', 'headRef', 'headSha']),
          model: parts('route', ['modelRequested', 'modelResolved']),
          session: valueAt(job, ['nativeSessionId']) ?? null,
          tokens: parts('usage', ['cachedInputTokens', 'inputTokens', 'outputTokens']),
        };
      },
    },
    {
      // That it ran, that it holds and that its owner wants it are three things, and none says another.
      expected: {
        accepted: {
          ...PENDING,
          accepted: 'rejected',
          executed: 'succeeded',
          state: 'finished',
          verified: 'partially-confirmed',
        },
        finished: { ...PENDING, executed: 'succeeded', state: 'finished' },
        judges: [
          { author: 'calling-model', isTheOneAnswered: true, label: CLIENT_NAME },
          { author: 'operator', isTheOneAnswered: true, label: 'web' },
        ],
        verified: { ...PENDING, executed: 'succeeded', state: 'finished', verified: 'partially-confirmed' },
      },
      id: 'delegation.jobs/three-separate-facts',
      project: (observation) => ({
        accepted: factsIn(observation, 'reviewed', 'accepted'),
        finished: factsIn(observation, 'reviewed', 'finished'),
        judges: judgmentsIn(observation),
        verified: factsIn(observation, 'reviewed', 'verified'),
      }),
    },
    {
      expected: {
        abstained: { reason: null, reused: false, state: 'abstained' },
        again: { reason: null, reused: true, state: 'finished' },
        'another request': { reason: 'idempotency-conflict', reused: null, state: null },
        first: NEW_JOB,
        isTheSame: true,
      },
      id: 'delegation.jobs/one-key-one-job',
      project: (observation) => {
        const { again = null, start: first = null } = stepsOf(observation, 'reviewed');
        const [one, other] = [first, again].map((answer) => valueAt(answer, ['stdout', 'job', 'jobId']) ?? null);
        return {
          abstained: startIn(observation, 'reviewed', 'abstained'),
          again: startIn(observation, 'reviewed', 'again'),
          'another request': startIn(observation, 'reviewed', 'another request'),
          first: startIn(observation, 'reviewed', 'start'),
          isTheSame: one !== null && one === other,
        };
      },
    },
    {
      // The same checkout and the same change, and still another request than the one that was qualified.
      expected: { reason: 'qualification-mismatch', reused: false, state: 'refused' },
      id: 'delegation.jobs/qualified-for-one-request',
      project: (observation) => startIn(observation, 'reviewed', 'another request, another key'),
    },
  ],
  fixture: delegationFixture('delegation.jobs'),
  id: 'delegation.jobs',
  perform: async ({ play }) => {
    await play(
      'simulated',
      besideEngine({
        command: qualify(REQUEST, '--simulation'),
        page: page(
          ['delegation.settings'],
          ['delegation.simulate', { checkoutPath: CHECKOUT, scope: SCOPE, taskCategory: 'correctness' }],
          ['delegation.jobs'],
        ),
        start: start(REQUEST, 'command', 'synthetic-key-0'),
      }),
      instant(0),
    );
    await play(
      'reviewed',
      besideEngine({
        qualified: qualify(REQUEST),
        start: start(REQUEST, 'qualified', 'synthetic-key-1'),
        finished: jobHasEnded('start'),
        again: start(REQUEST, 'qualified', 'synthetic-key-1'),
        'another request': start(OTHER_WORK, 'qualified', 'synthetic-key-1'),
        'another request, another key': start(OTHER_WORK, 'qualified', 'synthetic-key-3'),
        verify: talk(
          usesTool('delegation.evaluate', {
            evaluation: { checks: ['read the finding'], kind: 'verification', verdict: 'partially-confirmed' },
            jobId: jobOf('start'),
          }),
        ),
        verified: jobStatus('start'),
        accept: page([
          'delegation.recordAcceptance',
          { jobId: jobOf('start'), note: 'Not wanted', verdict: 'rejected' },
        ]),
        accepted: jobStatus('start'),
        abstained: start(REQUEST, 'qualified', 'synthetic-key-2', '--abstain', 'keep-with-caller'),
      }),
      instant(1),
    );
  },
  undecided: leftToChance('simulated', 'reviewed'),
};
