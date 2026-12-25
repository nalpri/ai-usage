import type { Fixture } from '../sandbox/fixture';
import { address, configuration, configured, found, known, linking, shown } from './synthetic-github';
import {
  branchesRead,
  branchKey,
  combined,
  desktopRead,
  detached,
  ended,
  issueKey,
  july,
  linkOfTask,
  merged,
  OTHER,
  pull,
  pullKey,
  report,
  separated,
  sessionId,
  sessionKey,
  takenAway,
  task,
  taskId,
  together,
  type Write,
  waits,
} from './work-writes';

type Files = Fixture['files'];
const SHOP = 'example/shop';
/** Another repository, which has a branch of the same name. */
export const TILL = 'example/till';
/** So many things can belong to a task. */
const MOST_LINKS = 64;
const branches = (count: number, name: string): string[] =>
  Array.from({ length: count }, (_, index) => branchKey(`${name}-${index}`));

/** A Session of the last days for each, and the requests that it notes as its own. */
const NOTED: Readonly<Record<number, readonly number[]>> = {
  3: [3],
  6: [6],
  8: [8],
  21: [21],
  23: [23],
  29: [50],
  30: [31],
  31: [31, 57],
  32: [32],
  33: [33],
  34: [33],
  36: [36],
  37: [37],
  38: [38],
  39: [39],
  40: [40],
  49: [49],
  50: [50],
  51: [51],
  54: [54],
  56: [56],
};
export const NOTING_SESSIONS: Files = Object.fromEntries(
  Object.entries(NOTED).flatMap(([session, requests]) =>
    Object.entries(
      linking(
        sessionId(Number(session)),
        july(14),
        requests.map((request) => address(request, SHOP)),
      ),
    ),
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

/** Somebody waits for what nobody can look at. */
const FOR_SOMEBODY = waits(july(13), 'Somebody');
/** A request that was merged before anybody asked. Nobody asks about it again, but its branch says of what ticket it was. */
const wasMerged = (number: number, headRef: string, more = {}): Write =>
  pull(number, { ...merged(july(12)), headRef, observedAt: july(14), ...more });

/** The application made this task itself, of the branch of a Session, and somebody took the branch away. */
const MADE_OF_A_BRANCH: readonly Write[] = [
  report(
    [{ branches: ['change-60'], endedAt: july(11), number: 60, startedAt: july(11), title: 'Is made of a branch' }],
    july(12),
  ),
  { ...branchesRead(july(12)), draws: [taskId(60), linkOfTask(60, 0)] },
  together(60, detached(july(13), linkOfTask(60, 0))),
];

/** Tasks that somebody follows before GitHub is asked, one for each way in which a request may be of one. */
export const BEFORE_REQUESTS: readonly Write[] = [
  ...MADE_OF_A_BRANCH,
  desktopRead(july(14, '10:00'), [
    listing(32, [[32, true]]),
    listing(35, [
      [35, true],
      [37, false],
    ]),
  ]),
  // Those that have a branch.
  ...task({
    links: [issueKey('SHOP-25'), branchKey('SHOP-9/fork')],
    number: 4,
    title: 'Kept another task for an hour',
  }),
  ...task({
    links: [issueKey('SHOP-25'), branchKey('change-4'), branchKey('SHOP-10/shelf')],
    number: 25,
    title: 'Has the branch, and is a task of its own again',
  }),
  combined(4, [25], 'SHOP-25', july(13)),
  separated(4, july(13, '10:00')),
  ...task({
    changes: [ended(july(13))],
    links: [branchKey('SHOP-5/door')],
    number: 5,
    title: 'Had the branch, and ended',
  }),
  ...task({ links: branches(MOST_LINKS, 'full'), number: 6, title: 'Has the branch, and no room' }),
  ...task({ links: [own(8), branchKey('fix/SHOP-38/door')], number: 7, title: 'Has a Session and a branch' }),
  ...task({
    changes: [ended(july(13))],
    links: [own(8), branchKey('fix/SHOP-38/door')],
    number: 8,
    title: 'Had the same Session and the same branch, and ended',
  }),
  ...task({
    links: [branchKey('SHOP-26/change')],
    machine: OTHER,
    number: 26,
    title: 'Has the branch on another machine, and nobody follows its ticket',
  }),
  ...task({ links: [branchKey('shop-14')], number: 29, title: 'Has a branch of small letters' }),
  ...task({
    changes: [detached(july(13), linkOfTask(70, 0))],
    links: [branchKey('change-13')],
    number: 70,
    title: 'Had the branch, which somebody took away',
  }),
  // Its last place is free since somebody took a link away.
  ...task({
    changes: [FOR_SOMEBODY, detached(july(13), linkOfTask(24, MOST_LINKS - 1))],
    links: [branchKey('SHOP-24/change'), ...branches(MOST_LINKS - 1, 'last')],
    number: 24,
    title: 'Waits, and has the branch, which names a ticket',
  }),
  // Those that follow a ticket.
  ...task({
    changes: [FOR_SOMEBODY],
    links: [issueKey('SHOP-9'), issueKey('SHOP-24')],
    number: 9,
    title: 'Waits, and has two tickets',
  }),
  ...task({ changes: [ended(july(13))], links: [issueKey('SHOP-9')], number: 62, title: 'Had one too, and ended' }),
  ...task({
    intent: 'review',
    links: [pullKey(94)],
    number: 64,
    of: 'pull-request',
    title: 'Reviewed one of the ticket',
  }),
  wasMerged(94, 'SHOP-9/look', { discoveryRole: 'review-requested' }),
  ...task({ links: [issueKey('SHOP-10')], number: 10, title: 'Has the ticket of a review' }),
  ...task({ links: [issueKey('SHOP-11')], machine: OTHER, number: 11, title: 'Has the ticket on another machine' }),
  ...task({ links: [pullKey(95)], machine: OTHER, number: 12, title: 'Has a request of the ticket there' }),
  wasMerged(95, 'SHOP-11/old'),
  ...task({ changes: [ended(july(13))], links: [issueKey('SHOP-13')], number: 13, title: 'Had the ticket, and ended' }),
  ...task({ links: [issueKey('SHOP-14')], number: 14, title: 'Has a ticket' }),
  ...task({ links: [issueKey('SHOP-14')], number: 15, title: 'Has the same ticket' }),
  ...task({
    links: [issueKey('SHOP-5'), ...branches(MOST_LINKS - 1, 'ticket')],
    number: 65,
    title: 'Has the ticket, and no room',
  }),
  ...task({ links: [issueKey('SHOP-47')], number: 47, title: 'Keeps another task' }),
  ...task({
    links: [issueKey('SHOP-47'), own(49), pullKey(51), branchKey('change-52')],
    number: 48,
    title: 'Is kept, and has all of them',
  }),
  combined(47, [48], 'SHOP-47', july(13)),
  // Those that have a Session.
  ...task({
    changes: [takenAway(july(13), own(3))],
    links: [own(3)],
    number: 28,
    title: 'Had the Session, which somebody took away',
  }),
  ...task({ links: [own(6), pullKey(96)], number: 69, title: 'Has the Session, and another request' }),
  wasMerged(96, 'change-96'),
  ...task({
    changes: [detached(july(13), linkOfTask(36, 1))],
    links: [own(36), pullKey(90)],
    number: 36,
    title: 'Has the Session, and had another request',
  }),
  ...task({
    links: [own(31), own(30), ...branches(MOST_LINKS - 4, 'both')],
    number: 31,
    title: 'Has the Sessions of two requests, and room for both',
  }),
  ...task({ links: [own(32)], number: 32, title: 'Has the Session of a request' }),
  ...task({ links: [own(33)], number: 33, title: 'Has one Session of a request' }),
  ...task({ links: [own(34)], number: 34, title: 'Has another Session of the same' }),
  ...task({ links: [own(35)], number: 35, title: 'Has a Session of Desktop' }),
  ...task({
    links: [own(40), own(54), ...branches(MOST_LINKS - 3, 'room')],
    number: 40,
    title: 'Has the Sessions of two requests, and room for one',
  }),
  ...task({ changes: [ended(july(13))], links: [own(50)], number: 50, title: 'Had the Session, and ended' }),
  ...task({
    links: [own(56), ...branches(MOST_LINKS - 2, 'one')],
    number: 56,
    title: 'Has the Session of a request that nobody can see yet, and room for it alone',
  }),
  // Those that have the request, or had it.
  ...task({
    // It has the branch of the first one. The task that has the second one has no room for a branch.
    changes: [0, 1].map((link) => detached(july(13), linkOfTask(23, link))),
    links: [pullKey(23), pullKey(39), branchKey('SHOP-9/lamp')],
    number: 23,
    title: 'Had the request, which somebody took away, and has its branch',
  }),
  ...task({ links: [pullKey(37)], number: 37, title: 'Has the request, and not its Session' }),
  ...task({
    changes: [waits(july(13), 'A review', { kind: 'pull-request-review', linkKey: pullKey(37), since: july(13) })],
    links: [pullKey(37)],
    number: 71,
    title: 'Has the same request, and waits for its review',
  }),
  // It had the request first, so that the branch would be its own if the machine did not count.
  ...task({
    createdAt: july(11),
    links: [pullKey(51)],
    machine: OTHER,
    number: 46,
    title: 'Has a request on another machine',
  }),
  ...task({
    changes: [takenAway(july(13), own(38)), ...[2, 3].map((link) => detached(july(13), linkOfTask(38, link)))],
    links: [pullKey(38), own(38), issueKey('SHOP-38'), branchKey('SHOP-38/change')],
    number: 38,
    title: 'Has the request, and somebody took its Session, its ticket and its branch away',
  }),
  ...task({
    links: [pullKey(39), ...branches(MOST_LINKS - 1, 'other')],
    number: 39,
    title: 'Has the request, and no room',
  }),
];

/** What GitHub says of a request, and of what became of it. */
export const seen = (number: number, more = {}): Files => ({
  ...shown(SHOP, number, more),
  ...known(number, {}, SHOP),
});
export const mergedAt = (at: string) => ({ closedAt: at, mergedAt: at, state: 'MERGED' });
/** A request from a branch, and what else is known of it. */
export const from = (headRefName: string, more = {}) => ({ headRefName, ...more });
/** The gardener asks about the shop, in which two more branches are everybody's. */
export const LOGIN: Files = configuration(
  configured({
    accounts: [{ ghUser: 'gardener', host: 'github.com', owner: 'example' }],
    // The second one is asked about where a task gets a branch later, and not where it is made with one.
    sharedBranches: ['release', 'SHOP-0/paint'],
  }),
);
/** The name of a branch has so many letters at most. */
const LONGEST_BRANCH = 255;

/** What GitHub says of each request. Only what a task is made of or found by is different. */
export const REQUESTS: Files = {
  ...LOGIN,
  ...found(
    'example',
    'mine',
    ['Example/Shop', 1],
    [TILL, 27],
    [SHOP, 2, 3, 4, 5, 6, 7, 8, 9, 11, 13, 14, 15, 16, 18, 19, 23, 24, 26, 32, 33, 35, 36, 50, 52, 56, 60, 61],
  ),
  ...found('example', 'asked', [SHOP, 21, 49]),
  // One of them is ours, and somebody asked our team.
  ...found('example', 'team', [SHOP, 22, 4]),
  // The search still has two that are no longer open.
  ...seen(1, from('SHOP-9-door', { title: '  Paint the shop  ', ...mergedAt('2026-07-14T18:00:00Z') })),
  ...seen(2, from('SHOP-11', { closedAt: '2026-07-14T18:00:00Z', state: 'CLOSED' })),
  ...shown(TILL, 27, from('change-4')),
  ...known(27, {}, TILL),
  ...seen(3, from('SHOP-13', { title: `é${'t'.repeat(198)}\u{1f331} and more` })),
  ...seen(4, from('change-4')),
  ...seen(5, from('SHOP-5/door', { title: ' ' })),
  ...seen(6, from('full-1')),
  // The branch of a fork is no branch of a task, whoever has one of its name, and names a ticket all the same.
  ...seen(7, from('SHOP-9/fork', { isCrossRepository: true })),
  ...seen(61, from('SHOP-47/roof', { isCrossRepository: true })),
  // This one is everybody's by the settings alone, and says all the same where a new task comes from.
  ...seen(8, from('release')),
  ...seen(9, from('SHOP-9/SHOP-9')),
  ...seen(13, from('change-13')),
  ...seen(16, from('SHOP-16/SHOP-11')),
  ...seen(19, from('SHOP-0/paint')),
  ...seen(24, from('SHOP-24/change')),
  ...seen(26, from('SHOP-26/change')),
  ...seen(52, from('change-52')),
  ...seen(60, from('change-60')),
  // The first one in the order of their names makes the task of the ticket, and the others belong to it. #2 has its branch.
  ...seen(11, from('SHOP-11')),
  ...seen(15, from('again/SHOP-11')),
  ...seen(14, from('SHOP-14')),
  ...seen(21, from('SHOP-10/review')),
  ...seen(22, from('change-4')),
  ...seen(23, from('SHOP-9/lamp')),
  // The Session of this one says more than the branch and the ticket, which others have.
  ...seen(32, from('SHOP-10/shelf')),
  // Two tasks have the Sessions of this one, so its branch decides.
  ...seen(33, from('change-4')),
  ...seen(35, from('b'.repeat(LONGEST_BRANCH + 1))),
  ...seen(36, from('fix/SHOP-38/door')),
  // Nobody looked at it before, so that nobody can tell whether its review is a new one.
  ...seen(37, from('release', { reviewDecision: 'APPROVED' })),
  ...seen(38, from('SHOP-38/change')),
  ...seen(49, from('b'.repeat(LONGEST_BRANCH))),
  ...Object.assign({}, ...[31, 39, 50, 57].map((number) => seen(number))),
};
/** What GitHub says after five minutes: one has a title now, five are there that were not, and one is gone. */
export const LATER_REQUESTS: Files = {
  // The first look at #16 told that its branch names this ticket, among others. This one tells nothing.
  '<work>/gh/16.json': { content: 'nothing\n' },
  ...seen(18, from('fix/SHOP-16')),
  ...seen(5, from('SHOP-5/door', { title: 'Paint the door' })),
  ...Object.assign({}, ...[40, 51, 54, 56].map((number) => seen(number))),
};
