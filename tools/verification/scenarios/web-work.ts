import type { JsonValue } from '../digest';
import { NO_EFFECTS, type Observation, type ProcedureCall, valueAt } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { answersOf, effectsOfActions, pick, type Row } from './projections';
import { sharedCases } from './shared-cases';
import { machineFiles } from './synthetic';
import { MORE_CASES, MORE_READS, readMore } from './web-work-more';
import { RULES_CASES, RULES_READS, readRules } from './web-work-rules';
import {
  activityOf,
  answersByName,
  byTitle,
  detailIn,
  figuresOf,
  intakeIn,
  markersOf,
  marksOf,
  pageIn,
  readingOf,
  requestsOf,
  sourcesIn,
  suggestionsIn,
  tasksIn,
  titleOf,
  titlesIn,
} from './work-answers';
import { cursorOf, detail, list } from './work-questions';
import { prepared } from './work-stores';
import { NO_REPORT, TASK, UNREADABLE_EVENTS, UNREADABLE_WAIT } from './work-tasks';

const instant = (minute: number): string => new Date(Date.UTC(2026, 6, 15, 10, minute)).toISOString();

export const LISTS = {
  done: list({ tab: 'done' }),
  'of a project': list({ project: 'Example/Shop' }),
  'of a project in another spelling': list({ project: 'example/shop' }),
  'of a stored label': list({ project: 'SHOP' }),
  open: list(),
} as const;
const SEARCHES = {
  'a key of a ticket': list({ search: 'shop-14' }),
  'a key of a task that belongs to another one': list({ search: 'shop#22' }),
  'a name in Claude Desktop': list({ search: 'PAINT' }),
  'a name of a Session': list({ search: 'with questions' }),
  'a title': list({ search: 'checkout' }),
  // There are exactly as many as the page holds.
  'a title within a project': list({ limit: 2, project: 'example/shop', search: 'checkout' }),
  'as many letters as there may be': list({ search: 'é'.repeat(200) }),
  'something that nobody has': list({ search: 'synthetic nothing' }),
} as const;
export const DETAILS = {
  'a task that belongs to another one': TASK.combined,
  'a task that nobody knows': TASK.unknown,
  'one that Claude asks about': TASK.asks,
  'one that keeps another one': TASK.kept,
  'one that was merged': TASK.merged,
  'one with a checkout': TASK.files,
  'one with events that nobody can read': TASK.events,
  'one with several Sessions': TASK.cost,
} as const;

/** Asked for page by page. */
const IN_PAGES = { limit: 6, project: 'example/shop' };
/** The first four are read and lead nowhere. The others are no question. */
export const REFUSED = {
  'a cursor of another project': (cursor: JsonValue) =>
    list({ ...IN_PAGES, cursor, project: 'Example/Shop' }, ['cursor']),
  'a cursor of another search': (cursor: JsonValue) => list({ ...IN_PAGES, cursor, search: 'x' }, ['cursor']),
  'a cursor of another tab': (cursor: JsonValue) => list({ ...IN_PAGES, cursor, tab: 'done' }, ['cursor']),
  'a cursor that nobody gave': () => list({ cursor: cursorOf({ at: instant(0) }) }),
  'a page and a half': () => list({ limit: 1.5 }),
  'a page of nothing': () => list({ limit: 0 }),
  'a page that is too large': () => list({ limit: 101 }),
  'a search of a hundred and one signs of two units': () => list({ search: '😀'.repeat(101) }),
  'a search that is too long': () => list({ search: 'x'.repeat(201) }),
  'a tab that nobody knows': () => list({ tab: 'waiting' }),
  'a task without an identifier': () => detail('synthetic'),
  'another field': () => list({ sort: 'title' }),
  'no word about the project': (): ProcedureCall => ({
    input: { cursor: null, limit: 50, search: null, tab: 'open' },
    procedure: 'workThreads.list',
  }),
} as const;

/** The marks of the others are of the same kinds. */
const WITH_MARKS = ['Merged and done', 'Requested changes', 'What it cost'];
const READS = [
  'listed',
  'first page',
  'next page',
  'last page',
  'searched',
  'refused',
  'seen',
  'a minute later',
  'with a wait nobody can read',
  ...RULES_READS,
  'without a report',
  ...MORE_READS,
];

const openIn = (observation: Observation): JsonValue => answersByName(LISTS, observation, 'listed').open ?? null;
const refusalOf = (answer: Row | null | undefined): JsonValue[] => [
  answer?.status ?? null,
  ...['code', 'message'].map((field) => valueAt(answer ?? null, ['value', field]) ?? null),
];

/**
 * The tasks somebody follows, from what GitHub, Jira, the checkouts and the Sessions told of each. The stores are
 * prepared with all of it, so that only the reading of it is looked at.
 */
export const webWork: Scenario = {
  cases: [
    ...sharedCases('web.work'),
    {
      // What happened last to its source counts, and not when somebody looked.
      expected: [
        'Answer a question of Claude 01T09:00 14T15:00 70000000-0000-4000-8000-000000000028',
        'Merged and done 10T09:00 14T10:00 70000000-0000-4000-8000-000000000005',
        'Kept for both 10T09:00 14T10:00 70000000-0000-4000-8000-000000000021',
        'Requested changes 10T09:00 14T09:00 70000000-0000-4000-8000-000000000002',
        'Failing checks 10T09:00 14T09:00 70000000-0000-4000-8000-000000000003',
        'Ready to merge 10T09:00 14T09:00 70000000-0000-4000-8000-000000000004',
        'Waits for a reply 12T09:00 14T09:00 70000000-0000-4000-8000-000000000008',
        'Review for a team 10T09:00 14T09:00 70000000-0000-4000-8000-000000000012',
        'In conflict 10T09:00 14T09:00 70000000-0000-4000-8000-000000000016',
        'GitHub did not answer 10T09:00 14T09:00 70000000-0000-4000-8000-000000000020',
        'Change of a ticket 10T09:00 14T09:00 70000000-0000-4000-8000-000000000023',
        'Answer a question of Codex 12T09:00 14T08:00 70000000-0000-4000-8000-000000000001',
        'Closed and not merged 10T09:00 13T09:00 70000000-0000-4000-8000-000000000006',
        'Ticket still open 12T09:00 13T09:00 70000000-0000-4000-8000-000000000014',
        'Ticket with the testers 10T09:00 13T09:00 70000000-0000-4000-8000-000000000015',
        'The checkout is gone 10T09:00 13T09:00 70000000-0000-4000-8000-000000000019',
        'Ticket of a change 12T09:00 13T09:00 70000000-0000-4000-8000-000000000024',
        'Read to the end 12T09:00 13T08:00 70000000-0000-4000-8000-000000000017',
        'Events nobody can read 12T09:00 12T11:00 70000000-0000-4000-8000-000000000026',
        'Merged from an unread checkout 10T09:00 12T09:00 70000000-0000-4000-8000-000000000007',
        'What it cost 08T09:00 12T09:00 70000000-0000-4000-8000-000000000025',
        'Read seven days ago 02T09:00 08T10:00 70000000-0000-4000-8000-000000000027',
        'Files in a checkout 01T09:00 04T12:00 70000000-0000-4000-8000-000000000013',
        'Nobody came back 01T09:00 03T09:00 70000000-0000-4000-8000-000000000011',
        'Nothing is known 01T09:00 01T09:00 70000000-0000-4000-8000-000000000018',
      ],
      id: 'web.work/order',
      project: (observation) => tasksIn(openIn(observation)).map(activityOf),
    },
    {
      expected: {
        done: ['Ended', 'Ended without a word'],
        'of a project': ['Ready to merge'],
        'of a project in another spelling': [
          'Answer a question of Claude',
          'Merged and done',
          'Kept for both',
          'Requested changes',
          'Failing checks',
          'Review for a team',
          'In conflict',
          'GitHub did not answer',
          'Change of a ticket',
          'Closed and not merged',
          'Ticket with the testers',
          'The checkout is gone',
          'Merged from an unread checkout',
          'Read seven days ago',
          'Nobody came back',
        ],
        'of a stored label': ['Ticket still open'],
        counts: {
          done: 2,
          open: 25,
        },
        projects: ['Example/Shop', 'SHOP', 'attic', 'example/shop'],
      },
      id: 'web.work/tabs',
      project: (observation) => {
        const { open = null, ...others } = answersByName(LISTS, observation, 'listed');
        return {
          ...Object.fromEntries(Object.entries(others).map(([name, answer]) => [name, titlesIn(answer)])),
          counts: valueAt(open, ['counts']) ?? null,
          projects: valueAt(open, ['projects']) ?? null,
        };
      },
    },
    {
      expected: {
        first: [
          'Answer a question of Claude',
          'Merged and done',
          'Kept for both',
          'Requested changes',
          'Failing checks',
          'Review for a team',
        ],
        last: ['Merged from an unread checkout', 'Read seven days ago', 'Nobody came back'],
        next: [
          'In conflict',
          'GitHub did not answer',
          'Change of a ticket',
          'Closed and not merged',
          'Ticket with the testers',
          'The checkout is gone',
        ],
        nothingAfter: null,
      },
      id: 'web.work/pages',
      project: (observation) => {
        const last = pageIn(observation, 'last page');
        return {
          first: titlesIn(pageIn(observation, 'first page')),
          last: titlesIn(last),
          next: titlesIn(pageIn(observation, 'next page')),
          nothingAfter: valueAt(last, ['nextCursor']) ?? null,
        };
      },
    },
    {
      expected: {
        'a key of a ticket': ['Ticket still open'],
        'a key of a task that belongs to another one': ['Kept for both'],
        'a name in Claude Desktop': ['Files in a checkout'],
        'a name of a Session': ['Answer a question of Codex'],
        'a title': ['The checkout is gone', 'Merged from an unread checkout', 'Files in a checkout'],
        'a title within a project': ['The checkout is gone', 'Merged from an unread checkout'],
        'as many letters as there may be': [],
        'something that nobody has': [],
        nothingAfter: null,
      },
      id: 'web.work/found',
      project: (observation) => {
        const found = answersByName(SEARCHES, observation, 'searched');
        return {
          ...Object.fromEntries(Object.entries(found).map(([name, answer]) => [name, titlesIn(answer)])),
          nothingAfter: valueAt(found['a title within a project'] ?? null, ['nextCursor']) ?? null,
        };
      },
    },
    {
      expected: {
        'a cursor of another project': [500, 'Unavailable', 'Tasks could not be read from the usage store.'],
        'a cursor of another search': [500, 'Unavailable', 'Tasks could not be read from the usage store.'],
        'a cursor of another tab': [500, 'Unavailable', 'Tasks could not be read from the usage store.'],
        'a cursor that nobody gave': [500, 'Unavailable', 'Tasks could not be read from the usage store.'],
        'a page and a half': [400, 'BAD_REQUEST', 'Input validation failed'],
        'a page of nothing': [400, 'BAD_REQUEST', 'Input validation failed'],
        'a page that is too large': [400, 'BAD_REQUEST', 'Input validation failed'],
        'a search of a hundred and one signs of two units': [400, 'BAD_REQUEST', 'Input validation failed'],
        'a search that is too long': [400, 'BAD_REQUEST', 'Input validation failed'],
        'a tab that nobody knows': [400, 'BAD_REQUEST', 'Input validation failed'],
        'a task without an identifier': [400, 'BAD_REQUEST', 'Input validation failed'],
        'another field': [400, 'BAD_REQUEST', 'Input validation failed'],
        'no word about the project': [400, 'BAD_REQUEST', 'Input validation failed'],
      },
      id: 'web.work/refusals',
      project: (observation) => {
        const answers = answersOf(observation, 'refused');
        return Object.fromEntries(Object.keys(REFUSED).map((name, index) => [name, refusalOf(answers[index])]));
      },
    },
    {
      expected: {
        'Answer a question of Claude': [
          'yours to-resume native-request resume-session',
          '13T09:00 asked',
          'native-request',
          'native-request',
          'awaiting-review',
        ],
        'Merged and done': ['to-tidy ready-to-close merged-complete end-follow-up', '14T10:00 merged'],
        'Kept for both': ['in-flight waiting awaiting-review open-pr', '10T09:00 pull-request', 'awaiting-review'],
        'Requested changes': [
          'yours to-resume changes-requested open-pr',
          '13T09:00 pull-request',
          'changes-requested',
        ],
        'Failing checks': [
          'yours to-resume failing-checks open-pr',
          '10T09:00 pull-request',
          'failing-checks',
          'awaiting-review',
        ],
        'Ready to merge': ['yours to-resume ready-to-merge open-pr', '10T09:00 pull-request', 'ready-to-merge'],
        'Waits for a reply': ['in-flight waiting explicit-wait copy-context', '14T09:00 activity', 'jira-open'],
        'Review for a team': [
          'in-flight undecided team-review-requested open-pr',
          '10T09:00 pull-request',
          'team-review-requested',
        ],
        'In conflict': [
          'yours to-resume merge-conflict open-pr',
          '10T09:00 pull-request',
          'merge-conflict',
          'unresolved-review-threads',
        ],
        'GitHub did not answer': [
          'in-flight waiting awaiting-review open-pr',
          '10T09:00 pull-request',
          'source-unavailable',
          'awaiting-review',
        ],
        'Change of a ticket': ['yours to-resume ready-to-merge open-pr', '10T09:00 pull-request', 'ready-to-merge'],
        'Answer a question of Codex': [
          'yours to-resume native-request resume-session',
          '14T07:10 asked',
          'native-request',
        ],
        'Closed and not merged': ['to-tidy ready-to-close closed-unmerged end-follow-up', '13T09:00 closed'],
        'Ticket still open': ['yours to-resume jira-open open-jira', '13T09:00 activity', 'jira-open'],
        'Ticket with the testers': [
          'in-flight waiting jira-after-merge open-jira',
          '13T09:00 activity',
          'jira-after-merge',
        ],
        'The checkout is gone': [
          'to-tidy undecided unread-checkout copy-context',
          '13T09:00 merged',
          'source-unavailable',
        ],
        'Ticket of a change': ['yours to-resume jira-open open-jira', '13T09:00 activity', 'jira-open'],
        'Read to the end': ['to-tidy ready-to-close no-remainder end-follow-up', '13T08:00 activity'],
        'Events nobody can read': ['in-flight undecided next-step copy-context', '12T11:00 activity'],
        'Merged from an unread checkout': [
          'to-tidy undecided unread-checkout copy-context',
          '12T09:00 merged',
          'source-unknown',
        ],
        'What it cost': ['in-flight undecided source-unknown copy-context', '12T09:00 activity', 'source-unknown'],
        'Read seven days ago': ['in-flight waiting pending-checks open-pr', '02T09:00 pull-request', 'pending-checks'],
        'Files in a checkout': [
          'yours to-resume local-files copy-context',
          '12T09:00 last-commit',
          'source-unknown',
          'local-files',
          'unpushed-commits',
        ],
        'Nobody came back': ['dormant to-resume draft-pr open-pr', '02T09:00 pull-request', 'draft-pr'],
        'Nothing is known': ['dormant undecided next-step copy-context', '01T09:00 activity'],
      },
      id: 'web.work/readings',
      project: (observation) => byTitle(openIn(observation), readingOf),
    },
    {
      expected: {
        'Answer a question of Claude': ['github.com/example/shop#28 observed OPEN example/shop 15T09:30 author'],
        'Merged and done': [
          'github.com/example/shop#5 observed MERGED example/shop 15T09:30 author',
          'jira:default/SHOP-5 observed Done',
        ],
        'Kept for both': [
          'github.com/example/shop#22 observed OPEN example/shop 15T09:30 author',
          'jira:default/SHOP-21 observed In Progress',
        ],
        'Requested changes': ['github.com/example/shop#2 observed OPEN example/shop 15T09:30 author'],
        'Failing checks': ['github.com/example/shop#3 observed OPEN example/shop 15T09:30 author'],
        'Ready to merge': ['github.com/example/shop#4 observed OPEN Example/Shop 15T09:30 author'],
        'Waits for a reply': ['jira:default/SHOP-8 observed In Progress'],
        'Review for a team': ['github.com/example/shop#12 observed OPEN example/shop 15T09:30 team-review-requested'],
        'In conflict': ['github.com/example/shop#16 observed OPEN example/shop 15T09:30 author'],
        'GitHub did not answer': ['github.com/example/shop#20 network OPEN example/shop 14T09:30 author'],
        'Change of a ticket': [
          'github.com/example/shop#23 observed OPEN example/shop 15T09:30 author',
          'jira:default/SHOP-24 observed In Progress',
        ],
        'Closed and not merged': ['github.com/example/shop#6 observed CLOSED example/shop 15T09:30 author'],
        'Ticket still open': ['jira:default/SHOP-14 observed In Progress'],
        'Ticket with the testers': [
          'github.com/example/shop#15 observed MERGED example/shop 15T09:30 author',
          'jira:default/SHOP-15 observed In Test',
        ],
        'The checkout is gone': [
          'github.com/example/shop#19 observed MERGED example/shop 15T09:30 author',
          'session:10000000-0000-4000-8000-000000000001/codex/50000000-0000-4000-8000-000000000005 session-checkout /work/gone missing change-19 2 false 0 0',
        ],
        'Ticket of a change': ['jira:default/SHOP-24 observed In Progress'],
        'Merged from an unread checkout': ['github.com/example/shop#7 observed MERGED example/shop 15T09:30 author'],
        'What it cost': [
          'branch:github.com/example/shop@delegated branch-link /work/repository observed main 0 false 0 0',
        ],
        'Read seven days ago': ['github.com/example/shop#27 observed OPEN example/shop 08T10:00 author'],
        'Files in a checkout': [
          'session:10000000-0000-4000-8000-000000000001/claude/50000000-0000-4000-8000-000000000003 session-checkout /work/shop-13 observed windows 1 true 2 1',
        ],
        'Nobody came back': ['github.com/example/shop#11 observed OPEN example/shop 15T09:30 author'],
      },
      id: 'web.work/markers',
      project: (observation) => byTitle(openIn(observation), markersOf),
    },
    {
      expected: {
        'Answer a question of Claude': [
          'Please merge #28 open claude-desktop-declaration 14T15:00 - The session declared a request. No attributable answer is recorded.',
          'Please merge #99 open claude-desktop-declaration 14T14:30 - The session declared a request. No attributable answer is recorded.',
          'May I begin #28? uncertain claude-desktop-declaration 13T09:00 - A later declaration replaced this request; no attributable answer is recorded.',
        ],
        'Answer a question of Codex': [
          'Which colour? open codex-request-user-input 14T07:10 - Invocation observed; presentation is not confirmed. No attributable answer is recorded.',
          'Which shape? withdrawn codex-request-user-input 14T07:40 - The native tool rejected this request; presentation is not established.',
          'Which size? answered codex-request-user-input 14T07:20 14T07:30 The native answer identifies this call and question.',
        ],
        partlyRead: ['What it cost', 'Files in a checkout'],
      },
      id: 'web.work/requests',
      project: (observation) => {
        const open = openIn(observation);
        return {
          ...byTitle(open, requestsOf),
          partlyRead: tasksIn(open)
            .filter(({ nativeRequestCoverage }) => nativeRequestCoverage !== 'complete')
            .map(titleOf),
        };
      },
    },
    {
      expected: {
        'Answer a question of Claude': {
          sessions: '2 0 0',
          apiValue: {
            knownCost: 0.005_04,
            state: 'measured',
            unpricedFreshTokens: 0,
          },
          coverage: 'complete',
          incomplete: false,
          measuredSessions: 2,
          partialSessions: 0,
          rootOwnedSessions: 0,
          unmeasuredSessions: 0,
        },
        'Answer a question of Codex': {
          sessions: '1 0 0',
          apiValue: {
            knownCost: 0.002_52,
            state: 'measured',
            unpricedFreshTokens: 0,
          },
          coverage: 'complete',
          incomplete: false,
          measuredSessions: 1,
          partialSessions: 0,
          rootOwnedSessions: 0,
          unmeasuredSessions: 0,
        },
        'The checkout is gone': {
          sessions: '1 0 0',
          apiValue: {
            knownCost: 0.002_52,
            state: 'measured',
            unpricedFreshTokens: 0,
          },
          coverage: 'complete',
          incomplete: false,
          measuredSessions: 1,
          partialSessions: 0,
          rootOwnedSessions: 0,
          unmeasuredSessions: 0,
        },
        'Read to the end': {
          sessions: '1 0 0',
          apiValue: {
            knownCost: 0.002_52,
            state: 'measured',
            unpricedFreshTokens: 0,
          },
          coverage: 'complete',
          incomplete: false,
          measuredSessions: 1,
          partialSessions: 0,
          rootOwnedSessions: 0,
          unmeasuredSessions: 0,
        },
        'What it cost': {
          sessions: '4 2 0',
          apiValue: {
            knownCost: 0.007_560_000_000_000_001,
            state: 'partially measured',
            unpricedFreshTokens: 1400,
          },
          coverage: 'partial',
          incomplete: false,
          measuredSessions: 5,
          partialSessions: 0,
          rootOwnedSessions: 0,
          unmeasuredSessions: 1,
        },
        'Files in a checkout': {
          sessions: '1 0 0',
          apiValue: {
            knownCost: 0.002_52,
            state: 'measured',
            unpricedFreshTokens: 0,
          },
          coverage: 'complete',
          incomplete: false,
          measuredSessions: 1,
          partialSessions: 0,
          rootOwnedSessions: 0,
          unmeasuredSessions: 0,
        },
        marks: {
          'Merged and done': [
            '10T09:00 event pull-request-opened PR #5 opened github.com/example/shop#5',
            '14T08:00 event pull-request-approved PR #5 approved by synthetic-reviewer github.com/example/shop#5',
            '14T10:00 event pull-request-merged PR #5 merged github.com/example/shop#5',
          ],
          'Requested changes': [
            '10T09:00 event pull-request-opened PR #2 opened github.com/example/shop#2',
            '12T09:00 event pull-request-approved PR #2 approved by synthetic-reviewer github.com/example/shop#2',
            '13T09:00 event pull-request-changes-requested PR #2 changes requested by synthetic-reviewer github.com/example/shop#2',
          ],
          'What it cost': [
            '08T09:00 session codex Session of the branch -',
            '09T09:00 session codex Without figures -',
            '10T09:00 session codex Without a price -',
            '11T16:00 session codex Session that delegates -',
          ],
        },
      },
      id: 'web.work/figures',
      project: (observation) => {
        const open = openIn(observation);
        return { ...byTitle(open, figuresOf), marks: pick(byTitle(open, marksOf), WITH_MARKS) };
      },
    },
    {
      expected: {
        combined: {
          'Kept for both': ['Combined into it'],
        },
        intake: ['jira:default/SHOP-30 12T09:00 Nobody follows this'],
        suggestions: [
          {
            blockers: ['“Ticket of a change” has a note; move or clear it first.'],
            issue: 'Ticket SHOP-24',
            tasks: [
              'goes Change of a ticket user 0 github.com/example/shop#23',
              'keeps Ticket of a change jira-issue 0',
            ],
          },
        ],
      },
      id: 'web.work/together',
      project: (observation) => {
        const open = openIn(observation);
        return {
          combined: byTitle(open, ({ combinedThreads = [] }) =>
            (combinedThreads as Row[]).map(({ title = null }) => title),
          ),
          intake: intakeIn(open),
          suggestions: suggestionsIn(open),
        };
      },
    },
    {
      expected: {
        'a task that belongs to another one': {
          combinedInto: 'Kept for both',
          detached: [],
          events: ['12T09:00 created - -', '14T10:00 combined jira:default/SHOP-21 Combined into “Kept for both”'],
          facts: ['10T09:00 pull-request-opened - PR #22 Change 22'],
          isAsListed: false,
          sessions: [],
          skippedEvents: 0,
        },
        'a task that nobody knows': null,
        'one that Claude asks about': {
          combinedInto: null,
          detached: [],
          events: ['12T09:00 created - -'],
          facts: ['10T09:00 pull-request-opened - PR #28 Change 28'],
          isAsListed: true,
          sessions: [
            [
              "Ask for a merge claude human claude --resume '50000000-0000-4000-8000-000000000011' /work/repository",
              '01T09:00 14T15:00 1144800000 19000 -',
            ],
            [
              "Ask for another merge claude human claude --resume '50000000-0000-4000-8000-000000000014' /work/repository",
              '01T09:00 14T14:30 1143000000 19000 -',
            ],
          ],
          skippedEvents: 0,
        },
        'one that keeps another one': {
          combinedInto: null,
          detached: [],
          events: [
            '12T09:00 created - -',
            '12T09:00 created - -',
            '14T10:00 combined jira:default/SHOP-21 Combined into “Kept for both”',
            '14T10:00 combined jira:default/SHOP-21 Combined 1 task: “Combined into it”',
          ],
          facts: ['10T09:00 pull-request-opened - PR #22 Change 22'],
          isAsListed: false,
          sessions: [],
          skippedEvents: 0,
        },
        'one that was merged': {
          combinedInto: null,
          detached: [],
          events: ['12T09:00 created - -'],
          facts: [
            '10T09:00 pull-request-opened - PR #5 Change 5',
            '14T08:00 pull-request-approved synthetic-reviewer PR #5 Change 5',
            '14T10:00 pull-request-merged - PR #5 Change 5',
          ],
          isAsListed: true,
          sessions: [],
          skippedEvents: 0,
        },
        'one with a checkout': {
          combinedInto: null,
          detached: [],
          events: ['03T09:00 created - -'],
          facts: [],
          isAsListed: false,
          sessions: [
            [
              "Paint the window claude human claude --resume '50000000-0000-4000-8000-000000000003' /work/shop-13",
              '01T09:00 04T12:00 270000000 19000 -',
            ],
          ],
          skippedEvents: 0,
        },
        'one with events that nobody can read': {
          combinedInto: null,
          detached: [],
          events: ['12T09:00 created - -', '12T10:00 renamed - Events nobody can read'],
          facts: [],
          isAsListed: false,
          sessions: [],
          skippedEvents: 3,
        },
        'one with several Sessions': {
          combinedInto: null,
          detached: ['session:10000000-0000-4000-8000-000000000001/codex/50000000-0000-4000-8000-000000000012'],
          events: [
            '12T09:00 created - -',
            '12T09:00 note - Synthetic note',
            '12T09:00 link-detached session:10000000-0000-4000-8000-000000000001/codex/50000000-0000-4000-8000-000000000012 -',
          ],
          facts: [],
          isAsListed: true,
          sessions: [
            [
              "Session that delegates codex human codex resume '50000000-0000-4000-8000-000000000006' /work/repository",
              '11T16:00 11T19:00 10800000 19000 -',
              "  below Session that delegates Second delegated session codex delegated codex resume '50000000-0000-4000-8000-000000000008' /work/repository",
              '  below Session that delegates 11T18:00 11T18:30 1800000 19000 -',
              "  below Session that delegates First delegated session codex delegated codex resume '50000000-0000-4000-8000-000000000007' /work/repository",
              '  below Session that delegates 11T17:00 11T17:30 1800000 19000 -',
            ],
            [
              "Without a price codex human codex resume '50000000-0000-4000-8000-000000000009' /work/repository",
              '10T09:00 10T10:00 3600000 19000 -',
            ],
            [
              "Without figures codex human codex resume '50000000-0000-4000-8000-000000000010' /work/repository",
              '09T09:00 09T10:00 3600000 19000 -',
            ],
            [
              "Session of the branch codex human codex resume '50000000-0000-4000-8000-000000000013' /work/repository",
              '08T09:00 08T10:00 3600000 19000 -',
            ],
          ],
          skippedEvents: 0,
        },
      },
      id: 'web.work/seen',
      project: (observation) => {
        const open = openIn(observation);
        return Object.fromEntries(
          Object.entries(answersByName(DETAILS, observation, 'seen')).map(([name, answer]) => [
            name,
            detailIn(answer, open),
          ]),
        );
      },
    },
    {
      // Seven days to the instant, and then a minute more.
      expected: {
        first: {
          'Read seven days ago': [
            'in-flight waiting pending-checks open-pr',
            '02T09:00 pull-request',
            'pending-checks',
          ],
        },
        later: {
          'Read seven days ago': [
            'dormant waiting pending-checks open-pr',
            '02T09:00 pull-request',
            'source-stale',
            'pending-checks',
          ],
        },
      },
      id: 'web.work/seven-days',
      project: (observation) => ({
        first: pick(byTitle(openIn(observation), readingOf), ['Read seven days ago']),
        later: pick(byTitle(pageIn(observation, 'a minute later'), readingOf), ['Read seven days ago']),
      }),
    },
    {
      expected: {
        list: [
          'checkouts ok 15T09:40 -',
          'github failed 15T09:40 One request could not be read',
          'jira unauthenticated 15T09:40 -',
          'sessions ok 15T09:00 Running state is unknown for the linked sessions.',
        ],
        skippedEvents: 3,
        'with a wait nobody can read': [
          [500, 'Unavailable', 'Tasks could not be read from the usage store.'],
          [500, 'Unavailable', 'Tasks could not be read from the usage store.'],
        ],
        'without a report': [
          'checkouts failed 15T09:40 -',
          'github never-run - -',
          'jira disabled 15T09:40 Synthetic reason',
          'sessions truncated - Some linked session evidence was unavailable or exceeded the read bounds.',
        ],
        'without a report, of one task': [
          'checkouts failed 15T09:40 -',
          'github never-run - -',
          'jira disabled 15T09:40 Synthetic reason',
          'sessions truncated - Some linked session evidence was unavailable or exceeded the read bounds.',
        ],
      },
      id: 'web.work/sources',
      project: (observation) => {
        const open = openIn(observation);
        const few = answersByName({ list: null, task: null }, observation, 'without a report');
        return {
          list: sourcesIn(open),
          skippedEvents: valueAt(open, ['skippedEvents']) ?? null,
          'with a wait nobody can read': answersOf(observation, 'with a wait nobody can read').map(refusalOf),
          'without a report': sourcesIn(few.list),
          'without a report, of one task': sourcesIn(few.task),
        };
      },
    },
    ...RULES_CASES,
    ...MORE_CASES,
    {
      expected: READS.map(() => NO_EFFECTS),
      id: 'web.work/reads-change-nothing',
      project: (observation) => effectsOfActions(observation, READS),
    },
  ],
  fixture: {
    files: { ...machineFiles, ...prepared('work-tasks', UNREADABLE_EVENTS) },
    id: 'web.work',
    tools: {},
    version: 1,
  },
  id: 'web.work',
  perform: async ({ play, write }) => {
    const ask = (name: string, calls: readonly ProcedureCall[], minute = 0) =>
      play(name, { calls, kind: 'procedures' }, instant(minute));
    // Only the first page has no cursor to go on from.
    const page = async (name: string, cursor: JsonValue): Promise<JsonValue> => {
      const answer = await ask(name, [list({ ...IN_PAGES, cursor }, name === 'first page' ? [] : ['cursor'])]);
      return valueAt(answer, ['answers', 0, 'value', 'nextCursor']) ?? null;
    };
    await ask('listed', Object.values(LISTS));
    const next = await page('first page', null);
    await page('last page', await page('next page', next));
    await ask('searched', Object.values(SEARCHES));
    await ask(
      'refused',
      Object.values(REFUSED).map((question) => question(next)),
    );
    await ask('seen', Object.values(DETAILS).map(detail));
    await ask('a minute later', [list({ search: 'seven days' })], 1);
    await write(prepared('work-tasks', UNREADABLE_WAIT));
    await ask('with a wait nobody can read', [list(), detail(TASK.waits)], 1);
    await readRules({ ask, write });
    await write(prepared('work-few', NO_REPORT));
    await ask('without a report', [list(), detail(TASK.few)], 5);
    await readMore({ ask, write });
  },
};
