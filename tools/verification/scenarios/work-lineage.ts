import type { Situation } from './work-situations';
import {
  assigned,
  branchKey,
  checkout,
  combined,
  type DesktopSession,
  desktopId,
  detached,
  issue,
  issueKey,
  july,
  linkOfTask,
  noted,
  OTHER,
  pull,
  pullKey,
  renamed,
  type Session,
  separated,
  sessionKey,
  task,
  waits,
  waitsSatisfied,
} from './work-writes';

/** An hour of a morning, in the place where everybody works. */
const session = (number: number, title: string, more: Partial<Session> = {}, day = 14): Session => ({
  endedAt: july(day, '08:00'),
  number,
  startedAt: july(day, '07:00'),
  title,
  ...more,
});
const claude = (number: number, title: string, more: Partial<Session> = {}, day = 14): Session =>
  session(number, title, { harness: 'claude', ...more }, day);
const desktop = (number: number, title: string, more: Partial<DesktopSession> = {}): DesktopSession => ({
  lastActivityAt: july(14, '08:00'),
  number,
  place: '/work/repository',
  title,
  ...more,
});
const series = (first: number, length: number): number[] => Array.from({ length }, (_, index) => first + index);

/** One Session, and what a task tells of it. */
const ALONE: readonly Situation[] = [
  {
    desktop: [
      desktop(500, 'A working tree', {
        asks: { name: 'only', text: null },
        change: {
          branch: 'tree',
          lastTurnReport: 'R'.repeat(1000),
          worktreePath: '/work/tree',
        },
        place: '/work/main',
      }),
    ],
    facts: [checkout('/work/tree', { ahead: 1, branch: 'refs/heads/tree' })],
    sessions: [claude(500, 'What was asked first', { place: '/work/main' })],
    tasks: task({ links: [sessionKey('claude', 500)], number: 150, title: 'Tells everything' }),
  },
  {
    sessions: [session(501, 'Of another tool', { harness: 'opencode' })],
    tasks: task({ links: [sessionKey('opencode', 501)], number: 151, title: 'A tool that cannot resume' }),
  },
  // The report knows the full name of the branch, and the checkout a short one.
  {
    facts: [checkout('/work/full', { branch: 'full', dirty: true, modifiedCount: 1 })],
    sessions: [session(502, 'On a full name', { branches: ['refs/heads/full'], place: '/work/full' })],
    tasks: task({
      links: [sessionKey('codex', 502), branchKey('refs/heads/full')],
      number: 152,
      title: 'A branch by its full name',
    }),
  },
  {
    desktop: [desktop(503, 'Never collected')],
    tasks: task({ links: [sessionKey('claude', 503)], number: 153, title: 'Only in Desktop' }),
  },
  // Two files show the same Session.
  {
    desktop: [
      desktop(1504, 'The older file', { lastActivityAt: july(13), shows: 504 }),
      desktop(2504, 'The newer file', { shows: 504 }),
    ],
    sessions: [claude(504, 'Shown twice')],
    tasks: task({ links: [sessionKey('claude', 504)], number: 154, title: 'Two files of one Session' }),
  },
  {
    sessions: [
      session(505, 'Without an end', { endedAt: null }, 13),
      session(506, 'Ended before it began', { startedAt: july(13) }, 13),
    ],
    tasks: task({
      links: [sessionKey('codex', 505), sessionKey('codex', 506)],
      number: 155,
      title: 'Dates that are not whole',
    }),
  },
];

/** Sessions that others began, and Sessions of a branch. */
const TREES: readonly Situation[] = [
  {
    sessions: [
      session(510, 'Has many below'),
      ...series(5100, 21).map((number) => session(number, `Below ${number}`, { below: 510 }, 13)),
    ],
    tasks: task({ links: [sessionKey('codex', 510)], number: 160, title: 'Many below one' }),
  },
  {
    sessions: [
      session(511, 'Upper'),
      session(512, 'Lower', { below: 511, origin: 'human' }),
      session(513, 'Lowest', { below: 512, root: 511 }),
      session(514, 'A judge', { origin: 'classifier' }, 13),
    ],
    tasks: task({
      links: [511, 512, 514].map((number) => sessionKey('codex', number)),
      number: 161,
      title: 'One below the other, and both followed',
    }),
  },
  {
    sessions: [claude(515, 'Gives work away', { delegates: [516] }), session(516, 'Works for Claude')],
    tasks: task({ links: [sessionKey('claude', 515)], number: 162, title: 'Claude gave work to Codex' }),
  },
  {
    desktop: [
      desktop(517, 'The first'),
      desktop(518, 'The second', {
        change: { spawnedFrom: { sessionId: desktopId(517), sideSession: true } },
        lastActivityAt: july(14, '08:30'),
      }),
    ],
    sessions: [claude(517, 'Begins another'), claude(518, 'Was begun')],
    tasks: task({ links: [sessionKey('claude', 517)], number: 163, title: 'Begun from Desktop' }),
  },
  {
    facts: [checkout('/work/seen', { ahead: 2, branch: 'seen' })],
    sessions: [session(519, 'Seen on the branch', { branches: ['seen'], place: '/work/seen' })],
    tasks: task({ links: [branchKey('seen')], number: 164, title: 'Known by its branch' }),
  },
  // One more than a branch gives to its task.
  {
    sessions: series(5200, 61).map((number, index) =>
      session(
        number,
        `Busy ${number}`,
        { branches: ['busy'], startedAt: july(13, `06:${String(index % 60).padStart(2, '0')}`) },
        13,
      ),
    ),
    tasks: task({ links: [branchKey('busy')], number: 165, title: 'A busy branch' }),
  },
  // Of those that worked on a branch, the ones that somebody else began or that judged are not its own.
  {
    sessions: [
      session(530, 'Began the others', {}, 13),
      session(531, 'By a program', { branches: ['kinds'], launchMode: 'exec' }, 13),
      session(532, 'By another Session', { below: 530, branches: ['kinds'] }, 13),
      session(533, 'By a judge', { branches: ['kinds'], origin: 'classifier' }, 13),
      session(534, 'By nobody knows whom', { branches: ['kinds'], launchMode: null }, 13),
    ],
    tasks: task({ links: [branchKey('kinds')], number: 166, title: 'Four kinds of Sessions' }),
  },
];

const PAID = [540, 541, 542, 543] as const;
const CHAIN = [544, 545, 546] as const;
const APART = [535, 536] as const;

/** What the Sessions of a task used, where not everything is known. */
const COSTS: readonly Situation[] = [
  // A fork whose root counts its tokens: nothing is missing.
  {
    sessions: [
      session(PAID[0], 'Root of a fork', {}, 11),
      session(PAID[1], 'Counted by its root', { below: PAID[0], usage: 'by its root' }, 11),
      session(PAID[2], 'Below, without a price', { below: PAID[0], usage: 'unpriced' }, 11),
      session(PAID[3], 'Beside, without a price', { usage: 'unpriced' }, 10),
    ],
    tasks: task({
      links: [PAID[0], PAID[3]].map((number) => sessionKey('codex', number)),
      number: 170,
      title: 'Counted by its root',
    }),
  },
  // The same without its root, which nothing leads to.
  {
    sessions: [
      session(APART[0], 'Root that nobody follows', {}, 11),
      session(APART[1], 'Fork without its root', { below: APART[0], usage: 'by its root' }, 11),
    ],
    tasks: task({ links: [sessionKey('codex', APART[1])], number: 173, title: 'Counted by a root of nobody' }),
  },
  // The task reaches the second one, and the third is one of the same whole.
  {
    sessions: [
      session(CHAIN[0], 'First of three', {}, 11),
      session(CHAIN[1], 'Second of three', { below: CHAIN[0], usage: 'unpriced' }, 11),
      session(CHAIN[2], 'Third of three', { below: CHAIN[1], root: CHAIN[0], usage: 'unpriced' }, 11),
    ],
    tasks: task({ links: [sessionKey('codex', CHAIN[0])], number: 171, title: 'Not all of them were read' }),
  },
  {
    sessions: [session(547, 'Told in part', { usage: 'in part' }), session(548, 'Used nothing', { usage: 'nothing' })],
    tasks: task({
      links: [547, 548].map((number) => sessionKey('codex', number)),
      number: 172,
      title: 'Told in part',
    }),
  },
];

const ASKS_A_NUMBER = { name: 'number', text: 'Please merge #99' };

/** What was asked, and what became of it. */
const QUESTIONS: readonly Situation[] = [
  {
    desktop: [
      desktop(550, 'An address', {
        asks: { name: 'address', text: 'Please merge https://github.com/else/where/pull/180' },
      }),
    ],
    facts: [pull(180, { reviewDecision: 'REVIEW_REQUIRED' })],
    sessions: [claude(550, 'Names a request of others')],
    tasks: task({
      links: [pullKey(180), sessionKey('claude', 550)],
      number: 180,
      title: 'The same number elsewhere',
    }),
  },
  // Its owner wrote something after it asked.
  {
    desktop: [
      desktop(551, 'A number', {
        asks: ASKS_A_NUMBER,
        change: { latestUserFrameAt: july(14, '08:30') },
        lastActivityAt: july(14),
      }),
    ],
    desktopBefore: [desktop(551, 'A number', { asks: ASKS_A_NUMBER })],
    sessions: [claude(551, 'Names a number', { endedAt: july(14) })],
    tasks: task({ links: [sessionKey('claude', 551)], number: 181, title: 'A number, and no request' }),
  },
  {
    desktop: [
      desktop(552, 'Put away', {
        asks: { name: 'archived', text: 'Please look' },
        change: { archived: true },
      }),
    ],
    sessions: [claude(552, 'Was put away')],
    tasks: task({ links: [sessionKey('claude', 552)], number: 182, title: 'Put away with a question' }),
  },
  // The transcript goes on for longer than what was read of it.
  {
    codex: [
      {
        lastEventAt: july(14, '07:30'),
        number: 553,
        requests: [
          { askedAt: july(14, '07:10'), isUnnamed: true, text: 'Later?', tool: 'request_user_input_async' },
          { acknowledgedAt: july(14, '07:21'), askedAt: july(14, '07:20'), text: 'Taken?' },
        ],
      },
    ],
    sessions: [session(553, 'Asks in other ways')],
    tasks: task({ links: [sessionKey('codex', 553)], number: 183, title: 'Questions of other kinds' }),
  },
  // One more than a task tells.
  {
    codex: series(554, 5).map((number) => ({
      lastEventAt: july(14, '08:00'),
      number,
      requests: series(10, 13).map((minute) => ({
        askedAt: july(14, `07:${minute}`),
        text: `Question ${minute} of ${number}`.padEnd(90, '.'),
      })),
    })),
    sessions: series(554, 5).map((number) => session(number, `Many questions ${number}`)),
    tasks: task({
      links: series(554, 5).map((number) => sessionKey('codex', number)),
      number: 184,
      title: 'Sixty-five questions',
    }),
  },
];

const statusOf = (status: string, day: number) =>
  issue('SHOP-111', { observedAt: july(day), status, updatedAt: july(day - 1, '23:00') });

/** The last thing that happened to each was done to the task itself. */
const CHANGED: readonly Situation[] = [
  { tasks: task({ changes: [renamed(july(9), 'Got a name')], createdAt: july(2), number: 110, title: 'Had none' }) },
  {
    facts: [
      statusOf('In Progress', 5),
      statusOf('Done', 8),
      waitsSatisfied('jira-update', [issueKey('SHOP-111')], [statusOf('Done', 8)], july(9, '11:00')),
    ],
    tasks: task({
      changes: [waits(july(4), 'Its ticket', { kind: 'jira-update', linkKey: issueKey('SHOP-111'), since: july(4) })],
      createdAt: july(2),
      links: [issueKey('SHOP-111')],
      number: 111,
      title: 'Waited for its ticket',
    }),
  },
  {
    tasks: [
      ...task({ createdAt: july(2), links: [issueKey('SHOP-112')], number: 112, title: 'Became one' }),
      ...task({ createdAt: july(3), links: [issueKey('SHOP-112')], number: 113, title: 'Became part of it' }),
      combined(112, [113], 'SHOP-112', july(9, '12:00')),
    ],
  },
  {
    tasks: [
      ...task({ createdAt: july(2), links: [issueKey('SHOP-114')], number: 114, title: 'Was one for an hour' }),
      ...task({ createdAt: july(3), links: [issueKey('SHOP-114')], number: 115, title: 'By itself again' }),
      combined(114, [115], 'SHOP-114', july(9, '12:00')),
      separated(114, july(9, '13:00')),
    ],
  },
];

/** Tasks of one ticket each, and why they cannot be one. */
const TOGETHER: readonly Situation[] = [
  {
    facts: [issue('SHOP-302')],
    tasks: [
      ...task({ createdAt: july(13), links: [issueKey('SHOP-302')], number: 120, title: 'Newer of 302' }),
      ...task({ intent: 'review', links: [issueKey('SHOP-302')], number: 121, title: 'Older of 302' }),
    ],
  },
  {
    facts: [issue('SHOP-301')],
    tasks: [
      ...task({ createdAt: july(13), links: [issueKey('SHOP-301')], number: 122, title: 'Newer of 301' }),
      ...task({
        changes: [waits(july(13), 'Synthetic')],
        links: [issueKey('SHOP-301')],
        number: 123,
        title: 'Older of 301',
      }),
    ],
  },
  // The branch of a request names the ticket, and its owner said that it is not of it.
  {
    facts: [pull(125, { headRef: 'SHOP-303' }), issue('SHOP-303')],
    tasks: [
      ...task({ links: [issueKey('SHOP-303')], number: 124, title: 'Of the ticket 303' }),
      ...task({
        changes: [detached(july(13), linkOfTask(125, 1))],
        links: [pullKey(125), issueKey('SHOP-303')],
        number: 125,
        title: 'Not of the ticket 303',
      }),
    ],
  },
  {
    facts: [issue('SHOP-304')],
    tasks: [
      ...task({ links: [issueKey('SHOP-304')], number: 126, title: 'Keeps another one' }),
      ...task({ links: [issueKey('SHOP-304')], number: 127, title: 'Is kept by it' }),
      combined(126, [127], 'SHOP-304', july(12, '10:00')),
      ...task({
        changes: [noted(july(13), 'Synthetic')],
        links: [issueKey('SHOP-304')],
        number: 128,
        title: 'T'.repeat(70),
      }),
    ],
  },
  { tasks: [assigned(july(11), ['SHOP-401']), assigned(july(12), ['SHOP-403', 'SHOP-402'], { complete: false })] },
];

/** What this machine holds of another one. */
const ELSEWHERE: readonly Situation[] = [
  {
    tasks: [
      ...task({
        changes: [detached(july(12), linkOfTask(130, 0)), detached(july(13), linkOfTask(130, 1))],
        links: [pullKey(1301), pullKey(1302)],
        machine: OTHER,
        number: 130,
        title: 'Followed on another machine',
      }),
      assigned(july(12), ['SHOP-404'], { machineId: OTHER }),
    ],
  },
];

/** Everything that Sessions, their questions and other tasks decide. */
export const LINEAGE: readonly Situation[] = [
  ...ALONE,
  ...TREES,
  ...COSTS,
  ...QUESTIONS,
  ...CHANGED,
  ...TOGETHER,
  ...ELSEWHERE,
];
