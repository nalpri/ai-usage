import { collectionCodexHistories } from '../scenarios/collection-codex-histories';
import { commanding } from './commanding';
import type { Mutation } from './mutation';

const CACHE = 'packages/local-collectors/src/codex-history.ts';
const COLLECTOR = 'packages/local-collectors/src/collectors/codex.ts';
const COPIES = 'packages/local-machine/src/codex-session-reading.ts';
const HISTORY = 'packages/local-machine/src/internal/codex-history.ts';
const LIMITS = 'packages/local-machine/src/history-budgets.ts';
const LINES = 'packages/local-machine/src/internal/history-line-decoder.ts';
const READER = 'packages/local-machine/src/local-history.ts';
const ROWS = 'packages/usage-store/src/local-rows.ts';

/** Every action that reads the store once the damaged histories are in it too. What is stored wrong stays wrong. */
const STORED = ['first', 'unchanged', 'grown', 'disable', 'disabled', 'enable', 'enabled-again'];
/** Where the source says what it read, once some of it is damaged. */
const ANSWERED = ['first', 'unchanged', 'grown', 'enable', 'enabled-again'];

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
    parity: { 'parity.result': [...ANSWERED, 'report'], 'parity.stored': ['sound', ...STORED] },
    scenario: collectionCodexHistories,
  },
  {
    fault: {
      file: READER,
      from: 'if (archive.length < 5 || archive.readUInt32LE(0) !== ZSTD_FRAME_MAGIC) {',
      kind: 'source',
      to: 'if (archive.length >= 0) {',
    },
    id: 'archive-is-never-read',
    invariants: [
      'archive-that-becomes-whole',
      'each-answer-counts-once',
      'report',
      'served-sessions',
      'source-states',
      'what-was-left-out-is-said',
    ],
    parity: { 'parity.result': ['sound', ...ANSWERED, 'report'], 'parity.stored': ['sound', ...STORED] },
    scenario: collectionCodexHistories,
  },
  {
    fault: {
      file: COPIES,
      from: 'if (candidate.session.maxTotal !== current.session.maxTotal) {',
      kind: 'source',
      to: 'if (candidate.session.id !== current.session.id) {',
    },
    id: 'fuller-copy-loses-to-the-later-one',
    invariants: ['each-answer-counts-once', 'report'],
    parity: { 'parity.result': ['report'], 'parity.stored': ['sound', ...STORED] },
    scenario: collectionCodexHistories,
  },
  {
    fault: { file: COPIES, from: 'candidateStem > currentStem;', kind: 'source', to: 'candidateStem < currentStem;' },
    id: 'first-of-two-equal-copies-wins',
    invariants: ['each-answer-counts-once', 'report'],
    parity: { 'parity.result': ['report'], 'parity.stored': ['sound', ...STORED] },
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
    parity: { 'parity.result': ['report'], 'parity.stored': ['sound', ...STORED] },
    scenario: collectionCodexHistories,
  },
  {
    fault: {
      file: HISTORY,
      from: '!responseId || compactionResponses.has(responseId)) {',
      kind: 'source',
      to: '!responseId) {',
    },
    id: 'summary-told-twice-counts-twice',
    invariants: ['each-answer-counts-once', 'report'],
    parity: { 'parity.result': ['report'], 'parity.stored': ['sound', ...STORED] },
    scenario: collectionCodexHistories,
  },
  {
    fault: { file: HISTORY, from: 'response.response_id !== responseId ||\n', kind: 'source', to: '' },
    id: 'any-answer-counts-as-the-summary',
    invariants: ['each-answer-counts-once', 'report'],
    parity: { 'parity.result': ['report'], 'parity.stored': ['sound', ...STORED] },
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
    parity: { 'parity.result': ['report'], 'parity.stored': STORED },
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
    parity: { 'parity.result': ['sound', ...ANSWERED, 'report'], 'parity.stored': ['sound', ...STORED] },
    scenario: collectionCodexHistories,
  },
  {
    fault: { file: READER, from: "pendingBytes - Number(rest.endsWith('\\r'));", kind: 'source', to: 'pendingBytes;' },
    id: 'line-ending-in-two-reads-makes-its-record-too-long',
    invariants: ['each-answer-counts-once', 'what-was-left-out-is-said'],
    parity: { 'parity.result': ['first', 'unchanged'], 'parity.stored': STORED },
    scenario: collectionCodexHistories,
  },
  {
    fault: {
      file: LIMITS,
      from: 'HISTORY_LINE_MAX_BYTES = 32 * 1024 * 1024;',
      kind: 'source',
      to: 'HISTORY_LINE_MAX_BYTES = 32 * 1024 * 1024 + 1;',
    },
    id: 'rollout-record-that-is-too-long-is-read',
    invariants: ['each-answer-counts-once', 'what-was-left-out-is-said'],
    parity: { 'parity.result': ['first', 'unchanged'], 'parity.stored': STORED },
    scenario: collectionCodexHistories,
  },
  {
    fault: {
      file: READER,
      from: '} else if (pendingPieces.length > 0) {',
      kind: 'source',
      to: '} else if (pendingPieces.length < 0) {',
    },
    id: 'last-line-waits-for-its-end',
    invariants: ['each-answer-counts-once', 'growing-rollout', 'what-was-left-out-is-said'],
    parity: { 'parity.result': ['grown'], 'parity.stored': ['first', 'unchanged', 'grown'] },
    scenario: collectionCodexHistories,
  },
  {
    fault: {
      file: CACHE,
      from: 'if (cached && cached.size === stat?.size && cached.mtimeMs === stat.mtimeMs) {',
      kind: 'source',
      to: 'if (cached && stat && cached.mtimeMs === stat.mtimeMs) {',
    },
    id: 'rollout-of-the-same-time-is-not-read-again',
    invariants: ['growing-rollout', 'report', 'what-was-left-out-is-said'],
    parity: {
      'parity.result': ['grown', 'enable', 'enabled-again', 'report'],
      'parity.stored': ['grown', 'disable', 'disabled', 'enable', 'enabled-again'],
    },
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
    parity: { 'parity.result': ANSWERED },
    scenario: collectionCodexHistories,
  },
  {
    fault: {
      file: ROWS,
      from: "(classification !== 'unchanged' && existing.last_seen_at !== observedAt) ||",
      kind: 'source',
      to: 'existing.last_seen_at !== observedAt ||',
    },
    id: 'unchanged-rollout-is-written-again',
    invariants: ['unchanged-histories-write-nothing'],
    parity: { 'parity.result': ['unchanged', 'enabled-again'], 'parity.stored': STORED },
    scenario: collectionCodexHistories,
  },
  {
    fault: { action: 'disable', change: (action) => commanding(action, { enabled: true }), kind: 'confusion' },
    id: 'disabled-rollouts-are-read',
    invariants: ['growing-rollout', 'new-while-disabled', 'public-files', 'served-sessions', 'source-states'],
    parity: {
      'parity.files': ['disable', 'enable'],
      'parity.result': ['disable', 'disabled', 'enable'],
      'parity.stored': ['disabled', 'enable', 'enabled-again'],
    },
    scenario: collectionCodexHistories,
  },
  {
    // Records are bounded by their bytes. A letter may take two.
    fault: {
      file: 'packages/local-machine/src/local-history.ts',
      from: 'maxLineBytes: number): BoundedLineEmitter => {',
      kind: 'source',
      to: 'maxLineBytes: number): BoundedLineEmitter => {\n  const Buffer = { byteLength: (text: string, _encoding: string): number => text.length };',
    },
    id: 'rollout-is-measured-in-letters',
    invariants: ['each-answer-counts-once', 'what-was-left-out-is-said'],
    parity: { 'parity.result': ['first', 'unchanged'], 'parity.stored': STORED },
    scenario: collectionCodexHistories,
  },
];
