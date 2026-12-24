import { collectionClaudeHistories } from '../scenarios/collection-claude-histories';
import { commanding } from './commanding';
import type { Mutation } from './mutation';

const CACHE = 'packages/local-collectors/src/collector-cache.ts';
const COLLECTOR = 'packages/local-collectors/src/collectors/claude.ts';
const COPIES = 'packages/local-collectors/src/collectors/claude-copies.ts';
const LIMITS = 'packages/local-machine/src/history-budgets.ts';
const REPLAYED = 'packages/local-machine/src/claude-replayed-records.ts';
const SIDECARS = 'packages/local-machine/src/claude-session-analysis.ts';
const ROWS = 'packages/usage-store/src/local-rows.ts';

/** Every action that reads the store once the damaged histories are in it too. */
const STORED = ['first', 'unchanged', 'changed', 'disable', 'disabled', 'enable', 'resumed'];

export const COLLECTION_MUTATIONS: readonly Mutation[] = [
  {
    fault: { file: REPLAYED, from: 'if (isRecord(value.forkedFrom)) {', kind: 'source', to: 'if (value === null) {' },
    id: 'forked-session-counts-its-origin-again',
    invariants: ['each-call-counts-once', 'skill-is-used-once', 'report'],
    parity: { 'parity.result': ['report'], 'parity.stored': ['sound', ...STORED] },
    scenario: collectionClaudeHistories,
  },
  {
    fault: { file: COLLECTOR, from: 'usageUnavailable: true,', kind: 'source', to: 'usageUnavailable: false,' },
    id: 'session-of-unknown-use-leaves-the-report',
    invariants: ['each-call-counts-once', 'retired-session', 'report'],
    parity: { 'parity.result': ['report'], 'parity.stored': STORED },
    scenario: collectionClaudeHistories,
  },
  {
    fault: {
      file: COLLECTOR,
      from: 'result.launchEvidence = claudeLaunchEvidenceFromDetail(sourceSessionId, facts.detailFacts, launchUnread);',
      kind: 'source',
      to: 'result.launchEvidence = null;',
    },
    id: 'launches-are-forgotten',
    invariants: ['lineage'],
    parity: { 'parity.stored': ['sound', ...STORED] },
    scenario: collectionClaudeHistories,
  },
  {
    // The result of the launch does not name the sub-agent, and nobody looks at what does.
    fault: { file: SIDECARS, from: "if (top === 'missing') {", kind: 'source', to: "if (top !== 'unlistable') {" },
    id: 'file-beside-a-sub-agent-is-not-read',
    invariants: ['lineage', 'what-was-left-out-is-said'],
    parity: { 'parity.result': ['first', 'unchanged', 'changed', 'enable', 'resumed'], 'parity.stored': STORED },
    scenario: collectionClaudeHistories,
  },
  {
    fault: {
      file: COLLECTOR,
      from: "parsed.kind === 'empty' && unparseableLines === 0 && oversizedLines === 0;",
      kind: 'source',
      to: "parsed.kind === 'empty';",
    },
    id: 'unreadable-remains-retire-a-session',
    invariants: ['retired-session', 'unreadable-remains-retire-nothing'],
    parity: { 'parity.stored': ['changed', 'disable', 'disabled', 'enable'] },
    scenario: collectionClaudeHistories,
  },
  {
    fault: {
      file: LIMITS,
      from: 'HISTORY_LINE_MAX_BYTES = 32 * 1024 * 1024;',
      kind: 'source',
      to: 'HISTORY_LINE_MAX_BYTES = 32 * 1024 * 1024 - 1;',
    },
    id: 'longest-record-is-left-out',
    invariants: ['each-call-counts-once', 'what-was-left-out-is-said'],
    parity: { 'parity.result': ['first', 'unchanged'], 'parity.stored': ['first', 'unchanged', 'changed'] },
    scenario: collectionClaudeHistories,
  },
  {
    fault: {
      file: LIMITS,
      from: 'HISTORY_LINE_MAX_BYTES = 32 * 1024 * 1024;',
      kind: 'source',
      to: 'HISTORY_LINE_MAX_BYTES = 32 * 1024 * 1024 + 1;',
    },
    id: 'record-that-is-too-long-is-read',
    invariants: ['each-call-counts-once', 'what-was-left-out-is-said'],
    parity: { 'parity.result': ['first', 'unchanged'], 'parity.stored': STORED },
    scenario: collectionClaudeHistories,
  },
  {
    fault: {
      file: COLLECTOR,
      from: "oversizedHistoryLineWarning('claude', totals.oversizedLines),",
      kind: 'source',
      to: 'null,',
    },
    id: 'record-is-left-out-without-a-word',
    invariants: ['what-was-left-out-is-said'],
    parity: { 'parity.result': ['first', 'unchanged'] },
    scenario: collectionClaudeHistories,
  },
  {
    fault: { file: COPIES, from: 'omittedFiles > 0 ? [] : retired;', kind: 'source', to: '[];' },
    id: 'session-without-calls-stays',
    invariants: ['retired-session'],
    parity: { 'parity.result': ['changed'], 'parity.stored': ['changed', 'disable', 'disabled', 'enable', 'resumed'] },
    scenario: collectionClaudeHistories,
  },
  {
    fault: {
      file: CACHE,
      from: 'if (fingerprint === null || !isRecord(entry) || entry.fingerprint !== fingerprint) {',
      kind: 'source',
      to: 'if (fingerprint === null || !isRecord(entry)) {',
    },
    id: 'changed-transcript-is-not-read-again',
    invariants: [
      'growing-transcript',
      'report',
      'retired-session',
      'source-states',
      'unreadable-remains-retire-nothing',
    ],
    parity: {
      'parity.result': ['changed', 'disable', 'disabled', 'enable', 'report', 'resumed'],
      'parity.stored': ['changed', 'disable', 'disabled', 'enable', 'resumed'],
    },
    scenario: collectionClaudeHistories,
  },
  {
    fault: {
      file: ROWS,
      from: "(classification !== 'unchanged' && existing.last_seen_at !== observedAt) ||",
      kind: 'source',
      to: 'existing.last_seen_at !== observedAt ||',
    },
    id: 'unchanged-session-is-written-again',
    invariants: ['unchanged-histories-write-nothing'],
    parity: { 'parity.result': ['unchanged', 'resumed'], 'parity.stored': STORED },
    scenario: collectionClaudeHistories,
  },
  {
    fault: { action: 'disable', change: (action) => commanding(action, { enabled: true }), kind: 'confusion' },
    id: 'disabled-source-is-read',
    invariants: ['public-files', 'retired-session', 'source-states', 'unreadable-remains-retire-nothing'],
    parity: {
      'parity.files': ['disable', 'enable'],
      'parity.result': ['disable', 'disabled', 'enable'],
      'parity.stored': ['disabled', 'enable', 'resumed'],
    },
    scenario: collectionClaudeHistories,
  },
  {
    // Records are bounded by their bytes. A letter may take two.
    fault: {
      file: 'packages/local-machine/src/local-history.ts',
      from: 'maxLineBytes: number): BoundedLineEmitter => {',
      kind: 'source',
      to: 'maxLineBytes: number): BoundedLineEmitter => {\n  const Buffer = { byteLength: (text: string, _encoding: string): number => text.length };',
    },
    id: 'transcript-is-measured-in-letters',
    invariants: ['each-call-counts-once', 'what-was-left-out-is-said'],
    parity: { 'parity.result': ['first', 'unchanged'], 'parity.stored': STORED },
    scenario: collectionClaudeHistories,
  },
];
