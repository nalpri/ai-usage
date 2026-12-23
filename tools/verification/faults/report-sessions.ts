import type { JsonValue } from '../digest';
import { type HttpRequest, type ProcedureCall, type ProductAction, valueAt } from '../replay/action';
import { procedureRequest } from '../replay/procedures';
import { reportSessionsAtScaleSmall } from '../scenarios/report-sessions-at-scale-small';
import type { Mutation } from './mutation';

const PRESENTATION = 'packages/report-core/src/session-presentation.ts';
const PUBLISHED = 'packages/usage-store/src/served-revision.ts';

const currentRevision = (answers: ReadonlyMap<string, JsonValue>): JsonValue =>
  valueAt(answers.get('current') ?? null, ['responses', 0, 'body', 'json', 'manifest', 'revision']) ?? null;

/** The action with something else in the input of every call of one procedure. */
const asking = (
  action: ProductAction,
  procedure: string,
  change: (input: ProcedureCall['input']) => ProcedureCall['input'],
): ProductAction => {
  if (action.kind !== 'procedures') {
    throw new Error('Only a procedure call has an input.');
  }
  const calls = action.calls.map(
    (call): ProcedureCall => (call.procedure === procedure ? { ...call, input: change(call.input) } : call),
  );
  return { ...action, calls };
};

/** The input with other fields in its query. */
const withQuery = (input: ProcedureCall['input'], fields: { readonly [key: string]: JsonValue }) => ({
  ...input,
  query: { ...(input.query as { readonly [key: string]: JsonValue }), ...fields },
});

/** The action with another request in the place of the one that has some text in it. */
const requesting = (
  action: ProductAction,
  text: string,
  change: (request: HttpRequest) => HttpRequest,
): ProductAction => {
  if (action.kind !== 'web') {
    throw new Error('Only a web action has requests.');
  }
  const isMeant = ({ body = '', path }: HttpRequest) => `${path} ${body}`.includes(text);
  if (action.requests.filter(isMeant).length !== 1) {
    throw new Error(`One request with ${text} was expected.`);
  }
  return { ...action, requests: action.requests.map((request) => (isMeant(request) ? change(request) : request)) };
};

const activityOf = (range: string): HttpRequest =>
  procedureRequest('GET', {
    input: { harness: [], machine: [], origin: [], range },
    procedure: 'report.activityRange',
  });

export const SESSION_MUTATIONS: readonly Mutation[] = [
  {
    // Two names that look alike are two names.
    fault: {
      file: PRESENTATION,
      from: '}`.toLowerCase()',
      kind: 'source',
      to: "}`.normalize('NFC').toLowerCase()",
    },
    id: 'search-takes-two-names-for-one',
    invariants: ['pages'],
    parity: { 'parity.result': ['pages'], 'parity.stored': ['collect'] },
    scenario: reportSessionsAtScaleSmall,
  },
  {
    fault: {
      file: PUBLISHED,
      from: 'localTimeCellForTimestamp(row.activeTime, input.timeZone)',
      kind: 'source',
      to: "localTimeCellForTimestamp(row.activeTime, 'Europe/Paris')",
    },
    id: 'hours-are-those-of-another-place',
    invariants: ['pages'],
    parity: { 'parity.result': ['pages'], 'parity.stored': ['collect'] },
    scenario: reportSessionsAtScaleSmall,
  },
  {
    // The last seven days begin with the day of the instant seven times 24 hours ago.
    fault: {
      action: 'current',
      change: (action) => requesting(action, '7d', () => activityOf('2026-07-06..2026-07-12')),
      kind: 'confusion',
    },
    id: 'seven-days-lose-the-first',
    invariants: ['activity'],
    parity: { 'parity.result': ['current'] },
    scenario: reportSessionsAtScaleSmall,
  },
  {
    fault: {
      action: 'current',
      change: (action) => requesting(action, 'last', () => activityOf('all')),
      kind: 'confusion',
    },
    id: 'period-that-is-none-covers-everything',
    invariants: ['current-revision'],
    parity: { 'parity.result': ['current'] },
    scenario: reportSessionsAtScaleSmall,
  },
  {
    fault: {
      action: 'followed',
      change: (action) => asking(action, 'session.page', (input) => ({ ...input, cursor: null })),
      kind: 'confusion',
    },
    id: 'next-page-is-the-first-again',
    invariants: ['followed'],
    parity: { 'parity.result': ['followed'] },
    scenario: reportSessionsAtScaleSmall,
  },
  {
    fault: {
      action: 'followed',
      change: (action) =>
        asking(action, 'session.neighbors', (input) =>
          withQuery(input, { filters: { fields: {}, harness: [], machine: [], query: '' } }),
        ),
      kind: 'confusion',
    },
    id: 'neighbours-are-found-outside-the-filter',
    invariants: ['followed'],
    parity: { 'parity.result': ['followed'] },
    scenario: reportSessionsAtScaleSmall,
  },
  {
    // One that never was is no other name for the current one.
    fault: {
      action: 'aggregates',
      change: (action, answers) =>
        asking(action, 'report.focusedSupport', () => ({ revision: currentRevision(answers) })),
      kind: 'confusion',
    },
    id: 'support-of-no-revision-is-that-of-the-current-one',
    invariants: ['refused-aggregates'],
    parity: { 'parity.result': ['aggregates'] },
    scenario: reportSessionsAtScaleSmall,
  },
  {
    fault: {
      action: 'named',
      change: (action) =>
        requesting(action, 'Night shift', (request) => ({
          ...request,
          body: request.body?.replace('Night shift', 'night shift') ?? '',
        })),
      kind: 'confusion',
    },
    id: 'name-of-a-campaign-loses-its-capital',
    invariants: ['campaign-name', 'public-files'],
    parity: { 'parity.files': ['named'], 'parity.result': ['named', 'names'] },
    scenario: reportSessionsAtScaleSmall,
  },
  {
    fault: {
      action: 'pages',
      kind: 'excess',
      program: `const { Database } = require('bun:sqlite');
        const store = new Database(process.env.HOME + '/.config/ai-usage/usage-store.sqlite');
        store.run("UPDATE usage_store_metadata SET value = value + 1 WHERE key = 'generation'");
        store.close();`,
    },
    id: 'page-writes-to-the-store',
    invariants: ['read-effects'],
    parity: { 'parity.stored': ['pages'] },
    scenario: reportSessionsAtScaleSmall,
  },
];
