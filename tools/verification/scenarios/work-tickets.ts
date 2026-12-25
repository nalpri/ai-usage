import type { Fixture } from '../sandbox/fixture';
import { changed, configured, listed, mine, placeOf, ticket } from './synthetic-jira';
import {
  assigned,
  branchKey,
  combined,
  desktopRead,
  detached,
  dismissed,
  ended,
  failedPull,
  issue,
  issueKey,
  july,
  linkOfTask,
  merged,
  OTHER,
  pull,
  pullKey,
  task,
  together,
  type Write,
  waits,
} from './work-writes';

type Files = Fixture['files'];
const shop = (number: number): string => `SHOP-${number}`;
/** So many things can belong to a task. */
const MOST_LINKS = 64;

const WAITED_SINCE = july(13);
/** A task that waits for a change of a ticket from a moment on, and may have another one. */
const waiting = (number: number, title: string, since = WAITED_SINCE, others: readonly string[] = []): Write[] =>
  task({
    changes: [waits(since, 'Somebody else', { kind: 'jira-update', linkKey: issueKey(shop(number)), since })],
    links: [shop(number), ...others].map(issueKey),
    number,
    title,
  });
/** What Jira said of a ticket in the time that somebody waits for it. */
const seen = (number: number, status: string, observedAt = july(14), updatedAt = july(13, '12:00')): Write =>
  issue(shop(number), { observedAt, status, updatedAt });
/** So often it was seen since it had another status. */
const seenAgain = (number: number, times: number): Write[] =>
  Array.from({ length: times }, (_, index) => seen(number, 'To Do', july(14, `0${index + 1}:00`), july(11)));
/** A task that follows a request which comes from a branch. */
const following = (number: number, title: string, headRef: string, more = {}): Write[] => [
  ...task({ links: [pullKey(number)], number, title }),
  pull(number, { headRef, observedAt: july(14), ...more }),
];

/** Old tasks that have as many links as they can. Two hundred links of a kind are read, from the newest one on. */
const FULL_TASKS = [60, 61, 62, 63];
const full = (keyOf: (number: number) => string): Write[] =>
  FULL_TASKS.flatMap((number, index) =>
    task({
      createdAt: july(1),
      links: Array.from({ length: MOST_LINKS }, (_, position) => keyOf(1000 + index * MOST_LINKS + position)),
      number,
      title: `Has all that it can have, ${number}`,
    }),
  );
/** The followed requests of the newer tasks are three, so the last one that is read of the older ones is this one. */
const LAST_READ = 1000 + 200 - 3 - 1;

/** Tasks that somebody follows before Jira is asked, one for each way in which a ticket may be of one. */
export const BEFORE_TICKETS: readonly Write[] = [
  desktopRead(july(14, '10:00'), [
    {
      change: { writtenBranches: ['SHOP-20', 'SHOP-1'] },
      lastActivityAt: july(14, '10:00'),
      number: 20,
      place: '/work/repository',
      title: 'Session 20',
    },
  ]),
  ...task({ links: [issueKey('SHOP-1')], number: 1, title: 'Follows a ticket' }),
  ...task({ links: ['jira:other/SHOP-2'], number: 2, title: 'Follows one of another site' }),
  ...task({ changes: [ended(july(13))], links: [issueKey('SHOP-3')], number: 3, title: 'Followed one, and ended' }),
  ...task({
    changes: [detached(july(13), linkOfTask(4, 0))],
    links: [issueKey('SHOP-4'), branchKey('change-4')],
    number: 4,
    title: 'Followed one, which somebody took away',
  }),
  ...task({ links: [issueKey('SHOP-5')], number: 5, title: 'Keeps another task' }),
  ...task({ links: [issueKey('SHOP-5'), issueKey('SHOP-6')], number: 6, title: 'Is kept, and has one more' }),
  combined(5, [6], 'SHOP-5', july(13)),
  ...task({ links: [issueKey('SHOP-29')], number: 29, title: 'Kept another task, and ended' }),
  ...task({ links: [issueKey('SHOP-29'), issueKey('SHOP-30')], number: 30, title: 'Was kept, and has one more' }),
  combined(29, [30], 'SHOP-29', july(13)),
  together(29, ended(july(14), null, 2)),
  ...following(7, 'Follows a request', 'fix/SHOP-7/door'),
  ...following(8, 'Follows a request that cannot be read any more', 'SHOP-8'),
  failedPull(8, 'network', { observedAt: july(15) }),
  ...following(9, 'Follows a request that is merged', 'SHOP-9/SHOP-10', merged(july(14))),
  ...full(pullKey),
  pull(LAST_READ, { headRef: 'SHOP-90' }),
  pull(LAST_READ + 1, { headRef: 'SHOP-91' }),
  ...waiting(11, 'Waits, and was seen before'),
  seen(11, 'In Progress'),
  ...waiting(12, 'Waits, and was never seen'),
  ...waiting(13, 'Waits since the last change', july(14, '18:30')),
  ...waiting(14, 'Waits, and has the same status'),
  seen(14, 'To Do'),
  ...waiting(15, 'Waits, and nobody knows when it changed'),
  seen(15, 'In Progress', july(14), july(11)),
  // The other one is looked at again without this one.
  ...waiting(16, 'Waits for one that is not there any more', WAITED_SINCE, ['SHOP-14']),
  seen(16, 'In Progress'),
  ...waiting(17, 'Waits, and had another status in between'),
  // Nothing of what was seen changed since somebody waits.
  seen(17, 'In Progress', july(13, '12:00'), july(11)),
  seen(17, 'To Do', july(13, '18:00'), july(11)),
  seen(17, 'n'.repeat(100), july(14), july(11)),
  ...waiting(18, 'Waits for what changes later than now'),
  seen(18, 'In Progress'),
  ...waiting(19, 'Waits, and had another status five looks ago'),
  seen(19, 'In Progress', july(13, '12:00'), july(11)),
  ...seenAgain(19, 4),
  ...task({ links: [issueKey('SHOP-23')], machine: OTHER, number: 23, title: 'Follows one on another machine' }),
  ...waiting(24, 'Waits, and was seen before that alone'),
  seen(24, 'In Progress', july(12), july(11)),
  ...waiting(25, 'Waits, and was seen at that moment'),
  seen(25, 'In Progress', WAITED_SINCE, july(11)),
  ...waiting(26, 'Waits, and had another status after the change'),
  seen(26, 'In Progress', july(15, '08:00')),
  ...waiting(27, 'Waits, and was seen at the moment of the change'),
  seen(27, 'In Progress', july(14, '18:30')),
  ...waiting(28, 'Waits for what changes at this moment'),
  seen(28, 'In Progress'),
  // Of two looks at one moment the first one counts, and Jira is asked at this very moment.
  ...waiting(31, 'Waits, and was seen at the moment of the look'),
  seen(31, 'In Progress'),
  seen(31, 'In Progress', july(15, '10:05')),
  ...task({ createdAt: july(13), links: [issueKey('SHOP-32')], number: 32, title: 'Follows one since a day later' }),
  assigned(july(13), ['SHOP-1', 'SHOP-40', 'SHOP-41']),
  dismissed(40, 'SHOP-40', july(13, '10:00')),
];

/** What Jira says of each ticket. Only what a wait ends with is different. */
export const TICKETS: Files = {
  ...configured({}),
  ...mine(listed(['SHOP-1', 'SHOP-21', 'SHOP-40'])),
  ...Object.assign(
    {},
    ...[1, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17, 19, 20, 21, 24, 26, 27, 31, 32, 40, 90].map((number) =>
      ticket(shop(number)),
    ),
  ),
  ...ticket('SHOP-15', { updated: '' }),
  ...ticket('SHOP-18', { updated: '2026-07-15T10:05:00.001Z' }),
  // Another spelling is another status.
  ...ticket('SHOP-25', { status: { name: 'in progress', statusCategory: { key: 'indeterminate' } } }),
  ...ticket('SHOP-28', { updated: '2026-07-15T10:05:00.000Z' }),
};
/**
 * What it says after five minutes. One wait ends, one that could not be told cannot be told any more, and one ends with
 * what was seen before, since its ticket is not there now.
 */
export const LATER_TICKETS: Files = {
  ...changed(listed(['SHOP-12', 'SHOP-14', 'SHOP-18'])),
  ...ticket('SHOP-12', {
    status: { name: '\u0436'.repeat(100), statusCategory: { key: 'done' } },
    updated: '2026-07-15T10:07:00Z',
  }),
  ...ticket('SHOP-14', { updated: '2026-07-15T10:07:00Z' }),
};
export const NOT_THERE_LATER = [placeOf('SHOP-18.json')];

/** More tickets than are read of the tasks. The newest one is of another site, and takes the place of none. */
export const MANY_TICKETS: readonly Write[] = [
  ...full((number) => issueKey(shop(number))),
  ...task({ links: ['jira:other/SHOP-1'], number: 1, title: 'Follows one of another site' }),
];
