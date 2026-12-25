import type { JsonValue } from '../digest';
import { NO_EFFECTS, type Observation, recordOf, valueAt } from '../replay/action';
import { BEGUN } from '../replay/begun-reviews';
import type { Scenario } from '../replay/replay';
import { besideEngine, leftToChance, page, pageAnswer } from './delegations';
import { engineCommand } from './engine-requests';
import { answersOf, effectsOfActions, listIn, pick, type Row } from './projections';
import {
  attemptOf,
  attemptsIn,
  attemptsOn,
  factsOf,
  instant,
  isRunning,
  outcomeOf,
  prepareReviews,
  releasing,
  resultOf,
  reviewersAmong,
  reviewFixture,
  SESSION,
  start,
  stopping,
  transcript,
  unendedReview,
} from './review-attempts';
import { CHECKOUT, checkoutsNamed, SLOW_CHECKOUT } from './reviews';
import { sharedCases } from './shared-cases';
import { stepsOf } from './step-results';
import { reviewerSettingsFor } from './synthetic-reviewer';

/** A session in a checkout of its own, whose review goes on as well. */
const OTHER = { harness: 'claude', sourceSessionId: '40000000-0000-4000-8000-000000000006' } as const;

/** What stays behind an engine that was killed, until the next one takes its place. */
export const LEFT_BY_AN_ENGINE = ['engine/rendezvous.json', 'usage-store.sqlite.engine.lock'].map(
  (file) => `<home>/.config/ai-usage/${file}`,
);
const KILLED_THEN_REPLACED = [
  ['crashed', 'outlived'],
  ['crashed again', 'recovered'],
] as const;

const UNKNOWN = { candidate: 'first model', result: null, state: 'lost', stopAsked: null };
const releasedIn = (observation: Observation, action: string, step: string): JsonValue =>
  pick((pageAnswer(stepsOf(observation, action)[step]) ?? {}) as Row, ['evidence', 'releasedAt', 'result']);
const RELEASED = { evidence: 'process-absent', releasedAt: instant(5), result: 'released' };
const latestIn = (observation: Observation, action: string, step: string): JsonValue =>
  factsOf(attemptsIn(observation, action, step)[0] ?? {});
/** Without the identifiers in it. */
const reasonOf = (attempt: Row | undefined): JsonValue =>
  String(attempt?.failureReason).replaceAll(/<[^<>]*(?:<[^<>]*>)?>/g, '_');

/** Reviews that lose the engine that watches them. Nobody knows how such a review went, and the application says so. */
export const workReviewInterruptions: Scenario = {
  cases: [
    ...sharedCases('work.review-interruptions', {
      endings: KILLED_THEN_REPLACED.map(([action]) => ({ action, ending: 'signalled null', process: 'engine' })),
      files: KILLED_THEN_REPLACED.flatMap(([killed, replaced]) => [
        ...LEFT_BY_AN_ENGINE.map((path) => ({ action: killed, change: 'added', kind: 'file', mode: '600', path })),
        ...LEFT_BY_AN_ENGINE.map((path) => ({ action: replaced, change: 'removed', path })),
      ]),
      mayLeaveRunning: ['crashed', 'outlived', 'crashed again'],
    }),
    {
      // Its reviewer goes on. The next engine neither takes it over nor stops it, and starts no other one beside it.
      expected: {
        // The refusal in between is a review of its own, and a later one.
        limited: ['lost'],
        listed: {
          ...UNKNOWN,
          ended: instant(4),
          isReserved: true,
          reason:
            'engine restarted while running; a process carrying its launch marker still runs (pid _); it is not adopted or stopped, and the target stays reserved',
          released: null,
        },
        released: { evidence: null, releasedAt: null, result: 'process-found' },
        reviewers: 0,
        same: 'attempt-unresolved',
        stopped: 'not-owned',
      },
      id: 'work.review-interruptions/kept-while-its-reviewer-runs',
      project: (observation) => ({
        limited: attemptsIn(observation, 'outlived', 'only one').map(({ state }) => state ?? null),
        listed: {
          ...(latestIn(observation, 'outlived', 'list') as Row),
          reason: reasonOf(attemptsIn(observation, 'outlived', 'list')[0]),
        },
        released: releasedIn(observation, 'outlived', 'release'),
        reviewers: reviewersAmong(recordOf(observation, 'outlived').calls).length,
        same: outcomeOf(observation, 'outlived', 'same'),
        stopped: resultOf(observation, 'outlived', 'stop'),
      }),
    },
    {
      // Once its reviewer is gone, somebody may let go of the place. The refusal in between is a review of its own.
      expected: {
        again: { evidence: null, releasedAt: null, result: 'not-held' },
        directly: [RELEASED],
        listed: [
          [
            ['refused', false, null],
            ['lost', false, 'process-absent'],
          ],
          [['lost', false, 'process-absent']],
        ],
        released: RELEASED,
      },
      id: 'work.review-interruptions/let-go',
      project: (observation) => ({
        again: releasedIn(observation, 'released', 'release again'),
        // The other one, of which the engine was told without a page.
        directly: listIn(stepsOf(observation, 'released').directly ?? null, ['ends']).map((end) =>
          pick((valueAt(end, [0, 'output']) ?? {}) as Row, ['evidence', 'releasedAt', 'result']),
        ),
        listed: ['list', 'other list'].map((step) =>
          attemptsIn(observation, 'released', step).map((attempt) => {
            const { isReserved = null, released = null, state = null } = factsOf(attempt) as Row;
            return [state, isReserved, released];
          }),
        ),
        released: releasedIn(observation, 'released', 'release'),
      }),
    },
    {
      // Its reviewer ended with its engine. The next engine sees that by itself, and the place is free.
      expected: {
        listed: {
          ...UNKNOWN,
          ended: instant(7),
          isReserved: false,
          reason:
            'engine restarted while running; no process carries its launch marker, so the reservation is released',
          released: 'process-absent',
        },
        next: { reused: false, state: BEGUN },
      },
      id: 'work.review-interruptions/lost-with-its-engine',
      project: (observation) => ({
        listed: latestIn(observation, 'recovered', 'list'),
        next: outcomeOf(observation, 'recovered', 'started'),
      }),
    },
    {
      // An engine that is told to end ends the reviewer first.
      expected: {
        candidate: 'first model',
        ended: instant(7),
        isReserved: false,
        reason:
          'stopped at engine shutdown: the engine terminated its process and saw it exit (terminated by the engine)',
        released: null,
        result: 'error',
        state: 'failed',
        stopAsked: null,
      },
      id: 'work.review-interruptions/ended-with-its-engine',
      project: (observation) =>
        factsOf(listIn(answersOf(observation, 'afterwards')[0] ?? {}, ['value', 'attempts'])[0] ?? {}),
    },
    {
      expected: [NO_EFFECTS],
      id: 'work.review-interruptions/questions-change-nothing',
      project: (observation) => effectsOfActions(observation, ['afterwards']),
    },
  ],
  fixture: reviewFixture('work.review-interruptions', {
    files: { ...checkoutsNamed('other'), ...transcript(OTHER.sourceSessionId, 'other') },
    settings: reviewerSettingsFor(2, [CHECKOUT, SLOW_CHECKOUT, '/work/other']),
  }),
  id: 'work.review-interruptions',
  perform: async ({ play }) => {
    await prepareReviews(play);
    // The reviewer has nothing more to do: it stays until it is stopped, and changes nothing meanwhile.
    await play(
      'crashed',
      besideEngine(
        { ...unendedReview, 'other started': start(OTHER), 'other runs': isRunning(OTHER) },
        { engineIsKilled: true, leavesRunning: true },
      ),
      instant(3),
    );
    await play(
      'outlived',
      besideEngine({
        list: attemptsOn(SESSION.slow),
        same: start(SESSION.slow),
        'only one': page(['workAttempts.list', { limit: 1, target: SESSION.slow }]),
        stop: page(stopping('crashed/started')),
        release: page(releasing('crashed/started')),
      }),
      instant(4),
    );
    await play(
      'released',
      besideEngine({
        release: page(releasing('crashed/started')),
        'release again': page(releasing('crashed/started')),
        directly: {
          kind: 'engine-http',
          requests: [
            engineCommand(1, { attemptId: attemptOf('crashed/other started'), command: 'release-review-reservation' }),
          ],
        },
        list: attemptsOn(SESSION.slow),
        'other list': attemptsOn(OTHER),
      }),
      instant(5),
    );
    await play('crashed again', besideEngine(unendedReview, { engineIsKilled: true }), instant(6));
    await play('recovered', besideEngine({ list: attemptsOn(SESSION.slow), ...unendedReview }), instant(7));
    await play('afterwards', page(['workAttempts.list', { target: SESSION.slow }]), instant(8));
  },
  undecided: leftToChance('crashed', 'outlived', 'released', 'crashed again', 'recovered'),
};
