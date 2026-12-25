import type { Fixture } from '../sandbox/fixture';
import { address, configuration, configured, found, known, linking, shown } from './synthetic-github';
import {
  branchKey,
  combined,
  desktopRead,
  detached,
  ended,
  issueKey,
  july,
  linkOfTask,
  pull,
  pullKey,
  sessionId,
  sessionKey,
  takenAway,
  task,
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
/** A task that waits for the review of a request from a moment on. */
const waiting = (number: number, title: string, since = WAITED_SINCE): Write[] =>
  task({
    changes: [waits(since, 'A review', { kind: 'pull-request-review', linkKey: pullKey(number), since })],
    links: [pullKey(number)],
    number,
    title,
  });

/** A Session of the last days for each, and the request that it notes as its own. */
const NOTED: Readonly<Record<number, number>> = {
  31: 31,
  32: 32,
  33: 33,
  34: 33,
  36: 36,
  37: 37,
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
  ...task({ links: [branchKey('change-4')], number: 4, title: 'Has the branch' }),
  ...task({
    changes: [ended(july(13))],
    links: [branchKey('change-5')],
    number: 5,
    title: 'Had the branch, and ended',
  }),
  ...task({ links: branches(MOST_LINKS, 'full'), number: 6, title: 'Has the branch, and no room' }),
  ...task({ links: [issueKey('SHOP-9')], number: 9, title: 'Has the ticket' }),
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
  ...task({ links: [own(31)], number: 31, title: 'Has the Session of a request that nobody searched' }),
  ...task({ links: [own(32)], number: 32, title: 'Has the Session of a request' }),
  ...task({ links: [own(33)], number: 33, title: 'Has one Session of a request' }),
  ...task({ links: [own(34)], number: 34, title: 'Has another Session of the same' }),
  ...task({ links: [own(35)], number: 35, title: 'Has a Session of Desktop' }),
  ...task({
    changes: [detached(july(13), linkOfTask(36, 1))],
    links: [own(36), pullKey(90)],
    number: 36,
    title: 'Has the Session, and had another request',
  }),
  ...task({ links: [pullKey(37)], number: 37, title: 'Has the request, and not its Session' }),
  ...task({
    changes: [takenAway(july(13), own(38))],
    links: [pullKey(38), own(38)],
    number: 38,
    title: 'Has the request, and somebody took its Session away',
  }),
  ...task({
    links: [pullKey(39), ...branches(MOST_LINKS - 1, 'other')],
    number: 39,
    title: 'Has the request, and no room',
  }),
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
  ...waiting(41, 'Waits, and was seen without a review'),
  pull(41, { observedAt: july(14), reviewDecision: 'REVIEW_REQUIRED', updatedAt: july(13, '12:00') }),
  ...waiting(42, 'Waits, and was never seen'),
  ...waiting(43, 'Waits for one that is merged'),
  ...waiting(44, 'Waits since it was merged'),
  ...waiting(45, 'Waits for a review that nobody gave'),
  ...waiting(46, 'Waits since the last change', july(14, '18:30')),
  ...waiting(53, 'Waits, and was seen before', july(14, '12:00')),
  pull(53, { observedAt: july(14), reviewDecision: 'REVIEW_REQUIRED', updatedAt: july(13, '12:00') }),
];

const seen = (number: number, more = {}): Files => ({ ...shown(SHOP, number, more), ...known(number, {}, SHOP) });
/** A request from a branch, and what else is known of it. */
const from = (headRefName: string, more = {}) => ({ headRefName, ...more });

/** What GitHub says of each request. Only what a task is made of or found by is different. */
export const REQUESTS: Files = {
  ...configuration(configured({ accounts: [{ ghUser: 'gardener', host: 'github.com', owner: 'example' }] })),
  ...found(
    'example',
    'mine',
    ['Example/Shop', 1],
    [SHOP, 2, 3, 4, 5, 6, 7, 8, 9, 11, 13, 14, 15, 16, 18, 23, 24, 32, 33, 35, 36, 52],
  ),
  ...found('example', 'asked', [SHOP, 21]),
  ...found('example', 'team', [SHOP, 22]),
  ...seen(1, { title: '  Paint the shop  ' }),
  ...seen(2, { title: ' ' }),
  ...seen(3, { title: `é${'t'.repeat(198)}\u{1f331} and more` }),
  ...seen(4, from('change-4')),
  ...seen(5, from('change-5')),
  ...seen(6, from('full-1')),
  // The branch of a fork has the name of another one.
  ...seen(7, from('change-4', { isCrossRepository: true })),
  ...seen(8, from('main')),
  ...seen(9, from('fix/SHOP-9/door')),
  ...seen(16, from('SHOP-16/SHOP-17')),
  ...seen(18, from('SHOP-9-door')),
  ...seen(24, from('SHOP-24/change')),
  ...seen(52, from('change-52')),
  // The first one makes the task of the ticket, and the second one belongs to it.
  ...seen(11, from('SHOP-11')),
  ...seen(15, from('again/SHOP-11')),
  ...seen(13, from('SHOP-13')),
  ...seen(14, from('SHOP-14')),
  ...seen(21, from('SHOP-10/review')),
  ...seen(22, from('change-4')),
  ...seen(23, from('change-23')),
  ...Object.assign({}, ...[31, 32, 33, 35, 36, 37, 38, 39, 49, 50, 51].map((number) => seen(number))),
  ...seen(41, { reviewDecision: 'APPROVED' }),
  ...seen(42, { reviewDecision: 'CHANGES_REQUESTED' }),
  ...seen(43, { closedAt: '2026-07-14T18:00:00Z', mergedAt: '2026-07-14T18:00:00Z', state: 'MERGED' }),
  ...seen(44, { closedAt: '2026-07-13T09:00:00Z', mergedAt: '2026-07-13T09:00:00Z', state: 'MERGED' }),
  ...seen(45, { reviewDecision: 'REVIEW_REQUIRED' }),
  ...seen(46, { reviewDecision: 'APPROVED' }),
  ...seen(53, { reviewDecision: 'APPROVED' }),
};
/**
 * What GitHub says after five minutes. Two waits end: the review of one is another one now, and the other one has its first.
 * One review is what it was, although something else changed, and one was given before the first look. And two requests are
 * there that were not.
 */
export const LATER_REQUESTS: Files = {
  ...seen(42, { reviewDecision: 'APPROVED', updatedAt: '2026-07-15T10:07:00Z' }),
  ...seen(45, { reviewDecision: 'APPROVED', updatedAt: '2026-07-15T10:08:00Z' }),
  ...seen(46, { reviewDecision: 'CHANGES_REQUESTED', updatedAt: '2026-07-15T10:01:00Z' }),
  ...seen(53, { reviewDecision: 'APPROVED', updatedAt: '2026-07-15T10:08:00Z' }),
  ...seen(40),
  ...seen(54),
};
