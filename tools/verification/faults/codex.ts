import { collectionCodexHistories } from '../scenarios/collection-codex-histories';
import type { Mutation } from './mutation';

const HISTORY = 'packages/local-machine/src/internal/codex-history.ts';
const LINES = 'packages/local-machine/src/internal/history-line-decoder.ts';
const CACHE = 'packages/local-collectors/src/codex-history.ts';
const COLLECTOR = 'packages/local-collectors/src/collectors/codex.ts';

/** What is stored wrong stays wrong in every state of the store after it. */
const FROM_THE_GROWN = ['grown', 'disable', 'disabled', 'enable', 'enabled-again'];
const FROM_THE_FIRST = ['first', 'unchanged', ...FROM_THE_GROWN];
/** Where the source says what it read. */
const EVERY_ANSWER = ['first', 'unchanged', 'grown', 'enable', 'enabled-again'];

export const CODEX_MUTATIONS: readonly Mutation[] = [
  {
    fault: {
      file: HISTORY,
      from: '(filePath.endsWith(CODEX_ARCHIVE_SUFFIX) ? 2 : 0)',
      kind: 'source',
      to: '(filePath.endsWith(CODEX_ARCHIVE_SUFFIX) ? 0 : 2)',
    },
    id: 'unfinished-archive-hides-its-rollout',
    invariants: ['each-answer-counts-once', 'report', 'served-sessions', 'source-states', 'what-was-left-out-is-said'],
    parity: { 'parity.result': [...EVERY_ANSWER, 'report'], 'parity.stored': FROM_THE_FIRST },
    scenario: collectionCodexHistories,
  },
  {
    fault: {
      file: HISTORY,
      from: 'const responseId = payload.compaction_response_id;',
      kind: 'source',
      to: 'const responseId = undefined;',
    },
    id: 'summary-is-not-counted',
    invariants: ['each-answer-counts-once', 'report'],
    parity: { 'parity.result': ['report'], 'parity.stored': FROM_THE_FIRST },
    scenario: collectionCodexHistories,
  },
  {
    // A Session that used nothing is not shown. One whose use is unknown is.
    fault: {
      file: CACHE,
      from: 'usageUnavailable: usageOwnedByRoot || !session.hasTokenUsage,',
      kind: 'source',
      to: 'usageUnavailable: usageOwnedByRoot,',
    },
    id: 'unknown-use-reads-as-none',
    invariants: ['each-answer-counts-once', 'report', 'served-sessions'],
    parity: { 'parity.result': ['report'], 'parity.stored': FROM_THE_FIRST },
    scenario: collectionCodexHistories,
  },
  {
    fault: { file: LINES, from: '{ stream: true }', kind: 'source', to: '{ stream: false }' },
    id: 'letter-in-two-reads-loses-its-rollout',
    invariants: [
      'each-answer-counts-once',
      'record-across-two-reads',
      'report',
      'served-sessions',
      'source-states',
      'what-was-left-out-is-said',
    ],
    parity: { 'parity.result': [...EVERY_ANSWER, 'report'], 'parity.stored': FROM_THE_FIRST },
    scenario: collectionCodexHistories,
  },
  {
    fault: {
      file: CACHE,
      from: 'if (cached && cached.size === stat?.size && cached.mtimeMs === stat.mtimeMs) {',
      kind: 'source',
      to: 'if (cached && stat) {',
    },
    id: 'grown-rollout-is-not-read-again',
    invariants: ['growing-rollout', 'report'],
    parity: { 'parity.result': ['report'], 'parity.stored': FROM_THE_GROWN },
    scenario: collectionCodexHistories,
  },
  {
    fault: {
      file: COLLECTOR,
      from: 'const unlistedWarning = result.archivedWalkFailure',
      kind: 'source',
      to: 'const unlistedWarning = result.archivedWalkFailure && result.listedFiles === 0',
    },
    id: 'directory-that-cannot-be-listed-is-not-said',
    invariants: ['what-was-left-out-is-said'],
    parity: { 'parity.result': EVERY_ANSWER },
    scenario: collectionCodexHistories,
  },
];
