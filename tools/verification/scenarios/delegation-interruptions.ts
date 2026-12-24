import type { JsonValue } from '../digest';
import { NO_EFFECTS, recordOf, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import {
  besideEngine,
  delegationFixture,
  type Fields,
  factsIn,
  factsOf,
  jobHasEnded,
  jobIsRunning,
  jobOf,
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
import { effectsOfActions } from './projections';
import { reviewRequest, SLOW_CHECKOUT } from './reviews';
import { sharedCases } from './shared-cases';
import { cli, stepsOf } from './step-results';

const instant = (minute: number): string => new Date(Date.UTC(2026, 6, 15, 11, minute)).toISOString();

const REQUEST = reviewRequest();
const SLOW_REQUEST = reviewRequest(SLOW_CHECKOUT);

const LEFT_BY_AN_ENGINE = ['engine/rendezvous.json', 'usage-store.sqlite.engine.lock'].map(
  (file) => `<home>/.config/ai-usage/${file}`,
);
/** Each action that kills its engine, and the next one, whose engine takes the place of that one. */
const KILLED_THEN_REPLACED = [
  ['crashed', 'outlived'],
  ['crashed again', 'recovered'],
] as const;

/** The one that was asked for last. No two that are listed so were asked for in one instant. */
const LAST_JOB = cli('delegation', 'list', '--limit', '1', '--json');

/** A review that is at work when its engine ends. */
const unendedReview = (key: string, qualified: string) => ({
  start: start(SLOW_REQUEST, qualified, key),
  running: jobIsRunning('start'),
});

/** Reviews that somebody stops, or that lose the engine that watches them. */
export const delegationInterruptions: Scenario = {
  cases: [
    ...sharedCases('delegation.interruptions', {
      endings: KILLED_THEN_REPLACED.map(([action]) => ({ action, ending: 'signalled null', process: 'engine' })),
      // What other programs find the engine by stays behind it, until the next one takes its place.
      files: KILLED_THEN_REPLACED.flatMap(([killed, replaced]) => [
        ...LEFT_BY_AN_ENGINE.map((path) => ({ action: killed, change: 'added', kind: 'file', mode: '600', path })),
        ...LEFT_BY_AN_ENGINE.map((path) => ({ action: replaced, change: 'removed', path })),
      ]),
      mayLeaveRunning: ['crashed', 'outlived', 'crashed again'],
    }),
    {
      // While one runs, nobody starts the same again nor another one on the same account.
      expected: {
        other: { reason: 'pool-busy', reused: false, state: 'refused' },
        running: {
          accepted: 'pending',
          executed: 'running',
          isReserved: true,
          state: 'running',
          verified: 'not-verified',
        },
        same: { reason: 'target-reserved', reused: false, state: 'refused' },
        slow: NEW_JOB,
      },
      id: 'delegation.interruptions/reserved-while-running',
      project: (observation) => ({
        other: startIn(observation, 'cancelled', 'other'),
        running: factsIn(observation, 'cancelled', 'running'),
        same: startIn(observation, 'cancelled', 'same'),
        slow: startIn(observation, 'cancelled', 'start'),
      }),
    },
    {
      expected: {
        again: { result: 'already-ended', state: 'cancelled' },
        asked: { result: 'cancelling', state: 'running' },
        ended: { ...PENDING, executed: 'cancelled', state: 'cancelled' },
        // The place is free again at once.
        next: NEW_JOB,
        unknown: { result: 'not-found', state: null },
      },
      id: 'delegation.interruptions/cancelled',
      project: (observation) => {
        const steps = stepsOf(observation, 'cancelled');
        const answered = (step: string, question = 0): JsonValue => {
          const answer = pageAnswer(steps[step], question);
          return { result: valueAt(answer, ['result']) ?? null, state: valueAt(answer, ['state']) ?? null };
        };
        return {
          again: answered('cancel again'),
          asked: answered('cancel'),
          ended: factsIn(observation, 'cancelled', 'ended'),
          next: startIn(observation, 'cancelled', 'next'),
          unknown: answered('cancel again', 1),
        };
      },
    },
    {
      // While a reviewer goes on without its engine nobody starts another one, neither on its checkout nor on another one
      // with its account, and nobody stops it either. One that ended with its engine keeps no place, and which of the two
      // happens is not for this case to say.
      expected: {
        isLost: true,
        isReservedAsLongAsItRuns: true,
        otherCheckout: 'as told',
        othersBesideIt: 0,
        sameCheckout: 'as told',
        stopped: 'as told',
      },
      id: 'delegation.interruptions/kept-while-its-reviewer-runs',
      project: (observation) => {
        const { cancel, list = null } = stepsOf(observation, 'outlived');
        const { calls, leftRunning } = recordOf(observation, 'outlived');
        const { isReserved = null, state = null } = factsOf(valueAt(list, ['stdout', 'jobs', 0])) as Fields;
        const goesOn = leftRunning > 0;
        const answer = valueAt(pageAnswer(cancel), ['result']) ?? null;
        /** Without a reviewer that goes on the first of the two has the place, which another case is about. */
        const refusal = (step: string, reason: string): JsonValue => {
          const started = startIn(observation, 'outlived', step);
          return !goesOn || valueAt(started, ['reason']) === reason ? 'as told' : started;
        };
        return {
          isLost: state === 'lost',
          isReservedAsLongAsItRuns: isReserved === goesOn,
          otherCheckout: refusal('other', 'pool-busy'),
          othersBesideIt: goesOn ? reviewsAmong(calls).length : 0,
          sameCheckout: refusal('same', 'target-reserved'),
          stopped: answer === (goesOn ? 'not-cancellable-lost' : 'already-ended') ? 'as told' : answer,
        };
      },
    },
    {
      // Once it is gone, the next one who asks for its checkout is not refused.
      expected: NEW_JOB,
      id: 'delegation.interruptions/free-once-its-reviewer-is-gone',
      project: (observation) => startIn(observation, 'crashed again', 'start'),
    },
    {
      // Nobody knows how it went, and it says so. Its place is free, since its process is gone.
      expected: {
        listed: { ...PENDING, executed: 'unknown', state: 'lost' },
        next: NEW_JOB,
      },
      id: 'delegation.interruptions/lost-with-its-engine',
      project: (observation) => ({
        listed: factsOf(valueAt(stepsOf(observation, 'recovered').list ?? null, ['stdout', 'jobs', 0])),
        next: startIn(observation, 'recovered', 'start'),
      }),
    },
    {
      // An engine told to end ends the reviewer first, and nothing is running according to anybody.
      expected: {
        live: [],
        page: [
          { ...PENDING, executed: 'failed', state: 'failed' },
          { ...PENDING, executed: 'unknown', state: 'lost' },
        ],
        status: { ...PENDING, executed: 'failed', state: 'failed' },
      },
      id: 'delegation.interruptions/ended-with-its-engine',
      project: (observation) => {
        const { live = null, page: asked, status = null } = stepsOf(observation, 'afterwards');
        const listed = valueAt(pageAnswer(asked), ['jobs']);
        return {
          live: valueAt(live, ['stdout', 'jobs']) ?? null,
          page: Array.isArray(listed) ? listed.map((job: JsonValue) => factsOf(job)) : null,
          status: factsOf(valueAt(status, ['stdout'])),
        };
      },
    },
    {
      expected: [NO_EFFECTS],
      id: 'delegation.interruptions/questions-change-nothing',
      project: (observation) => effectsOfActions(observation, ['afterwards']),
    },
  ],
  fixture: delegationFixture('delegation.interruptions'),
  id: 'delegation.interruptions',
  perform: async ({ play }) => {
    await play(
      'cancelled',
      besideEngine({
        qualified: qualify(SLOW_REQUEST),
        'other qualified': qualify(REQUEST),
        start: start(SLOW_REQUEST, 'qualified', 'synthetic-key-3'),
        running: jobIsRunning('start'),
        same: start(SLOW_REQUEST, 'qualified', 'synthetic-key-4'),
        other: start(REQUEST, 'other qualified', 'synthetic-key-5'),
        cancel: page(['delegation.cancel', { jobId: jobOf('start') }]),
        ended: jobHasEnded('start', 'cancelled'),
        'cancel again': page(
          ['delegation.cancel', { jobId: jobOf('start') }],
          ['delegation.cancel', { jobId: '50000000-0000-4000-8000-000000000001' }],
          ['delegation.jobs', { liveOnly: true }],
        ),
        next: start(REQUEST, 'other qualified', 'synthetic-key-6'),
        finished: jobHasEnded('next'),
      }),
      instant(0),
    );
    await play(
      'crashed',
      // The reviewer has nothing more to do: it stays until it is stopped, and changes nothing meanwhile.
      besideEngine(
        { qualified: qualify(SLOW_REQUEST), ...unendedReview('synthetic-key-7', 'qualified') },
        { engineIsKilled: true, leavesRunning: true },
      ),
      instant(1),
    );
    await play(
      'outlived',
      besideEngine({
        list: LAST_JOB,
        same: start(SLOW_REQUEST, 'crashed/qualified', 'synthetic-key-8'),
        other: start(REQUEST, 'cancelled/other qualified', 'synthetic-key-11'),
        cancel: page(['delegation.cancel', { jobId: '<from list: stdout/jobs/0/jobId>' }]),
      }),
      instant(2),
    );
    await play(
      'crashed again',
      besideEngine(unendedReview('synthetic-key-9', 'crashed/qualified'), { engineIsKilled: true }),
      instant(3),
    );
    await play(
      'recovered',
      besideEngine({
        list: LAST_JOB,
        qualified: qualify(SLOW_REQUEST),
        ...unendedReview('synthetic-key-10', 'qualified'),
      }),
      instant(4),
    );
    await play(
      'afterwards',
      {
        kind: 'steps',
        steps: {
          live: cli('delegation', 'list', '--live', '--json'),
          page: page(['delegation.jobs', { limit: 2 }]),
          status: cli('delegation', 'status', '<from page: answers/0/value/jobs/0/jobId>', '--json'),
        },
      },
      instant(5),
    );
  },
  undecided: leftToChance('cancelled', 'crashed', 'outlived', 'crashed again', 'recovered'),
};
