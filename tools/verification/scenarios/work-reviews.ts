import type { Fixture } from '../sandbox/fixture';
import { found, review as given, known } from './synthetic-github';
import { from, LOGIN, mergedAt, seen } from './work-found';
import {
  type Change,
  combined,
  detached,
  failedPull,
  issueKey,
  july,
  linkOfTask,
  merged,
  milestones,
  OTHER,
  pull,
  pullKey,
  task,
  together,
  type Write,
  waits,
} from './work-writes';

type Files = Fixture['files'];

const WAITED_SINCE = july(13);
/** Somebody waits for the review of a request from a moment on. */
const review = (number: number, since = WAITED_SINCE, revision = 1): Change =>
  waits(since, 'A review', { kind: 'pull-request-review', linkKey: pullKey(number), since }, revision);
const waiting = (number: number, title: string, since = WAITED_SINCE, others: readonly number[] = []): Write[] =>
  task({ changes: [review(number, since)], links: [number, ...others].map(pullKey), number, title });
/** A look at a request that nobody had reviewed. */
const unreviewed = (number: number, observedAt = july(14), more = {}): Write =>
  pull(number, { observedAt, reviewDecision: 'REVIEW_REQUIRED', updatedAt: july(13), ...more });

/** Tasks that wait for a review before GitHub is asked, one for each way in which a wait ends or goes on. */
export const BEFORE_REVIEWS: readonly Write[] = [
  ...waiting(37, 'Waits, and was seen to be merged', july(14, '12:00')),
  pull(37, {
    ...merged(july(14, '13:00')),
    history: milestones([july(14, '13:00'), 'closed']),
    observedAt: july(14, '14:00'),
  }),
  ...waiting(38, 'Waits, and was seen as it began', july(13, '12:00')),
  // Nobody told then what had become of it.
  unreviewed(38, july(13, '12:00'), { history: null }),
  ...waiting(39, 'Waits, and the clock of GitHub is ahead'),
  unreviewed(39),
  ...waiting(61, 'Waits, and is reviewed as it is seen'),
  unreviewed(61),
  ...waiting(62, 'Waits, and is merged as it is seen'),
  ...waiting(41, 'Waits, and was seen when it changed'),
  unreviewed(41),
  // The one before had the request first, and gets its branch.
  ...task({
    changes: [review(41, july(14, '10:00'))],
    createdAt: july(12, '12:00'),
    links: [pullKey(41)],
    number: 56,
    title: 'Waits for the same one since it was reviewed',
  }),
  ...waiting(42, 'Waits, and was never seen'),
  ...waiting(43, 'Waits for one that is merged'),
  ...task({
    changes: [review(43)],
    links: [pullKey(43)],
    machine: OTHER,
    number: 76,
    title: 'Waits for one that is merged, on another machine',
  }),
  ...waiting(44, 'Waits since it was merged'),
  ...waiting(55, 'Waits, and it was merged a minute before'),
  ...waiting(58, 'Waits, and it is merged by a clock that is ahead'),
  // Somebody else looks at the very moment of the first run, and the store keeps one look of each moment.
  ...waiting(45, 'Waits, and is seen twice at one moment'),
  unreviewed(45),
  unreviewed(45, july(15, '10:05')),
  ...waiting(46, 'Waits since the last change, and has another one that is merged', july(14, '18:30'), [43]),
  // The review of this one was dismissed before anybody asked.
  ...waiting(50, 'Waits, and it is closed'),
  unreviewed(50),
  ...waiting(53, 'Waits, and was seen before', july(14, '12:00')),
  unreviewed(53),
  ...waiting(57, 'Waits, and no review was needed'),
  ...waiting(63, 'Waits, and somebody only commented'),
  // Of what was seen before, the last look that told of another review counts.
  ...waiting(59, 'Waits, and the last look failed'),
  unreviewed(59),
  unreviewed(59, july(14, '10:00')),
  failedPull(59, 'timeout', { observedAt: july(14, '11:00') }),
  ...waiting(60, 'Waits, and was seen with its review'),
  unreviewed(60),
  pull(60, { observedAt: july(14, '12:00'), reviewDecision: 'APPROVED', updatedAt: july(14, '11:00') }),
  // This one was approved before the look that did not know it yet, and something else changed since.
  ...waiting(66, 'Waits, and the last look told of the same review'),
  unreviewed(66),
  pull(66, { observedAt: july(14, '10:00'), reviewDecision: 'APPROVED', updatedAt: july(14, '08:00') }),
  ...task({ links: [issueKey('SHOP-47')], number: 47, title: 'Waits for the request of a task in it' }),
  ...task({ links: [issueKey('SHOP-47'), pullKey(51)], number: 48, title: 'Is in a task that waits' }),
  combined(47, [48], 'SHOP-47', july(13)),
  together(47, review(51, july(13, '12:00'), 2)),
  ...task({
    changes: [review(43), detached(july(13), linkOfTask(72, 0))],
    links: [pullKey(43)],
    number: 72,
    title: 'Waits for one that somebody took away',
  }),
  ...task({
    changes: [waits(WAITED_SINCE, 'Somebody')],
    links: [pullKey(43)],
    number: 75,
    title: 'Waits for somebody, and has one that is merged',
  }),
];

/**
 * What GitHub says of each request. The branches of some are everybody's, and no task has them. Two are of nobody's task,
 * and the search finds them.
 */
export const REVIEWS: Files = {
  ...LOGIN,
  ...found('example', 'mine', ['example/shop', 64, 65]),
  ...seen(64, from('main')),
  ...seen(65, from('HEAD')),
  // Whoever asks gave this review.
  ...seen(38, { reviewDecision: 'APPROVED' }),
  ...known(38, { reviews: { nodes: [given('APPROVED', 'gardener', '2026-07-14T18:30:00Z')] } }, 'example/shop'),
  ...seen(39, { reviewDecision: 'APPROVED', updatedAt: '2026-07-15T10:06:00Z' }),
  ...seen(41, { reviewDecision: 'CHANGES_REQUESTED', updatedAt: '2026-07-14T09:00:00Z' }),
  ...seen(42, from('develop', { reviewDecision: 'CHANGES_REQUESTED' })),
  ...seen(43, from('master', mergedAt('2026-07-14T18:31:00Z'))),
  ...seen(44, { ...mergedAt('2026-07-13T09:00:00Z'), reviewDecision: 'APPROVED' }),
  ...seen(45, { reviewDecision: 'APPROVED' }),
  ...seen(46, { reviewDecision: 'APPROVED' }),
  ...seen(50, { closedAt: '2026-07-14T18:00:00Z', reviewDecision: 'DISMISSED', state: 'CLOSED' }),
  ...seen(51, mergedAt('2026-07-14T18:00:00Z')),
  ...seen(53, from('trunk', { reviewDecision: 'APPROVED' })),
  ...seen(55, mergedAt('2026-07-13T08:59:00Z')),
  ...seen(57, from('development')),
  ...seen(58, mergedAt('2026-07-15T10:06:00Z')),
  ...seen(59, { reviewDecision: 'APPROVED' }),
  ...seen(60, { reviewDecision: 'APPROVED' }),
  ...seen(61, { reviewDecision: 'APPROVED', updatedAt: '2026-07-15T10:05:00Z' }),
  ...seen(62, mergedAt('2026-07-15T10:05:00Z')),
  ...seen(63, { reviewDecision: 'COMMENTED' }),
  ...seen(66, { reviewDecision: 'APPROVED' }),
};
/**
 * What GitHub says after five minutes. There is another review of one now, and a first one of four. One review is what it
 * was, although something else changed, one was given before the first look, and one is asked for again.
 */
export const LATER_REVIEWS: Files = {
  ...seen(41, { reviewDecision: 'REVIEW_REQUIRED', updatedAt: '2026-07-15T10:08:00Z' }),
  // Whoever closed it has the review all the same.
  ...seen(
    42,
    from('develop', {
      closedAt: '2026-07-15T10:07:00Z',
      reviewDecision: 'APPROVED',
      state: 'CLOSED',
      updatedAt: '2026-07-15T10:07:00Z',
    }),
  ),
  ...seen(45, { reviewDecision: 'APPROVED', updatedAt: '2026-07-15T10:08:00Z' }),
  ...seen(46, { reviewDecision: 'CHANGES_REQUESTED', updatedAt: '2026-07-15T10:01:00Z' }),
  ...seen(50, { reviewDecision: 'COMMENTED', updatedAt: '2026-07-15T10:08:00Z' }),
  ...seen(53, from('trunk', { reviewDecision: 'APPROVED', updatedAt: '2026-07-15T10:08:00Z' })),
  ...seen(57, from('development', { reviewDecision: 'APPROVED', updatedAt: '2026-07-15T10:08:00Z' })),
  ...seen(63, { reviewDecision: 'APPROVED', updatedAt: '2026-07-15T10:08:00Z' }),
};
