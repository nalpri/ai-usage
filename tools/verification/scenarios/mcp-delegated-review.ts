import type { JsonValue } from '../digest';
import { type Awaited, type Observation, type Step, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { answerTo, talk, toldBy, usesTool } from './conversations';
import {
  besideEngine,
  delegationFixture,
  factsOf,
  leftToChance,
  NEW_JOB,
  PENDING,
  startOf,
  untilItEnds,
  untilItRuns,
} from './delegations';
import { reviewRequest, SLOW_CHECKOUT } from './reviews';
import { sharedCases } from './shared-cases';
import { stepsOf } from './step-results';

const REQUEST = reviewRequest(SLOW_CHECKOUT);

/** What the first question of an earlier conversation was answered. */
const told = (step: string, location: string): string => `<from ${step}: messages/1/result/content/0/text/${location}>`;

const JOB = told('started', 'job/jobId');

/** Where a conversation has the job it asked about. */
const TOLD_JOB = 'messages/1/result/content/0/text/job';

/** Only a conversation in which everything was answered may be repeated. */
const statusOnce = ({ holds, meanwhile }: Awaited): Step => ({
  ...talk(usesTool('delegation.status', { jobId: JOB })),
  until: {
    holds,
    meanwhile: { ...meanwhile, ending: ['exited'], exitCode: [0], stderr: [''], unanswered: [[]], unasked: [[]] },
  },
});

const toldIn = (observation: Observation, step: string, question = 1): JsonValue =>
  toldBy(stepsOf(observation, 'delegated')[step], question);

/** An assistant that hands a review to another harness, watches it, stops it and judges it. */
export const mcpDelegatedReview: Scenario = {
  cases: [
    ...sharedCases('mcp.delegated-review'),
    {
      expected: {
        asked: { result: 'cancelling', state: 'running' },
        ended: { ...PENDING, executed: 'cancelled', state: 'cancelled' },
        outcome: 'routes-available',
        running: { ...PENDING, executed: 'running', isReserved: true, state: 'running' },
        started: NEW_JOB,
      },
      id: 'mcp.delegated-review/from-start-to-end',
      project: (observation) => ({
        asked: {
          result: valueAt(toldIn(observation, 'cancelled'), ['result']) ?? null,
          state: valueAt(toldIn(observation, 'cancelled'), ['state']) ?? null,
        },
        ended: factsOf(valueAt(toldIn(observation, 'ended'), ['job'])),
        outcome: valueAt(toldIn(observation, 'qualified'), ['qualification', 'outcome']) ?? null,
        running: factsOf(valueAt(toldIn(observation, 'running'), ['job'])),
        started: startOf(toldIn(observation, 'started')),
      }),
    },
    {
      // Nothing came of it that could hold. Whether a result is wanted is never for an assistant to say.
      expected: {
        acceptance: { evaluation: null, isRefused: true },
        listed: {
          state: 'cancelled',
          status: { accepted: 'pending', executed: 'cancelled', verified: 'not-verified' },
        },
        verification: { evaluation: null, reason: 'not-ended' },
      },
      id: 'mcp.delegated-review/not-for-an-assistant',
      project: (observation) => {
        const [verification, acceptance, list] = [1, 2, 3].map((question) =>
          toldIn(observation, 'evaluated', question),
        );
        const listed = (key: string): JsonValue => valueAt(list ?? null, ['jobs', 0, key]) ?? null;
        return {
          acceptance: {
            evaluation: valueAt(acceptance ?? null, ['evaluationId']) ?? null,
            isRefused: valueAt(answerTo(stepsOf(observation, 'delegated').evaluated, 2), ['isError']) ?? false,
          },
          listed: { state: listed('state'), status: listed('status') },
          verification: {
            evaluation: valueAt(verification ?? null, ['evaluationId']) ?? null,
            reason: valueAt(verification ?? null, ['refusal', 'reason']) ?? null,
          },
        };
      },
    },
  ],
  fixture: delegationFixture('mcp.delegated-review'),
  id: 'mcp.delegated-review',
  perform: async ({ play }) => {
    await play(
      'delegated',
      besideEngine({
        qualified: talk(usesTool('delegation.qualify', { request: REQUEST })),
        started: talk(
          usesTool('delegation.start', {
            idempotencyKey: 'synthetic-key-1',
            request: REQUEST,
            selection: {
              kind: 'choice',
              qualificationId: told('qualified', 'qualification/qualificationId'),
              routeId: told('qualified', 'qualification/admissibleRouteIds/0'),
              selectorVersion: 'synthetic/1',
            },
          }),
        ),
        running: statusOnce(untilItRuns(TOLD_JOB)),
        cancelled: talk(usesTool('delegation.cancel', { jobId: JOB })),
        ended: statusOnce(untilItEnds(TOLD_JOB, 'cancelled')),
        evaluated: talk(
          usesTool('delegation.evaluate', {
            evaluation: { checks: ['read the change'], kind: 'verification', verdict: 'refuted' },
            jobId: JOB,
          }),
          usesTool('delegation.evaluate', { evaluation: { kind: 'acceptance', verdict: 'accepted' }, jobId: JOB }),
          usesTool('delegation.list', { limit: 1 }),
        ),
      }),
      new Date(Date.UTC(2026, 6, 15, 10)).toISOString(),
    );
  },
  undecided: leftToChance('delegated'),
};
