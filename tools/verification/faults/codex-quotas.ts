import { collectionCodexQuotas } from '../scenarios/collection-codex-quotas';
import type { Mutation } from './mutation';

const DECODE = 'packages/local-machine/src/internal/codex-history.ts';
const HISTORY = 'packages/local-collectors/src/codex-quota-history.ts';
const REFRESH = 'packages/usage-engine-runtime/src/provider-quota-refresh.ts';
const STATUS = 'packages/report-core/src/provider-status.ts';
const STORAGE = 'packages/local-machine/src/local-history.ts';

export const CODEX_QUOTA_MUTATIONS: readonly Mutation[] = [
  {
    fault: {
      file: HISTORY,
      from: 'record.observedAt.getTime() >= from.getTime()',
      kind: 'source',
      to: 'record.observedAt.getTime() > from.getTime()',
    },
    id: 'quota-window-of-a-history-is-open',
    invariants: ['as-old-as-is-read'],
    parity: { 'parity.stored': ['first', 'grown', 'damaged', 'long', 'rest'] },
    scenario: collectionCodexQuotas,
  },
  {
    fault: {
      file: HISTORY,
      from: 'metadata.mtimeMs > 0 && metadata.mtimeMs < from.getTime()',
      kind: 'source',
      to: 'false',
    },
    id: 'quota-of-an-old-rollout-is-read',
    invariants: ['as-old-as-is-read', 'twenty-rollouts-at-a-time'],
    parity: { 'parity.stored': ['first', 'grown', 'damaged', 'long', 'rest'] },
    scenario: collectionCodexQuotas,
  },
  {
    fault: {
      file: HISTORY,
      from: 'const offset = cursor && metadata.size >= cursor.offset ? cursor.offset : 0;',
      kind: 'source',
      to: 'const offset = 0;',
    },
    id: 'quota-history-is-read-from-the-start',
    invariants: ['rollout-written-anew', 'two-mebibytes-at-a-time'],
    parity: { 'parity.stored': ['grown', 'damaged', 'long', 'rest'] },
    scenario: collectionCodexQuotas,
  },
  {
    fault: {
      file: HISTORY,
      from: 'const offset = cursor && metadata.size >= cursor.offset ? cursor.offset : 0;',
      kind: 'source',
      to: 'const offset = cursor?.offset ?? 0;',
    },
    id: 'quota-of-a-shorter-rollout-is-missed',
    invariants: ['rollout-written-anew'],
    parity: { 'parity.stored': ['grown', 'damaged', 'long', 'rest'] },
    scenario: collectionCodexQuotas,
  },
  {
    fault: {
      file: HISTORY,
      from: `if (reachedEnd && text.endsWith('\\n')) {`,
      kind: 'source',
      to: 'if (reachedEnd) {',
    },
    id: 'quota-line-without-an-end-is-taken',
    invariants: ['growing-rollout'],
    parity: { 'parity.stored': ['first', 'grown', 'damaged', 'long', 'rest'] },
    scenario: collectionCodexQuotas,
  },
  {
    fault: {
      file: HISTORY,
      from: 'relativeOffset += Buffer.byteLength(line) + 1;',
      kind: 'source',
      to: 'relativeOffset += line.length + 1;',
    },
    id: 'quota-lines-are-counted-in-letters',
    invariants: ['compressed-rollout', 'growing-rollout', 'rollout-written-anew', 'two-mebibytes-at-a-time'],
    parity: { 'parity.stored': ['first', 'grown', 'damaged', 'long', 'rest'] },
    scenario: collectionCodexQuotas,
  },
  {
    fault: {
      file: STORAGE,
      from: 'decode(buffer.subarray(0, bytesRead), { stream: true })',
      kind: 'source',
      to: 'decode(buffer.subarray(0, bytesRead))',
    },
    id: 'quota-letter-in-two-parts-is-damage',
    invariants: [
      'as-old-as-is-read',
      'codex-itself-comes-first',
      'compressed-rollout',
      'growing-rollout',
      'lines-without-a-reading',
      'rollout-written-anew',
      'twenty-rollouts-at-a-time',
      'what-a-reading-says',
    ],
    parity: {
      'parity.result': ['first', 'shown-without-answer'],
      'parity.stored': ['first', 'grown', 'damaged', 'long', 'rest'],
    },
    scenario: collectionCodexQuotas,
  },
  {
    fault: {
      file: HISTORY,
      from: 'const plainPath = filePath.slice(0, -CODEX_ARCHIVE_SUFFIX.length);',
      kind: 'source',
      to: 'const plainPath = filePath;',
    },
    id: 'quota-of-a-compressed-rollout-is-new',
    invariants: ['compressed-rollout'],
    parity: { 'parity.stored': ['first', 'grown', 'damaged', 'long', 'rest'] },
    scenario: collectionCodexQuotas,
  },
  {
    fault: {
      file: HISTORY,
      from: `if ((yield* collectRolloutFile(storage, filePath, cursors[filePath], from, request, state)) === 'stop') {`,
      kind: 'source',
      to: `if ((yield* collectRolloutFile(storage, filePath, cursors[filePath], from, request, state).pipe(Effect.catch(() => Effect.succeed('continue' as const)))) === 'stop') {`,
    },
    id: 'quota-damage-costs-only-its-archive',
    invariants: ['archive-that-cannot-be-read', 'two-mebibytes-at-a-time'],
    parity: { 'parity.result': ['damaged'], 'parity.stored': ['damaged', 'long', 'rest'] },
    scenario: collectionCodexQuotas,
  },
  {
    fault: {
      file: HISTORY,
      from: 'state.processedFiles >= maximumFiles ||',
      kind: 'source',
      to: 'index >= maximumFiles ||',
    },
    id: 'quota-rollout-that-was-read-counts-again',
    invariants: [
      'archive-that-cannot-be-read',
      'codex-itself-comes-first',
      'twenty-rollouts-at-a-time',
      'two-mebibytes-at-a-time',
    ],
    parity: { 'parity.result': ['damaged', 'rest'], 'parity.stored': ['first', 'grown', 'damaged', 'long', 'rest'] },
    scenario: collectionCodexQuotas,
  },
  {
    fault: {
      file: HISTORY,
      from: 'for (const [index, filePath] of files.entries()) {',
      kind: 'source',
      to: `files.reverse();
    for (const [index, filePath] of files.entries()) {`,
    },
    id: 'quota-of-the-newest-rollouts-first',
    invariants: [
      'archive-that-cannot-be-read',
      'codex-itself-comes-first',
      'lines-without-a-reading',
      'twenty-rollouts-at-a-time',
      'two-mebibytes-at-a-time',
      'what-a-reading-says',
    ],
    parity: {
      'parity.result': ['shown-without-answer'],
      'parity.stored': ['first', 'grown', 'damaged', 'long', 'rest'],
    },
    scenario: collectionCodexQuotas,
  },
  {
    fault: {
      file: REFRESH,
      from: '    if (backfillSource) {',
      kind: 'source',
      to: `    if (backfillSource && live !== 'skipped') {`,
    },
    id: 'quota-histories-wait-for-the-clock',
    invariants: ['codex-itself-comes-first', 'two-mebibytes-at-a-time'],
    parity: { 'parity.result': ['rest'], 'parity.stored': ['rest'] },
    scenario: collectionCodexQuotas,
  },
  {
    fault: {
      file: HISTORY,
      from: 'resets.length > 0 && resets.every(',
      kind: 'source',
      to: 'resets.length > 0 && resets.some(',
    },
    id: 'quota-with-one-window-over-is-over',
    invariants: ['lines-without-a-reading'],
    parity: { 'parity.stored': ['first', 'grown', 'damaged', 'long', 'rest'] },
    scenario: collectionCodexQuotas,
  },
  {
    fault: {
      file: STATUS,
      from: `if (!(typeof value === 'number' || (typeof value === 'string' && value.trim() !== ''))) {
    return null;
  }`,
      kind: 'source',
      to: '',
    },
    id: 'quota-without-a-share-is-nothing-used',
    invariants: ['what-a-reading-says'],
    parity: { 'parity.stored': ['first', 'grown', 'damaged', 'long', 'rest'] },
    scenario: collectionCodexQuotas,
  },
  {
    fault: {
      file: REFRESH,
      from: '    if (backfillSource) {',
      kind: 'source',
      to: `    if (backfillSource && live !== 'refreshed') {`,
    },
    id: 'quota-histories-are-read-without-an-answer-only',
    invariants: [
      'archive-that-cannot-be-read',
      'codex-itself-comes-first',
      'compressed-rollout',
      'growing-rollout',
      'rollout-written-anew',
      'twenty-rollouts-at-a-time',
      'two-mebibytes-at-a-time',
    ],
    parity: {
      'parity.result': ['grown', 'shown-with-answer', 'damaged'],
      'parity.stored': ['grown', 'damaged', 'long', 'rest'],
    },
    scenario: collectionCodexQuotas,
  },
  {
    fault: {
      file: HISTORY,
      from: `source: { confidence: 'historical', key: 'codex-rollout', mode: 'backfill' }`,
      kind: 'source',
      to: `source: { confidence: 'authoritative', key: 'codex-rollout', mode: 'backfill' }`,
    },
    id: 'quota-of-a-history-says-as-much-as-codex',
    invariants: ['codex-itself-comes-first'],
    parity: {
      'parity.result': ['shown-without-answer', 'shown-with-answer'],
      'parity.stored': ['first', 'grown', 'damaged', 'long', 'rest'],
    },
    scenario: collectionCodexQuotas,
  },
  {
    fault: {
      file: DECODE,
      from: 'mayHoldCodexRateLimitRecord(line) ? decodeCodexRateLimitRecord(safeJSON(line)) : null',
      kind: 'source',
      to: 'mayHoldCodexRateLimitRecord(line) ? (decodeCodexRateLimitRecord(safeJSON(line)) ?? (console.error(line), null)) : null',
    },
    id: 'quota-line-is-repeated',
    invariants: ['what-was-asked-is-not-repeated'],
    parity: { 'parity.result': ['first', 'damaged'] },
    scenario: collectionCodexQuotas,
  },
];
