/** What the engine is asked in `engine.work-commands`: every command by its name, in the order in which they are sent. */
import type { HttpRequest, Step } from '../replay/action';
import { engineCommand } from './engine-requests';
import type { Row } from './projections';
import { MACHINE } from './synthetic';
import { TASK } from './work-tasks';
import {
  branchKey,
  issueKey,
  july,
  linkOfTask,
  numbered,
  OTHER,
  pullKey,
  REPOSITORY,
  sessionKey,
  taskId,
} from './work-writes';

/** What is asked of the engine, by what it is about. */
type Asked = Readonly<Record<string, Row>>;

/** The two tasks that are made first, as the answers told of them. */
const MADE = '<from first: ends/0/0/output/result/threadId>';
const FULL = '<from first: ends/1/0/output/result/threadId>';
const NEARLY_FULL = '<from first: ends/12/0/output/result/threadId>';
const REVIEW = '<from first: ends/13/0/output/result/threadId>';
/** Two that are used in another action, too. */
const NEARLY_FULL_LATER = '<from each/first: ends/12/0/output/result/threadId>';
const REVIEW_LATER = '<from each/first: ends/13/0/output/result/threadId>';

/** So many code units of text. */
export const long = (length: number, start = ''): string => start + 'x'.repeat(length - start.length);
/** Two hundred code units are a hundred letters here, and four hundred bytes. In words, thirty of them are left. */
export const LONG_NAME = '🧵'.repeat(100);
export const CUT_NAME = '🧵'.repeat(30);
/** An answer has room for this one, and words that are cut have not. */
export const LONG_NAME_OF_KEPT = long(100, 'Failing checks ');
/** As many as an end can have, and the first as long as it can be. */
export const LONG_OPEN_THINGS = Array.from({ length: 16 }, (_, index) =>
  index === 0 ? long(512) : `${index} is open`,
);
/** Two thousand code units and one byte more, of which nobody takes the blanks away. */
const NOTE = `  The first line\r\nand the second ${long(1966, 'é')} `;
/** The request of another spelling, as somebody copies it. */
export const pullInCapitals = (number: number): string => `github.com/Example/Shop#${number}`;
const sessionBelow = (folder: string, length: number): string => long(length, `session:${MACHINE.id}/codex/${folder}/`);
const LONGEST_KEY = 640;
const longestSession = (number: number): string => sessionBelow(`folder-é-${number}`, LONGEST_KEY);

const onTask = (op: string, threadId: string, told: Row = {}): Row => ({ op, threadId, ...told });
const follow = (threadId: string, expectedRevision: number, to: string, told: Row = {}): Row =>
  onTask('set-follow-state', threadId, { expectedRevision, to, ...told });
const link = (threadId: string, kind: string, key: string): Row => onTask('link', threadId, { key, kind });
const note = (threadId: string, words: string | null): Row => onTask('set-note', threadId, { note: words });
const rename = (threadId: string, title: string): Row => onTask('rename', threadId, { title });
const detach = (threadId: string, linkId: string): Row => onTask('detach-link', threadId, { linkId });
const detachSession = (threadId: string, key: string): Row => onTask('detach-session', threadId, { key });
const separate = (threadId: string, expectedRevision: number): Row =>
  onTask('separate', threadId, { expectedRevision });
const intake = (key: string, dismissed: boolean): Row => ({ dismissed, key: issueKey(key), op: 'dismiss-intake' });
type Seen = readonly (readonly [task: number | string, revision: number])[];
/** Each of these tasks is as it was when somebody looked, by its number and its revision. One keeps the others. */
const combineInto = (kept: number, ticket: string, seen: Seen): Row =>
  onTask('combine', taskId(kept), {
    participants: seen.map(([task, expectedRevision]) => ({
      expectedRevision,
      threadId: typeof task === 'number' ? taskId(task) : task,
    })),
    ticketKey: issueKey(ticket),
  });
/** The first of these tasks keeps the others. */
const combine = (ticket: string, seen: readonly (readonly [number: number, revision: number])[]): Row =>
  combineInto(seen[0]?.[0] ?? 0, ticket, seen);

/** The page names everything each time, also what there is none of. */
const NOTHING_ELSE = { acknowledgedRemainders: [], reason: null, waitingFor: null, waitingOn: null } as const;

/** What somebody does with one task after the other. The first two are used by what comes after all of these. */
const FIRST = {
  'a task': {
    intent: 'analysis',
    links: [
      { key: 'github.com/Example/Shop#40', kind: 'pull-request' },
      { key: pullKey(40), kind: 'pull-request' },
      { key: 'branch:github.com/Example/Shop@Feature/One', kind: 'branch' },
      { key: issueKey('SHOP-40'), kind: 'jira-issue' },
    ],
    objective: 'What it is for',
    op: 'create',
    projectLabel: 'example/shop',
    title: 'Written by hand',
  },
  'a task with as many links as it can have': {
    // Each of the others is as long as a key can be, so that this is a long command, too.
    links: [
      { key: pullKey(100), kind: 'pull-request' },
      ...Array.from({ length: 63 }, (_, index) => ({ key: longestSession(index), kind: 'session' })),
    ],
    op: 'create',
    title: 'Full',
  },
  'a task of nothing but a name': { op: 'create', title: 'Nothing else' },
  'a task that nobody knows': rename(TASK.unknown, 'Nobody'),
  'a link that is taken away': detach(TASK.cost, linkOfTask(25, 0)),
  'a link that was taken away': detach(TASK.cost, linkOfTask(25, 0)),
  'a link of another task': detach(TASK.cost, linkOfTask(28, 0)),
  'a ticket that nobody wants': intake('SHOP-30', true),
  'the same ticket again': intake('SHOP-30', true),
  'a ticket that somebody wants again': intake('SHOP-31', false),
  'a ticket that Jira did not tell of': intake('SHOP-99', true),
  'a task that belongs to another one': note(TASK.combined, 'Nobody reads this'),
  'a task with nearly as many links': {
    links: [
      { key: issueKey('SHOP-61'), kind: 'jira-issue' },
      { key: sessionKey('codex', 9), kind: 'session' },
      ...Array.from({ length: 62 }, (_, index) => ({ key: pullKey(300 + index), kind: 'pull-request' })),
    ],
    op: 'create',
    title: 'Nearly full',
  },
  'a review of the longest words': {
    intent: 'review',
    links: null,
    objective: long(512),
    op: 'create',
    projectLabel: long(200),
    title: LONG_NAME,
  },
  'a task as the page writes it': {
    intent: null,
    links: [],
    objective: null,
    op: 'create',
    projectLabel: null,
    title: 'Nothing beside it',
  },
} as const satisfies Asked;

const LATER = {
  'its request in other letters': link(MADE, 'pull-request', 'github.com/example/SHOP#40'),
  'its branch in other letters': link(MADE, 'branch', 'branch:github.com/EXAMPLE/shop@Feature/One'),
  'a branch whose own name has other letters': link(MADE, 'branch', 'branch:github.com/example/shop@feature/one'),
  'a note': note(MADE, 'Ask the others first'),
  'the same note': note(MADE, 'Ask the others first'),
  'no note': note(MADE, null),
  'another name': rename(MADE, 'Written again'),
  'the same name': rename(MADE, 'Written again'),
  'a wait': follow(MADE, 1, 'waiting'),
  'a state that somebody else changed': follow(MADE, 1, 'done'),
  'the state it has': follow(MADE, 2, 'waiting'),
  'the end': follow(MADE, 2, 'done', { acknowledgedRemainders: ['A review is open'], reason: 'Not needed' }),
  'a wait after the end': follow(MADE, 3, 'waiting'),
  'followed again': follow(MADE, 3, 'following', { ...NOTHING_ELSE, reason: 'Needed after all' }),
  'a Session that was never linked': detachSession(MADE, sessionKey('codex', 4)),
  'the same Session again': detachSession(MADE, sessionKey('codex', 4)),
  'that Session after all': link(MADE, 'session', sessionKey('codex', 4)),
  'and not': detachSession(MADE, sessionKey('codex', 4)),
  'one link more': link(FULL, 'pull-request', pullKey(200)),
  // The time that it names is another one there.
  'a wait for a reviewer': follow(FULL, 1, 'waiting', {
    waitingFor: 'The answer of a reviewer',
    waitingOn: { kind: 'pull-request-review', linkKey: pullKey(100), since: '2026-07-15T12:00:00+02:00' },
  }),
  'another wait before the end of that one': follow(FULL, 2, 'waiting', { waitingFor: 'The answer of another one' }),
} as const satisfies Asked;

/** What is asked of tasks in every state, and with the longest words. */
const EVERYWHERE = {
  'a name of a task that waits': rename(TASK.waits, ' Waits with\nanother name '),
  'what it waits for': detach(TASK.waits, linkOfTask(8, 0)),
  'an end that says all that it can': follow(TASK.files, 1, 'done', {
    acknowledgedRemainders: LONG_OPEN_THINGS,
    reason: long(512),
  }),
  'that end again': follow(TASK.files, 1, 'done'),
  'an end after the end': follow(TASK.files, 2, 'done'),
  'followed as it is': follow(taskId(11), 1, 'following'),
  'a wait for a request of another task': follow(TASK.few, 1, 'waiting', {
    acknowledgedRemainders: ['A question is open'],
    reason: 'Not today',
    waitingFor: long(256),
    waitingOn: { kind: 'pull-request-review', linkKey: pullInCapitals(3), since: july(15) },
  }),
  'a note on a task that ended': note(taskId(9), NOTE),
  'a request of another task, after the end': link(taskId(10), 'pull-request', pullInCapitals(3)),
  'a branch with the sign that ends its repository': link(
    taskId(10),
    'branch',
    'branch:github.com/Example/Shop@Feature@Two words',
  ),
  'a Session below a folder': detachSession(taskId(19), sessionKey('codex/folder', 5)),
  'a link that was taken away, again': link(TASK.cost, 'session', sessionKey('codex', 6)),
  'the one before it': detach(TASK.cost, linkOfTask(25, 0)),
  'no word of a note': onTask('set-note', TASK.cost),
  'no note where there is none': note(TASK.cost, null),
  'a request that an old version wrote': link(taskId(11), 'pull-request', pullKey(11)),
  'a wait for somebody, without a link': follow(taskId(11), 1, 'waiting', { waitingFor: 'Somebody' }),
  'that request taken away': detach(taskId(11), linkOfTask(11, 0)),
  'a task of another machine': rename(TASK.asks, 'Of another machine'),
  'a link that the full task has': link(FULL, 'pull-request', pullKey(100)),
  'one link less': detachSession(NEARLY_FULL, sessionKey('codex', 9)),
  'the last link that it can have': link(NEARLY_FULL, 'pull-request', pullKey(400)),
  'the same number in other digits': link(taskId(10), 'pull-request', `${REPOSITORY}#03`),
  'a name of a task that ended': rename(taskId(9), 'Ended long ago'),
  'its request after the end': detach(taskId(9), linkOfTask(9, 0)),
  'a state that is still to come': follow(taskId(7), 9, 'waiting'),
  'a wait since a moment of another zone': follow(taskId(16), 1, 'waiting', {
    waitingOn: { kind: 'pull-request-review', linkKey: pullKey(16), since: '2026-07-15T12:00:00.1239+02:00' },
  }),
  // Nobody looks whether that is the key of a ticket.
  'a wait for what is no key': follow(taskId(7), 1, 'waiting', {
    waitingOn: { kind: 'jira-update', linkKey: 'The shop', since: july(15) },
  }),
  // Nothing else is done with this one.
  'a note alone': note(taskId(5), 'Synthetic note'),
  // Neither changes the moment at which the task was changed last.
  'the name that it has': rename(taskId(12), 'Review for a team'),
  'the note that it has': note(taskId(24), 'Synthetic note'),
  'a wait of one that is combined, as it was not': follow(TASK.combined, 1, 'waiting'),
  'eight of one ticket': combine(
    'SHOP-24',
    Array.from({ length: 8 }, (_, index) => [20 + index, 1] as const),
  ),
  'an unknown ticket that somebody wants': intake('SHOP-98', false),
  'a ticket that was not put aside': intake('SHOP-14', false),
  'a ticket of another site': { dismissed: true, key: 'jira:other/SHOP-30', op: 'dismiss-intake' },
  'a separation of nothing, as it was not': separate(TASK.waits, 1),
  // The branch of this request names a ticket, which is not one of whoever reviews it.
  'a request for the review': link(REVIEW, 'pull-request', pullKey(15)),
  'one more for a combination': link(TASK.events, 'jira-issue', issueKey('SHOP-21')),
  'with those that are combined': combine('SHOP-21', [
    [21, 2],
    [22, 2],
    [26, 1],
  ]),
  'into one that is combined': combine('SHOP-21', [
    [22, 2],
    [26, 1],
  ]),
  'one that is combined apart': separate(TASK.combined, 2),
} as const satisfies Asked;

/** What somebody does with the tasks of one ticket. */
const TOGETHER = {
  'with one that is of another ticket': combine('SHOP-24', [
    [24, 1],
    [3, 1],
  ]),
  'with one that nobody knows': combine('SHOP-24', [
    [24, 1],
    [99, 1],
  ]),
  'kept by the one that Jira did not make': combine('SHOP-24', [
    [23, 1],
    [24, 1],
  ]),
  'as one was not': combine('SHOP-24', [
    [24, 1],
    [23, 2],
  ]),
  'one waits': follow(taskId(23), 1, 'waiting', { waitingFor: 'Somebody' }),
  'a note of the one that waits': note(taskId(23), 'Synthetic note'),
  'with a note and a wait': combine('SHOP-24', [
    [24, 1],
    [23, 2],
  ]),
  'it waits no more': follow(taskId(23), 2, 'following', NOTHING_ELSE),
  'the note is gone': note(taskId(24), null),
  'as the one that keeps the other was not': combine('SHOP-24', [
    [24, 2],
    [23, 3],
  ]),
  'the other one is gone, too': note(taskId(23), null),
  'for the ticket of another site': {
    ...combine('SHOP-24', [
      [24, 1],
      [23, 3],
    ]),
    ticketKey: 'jira:other/SHOP-24',
  },
  'as they are': combine('SHOP-24', [
    [24, 1],
    [23, 3],
  ]),
  'the one that is kept in the other': rename(taskId(23), 'Not by its own'),
  'a wait for what the other one brought': follow(taskId(24), 2, 'waiting', {
    waitingFor: 'A review',
    waitingOn: { kind: 'pull-request-review', linkKey: pullKey(23), since: july(15) },
  }),
  'apart as it was not': separate(taskId(24), 2),
  'apart while it waits': separate(taskId(24), 3),
  // It waits all the same after that.
  'apart while it waits, again': separate(taskId(24), 3),
  'that request for the one that waits': link(taskId(24), 'pull-request', pullKey(23)),
  'that request of both': detach(taskId(24), linkOfTask(23, 0)),
  'apart while it waits for what was taken away': separate(taskId(24), 3),
  'no wait': follow(taskId(24), 3, 'following'),
  'a link of both': detach(TASK.kept, linkOfTask(22, 1)),
  apart: separate(taskId(24), 4),
  'apart again': separate(taskId(24), 5),
} as const satisfies Asked;

/** Three tasks of a ticket that one of them knows by its branch, and others that Jira made none of. */
const OF_MORE = {
  'its ticket': link(taskId(3), 'jira-issue', issueKey('SHOP-15')),
  'a long name of the one that keeps': rename(taskId(3), LONG_NAME_OF_KEPT),
  'the ticket of another one': link(taskId(4), 'jira-issue', issueKey('SHOP-15')),
  'the other one waits': follow(taskId(4), 1, 'waiting'),
  'and waits no more': follow(taskId(4), 2, 'following'),
  'without one of them': combineInto(15, 'SHOP-15', [
    [15, 2],
    [4, 1],
  ]),
  'with one more than follow it': combineInto(3, 'SHOP-15', [
    [3, 1],
    [4, 3],
    [15, 1],
    [18, 1],
  ]),
  'as two of them were not, into another one': combineInto(15, 'SHOP-15', [
    [15, 2],
    [4, 1],
    [3, 1],
  ]),
  // Each of the next two is one that would be right, but for what it says.
  'three of them, as one was not': combineInto(3, 'SHOP-15', [
    [15, 1],
    [4, 1],
    [3, 1],
  ]),
  'three of them, into another one': combineInto(15, 'SHOP-15', [
    [15, 1],
    [4, 3],
    [3, 1],
  ]),
  // All were made in one moment, so that the first by its identifier keeps the others.
  'three of them': combineInto(3, 'SHOP-15', [
    [15, 1],
    [4, 3],
    [3, 1],
  ]),
  'a branch that another one has': link(taskId(3), 'branch', branchKey('change-4')),
  'one of three by its own': note(taskId(4), 'Nobody reads this'),
  'a wait for what is its own': follow(taskId(3), 2, 'waiting', {
    waitingOn: { kind: 'pull-request-review', linkKey: pullInCapitals(3), since: july(15) },
  }),
  'three apart, as they were not': separate(taskId(3), 2),
  'three apart': separate(taskId(3), 3),
  'by its own again': note(taskId(15), 'By its own'),
  'its request is gone': detach(taskId(15), linkOfTask(15, 0)),
  // Nothing else named the ticket of that one.
  'with the one that lost its request': combineInto(3, 'SHOP-15', [
    [3, 4],
    [4, 5],
    [15, 3],
  ]),
  'the ticket of a task': link(taskId(17), 'jira-issue', issueKey('SHOP-60')),
  'the ticket of an older one': link(taskId(27), 'jira-issue', issueKey('SHOP-60')),
  'the ticket of a review': link(REVIEW_LATER, 'jira-issue', issueKey('SHOP-60')),
  'a Session of the task': link(taskId(17), 'session', sessionKey('codex', 10)),
  'it goes': detachSession(taskId(17), sessionKey('codex', 10)),
  'it is back': link(taskId(17), 'session', sessionKey('codex', 10)),
  'another ticket of the task': link(taskId(17), 'jira-issue', issueKey('SHOP-62')),
  'the ticket of one of another machine': link(TASK.asks, 'jira-issue', issueKey('SHOP-60')),
  'with one of another machine': combineInto(27, 'SHOP-60', [
    [27, 1],
    [28, 1],
  ]),
  'with a review': combineInto(27, 'SHOP-60', [
    [17, 1],
    [27, 1],
    [REVIEW_LATER, 1],
  ]),
  // The name of the review is longer than what an answer may say.
  'refused in too many words': combineInto(27, 'SHOP-60', [
    [17, 1],
    [27, 1],
    [REVIEW_LATER, 2],
  ]),
  'the end of the review': follow(REVIEW_LATER, 1, 'done'),
  'a Session that only one of them wants': detachSession(taskId(27), sessionKey('codex', 4)),
  'with the Session that only one wants': combineInto(27, 'SHOP-60', [
    [17, 1],
    [27, 1],
  ]),
  'the Session that nobody wants': detachSession(taskId(17), sessionKey('codex', 4)),
  'into the older one': combineInto(27, 'SHOP-60', [
    [17, 1],
    [27, 1],
  ]),
  'that Session for both': link(taskId(27), 'session', sessionKey('codex', 10)),
  'a Session of the other one': detachSession(taskId(27), sessionKey('codex', 10)),
  'a wait for the ticket': follow(taskId(27), 2, 'waiting', {
    waitingOn: { kind: 'jira-update', linkKey: issueKey('SHOP-60'), since: july(15) },
  }),
  'two apart': separate(taskId(27), 3),
  'the ticket is awaited no more': follow(taskId(27), 4, 'following'),
  'together again': combineInto(27, 'SHOP-60', [
    [17, 3],
    [27, 5],
  ]),
} as const satisfies Asked;

/** The words of an answer that names the first one are 240 bytes long, which is what an engine sends at most. */
export const NAMES_AT_THE_LIMIT = [long(166), long(167)] as const;

/** The rest of it: an engine lets forty-two commands wait, so that no more are sent before it has carried them out. */
const LASTLY = {
  'a wait in words': follow(taskId(27), 6, 'waiting', { ...NOTHING_ELSE, waitingFor: 'Somebody' }),
  'apart while it waits in words': separate(taskId(27), 7),
  'the ticket of the nearly full one': link(taskId(2), 'jira-issue', issueKey('SHOP-61')),
  'more links than one task can have': combineInto(2, 'SHOP-61', [
    [2, 1],
    [NEARLY_FULL_LATER, 1],
  ]),
  'the end of one that had too many': follow(taskId(2), 1, 'done'),
  'the same ticket for one without a link': link(taskId(18), 'jira-issue', issueKey('SHOP-61')),
  'as many links as one task can have': combineInto(18, 'SHOP-61', [
    [18, 1],
    [NEARLY_FULL_LATER, 1],
  ]),
  'one link more for the one that keeps': link(taskId(18), 'pull-request', pullKey(500)),
  'a Session that the other one lost': detachSession(taskId(18), sessionKey('codex', 9)),
  'the end of one that keeps another': follow(taskId(18), 2, 'done'),
  'apart after the end': separate(taskId(18), 3),
  'the ticket that Jira made it of': detach(taskId(14), linkOfTask(14, 0)),
  // The other one follows it by its branch, so that no link of one is taken away from the other.
  'with the one that has it no more': combine('SHOP-14', [
    [14, 1],
    [6, 1],
  ]),
  'that ticket once more': link(taskId(14), 'jira-issue', issueKey('SHOP-14')),
  'with the one that has it once more': combine('SHOP-14', [
    [14, 1],
    [6, 1],
  ]),
  'a ticket that nobody wants, a minute later': intake('SHOP-30', true),
  'a request of the other one': link(TASK.kept, 'pull-request', pullKey(22)),
  'a long name': rename(TASK.kept, NAMES_AT_THE_LIMIT[0]),
  'refused in as many words as an answer can have': note(TASK.combined, 'Nobody reads this'),
  'a name of one letter more': rename(TASK.kept, NAMES_AT_THE_LIMIT[1]),
  // The refusal is kept as the others are. The engine tells of a command that failed, because an answer cannot say more.
  'refused in one word too many': note(TASK.combined, 'Nobody reads this'),
  'apart after a day': separate(TASK.kept, 2),
} as const satisfies Asked;

/** None of these is a command: the engine takes none of them, and no one can ask for it again. */
const REFUSED = {
  'a combination of one': combine('SHOP-24', [[24, 1]]),
  'a combination that its first task is not in': {
    ...combine('SHOP-24', [
      [23, 1],
      [3, 1],
    ]),
    threadId: taskId(24),
  },
  'a key of another kind': link(taskId(24), 'jira-issue', pullKey(40)),
  'a name of two hundred and one letters': rename(taskId(24), 'x'.repeat(201)),
  'a revision that no task has': separate(taskId(24), 0),
  'a wait of a task that does not wait': follow(taskId(24), 1, 'done', { waitingFor: 'Somebody' }),
  'more links than a task can have': {
    links: Array.from({ length: 65 }, (_, index) => ({ key: pullKey(100 + index), kind: 'pull-request' })),
    op: 'create',
    title: 'Too full',
  },
  'something else beside it': { ...rename(taskId(24), 'Other'), note: null },
  'something that nobody can do': onTask('erase', taskId(24)),
  'a combination of one task and the same': combine('SHOP-24', [
    [24, 5],
    [24, 5],
  ]),
  'a combination of nine': combine(
    'SHOP-24',
    Array.from({ length: 9 }, (_, index) => [20 + index, 1] as const),
  ),
  'something beside a task of a combination': onTask('combine', taskId(24), {
    participants: [24, 23].map((number) => ({ expectedRevision: 5, threadId: taskId(number), title: 'Other' })),
    ticketKey: issueKey('SHOP-24'),
  }),
  'a hundred and one letters of two code units': rename(taskId(24), '🧵'.repeat(101)),
  'a name of blanks': rename(taskId(24), ' \n'),
  'a note that is too long': note(taskId(24), long(2001)),
  'a note of a blank': note(taskId(24), ' '),
  'an objective that is too long': { objective: long(513), op: 'create', title: 'Other' },
  'a reason that is too long': follow(taskId(24), 5, 'done', { reason: long(513) }),
  'more open things than an end can have': follow(taskId(24), 5, 'done', {
    acknowledgedRemainders: Array.from({ length: 17 }, () => 'A review is open'),
  }),
  'a wait for something too long': follow(taskId(24), 5, 'waiting', { waitingFor: long(257) }),
  'a wait since no moment': follow(taskId(24), 5, 'waiting', {
    waitingOn: { kind: 'jira-update', linkKey: issueKey('SHOP-24'), since: 'synthetic' },
  }),
  'an end that waits for something': follow(taskId(24), 5, 'done', {
    waitingOn: { kind: 'jira-update', linkKey: issueKey('SHOP-24'), since: july(15) },
  }),
  'a broken revision': separate(taskId(24), 5.5),
  'an identifier in capitals': rename('ABCDEF00-0000-4000-8000-000000000024', 'Other'),
  'a key that is too long': link(taskId(24), 'session', sessionBelow('folder', LONGEST_KEY + 1)),
  'a request without a number': link(taskId(24), 'pull-request', pullKey(0)),
  'a host in capitals': link(taskId(24), 'pull-request', 'GitHub.com/example/shop#24'),
  'a ticket in small letters': intake('shop-30', true),
  'a project that is too long': { op: 'create', projectLabel: long(201), title: 'Other' },
  'an end without a revision': onTask('set-follow-state', taskId(24), { to: 'done' }),
  'a task of a combination without a revision': onTask('combine', taskId(24), {
    participants: [{ expectedRevision: 5, threadId: taskId(24) }, { threadId: taskId(23) }],
    ticketKey: issueKey('SHOP-24'),
  }),
  'a link to a checkout': link(taskId(24), 'checkout', branchKey('change-24')),
  'a note of blanks': note(taskId(24), ' \n'),
  // A blank to JavaScript, and to Unicode none.
  'a name of a mark that nobody sees': rename(taskId(24), '\uFEFF'),
  'an open thing that is too long': follow(taskId(24), 5, 'done', { acknowledgedRemainders: [long(513)] }),
  'a ticket in the digits of another script': intake('SHOP-٣', true),
  'a project of one letter': intake('S-1', true),
  'a request number that is not exact': link(taskId(24), 'pull-request', `${REPOSITORY}#9007199254740993`),
  'a revision that is not exact': separate(taskId(24), 2 ** 53),
  'a request in the place of a Session': detachSession(taskId(24), pullKey(24)),
  'a combination for a request': onTask('combine', taskId(24), {
    participants: [24, 23].map((number) => ({ expectedRevision: 5, threadId: taskId(number) })),
    ticketKey: pullKey(24),
  }),
  'something beside a link': {
    links: [{ key: pullKey(24), kind: 'pull-request', title: 'Other' }],
    op: 'create',
    title: 'Other',
  },
  'something beside what it waits for': follow(taskId(24), 5, 'waiting', {
    waitingOn: { kind: 'jira-update', linkKey: issueKey('SHOP-24'), since: july(15), title: 'Other' },
  }),
  'an identifier that is none': { ...rename(taskId(24), 'Other'), commandId: 'synthetic' },
} as const satisfies Asked;

const OBSERVED = 'machine_id, host, repository, number, observed_at, outcome, head_ref';
/**
 * Two links in the letters of the first versions, a task that this machine made when it had another identifier, a branch
 * of the ticket of another task, one that names two, of which its task follows none, and beside the last look at a request
 * one before it and one that came to nothing.
 */
export const AS_OTHERS_WROTE = `
  INSERT INTO work_thread_links(link_id, thread_id, kind, link_key, provenance, created_at)
    VALUES ('${linkOfTask(18, 0)}', '${taskId(18)}', 'pull-request', '${pullInCapitals(300)}', 'user', '${july(12)}');
  UPDATE pull_request_observations SET head_ref = 'owner/SHOP-14' WHERE number = 6;
  INSERT INTO pull_request_observations(${OBSERVED})
    SELECT machine_id, host, repository, number, '${july(1)}', outcome, 'SHOP-61' FROM pull_request_observations WHERE number = 12;
  INSERT INTO pull_request_observations(${OBSERVED})
    SELECT machine_id, host, repository, number, '${july(15, '09:45')}', 'network', NULL FROM pull_request_observations WHERE number = 15;
  UPDATE work_thread_links SET link_key = '${pullInCapitals(11)}' WHERE link_id = '${linkOfTask(11, 0)}';
  UPDATE work_threads SET machine_id = '${OTHER}' WHERE thread_id = '${TASK.asks}';
  UPDATE pull_request_observations SET head_ref = 'fix/SHOP-60/SHOP-15' WHERE number = 16;
`;

/** The number of the first command of each. */
const NUMBER_OF = {
  again: 1,
  everywhere: 500,
  identified: 700,
  first: 100,
  lastly: 650,
  later: 200,
  ofMore: 600,
  refused: 400,
  together: 300,
} as const;
const idOf = (number: number): string => numbered(4, 9000 + number);
const numberIn = (part: 'first' | 'together', asked: Asked, name: string): number =>
  NUMBER_OF[part] + Object.keys(asked).indexOf(name);

/** What is sent. Without more words the request and its command have the next number each. */
interface Sent {
  readonly command?: number;
  readonly input: Row;
  /** So many bytes, of which the last ones are blanks. */
  readonly length?: number;
  readonly request?: number;
}
type AllSent = Readonly<Record<string, Sent>>;

const inTurn = (asked: Asked): AllSent =>
  Object.fromEntries(Object.entries(asked).map(([name, input]) => [name, { input }]));

const LONGEST_REQUEST = 69_632;
const RIGHT = { command: 700, input: rename(taskId(20), 'GitHub answered'), request: 701 } as const satisfies Sent;

/** A request has an identifier, and the command in it one of its own. The engine knows both of them again. */
const IDENTIFIED = {
  'a command that is none': { command: 700, input: rename(taskId(20), ' '), request: 701 },
  'a right one under the same identifiers': RIGHT,
  'the same request once more': RIGHT,
  'another command in the same request': { ...RIGHT, command: 702, input: rename(taskId(20), 'Other') },
  'the same command for something else': { ...RIGHT, input: rename(taskId(20), 'Other') },
  'the same command in another request': { ...RIGHT, request: 703 },
  'the longest request': { input: note(taskId(20), 'Synthetic note'), length: LONGEST_REQUEST },
  // It has as many letters as the longest one.
  'one byte more': { input: note(taskId(20), 'é'), length: LONGEST_REQUEST + 1 },
} as const satisfies AllSent;

/** The engine that answers is another one, and what is asked under the same identifier is another thing. */
const AGAIN = {
  'a combination': { command: numberIn('together', TOGETHER, 'as they are'), input: rename(taskId(1), 'Other') },
  'a refusal': { command: numberIn('together', TOGETHER, 'as one was not'), input: rename(taskId(1), 'Other') },
  'a task': { command: numberIn('first', FIRST, 'a task'), input: { op: 'create', title: 'Other' } },
  'a ticket': {
    command: numberIn('first', FIRST, 'a ticket that nobody wants'),
    input: { op: 'create', title: 'Other' },
  },
  'the whole request': {
    command: numberIn('first', FIRST, 'a task'),
    input: FIRST['a task'],
    request: numberIn('first', FIRST, 'a task'),
  },
} as const satisfies AllSent;

export const ASKED = {
  again: AGAIN,
  everywhere: inTurn(EVERYWHERE),
  first: inTurn(FIRST),
  identified: IDENTIFIED,
  lastly: inTurn(LASTLY),
  later: inTurn(LATER),
  ofMore: inTurn(OF_MORE),
  refused: inTurn(REFUSED),
  together: inTurn(TOGETHER),
} as const satisfies Readonly<Record<keyof typeof NUMBER_OF, AllSent>>;
export type Part = keyof typeof ASKED;

const requestOf = (part: Part, sent: Sent, position: number): HttpRequest => {
  const { command, input, length = 0, request = NUMBER_OF[part] + position } = sent;
  const written = engineCommand(request, {
    command: 'work-thread',
    input: { commandId: idOf(command ?? request), ...input },
  });
  const { body = '' } = written;
  return { ...written, body: body + ' '.repeat(Math.max(0, length - Buffer.byteLength(body))) };
};

/** One is sent after the other, and the engine carries them out in the order in which they came. */
export const stepOf = (part: Part): Step => ({
  kind: 'engine-http',
  requests: Object.values(ASKED[part]).map((sent: Sent, position) => requestOf(part, sent, position)),
});

/** The names of the commands of a part that are kept under an identifier of their own, each with that. */
export const identifiersOf = (part: Exclude<Part, 'again' | 'identified'>): ReadonlyMap<string, string> =>
  new Map(Object.keys(ASKED[part]).map((name, position) => [name, idOf(NUMBER_OF[part] + position)]));
