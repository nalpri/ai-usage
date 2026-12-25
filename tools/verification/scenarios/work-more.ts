import type { Situation } from './work-situations';
import {
  assigned,
  checkout,
  combined,
  type DesktopSession,
  detached,
  ended,
  failedCheckout,
  issue,
  issueKey,
  july,
  linkOfTask,
  merged,
  milestones,
  noted,
  OTHER,
  pull,
  pullKey,
  type Session,
  sessionKey,
  takenAway,
  task,
  type Write,
} from './work-writes';

const session = (number: number, title: string, more: Partial<Session> = {}): Session => ({
  endedAt: july(14, '08:00'),
  number,
  startedAt: july(14, '07:00'),
  title,
  ...more,
});
const claude = (number: number, title: string, more: Partial<Session> = {}): Session =>
  session(number, title, { harness: 'claude', ...more });
const desktop = (number: number, title: string, more: Partial<DesktopSession> = {}): DesktopSession => ({
  lastActivityAt: july(14, '08:00'),
  number,
  place: '/work/repository',
  title,
  ...more,
});
const ASKS = { name: 'turn', text: 'Please look' };

/** Another repository, whose name goes on after the one of the first. */
const KIT = 'example/shop-kit';
const ofKit = (number: number, change = {}): Write =>
  pull(number, { repository: KIT, url: `https://github.com/${KIT}/pull/${number}`, ...change });

/** The identifiers of its links go down where the links go up. */
const drawnBackwards = ([created, ...others]: readonly Write[]): readonly Write[] => {
  if (created === undefined) {
    return others;
  }
  const [id = '', ...links] = created.draws;
  return [{ ...created, draws: [id, ...links.toReversed()] }, ...others];
};

/** What was asked where a call, a look or a question is not a whole one. */
const QUESTIONS: readonly Situation[] = [
  {
    codex: [
      {
        lastEventAt: july(14, '08:00'),
        number: 2010,
        requests: [
          {
            askedAt: july(14, '07:10'),
            // By their letters the second one comes first, and by their code units the first one.
            questions: [
              { answeredAt: null, id: 'size2', text: 'Which size?', textTruncated: false },
              { answeredAt: null, id: 'size_b', text: 'Which other size?', textTruncated: false },
            ],
          },
        ],
      },
    ],
    sessions: [session(2010, 'Asks two things at once')],
    tasks: task({ links: [sessionKey('codex', 2010)], number: 201, title: 'Two questions of one call' }),
  },
  {
    codex: [{ change: { omittedRequests: 1 }, lastEventAt: july(14, '08:00'), number: 2011 }],
    sessions: [session(2011, 'Asked more than is kept')],
    tasks: task({ links: [sessionKey('codex', 2011)], number: 202, title: 'A question that was left out' }),
  },
  {
    codex: [
      {
        lastEventAt: july(14, '08:00'),
        number: 2012,
        requests: [
          {
            askedAt: july(14, '07:10'),
            questions: [{ answeredAt: null, id: 'long', text: 'Begins and', textTruncated: true }],
          },
        ],
      },
    ],
    sessions: [session(2012, 'Asks at length')],
    tasks: task({ links: [sessionKey('codex', 2012)], number: 203, title: 'A question that was cut' }),
  },
  {
    desktopBefore: [desktop(2020, 'Was there a day before', { asks: ASKS })],
    sessions: [claude(2020, 'Its file is gone')],
    tasks: task({ links: [sessionKey('claude', 2020)], number: 204, title: 'Asked in a file that is gone' }),
  },
  {
    desktop: [desktop(2021, 'Stopped there', { asks: ASKS })],
    sessions: [claude(2021, 'Went on', { endedAt: july(14, '08:20') })],
    tasks: task({ links: [sessionKey('claude', 2021)], number: 205, title: 'Went on after Claude Desktop' }),
  },
];

/** What is written in more than one way, and what has more than one order. */
const SPELLINGS: readonly Situation[] = [
  {
    sessions: [session(2030, '  Between spaces  ', { endedAt: '2026-07-14T08:00:00.123Z' })],
    tasks: task({ links: [sessionKey('codex', 2030)], number: 206, title: 'With milliseconds' }),
  },
  // Each of these signs is two units long, and a title within a sentence has sixty.
  {
    facts: [issue('SHOP-320')],
    tasks: [
      ...task({ links: [issueKey('SHOP-320')], number: 207, title: 'Of the ticket 320' }),
      ...task({
        changes: [noted(july(13), 'Synthetic note')],
        links: [issueKey('SHOP-320')],
        number: 208,
        title: '😀'.repeat(31),
      }),
    ],
  },
  // Opened at one moment. The first one was read last.
  {
    facts: [pull(2100, { observedAt: july(15, '09:31') }), ofKit(2101, { observedAt: july(15, '09:25') })],
    tasks: task({ links: [pullKey(2100), `github.com/${KIT}#2101`], number: 209, title: 'Two repositories' }),
  },
  {
    facts: [
      pull(2102, { observedAt: july(14), repository: 'Example/Tools' }),
      pull(2102, { repository: 'example/tools' }),
    ],
    tasks: task({ links: ['github.com/example/tools#2102'], number: 210, title: 'A repository spelt twice' }),
  },
  {
    facts: [pull(2120), pull(2120, { machineId: OTHER, observedAt: july(15, '09:59'), repository: 'Example/SHOP' })],
    tasks: task({ links: [pullKey(2120)], number: 211, title: 'Spelt otherwise on another machine' }),
  },
  {
    tasks: task({
      changes: [0, 1].map((position) => detached(july(13), linkOfTask(212, position))),
      links: [pullKey(2104), pullKey(2105)],
      number: 212,
      title: 'Two links taken away at once',
    }),
  },
  {
    facts: [2106, 2107, 2108].map((number) => pull(number)),
    tasks: drawnBackwards(
      task({ links: [2106, 2107, 2108].map(pullKey), number: 213, title: 'Identifiers in another order' }),
    ),
  },
  {
    facts: [issue('SHOP-321')],
    tasks: task({
      links: ['jira:acme/SHOP-321', issueKey('SHOP-321')],
      number: 214,
      title: 'One name on two sites',
    }),
  },
  { tasks: task({ number: 215, objective: 'Synthetic aim', title: 'With an aim' }) },
  {
    facts: [
      issue('SHOP-327', {
        commentCount: 1,
        comments: [{ authorLabel: 'Somebody', createdAt: july(13), excerpt: 'Synthetic comment', id: '1' }],
        parentKey: 'SHOP-1',
        sprint: 'Sprint 1',
        url: 'https://example.atlassian.net/browse/SHOP-327',
      }),
    ],
    tasks: task({ links: [issueKey('SHOP-327')], number: 216, title: 'A ticket that says everything' }),
  },
];

/** Who follows a ticket, and who does not. */
const TICKETS: readonly Situation[] = [
  {
    facts: [pull(2103, { headRef: 'feat/SHOP-0/no-ticket' })],
    tasks: task({ links: [pullKey(2103)], number: 217, title: 'The ticket that stands for none' }),
  },
  // A branch with two tickets follows neither, though each has a task of its own.
  {
    facts: [pull(2109, { headRef: 'SHOP-322/SHOP-1322' }), issue('SHOP-322'), issue('SHOP-1322')],
    tasks: [
      ...task({ links: [pullKey(2109)], number: 218, title: 'With both tickets in its branch' }),
      ...task({ links: [issueKey('SHOP-322')], number: 219, title: 'Of one of both' }),
    ],
  },
  {
    facts: [issue('SHOP-328'), pull(2116, { headRef: 'SHOP-328' })],
    tasks: [
      ...task({ links: [issueKey('SHOP-328')], number: 220, title: 'Of the ticket 328' }),
      ...task({ intent: 'review', links: [pullKey(2116)], number: 221, title: 'Reviews the ticket 328' }),
    ],
  },
  {
    facts: [issue('SHOP-323')],
    tasks: [
      ...task({ links: [issueKey('SHOP-323')], number: 222, title: 'Of the ticket 323' }),
      ...task({
        changes: [ended(july(13))],
        links: [issueKey('SHOP-323')],
        number: 223,
        title: 'Ended with the ticket 323',
      }),
    ],
  },
  // Neither a review nor a task that is over follows what is assigned to its owner.
  {
    facts: [pull(2110, { headRef: 'SHOP-405' })],
    tasks: [
      ...task({ intent: 'review', links: [pullKey(2110)], number: 224, title: 'Reviews the ticket 405' }),
      ...task({
        changes: [ended(july(13))],
        links: [issueKey('SHOP-406')],
        number: 225,
        title: 'Ended with the ticket 406',
      }),
      assigned(july(12), ['SHOP-405', 'SHOP-406'], { complete: false }),
    ],
  },
  {
    facts: [issue('SHOP-324')],
    tasks: [
      ...task({ links: [issueKey('SHOP-324'), pullKey(2111)], number: 226, title: 'Has the request' }),
      ...task({
        changes: [detached(july(13), linkOfTask(227, 1))],
        links: [issueKey('SHOP-324'), pullKey(2111)],
        number: 227,
        title: 'Gave the request away',
      }),
    ],
  },
  // One more than may become one.
  {
    facts: [issue('SHOP-325')],
    tasks: Array.from({ length: 9 }, (_, index) => 230 + index).flatMap((number) =>
      task({ links: [issueKey('SHOP-325')], number, title: `One of nine ${number}` }),
    ),
  },
  {
    facts: [issue('SHOP-330')],
    tasks: [
      ...[260, 261, 262].flatMap((number) =>
        task({ links: [issueKey('SHOP-330')], number, title: `One of three ${number}` }),
      ),
      combined(260, [262, 261], 'SHOP-330', july(13)),
    ],
  },
];

/** Sessions of which something is missing. */
const SESSIONS: readonly Situation[] = [
  {
    sessions: [
      session(2200, 'Began two'),
      session(2201, 'Was taken away', { below: 2200 }),
      session(2202, 'Began long before', { below: 2200, startedAt: july(1) }),
    ],
    tasks: task({
      changes: [takenAway(july(14, '08:10'), sessionKey('codex', 2201))],
      links: [sessionKey('codex', 2200)],
      number: 240,
      title: 'Without one of its children',
    }),
  },
  {
    sessions: [claude(2203, 'Gave its work away', { delegates: [2299] })],
    tasks: task({ links: [sessionKey('claude', 2203)], number: 241, title: 'Gave its work to nobody known' }),
  },
  {
    sessions: [
      session(2211, 'Top'),
      session(2212, 'Middle', { below: 2211 }),
      session(2213, 'Below the middle', { below: 2212, root: 2211 }),
      session(2214, 'Judge', { below: 2211, origin: 'classifier' }),
    ],
    tasks: task({
      links: [sessionKey('codex', 2211)],
      number: 242,
      title: 'With a judge, and without one that was not read',
    }),
  },
  {
    desktop: [desktop(2040, 'In a place of its own', { change: { branch: 'apart', worktreePath: '/work/apart' } })],
    sessions: [claude(2040, 'In a place of its own')],
    tasks: task({ links: [sessionKey('claude', 2040)], number: 243, title: 'A place that nobody looked at' }),
  },
];

/** What is left to do where two things are said at once. */
const REMAINDERS: readonly Situation[] = [
  {
    facts: [issue('SHOP-326', { handedOff: true, status: 'In Test' })],
    tasks: task({ links: [issueKey('SHOP-326')], number: 244, title: 'With the testers, and no request' }),
  },
  {
    facts: [pull(2112, { mergeStateStatus: 'UNKNOWN', mergeable: 'CONFLICTING' })],
    tasks: task({ links: [pullKey(2112)], number: 245, title: 'In conflict, by one word of two' }),
  },
  { tasks: task({ intent: 'analysis', number: 246, title: 'An analysis of nothing' }) },
  {
    facts: [
      pull(2113, merged(july(14))),
      checkout('/work/left', { branch: 'change-2113', dirty: true, modifiedCount: 1, stagedCount: 1 }),
    ],
    sessions: [session(2206, 'Left files behind', { branches: ['change-2113'], place: '/work/left' })],
    tasks: task({
      links: [pullKey(2113), sessionKey('codex', 2206)],
      number: 247,
      title: 'Merged, and files are left',
    }),
  },
  {
    facts: [
      pull(2114, merged(july(14))),
      checkout('/work/lost', { branch: 'change-2114', dirty: true, modifiedCount: 1, observedAt: july(14) }),
      failedCheckout('/work/lost', 'missing', july(15)),
    ],
    sessions: [session(2207, 'Lost its files', { branches: ['change-2114'], place: '/work/lost' })],
    tasks: task({
      links: [pullKey(2114), sessionKey('codex', 2207)],
      number: 248,
      title: 'Merged, and gone with its files',
    }),
  },
  {
    facts: [pull(2115, { checksRollup: 'failure', reviewDecision: 'CHANGES_REQUESTED' })],
    tasks: task({ links: [pullKey(2115)], number: 249, title: 'Changes asked for, and failing checks' }),
  },
  {
    facts: [issue('SHOP-331'), checkout('/work/ahead', { ahead: 1, branch: 'ahead' })],
    sessions: [session(2210, 'Committed', { branches: ['ahead'], place: '/work/ahead' })],
    tasks: task({
      links: [issueKey('SHOP-331'), sessionKey('codex', 2210)],
      number: 250,
      title: 'An open ticket, and a commit',
    }),
  },
  {
    facts: [
      pull(2121, {
        ...merged(july(14, '10:00')),
        history: milestones(['2026-07-14T09:59:30.000Z', 'closed', 'synthetic-owner']),
      }),
    ],
    tasks: task({ links: [pullKey(2121)], number: 251, title: 'Closed half a minute before its merge' }),
  },
];

/** Where two implementations that agree on what is regular can still disagree. */
export const MORE: readonly Situation[] = [...QUESTIONS, ...SPELLINGS, ...TICKETS, ...SESSIONS, ...REMAINDERS];
