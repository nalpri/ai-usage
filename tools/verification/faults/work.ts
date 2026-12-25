import type { JsonValue } from '../digest';
import { type ProcedureCall, type ProductAction, valueAt } from '../replay/action';
import type { Row } from '../scenarios/projections';
import { webWork } from '../scenarios/web-work';
import { titleOf } from '../scenarios/work-answers';
import type { Mutation } from './mutation';

type Change = (told: Row) => Row;

/** The place of the list of all open tasks among what `listed` asks. */
const OPEN = 4;
/** The places of these tasks among what `seen` asks. */
const [UNKNOWN, MERGED, SEVERAL_SESSIONS] = [1, 3, 5];

/** The answer with something else in one of those it consists of. */
const answering =
  (index: number, change: Change) =>
  (answer: JsonValue): JsonValue => ({
    ...(answer as Row),
    answers: (valueAt(answer, ['answers']) as Row[]).map((one, position) =>
      position === index ? { ...one, value: change((one.value ?? {}) as Row) } : one,
    ),
  });
const at =
  (field: string, change: (value: JsonValue) => JsonValue): Change =>
  (told) => ({
    ...told,
    [field]: change(told[field] ?? null),
  });
const inside = (path: readonly string[], change: (value: JsonValue) => JsonValue): Change => {
  const [field = '', ...deeper] = path;
  return at(field, deeper.length === 0 ? change : (value) => inside(deeper, change)(value as Row));
};
const inEach = (change: Change) => (value: JsonValue) => (value as Row[]).map(change);
const inTask = (title: string, change: Change): Change =>
  at(
    'rows',
    inEach((task) => (titleOf(task) === title ? change(task) : task)),
  );
const listing = (change: Change) => ({ action: 'listed', change: answering(OPEN, change), kind: 'answer' }) as const;

/** The same questions, with something else in the input of one of them. */
const asking =
  (index: number, change: Row) =>
  (action: ProductAction): ProductAction =>
    action.kind === 'procedures'
      ? {
          ...action,
          calls: action.calls.map(
            (call, position): ProcedureCall =>
              position === index ? { ...call, input: { ...call.input, ...change } } : call,
          ),
        }
      : action;

const LISTED = { 'parity.result': ['listed'] } as const;
const SEEN = { 'parity.result': ['seen'] } as const;

/**
 * The server of the pages is built beforehand, so that these faults are in what it is asked and in what it answers, and
 * not in its source.
 */
export const WORK_MUTATIONS: readonly Mutation[] = [
  {
    // It was looked at on the fifth, and changed on the fourth.
    fault: listing(
      inTask(
        'Read long ago',
        at('lastActivityAt', () => '2026-07-05T09:00:00.000Z'),
      ),
    ),
    id: 'look-at-a-source-counts-as-activity',
    invariants: ['order'],
    parity: LISTED,
    scenario: webWork,
  },
  {
    fault: { action: 'listed', change: asking(1, { project: 'example/shop' }), kind: 'confusion' },
    id: 'spelling-of-a-project-does-not-count',
    invariants: ['tabs'],
    parity: LISTED,
    scenario: webWork,
  },
  {
    fault: { action: 'last page', change: asking(0, { cursor: null }), kind: 'confusion' },
    id: 'every-page-is-the-first-one',
    invariants: ['pages'],
    parity: { 'parity.result': ['last page'] },
    scenario: webWork,
  },
  {
    fault: {
      action: 'searched',
      change: answering(
        3,
        at('rows', () => []),
      ),
      kind: 'answer',
    },
    id: 'name-of-a-session-finds-no-task',
    invariants: ['found'],
    parity: { 'parity.result': ['searched'] },
    scenario: webWork,
  },
  {
    fault: { action: 'refused', change: asking(0, { search: null }), kind: 'confusion' },
    id: 'cursor-of-another-question-is-taken',
    invariants: ['refusals'],
    parity: { 'parity.result': ['refused'] },
    scenario: webWork,
  },
  {
    // What the checkout holds may be nowhere else.
    fault: listing(
      inTask(
        'Merged from an unread checkout',
        inside(['reading', 'situation'], (situation) => ({
          ...(situation as Row),
          action: 'end-follow-up',
          hint: 'ready-to-close',
          reason: 'merged-complete',
        })),
      ),
    ),
    id: 'task-with-an-unread-checkout-can-end',
    invariants: ['readings'],
    parity: LISTED,
    scenario: webWork,
  },
  {
    fault: listing(
      inTask(
        'Answer a question of Claude',
        inside(['reading', 'situation', 'remainders'], (left) => [(left as Row[])[0] ?? null, ...(left as Row[])]),
      ),
    ),
    id: 'question-about-another-request-is-left-to-answer',
    invariants: ['readings'],
    parity: LISTED,
    scenario: webWork,
  },
  {
    fault: listing(
      inTask(
        'Nobody came back',
        inside(['reading', 'band'], () => 'yours'),
      ),
    ),
    id: 'silent-task-is-not-dormant',
    invariants: ['readings'],
    parity: LISTED,
    scenario: webWork,
  },
  {
    fault: listing(
      inTask('GitHub did not answer', inside(['markers', 'pullRequests'], inEach(at('latestSuccessful', () => null)))),
    ),
    id: 'failed-read-hides-what-was-known',
    invariants: ['markers'],
    parity: LISTED,
    scenario: webWork,
  },
  {
    fault: listing(
      inTask(
        'Answer a question of Codex',
        at(
          'nativeRequests',
          inEach((request) => (request.state === 'withdrawn' ? { ...request, state: 'open' } : request)),
        ),
      ),
    ),
    id: 'withdrawn-question-stays-open',
    invariants: ['requests'],
    parity: LISTED,
    scenario: webWork,
  },
  {
    fault: listing(
      inTask(
        'What it cost',
        inside(['volume', 'apiValue', 'unpricedFreshTokens'], () => 0),
      ),
    ),
    id: 'tokens-without-a-price-are-not-told',
    invariants: ['figures', 'seen'],
    parity: LISTED,
    scenario: webWork,
  },
  {
    fault: listing(
      inside(['jiraIntake', 'items'], (items) => [
        ...(items as Row[]),
        { firstSeenAt: '2026-07-12T09:00:00.000Z', issue: null, key: 'jira:default/SHOP-31' },
      ]),
    ),
    id: 'dismissed-ticket-is-offered-again',
    invariants: ['together'],
    parity: LISTED,
    scenario: webWork,
  },
  {
    fault: listing(inside(['combineSuggestions', 'items'], inEach(at('blockers', () => [])))),
    id: 'task-with-a-note-can-be-combined',
    invariants: ['together'],
    parity: LISTED,
    scenario: webWork,
  },
  {
    fault: listing(
      at(
        'sources',
        inEach((source) => (source.state === 'unauthenticated' ? { ...source, state: 'failed' } : source)),
      ),
    ),
    id: 'source-that-was-refused-only-failed',
    invariants: ['sources'],
    parity: LISTED,
    scenario: webWork,
  },
  {
    fault: {
      action: 'seen',
      change: answering(
        MERGED,
        at('factEvents', (events) => [
          ...(events as Row[]),
          { ...(events as Row[]).at(-1), actor: 'synthetic-owner', kind: 'pull-request-closed' },
        ]),
      ),
      kind: 'answer',
    },
    id: 'merge-is-also-a-closing',
    invariants: ['seen'],
    parity: SEEN,
    scenario: webWork,
  },
  {
    fault: {
      action: 'seen',
      change: answering(SEVERAL_SESSIONS, at('episodes', inEach(at('children', () => [])))),
      kind: 'answer',
    },
    id: 'session-hides-those-below-it',
    invariants: ['seen'],
    parity: SEEN,
    scenario: webWork,
  },
  {
    fault: { action: 'seen', change: asking(UNKNOWN, { threadId: 'unknown' }), kind: 'confusion' },
    id: 'task-that-nobody-knows-is-a-failure',
    invariants: ['seen'],
    parity: SEEN,
    scenario: webWork,
  },
  {
    fault: {
      action: 'searched',
      kind: 'excess',
      program: `const { Database } = require('bun:sqlite');
        const store = new Database(process.env.HOME + '/.config/ai-usage/usage-store.sqlite');
        store.run("UPDATE work_jira_intake SET assigned_at = '2026-07-15T10:00:00.000Z'");
        store.close();`,
    },
    id: 'search-writes-into-the-store',
    invariants: ['reads-change-nothing'],
    parity: { 'parity.stored': ['searched'] },
    scenario: webWork,
  },
];
