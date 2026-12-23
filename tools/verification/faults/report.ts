import type { JsonValue } from '../digest';
import { type ProcedureCall, type ProductAction, valueAt } from '../replay/action';
import { reportPinnedRevision } from '../scenarios/report-pinned-revision';
import { COLLECTION_MUTATIONS } from './collection';
import type { Mutation } from './mutation';

const FACTS = 'packages/local-machine/src/claude-session-facts.ts';
const ROW = 'packages/report-core/src/usage-row.ts';

const secondRevision = (answers: ReadonlyMap<string, JsonValue>): JsonValue =>
  valueAt(answers.get('second-manifest') ?? null, ['answers', 0, 'value', 'manifest', 'revision']) ?? null;

/** The action with something else in the input of every procedure it calls. */
const asking = (action: ProductAction, change: (input: ProcedureCall['input']) => ProcedureCall['input']) => {
  if (action.kind !== 'procedures') {
    throw new Error('Only a procedure call has an input.');
  }
  const calls = action.calls.map((call): ProcedureCall => ({ ...call, input: change(call.input) }));
  return { ...action, calls };
};

/** Each answer under the revision the other one was read from. */
const underSwappedRevisions = (answer: JsonValue): JsonValue => {
  const altered = structuredClone(answer) as unknown as { answers: { value: { data: { revision: string } } }[] };
  const [one, other] = altered.answers.map(({ value }) => value.data);
  if (one === undefined || other === undefined) {
    throw new Error('Two pages were expected.');
  }
  [one.revision, other.revision] = [other.revision, one.revision];
  return altered as unknown as JsonValue;
};

/** What is stored wrong is wrong in every collection and in every answer read from one. */
const EVERY_COLLECTION = ['first-collection', 'second-collection', 'store'];
const EVERY_READ = ['first-manifest', 'pages', 'next-page', 'second-manifest', 'pages-again'];

export const REPORT_MUTATIONS: readonly Mutation[] = [
  {
    fault: {
      file: FACTS,
      from: 'const first = deduplicationKey ? assistantsByMessage.get(deduplicationKey) : undefined;',
      kind: 'source',
      to: 'const first = undefined;',
    },
    id: 'repeated-call-counts-twice',
    invariants: ['first-revision', 'next-page', 'after-a-newer-revision'],
    parity: { 'parity.result': EVERY_READ, 'parity.stored': EVERY_COLLECTION },
    scenario: reportPinnedRevision,
  },
  {
    fault: {
      file: ROW,
      from: 'const tokens = segments ? segmentTokenCounts(segments) : input.tokens;',
      kind: 'source',
      to: 'const tokens = known && segments ? segmentTokenCounts(segments) : { cr: 0, cw: 0, in: 0, out: 0 };',
    },
    id: 'tokens-without-a-price-are-dropped',
    invariants: ['first-revision', 'next-page', 'after-a-newer-revision'],
    parity: { 'parity.result': EVERY_READ, 'parity.stored': EVERY_COLLECTION },
    scenario: reportPinnedRevision,
  },
  {
    fault: {
      file: ROW,
      from: 'const normalizedCostKnown = segments ? segments.every(segmentCostKnown) : (input.costKnown ?? known);',
      kind: 'source',
      to: 'const normalizedCostKnown = true;',
    },
    id: 'unknown-price-reads-as-free',
    invariants: ['first-revision', 'next-page', 'after-a-newer-revision'],
    parity: { 'parity.result': EVERY_READ, 'parity.stored': EVERY_COLLECTION },
    scenario: reportPinnedRevision,
  },
  {
    fault: {
      action: 'pages-again',
      change: (action, answers) => asking(action, (input) => ({ ...input, revision: secondRevision(answers) })),
      kind: 'confusion',
    },
    id: 'pages-read-from-the-newest-revision',
    invariants: ['after-a-newer-revision', 'page-identity'],
    parity: { 'parity.result': ['pages-again'] },
    scenario: reportPinnedRevision,
  },
  {
    fault: { action: 'pages-again', change: underSwappedRevisions, kind: 'answer' },
    id: 'pages-named-after-another-revision',
    invariants: ['page-identity'],
    parity: { 'parity.result': ['pages-again'] },
    scenario: reportPinnedRevision,
  },
  {
    fault: {
      action: 'pages',
      change: (action) =>
        asking(action, (input) => ({ ...input, filters: { fields: {}, harness: [], machine: [], query: '' } })),
      kind: 'confusion',
    },
    id: 'filter-is-ignored',
    invariants: ['first-revision', 'page-identity'],
    parity: { 'parity.result': ['pages'] },
    scenario: reportPinnedRevision,
  },
  {
    fault: {
      action: 'unknown-revision',
      change: (action, answers) => asking(action, (input) => ({ ...input, revision: secondRevision(answers) })),
      kind: 'confusion',
    },
    id: 'unknown-revision-gets-the-current-one',
    invariants: ['unknown-revision'],
    parity: { 'parity.result': ['unknown-revision'] },
    scenario: reportPinnedRevision,
  },
  // What a report says rests on what was collected.
  ...COLLECTION_MUTATIONS,
];
