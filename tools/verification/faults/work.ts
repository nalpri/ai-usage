import type { JsonValue } from '../digest';
import { type ProcedureCall, type ProductAction, valueAt } from '../replay/action';
import type { Row } from '../scenarios/projections';
import { DETAILS, LISTS, REFUSED, webWork } from '../scenarios/web-work';
import { titleOf } from '../scenarios/work-answers';
import type { Mutation } from './mutation';

type Change = (told: Row) => Row;

/** The place of a question among those that an action asks. */
const placeOf = (name: string, asked: object): number => Object.keys(asked).indexOf(name);

/** One of the answers to an action is another one. */
const answered =
  (index: number, change: Change) =>
  (answer: JsonValue): JsonValue => ({
    ...(answer as Row),
    answers: (valueAt(answer, ['answers']) as Row[]).map((one, position) => (position === index ? change(one) : one)),
  });
/** One of them says something else. */
const answering = (index: number, change: Change) =>
  answered(index, (one) => ({ ...one, value: change((one.value ?? {}) as Row) }));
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
const listing = (change: Change) =>
  ({ action: 'listed', change: answering(placeOf('open', LISTS), change), kind: 'answer' }) as const;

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
/** What the store with a task for each rule tells, in the lists and of each task by itself. */
const RULES = { 'parity.result': ['rules listed', 'rules seen'] } as const;

/** The server of the pages runs what was built of its source, and so a fault of its source is in that. */
const BUILT = 'apps/web/.output-build/sveltekit/server/chunks';
export const inBuilt = (file: string, from: string, to: string) =>
  ({ file: `${BUILT}/${file}.js`, from, kind: 'source', to }) as const;

export const WORK_MUTATIONS: readonly Mutation[] = [
  {
    fault: inBuilt(
      'reader',
      "MAX(COALESCE(updated_at, ''), COALESCE(merged_at, '')",
      "MAX(observed_at, COALESCE(updated_at, ''), COALESCE(merged_at, '')",
    ),
    id: 'look-at-a-source-counts-as-activity',
    invariants: ['found', 'order', 'pages', 'readings', 'rules-order', 'seen', 'tabs', 'more-order'],
    parity: {
      'parity.result': [
        'an old report',
        'first page',
        'last page',
        'listed',
        'next page',
        'rules listed',
        'searched',
        'with rows nobody can read',
        'more listed',
        'more without a report',
      ],
    },
    scenario: webWork,
  },
  {
    fault: {
      action: 'listed',
      change: asking(placeOf('of a project', LISTS), { project: 'example/shop' }),
      kind: 'confusion',
    },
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
    fault: inBuilt('reader', 'instr(lower(t.title), lower(?)) > 0', "t.title LIKE '%' || ? || '%'"),
    id: 'percent-sign-stands-for-any-letters',
    invariants: ['rules-found'],
    parity: { 'parity.result': ['rules listed'] },
    scenario: webWork,
  },
  {
    fault: inBuilt(
      'reader',
      'ON a.machine_id = t.machine_id AND a.kind = l.kind AND a.link_key',
      'ON a.kind = l.kind AND a.link_key',
    ),
    id: 'request-as-another-machine-saw-it-counts',
    invariants: ['rules-order'],
    parity: { 'parity.result': ['rules listed'] },
    scenario: webWork,
  },
  {
    fault: {
      action: 'refused',
      change: asking(placeOf('a cursor of another search', REFUSED), { search: null }),
      kind: 'confusion',
    },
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
    // One about the request with the number 99, which nobody linked, and another that names it by its address.
    fault: inBuilt(
      'work-thread-situation',
      'references.every((number) => number !== void 0 && numbers.has(number)) && qualified.every((url) => url !== void 0 && urls.has(url))',
      'references.length >= 0 && qualified.length >= 0',
    ),
    id: 'question-about-another-request-is-left-to-answer',
    invariants: ['readings', 'rules-readings'],
    parity: { 'parity.result': ['first page', 'listed', 'rules listed', 'rules seen', 'seen'] },
    scenario: webWork,
  },
  {
    fault: inBuilt(
      'work-thread-situation',
      'states.includes("MERGED") ? "merged" : "closed"',
      'states.every((state) => state === "MERGED") ? "merged" : "closed"',
    ),
    id: 'request-that-was-given-up-hides-the-merged-one',
    invariants: ['rules-readings'],
    parity: RULES,
    scenario: webWork,
  },
  {
    fault: inBuilt('work-thread-situation', '> 6048e5) remainders.push', '> 8640e5) remainders.push'),
    id: 'source-read-nine-days-ago-is-as-good-as-new',
    invariants: ['rules-readings', 'seven-days'],
    parity: { 'parity.result': ['a minute later', 'rules listed', 'rules seen'] },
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
    fault: inBuilt('work-thread-read', 'if (archived) return {', 'if (false) return {'),
    id: 'question-of-a-session-that-was-put-away-stays-open',
    invariants: ['rules-readings', 'rules-requests'],
    parity: RULES,
    scenario: webWork,
  },
  {
    fault: inBuilt(
      'work-thread-view',
      'if (volume?.rootOwnedCandidate && rootMeasuredInTask) rootOwnedSessions++;\n\telse if',
      'if',
    ),
    id: 'fork-that-its-root-paid-counts-as-well',
    invariants: ['rules-figures'],
    parity: RULES,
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
    fault: inBuilt('work-thread', 'if (intent === "review") reasons.push({', 'if (false) reasons.push({'),
    id: 'review-can-be-combined',
    invariants: ['rules-together'],
    parity: { 'parity.result': ['rules listed'] },
    scenario: webWork,
  },
  {
    fault: inBuilt('work-thread-read', '|| observations.some((item) => item?.outcome === "unauthenticated")', ''),
    id: 'source-that-refused-one-request-only-failed',
    invariants: ['rules-sources'],
    parity: { 'parity.result': ['an old report', 'with rows nobody can read'] },
    scenario: webWork,
  },
  {
    fault: inBuilt('work-thread-read', 'var MERGE_CLOSURE_WINDOW_MS = 6e4;', 'var MERGE_CLOSURE_WINDOW_MS = 0;'),
    id: 'merge-is-also-a-closing',
    invariants: ['rules-facts'],
    parity: { 'parity.result': [...RULES['parity.result'], 'more listed', 'more seen', 'more without a report'] },
    scenario: webWork,
  },
  {
    fault: inBuilt(
      'work-thread-read',
      'return canRoot(linkKey) && (parent === void 0 || !episodes.has(parent));',
      'return canRoot(linkKey);',
    ),
    id: 'session-stands-below-another-one-and-beside-it',
    invariants: ['rules-sessions'],
    parity: RULES,
    scenario: webWork,
  },
  {
    fault: inBuilt(
      'work-thread-read',
      '|| links.some((link) => link.key === linkKey && link.detachedAt !== null))) jiraIssues',
      ')) jiraIssues',
    ),
    id: 'ticket-that-was-taken-away-comes-back-with-the-branch',
    invariants: ['rules-checkouts', 'rules-order'],
    parity: RULES,
    scenario: webWork,
  },
  {
    fault: inBuilt(
      'work-thread-read',
      'requests: observation.requests.flatMap((request) => request.questions.map(',
      'requests: observation.requests.flatMap((request) => request.questions.slice(0, 1).map(',
    ),
    id: 'second-question-of-a-call-is-lost',
    invariants: ['more-readings', 'more-requests'],
    parity: { 'parity.result': ['more listed', 'more seen'] },
    scenario: webWork,
  },
  {
    fault: inBuilt(
      'reader',
      "strftime('%Y-%m-%dT%H:%M:%fZ', s.active_time / 1000.0, 'unixepoch')",
      "strftime('%Y-%m-%dT%H:%M:%S.000Z', s.active_time / 1000.0, 'unixepoch')",
    ),
    id: 'milliseconds-of-the-last-activity-are-cut',
    invariants: ['more-order', 'more-readings'],
    parity: { 'parity.result': ['more listed'] },
    scenario: webWork,
  },
  {
    fault: inBuilt(
      'reader',
      "AND (t.intent IS NULL OR t.intent != 'review') AND latest.head_ref LIKE ?",
      'AND latest.head_ref LIKE ?',
    ),
    id: 'review-keeps-a-ticket-from-being-offered',
    invariants: ['more-together'],
    parity: { 'parity.result': ['more listed', 'more without a report'] },
    scenario: webWork,
  },
  {
    fault: {
      action: 'seen',
      change: answered(placeOf('a task that nobody knows', DETAILS), (one) => ({
        ...one,
        status: 404,
        value: { code: 'NOT_FOUND', data: {}, defined: true, message: 'Synthetic refusal' },
      })),
      kind: 'answer',
    },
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
