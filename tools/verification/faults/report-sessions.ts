import type { JsonValue } from '../digest';
import { type ProcedureCall, type ProductAction, valueAt } from '../replay/action';
import { listIn, type Row } from '../scenarios/projections';
import { reportSessionsAtScaleSmall } from '../scenarios/report-sessions-at-scale-small';
import type { Mutation } from './mutation';

const PRESENTATION = 'packages/report-core/src/session-presentation.ts';
const PUBLISHED = 'packages/usage-store/src/served-revision.ts';

/** What ties a cursor to its question and its revision. */
const DIGEST = /[0-9a-f]{16}/;
const reversed = (digest: string): string => digest.split('').reverse().join('');

type Input = ProcedureCall['input'];

const currentRevision = (answers: ReadonlyMap<string, JsonValue>): JsonValue =>
  valueAt(answers.get('current') ?? null, ['answers', 0, 'value', 'manifest', 'revision']) ?? null;

/** The action with another input for the calls of one procedure that are meant. One that means none is no fault. */
const asking = (
  action: ProductAction,
  procedure: string,
  change: (input: Input) => Input,
  isMeant: (input: Input) => boolean = () => true,
): ProductAction => {
  if (action.kind !== 'procedures') {
    throw new Error('Only a procedure call has an input.');
  }
  const isChanged = (call: ProcedureCall) => call.procedure === procedure && isMeant(call.input);
  if (!action.calls.some(isChanged)) {
    throw new Error(`No call of ${procedure} is meant.`);
  }
  return {
    ...action,
    calls: action.calls.map((call) => (isChanged(call) ? { ...call, input: change(call.input) } : call)),
  };
};

/** The input with other fields in its query. */
const withQuery = (input: Input, fields: Input): Input => ({
  ...input,
  query: { ...(input.query as Input), ...fields },
});

const withRange =
  (range: string) =>
  (input: Input): Input => ({ ...input, range });

/** The answers of an action, each changed where it stands. */
const answering =
  (change: (answer: Row, index: number) => JsonValue) =>
  (result: JsonValue): JsonValue => ({ ...(result as Row), answers: listIn(result, ['answers']).map(change) });

/** The answer with other fields in the page it holds. */
const withData = (answer: Row, change: (data: Row) => Row): Row => {
  const value = valueAt(answer, ['value']) as Row;
  return { ...answer, value: { ...value, data: change(value.data as Row) } };
};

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
    invariants: ['pages', 'next-pages', 'whole-lists'],
    parity: {
      'parity.result': ['pages', 'next-pages', 'whole-1', 'whole-2', 'whole-3', 'whole-4'],
      'parity.stored': ['collect'],
    },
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
    invariants: ['pages', 'next-pages', 'whole-lists'],
    parity: {
      'parity.result': ['pages', 'next-pages', 'whole-1', 'whole-2', 'whole-3'],
      'parity.stored': ['collect'],
    },
    scenario: reportSessionsAtScaleSmall,
  },
  {
    // The newest first, whatever the order that was asked for. The cursor of such a page belongs to another question.
    fault: {
      action: 'pages',
      change: (action) => asking(action, 'session.page', (input) => ({ ...input, sort: [{ desc: true, id: 'date' }] })),
      kind: 'confusion',
    },
    id: 'pages-are-always-by-date',
    invariants: ['pages', 'next-pages'],
    parity: { 'parity.result': ['pages', 'next-pages'] },
    scenario: reportSessionsAtScaleSmall,
  },
  {
    // The last page says that it is the last. One that says nothing leaves its reader waiting.
    fault: {
      action: 'pages',
      change: answering((answer) =>
        withData(answer, ({ nextCursor = null, ...data }) => (nextCursor === null ? data : { ...data, nextCursor })),
      ),
      kind: 'answer',
    },
    id: 'last-page-does-not-say-so',
    invariants: ['pages'],
    parity: { 'parity.result': ['pages'] },
    scenario: reportSessionsAtScaleSmall,
  },
  {
    // The digest in a cursor is no part of the comparison. Only going on with it shows that it is that of its question.
    fault: {
      action: 'pages',
      change: answering((answer) =>
        withData(answer, ({ nextCursor = null, ...data }) => ({
          ...data,
          nextCursor: typeof nextCursor === 'string' ? nextCursor.replace(DIGEST, reversed) : nextCursor,
        })),
      ),
      kind: 'answer',
    },
    id: 'cursor-leads-nowhere',
    invariants: ['next-pages'],
    // One day is listed by three a second time, and the cursor to its second page is then another one.
    parity: { 'parity.result': ['next-pages', 'whole-1', 'whole-2'] },
    scenario: reportSessionsAtScaleSmall,
  },
  {
    // The last seven days begin with the day of the instant seven times 24 hours ago.
    fault: {
      action: 'current',
      change: (action) =>
        asking(action, 'report.activityRange', withRange('2026-07-06..2026-07-12'), ({ range }) => range === '7d'),
      kind: 'confusion',
    },
    id: 'seven-days-lose-the-first',
    invariants: ['activity'],
    parity: { 'parity.result': ['current'] },
    scenario: reportSessionsAtScaleSmall,
  },
  {
    // As many Sessions, on days that the period does not have.
    fault: {
      action: 'current',
      change: answering((answer) => {
        const range = valueAt(answer, ['value', 'range']) as Row | undefined;
        if (range === undefined) {
          return answer;
        }
        const cells = (range.cells as readonly number[][]).map(([day = 0, ...cell]) => [day + 100, ...cell]);
        return { ...answer, value: { ...(answer.value as Row), range: { ...range, cells } } };
      }),
      kind: 'answer',
    },
    id: 'days-are-numbered-from-elsewhere',
    invariants: ['activity'],
    parity: { 'parity.result': ['current'] },
    scenario: reportSessionsAtScaleSmall,
  },
  {
    fault: {
      action: 'refused',
      change: (action) => asking(action, 'report.activityRange', withRange('all')),
      kind: 'confusion',
    },
    id: 'period-that-is-none-covers-everything',
    invariants: ['refusals'],
    parity: { 'parity.result': ['refused'] },
    scenario: reportSessionsAtScaleSmall,
  },
  {
    fault: {
      action: 'next-pages',
      change: (action) => asking(action, 'session.page', (input) => ({ ...input, cursor: null })),
      kind: 'confusion',
    },
    id: 'next-page-is-the-first-again',
    invariants: ['next-pages'],
    parity: { 'parity.result': ['next-pages'] },
    scenario: reportSessionsAtScaleSmall,
  },
  {
    fault: {
      action: 'refused',
      change: (action) =>
        asking(
          action,
          'session.page',
          (input) => ({ ...input, cursor: null }),
          ({ cursor }) => cursor === 'nonsense',
        ),
      kind: 'confusion',
    },
    id: 'cursor-that-is-none-starts-again',
    invariants: ['refusals'],
    parity: { 'parity.result': ['refused'] },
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
      action: 'refused',
      change: (action, answers) =>
        asking(action, 'report.focusedSupport', () => ({ revision: currentRevision(answers) })),
      kind: 'confusion',
    },
    id: 'support-of-no-revision-is-that-of-the-current-one',
    invariants: ['refusals'],
    parity: { 'parity.result': ['refused'] },
    scenario: reportSessionsAtScaleSmall,
  },
  {
    fault: {
      action: 'named',
      change: (action) => {
        const step = action.kind === 'steps' ? action.steps.name : undefined;
        if (action.kind !== 'steps' || step?.kind !== 'procedures') {
          throw new Error('A name is given by a procedure beside an engine.');
        }
        const name = asking(
          step,
          'campaign.setLabelOverride',
          (input) => ({ ...input, label: 'night shift' }),
          ({ label }) => label !== '',
        ) as typeof step;
        return { ...action, steps: { ...action.steps, name } };
      },
      kind: 'confusion',
    },
    id: 'name-of-a-campaign-loses-its-capital',
    invariants: ['campaign-name', 'public-files'],
    parity: { 'parity.files': ['named'], 'parity.result': ['named', 'names'] },
    scenario: reportSessionsAtScaleSmall,
  },
  {
    // The name is kept, and whoever gave it is told that it is not.
    fault: {
      action: 'named',
      change: (result) => {
        const steps = valueAt(result, ['steps']) as Row;
        const name = answering((answer, index) => (index === 0 ? { ...answer, status: 500 } : answer))(
          steps.name ?? null,
        );
        return { ...(result as Row), steps: { ...steps, name } };
      },
      kind: 'answer',
    },
    id: 'name-is-kept-behind-an-error',
    invariants: ['campaign-name'],
    parity: { 'parity.result': ['named'] },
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
  {
    // The first two pages are right, and so is the word that the list goes on.
    fault: {
      action: 'whole-3',
      change: answering((answer) => withData(answer, (data) => ({ ...data, items: listIn(data, ['items']).slice(1) }))),
      kind: 'answer',
    },
    id: 'third-page-skips-a-session',
    invariants: ['whole-lists'],
    parity: { 'parity.result': ['whole-3'] },
    scenario: reportSessionsAtScaleSmall,
  },
];
