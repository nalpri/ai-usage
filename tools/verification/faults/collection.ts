import type { ProductAction } from '../replay/action';
import { collectionClaudeHistories } from '../scenarios/collection-claude-histories';
import type { Mutation } from './mutation';

const CACHE = 'packages/local-collectors/src/collector-cache.ts';
const COLLECTOR = 'packages/local-collectors/src/collectors/claude.ts';
const COPIES = 'packages/local-collectors/src/collectors/claude-copies.ts';
const REPLAYED = 'packages/local-machine/src/claude-replayed-records.ts';
const ROWS = 'packages/usage-store/src/local-rows.ts';

/** The engine command, with one of its fields changed. */
const commanding = (action: ProductAction, fields: Readonly<Record<string, boolean>>): ProductAction => {
  if (action.kind !== 'engine-once') {
    throw new Error('Only the engine receives a command.');
  }
  const request = JSON.parse(action.request) as { readonly command: object };
  return { ...action, request: JSON.stringify({ ...request, command: { ...request.command, ...fields } }) };
};

/** Every action that reads the store once the first histories are in it. */
const STORED = ['first', 'unchanged', 'changed', 'disable', 'disabled', 'enable', 'resumed'];

export const COLLECTION_MUTATIONS: readonly Mutation[] = [
  {
    fault: { file: REPLAYED, from: 'if (isRecord(value.forkedFrom)) {', kind: 'source', to: 'if (value === null) {' },
    id: 'forked-session-counts-its-origin-again',
    invariants: ['each-call-counts-once', 'skill-is-used-once', 'report'],
    parity: { 'parity.result': ['report'], 'parity.stored': STORED },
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
    parity: { 'parity.stored': STORED },
    scenario: collectionClaudeHistories,
  },
  {
    fault: { file: COPIES, from: 'omittedFiles > 0 ? [] : retired;', kind: 'source', to: '[];' },
    id: 'session-without-calls-stays',
    invariants: ['retired-session'],
    parity: {
      'parity.result': ['changed', 'enable', 'resumed'],
      'parity.stored': ['changed', 'disable', 'disabled', 'enable', 'resumed'],
    },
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
    invariants: ['growing-transcript', 'report', 'retired-session', 'source-states'],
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
    parity: {
      'parity.result': ['unchanged', 'resumed'],
      'parity.stored': ['unchanged', 'changed', 'disable', 'disabled', 'enable', 'resumed'],
    },
    scenario: collectionClaudeHistories,
  },
  {
    fault: { action: 'disable', change: (action) => commanding(action, { enabled: true }), kind: 'confusion' },
    id: 'disabled-source-is-read',
    invariants: ['public-files', 'retired-session', 'source-states'],
    parity: {
      'parity.files': ['disable', 'enable'],
      'parity.result': ['disable', 'disabled', 'enable'],
      'parity.stored': ['disabled', 'enable', 'resumed'],
    },
    scenario: collectionClaudeHistories,
  },
];
