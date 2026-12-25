import type { Fixture } from '../sandbox/fixture';
import { address, configuration, configured, found, known, linking, shown } from './synthetic-github';
import {
  branchKey,
  type Change,
  combined,
  desktopRead,
  detached,
  ended,
  issueKey,
  july,
  linkOfTask,
  merged,
  milestones,
  OTHER,
  pull,
  pullKey,
  separated,
  sessionId,
  sessionKey,
  takenAway,
  task,
  together,
  type Write,
  waits,
} from './work-writes';

type Files = Fixture['files'];
const SHOP = 'example/shop';
/** So many things can belong to a task. */
const MOST_LINKS = 64;
const branches = (count: number, name: string): string[] =>
  Array.from({ length: count }, (_, index) => branchKey(`${name}-${index}`));

const WAITED_SINCE = july(13);
/** Somebody waits for the review of a request from a moment on. */
const review = (number: number, since = WAITED_SINCE, revision = 1): Change =>
  waits(since, 'A review', { kind: 'pull-request-review', linkKey: pullKey(number), since }, revision);
const waiting = (number: number, title: string, since = WAITED_SINCE): Write[] =>
  task({ changes: [review(number, since)], links: [pullKey(number)], number, title });
/** A look at a request that nobody had reviewed. */
const unreviewed = (number: number, observedAt = july(14)): Write =>
  pull(number, { observedAt, reviewDecision: 'REVIEW_REQUIRED', updatedAt: july(13) });

/** A Session of the last days for each, and the request that it notes as its own. */
const NOTED: Readonly<Record<number, number>> = {
  8: 8,
  31: 31,
  32: 32,
  33: 33,
  34: 33,
  36: 36,
  38: 38,
  39: 39,
  40: 40,
  49: 49,
  51: 51,
  54: 54,
};
export const NOTING_SESSIONS: Files = Object.fromEntries(
  Object.entries(NOTED).flatMap(([session, request]) =>
    Object.entries(linking(sessionId(Number(session)), july(14), [address(request, SHOP)])),
  ),
);
const own = (number: number): string => sessionKey('claude', number);

/** A Session of Claude Desktop that lists requests, and says which ones are its own. */
const listing = (number: number, requests: readonly [number: number, own: boolean][]) => ({
  change: {
    declaredPullRequests: requests.map(([request, isOwn]) => ({
      baseRef: null,
      branch: null,
      host: 'github.com',
      number: request,
      own: isOwn,
      repository: SHOP,
      state: 'open',
      url: null,
    })),
  },
  lastActivityAt: july(14, '10:00'),
  number,
  place: '/work/repository',
  title: `Session ${number}`,
});

/** Tasks that somebody follows before GitHub is asked, one for each way in which a request may be of one. */
export const BEFORE_REQUESTS: readonly Write[] = [
  desktopRead(july(14, '10:00'), [
    listing(32, [[32, true]]),
    listing(35, [
      [35, true],
      [50, false],
    ]),
  ]),
  ...task({
    links: [issueKey('SHOP-25'), branchKey('SHOP-9/fork')],
    number: 4,
    title: 'Kept another task for an hour',
  }),
  ...task({
    links: [issueKey('SHOP-25'), branchKey('change-4')],
    number: 25,
    title: 'Has the branch, and is a task of its own again',
  }),
  combined(4, [25], 'SHOP-25', july(13)),
  separated(4, july(13, '10:00')),
  ...task({
    changes: [ended(july(13))],
    links: [branchKey('change-5')],
    number: 5,
    title: 'Had the branch, and ended',
  }),
  ...task({ links: branches(MOST_LINKS, 'full'), number: 6, title: 'Has the branch, and no room' }),
  ...task({ links: [own(8), branchKey('fix/SHOP-38/door')], number: 7, title: 'Has a Session and a branch' }),
  ...task({
    links: [own(8), branchKey('fix/SHOP-38/door')],
    number: 8,
    title: 'Has the same Session and the same branch',
  }),
  ...task({ links: [issueKey('SHOP-9'), issueKey('SHOP-24')], number: 9, title: 'Has two tickets' }),
  ...task({ links: [issueKey('SHOP-11')], machine: OTHER, number: 11, title: 'Has the ticket on another machine' }),
  ...task({
    links: [branchKey('SHOP-24/change')],
    number: 24,
    title: 'Has the branch, which names a ticket',
  }),
  ...task({ links: [issueKey('SHOP-10')], number: 10, title: 'Has the ticket of a review' }),
  ...task({ changes: [ended(july(13))], links: [issueKey('SHOP-13')], number: 13, title: 'Had the ticket, and ended' }),
  ...task({ links: [issueKey('SHOP-14')], number: 14, title: 'Has a ticket' }),
  ...task({ links: [issueKey('SHOP-14')], number: 15, title: 'Has the same ticket' }),
  ...task({
    changes: [detached(july(13), linkOfTask(23, 0))],
    links: [pullKey(23), branchKey('change-23')],
    number: 23,
    title: 'Had the request, which somebody took away',
  }),
  ...task({
    links: [own(31), ...branches(MOST_LINKS - 2, 'last')],
    number: 31,
    title: 'Has the Session of a request that nobody searched, and room for it alone',
  }),
  ...task({
    changes: [ended(july(13))],
    links: [own(32)],
    number: 32,
    title: 'Had the Session of a request, and ended',
  }),
  ...task({ links: [own(33)], number: 33, title: 'Has one Session of a request' }),
  ...task({ links: [own(34)], number: 34, title: 'Has another Session of the same' }),
  ...task({ links: [own(35)], number: 35, title: 'Has a Session of Desktop' }),
  ...task({
    changes: [detached(july(13), linkOfTask(36, 1))],
    links: [own(36), pullKey(90)],
    number: 36,
    title: 'Has the Session, and had another request',
  }),
  ...waiting(37, 'Waits, and was seen to be merged', july(14, '12:00')),
  pull(37, {
    ...merged(july(14, '13:00')),
    history: milestones([july(14, '13:00'), 'closed']),
    observedAt: july(14, '14:00'),
  }),
  ...task({
    changes: [takenAway(july(13), own(38)), detached(july(13), linkOfTask(38, 2)), review(38, july(13, '12:00'))],
    links: [pullKey(38), own(38), issueKey('SHOP-38')],
    number: 38,
    title: 'Waits, was seen as it began, and somebody took its Session and its ticket away',
  }),
  unreviewed(38, july(13, '12:00')),
  ...task({
    changes: [review(39)],
    links: [pullKey(39), ...branches(MOST_LINKS - 1, 'other')],
    number: 39,
    title: 'Waits, and has no room',
  }),
  unreviewed(39),
  ...task({
    links: [own(40), own(54), ...branches(MOST_LINKS - 3, 'room')],
    number: 40,
    title: 'Has the Sessions of two requests, and room for one',
  }),
  ...task({ links: [issueKey('SHOP-47')], number: 47, title: 'Keeps another task' }),
  ...task({
    links: [issueKey('SHOP-47'), own(49), pullKey(51), branchKey('change-52')],
    number: 48,
    title: 'Is kept, and has all of them',
  }),
  combined(47, [48], 'SHOP-47', july(13)),
  together(47, review(51, july(13, '12:00'), 2)),
  ...waiting(50, 'Waits, and has a request that a Session only lists'),
  unreviewed(50),
  ...waiting(41, 'Waits, and was seen when it changed'),
  unreviewed(41),
  ...task({
    changes: [review(41, july(14, '10:00'))],
    links: [pullKey(41)],
    number: 56,
    title: 'Waits for the same one since it was reviewed',
  }),
  ...waiting(42, 'Waits, and was never seen'),
  ...waiting(43, 'Waits for one that is merged'),
  ...waiting(44, 'Waits since it was merged'),
  ...waiting(55, 'Waits, and it was merged a minute before'),
  // Somebody else looks at the very moment of the first run, and the store keeps one look of each moment.
  ...waiting(45, 'Waits, and is seen twice at one moment'),
  unreviewed(45),
  unreviewed(45, july(15, '10:05')),
  ...waiting(46, 'Waits since the last change', july(14, '18:30')),
  ...waiting(53, 'Waits, and was seen before', july(14, '12:00')),
  unreviewed(53),
];

const seen = (number: number, more = {}): Files => ({ ...shown(SHOP, number, more), ...known(number, {}, SHOP) });
const mergedAt = (at: string) => ({ closedAt: at, mergedAt: at, state: 'MERGED' });
/** The name of a branch has so many letters at most. */
const LONGEST_BRANCH = 255;
/** A request from a branch, and what else is known of it. */
const from = (headRefName: string, more = {}) => ({ headRefName, ...more });

/** What GitHub says of each request. Only what a task is made of or found by is different. */
export const REQUESTS: Files = {
  ...configuration(configured({ accounts: [{ ghUser: 'gardener', host: 'github.com', owner: 'example' }] })),
  ...found(
    'example',
    'mine',
    ['Example/Shop', 1],
    [SHOP, 2, 3, 4, 5, 6, 7, 8, 9, 11, 14, 15, 16, 18, 23, 24, 32, 33, 35, 36, 52],
  ),
  ...found('example', 'asked', [SHOP, 21]),
  // One of them is ours, and somebody asked our team.
  ...found('example', 'team', [SHOP, 22, 4]),
  // The search still has two that are no longer open.
  ...seen(1, from('SHOP-9-door', { title: '  Paint the shop  ', ...mergedAt('2026-07-14T18:00:00Z') })),
  ...seen(2, from('other/SHOP-11', { closedAt: '2026-07-14T18:00:00Z', state: 'CLOSED' })),
  ...seen(3, from('SHOP-13', { title: `é${'t'.repeat(198)}\u{1f331} and more` })),
  ...seen(4, from('change-4')),
  ...seen(5, from('change-5', { title: ' ' })),
  ...seen(6, from('full-1')),
  // The branch of a fork has the name of another one, and names a ticket all the same.
  ...seen(7, from('SHOP-9/fork', { isCrossRepository: true })),
  ...seen(8, from('main')),
  ...seen(9, from('SHOP-9/SHOP-9')),
  ...seen(16, from('SHOP-16/SHOP-17')),
  // One task has a request whose branch names this ticket, among others.
  ...seen(18, from('fix/SHOP-16')),
  ...seen(24, from('SHOP-24/change')),
  ...seen(52, from('change-52')),
  // The first one in the order of their names makes the task of the ticket, and the others belong to it.
  ...seen(11, from('SHOP-11')),
  ...seen(15, from('again/SHOP-11')),
  ...seen(14, from('SHOP-14')),
  ...seen(21, from('SHOP-10/review')),
  ...seen(22, from('change-4')),
  ...seen(23, from('change-23')),
  // The Session of this one says more than the branch, which another task has.
  ...seen(32, from('change-4')),
  ...seen(33, from('HEAD')),
  ...seen(35, from('b'.repeat(LONGEST_BRANCH + 1))),
  ...seen(36, from('fix/SHOP-38/door')),
  ...seen(38, from('SHOP-38/change', { reviewDecision: 'APPROVED' })),
  // The clock of GitHub is ahead of ours.
  ...seen(39, { reviewDecision: 'APPROVED', updatedAt: '2026-07-15T10:06:00Z' }),
  ...seen(49, from('b'.repeat(LONGEST_BRANCH))),
  ...seen(50, { closedAt: '2026-07-14T18:00:00Z', reviewDecision: 'DISMISSED', state: 'CLOSED' }),
  ...seen(51, mergedAt('2026-07-14T18:00:00Z')),
  ...seen(41, { reviewDecision: 'CHANGES_REQUESTED', updatedAt: '2026-07-14T09:00:00Z' }),
  ...seen(42, { reviewDecision: 'CHANGES_REQUESTED' }),
  ...seen(43, mergedAt('2026-07-14T18:00:00Z')),
  ...seen(44, mergedAt('2026-07-13T09:00:00Z')),
  ...seen(55, mergedAt('2026-07-13T08:59:00Z')),
  ...seen(45, { reviewDecision: 'APPROVED' }),
  ...seen(46, { reviewDecision: 'APPROVED' }),
  ...seen(53, { reviewDecision: 'APPROVED' }),
};
/**
 * What GitHub says after five minutes. Two waits end, as there is another review now. One review is what it was, although
 * something else changed, one was given before the first look, and one is asked for again. And three requests are there that
 * were not.
 */
export const LATER_REQUESTS: Files = {
  ...seen(41, { reviewDecision: 'REVIEW_REQUIRED', updatedAt: '2026-07-15T10:08:00Z' }),
  // Whoever closed it has the review all the same.
  ...seen(42, {
    closedAt: '2026-07-15T10:07:00Z',
    reviewDecision: 'APPROVED',
    state: 'CLOSED',
    updatedAt: '2026-07-15T10:07:00Z',
  }),
  ...seen(45, { reviewDecision: 'APPROVED', updatedAt: '2026-07-15T10:08:00Z' }),
  ...seen(46, { reviewDecision: 'CHANGES_REQUESTED', updatedAt: '2026-07-15T10:01:00Z' }),
  ...seen(50, { reviewDecision: 'COMMENTED', updatedAt: '2026-07-15T10:08:00Z' }),
  ...seen(53, { reviewDecision: 'APPROVED', updatedAt: '2026-07-15T10:08:00Z' }),
  ...seen(31),
  ...seen(40),
  ...seen(54),
};
