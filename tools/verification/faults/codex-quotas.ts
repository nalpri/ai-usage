import { collectionCodexQuotas } from '../scenarios/collection-codex-quotas';
import type { Mutation } from './mutation';

const DECODE = 'packages/local-machine/src/internal/codex-history.ts';
const HISTORY = 'packages/local-collectors/src/codex-quota-history.ts';
const POLICY = 'packages/report-core/src/source-control.ts';
const REFRESH = 'packages/usage-engine-runtime/src/provider-quota-refresh.ts';
const STATUS = 'packages/report-core/src/provider-status.ts';
const STORAGE = 'packages/local-machine/src/local-history.ts';
const STORE = 'packages/usage-store/src/provider-quota-store.ts';

export const CODEX_QUOTA_MUTATIONS: readonly Mutation[] = [
  {
    fault: {
      file: HISTORY,
      from: 'record.observedAt.getTime() >= from.getTime()',
      kind: 'source',
      to: 'record.observedAt.getTime() > from.getTime()',
    },
    id: 'quota-window-of-a-history-is-open',
    invariants: ['as-old-as-is-read', 'one-old-reading-of-each-hour-is-kept'],
    parity: {
      'parity.stored': ['first', 'grown', 'damaged', 'long', 'rest', 'mixed', 'later', 'half', 'cut', 'off', 'on'],
    },
    scenario: collectionCodexQuotas,
  },
  {
    fault: {
      file: DECODE,
      from: 'const time = date.getTime();',
      kind: 'source',
      to: 'const time = /[+-]\\d\\d:\\d\\d$/.test(String(value)) ? Number.NaN : date.getTime();',
    },
    id: 'quota-of-an-instant-elsewhere-is-missed',
    invariants: ['when-a-reading-was'],
    parity: { 'parity.stored': ['mixed', 'later', 'half', 'cut', 'off', 'on'] },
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
    invariants: ['growing-rollout', 'nothing-new-changes-nothing', 'rollout-written-anew', 'two-mebibytes-at-a-time'],
    parity: {
      'parity.stored': ['first', 'grown', 'damaged', 'long', 'rest', 'mixed', 'later', 'half', 'cut', 'off', 'on'],
    },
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
    invariants: [
      'compressed-rollout',
      'growing-rollout',
      'rollout-written-anew',
      'switched-off-and-on-again',
      'two-mebibytes-at-a-time',
      'what-a-reading-says',
    ],
    parity: {
      'parity.stored': ['first', 'grown', 'damaged', 'long', 'rest', 'mixed', 'later', 'half', 'cut', 'off', 'on'],
    },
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
      'one-old-reading-of-each-hour-is-kept',
      'readings-that-say-the-same',
      'rollout-written-anew',
      'twenty-rollouts-at-a-time',
      'what-a-reading-says',
      'when-codex-is-asked',
    ],
    parity: {
      'parity.result': ['first', 'shown-without-answer'],
      'parity.stored': ['first', 'grown', 'damaged', 'long', 'rest', 'mixed', 'later', 'half', 'cut', 'off', 'on'],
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
    invariants: [
      'compressed-rollout',
      'place-that-another-version-left',
      'rollout-written-anew',
      'two-mebibytes-at-a-time',
    ],
    parity: {
      'parity.stored': ['first', 'grown', 'damaged', 'long', 'rest', 'mixed', 'later', 'half', 'cut', 'off', 'on'],
    },
    scenario: collectionCodexQuotas,
  },
  {
    fault: {
      file: HISTORY,
      from: 'if (unchanged && cursor.decodedBytes !== undefined) {',
      kind: 'source',
      to: 'if (cursor?.decodedBytes !== undefined) {',
    },
    id: 'quota-archive-is-read-once',
    invariants: ['rollout-written-anew'],
    parity: { 'parity.stored': ['later', 'half', 'cut', 'off', 'on'] },
    scenario: collectionCodexQuotas,
  },
  {
    fault: {
      file: HISTORY,
      from: `typeof cursor.mtimeMs === 'number' &&`,
      kind: 'source',
      to: `typeof cursor.dev === 'number' &&`,
    },
    id: 'quota-place-without-a-device-is-none',
    invariants: ['place-that-another-version-left'],
    parity: { 'parity.stored': ['mixed', 'later', 'half', 'cut', 'off', 'on'] },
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
    invariants: ['archive-that-cannot-be-read', 'two-mebibytes-at-a-time', 'when-codex-is-asked'],
    parity: {
      'parity.result': ['damaged', 'cut'],
      'parity.stored': ['damaged', 'long', 'rest', 'mixed', 'later', 'half', 'cut', 'off', 'on'],
    },
    scenario: collectionCodexQuotas,
  },
  {
    fault: { file: DECODE, from: 'rank(filePath) < rank(kept)', kind: 'source', to: 'rank(filePath) <= rank(kept)' },
    id: 'quota-of-the-last-copy',
    invariants: ['which-rollouts-are-read'],
    parity: { 'parity.stored': ['mixed', 'later', 'half', 'cut', 'off', 'on'] },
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
      'history-of-the-readings',
      'nothing-new-changes-nothing',
      'place-that-another-version-left',
      'rollout-written-anew',
      'twenty-rollouts-at-a-time',
      'two-mebibytes-at-a-time',
      'when-a-reading-was',
      'when-codex-is-asked',
      'which-rollouts-are-read',
    ],
    parity: {
      'parity.stored': ['first', 'grown', 'damaged', 'long', 'rest', 'mixed', 'later', 'half', 'cut', 'off', 'on'],
      'parity.result': [
        'grown',
        'shown-with-answer',
        'damaged',
        'rest',
        'mixed',
        'later',
        'shown-confirmed',
        'half',
        'published',
        'nothing',
        'cut',
        'on',
        'history',
      ],
    },
    scenario: collectionCodexQuotas,
  },
  {
    fault: {
      file: HISTORY,
      from: 'bytesRemaining: options.maximumBytes ?? DEFAULT_MAXIMUM_BYTES,',
      kind: 'source',
      to: 'bytesRemaining: DEFAULT_MAXIMUM_BYTES + 1,',
    },
    id: 'quota-of-one-byte-more',
    invariants: ['two-mebibytes-at-a-time'],
    parity: { 'parity.stored': ['on'] },
    scenario: collectionCodexQuotas,
  },
  {
    fault: {
      file: HISTORY,
      from: '(cursor.offset >= metadata.size || cursor.awaitingAppend === true);',
      kind: 'source',
      to: 'cursor.offset >= metadata.size;',
    },
    id: 'quota-line-that-waits-is-read-each-time',
    invariants: ['nothing-new-changes-nothing'],
    parity: {
      'parity.result': ['published', 'nothing', 'cut'],
      'parity.stored': ['published', 'nothing', 'cut', 'off', 'on'],
    },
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
    parity: {
      'parity.stored': ['first', 'grown', 'damaged', 'long', 'rest', 'mixed', 'later', 'half', 'cut', 'off', 'on'],
    },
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
    parity: {
      'parity.stored': ['first', 'grown', 'damaged', 'long', 'rest', 'mixed', 'later', 'half', 'cut', 'off', 'on'],
    },
    scenario: collectionCodexQuotas,
  },
  {
    fault: {
      file: STORE,
      from: `        ORDER BY first_observed_at DESC, id DESC
        LIMIT 1
      \`)
    .get(`,
      kind: 'source',
      to: `        ORDER BY last_observed_at DESC, id DESC
        LIMIT 1
      \`)
    .get(`,
    },
    id: 'quota-that-was-confirmed-last-is-the-latest',
    invariants: ['history-of-the-readings', 'readings-that-say-the-same'],
    parity: {
      'parity.stored': ['first', 'grown', 'damaged', 'long', 'rest', 'mixed', 'later', 'half', 'cut', 'off', 'on'],
      'parity.result': ['history'],
    },
    scenario: collectionCodexQuotas,
  },
  {
    fault: {
      file: STORE,
      from: `                AND id NOT IN (SELECT observation_id FROM provider_quota_latest_heads)
`,
      kind: 'source',
      to: '',
    },
    id: 'quota-that-a-machine-has-now-is-thinned',
    invariants: ['history-of-the-readings', 'one-old-reading-of-each-hour-is-kept'],
    parity: { 'parity.stored': ['mixed', 'later', 'half', 'cut', 'off', 'on'], 'parity.result': ['history'] },
    scenario: collectionCodexQuotas,
  },
  {
    fault: {
      file: STORE,
      from: 'result.inserted > 0 || result.coalesced > 0 || input.checkpointUpdates.length > 0',
      kind: 'source',
      to: 'result.inserted > 0 || result.coalesced > 0',
    },
    id: 'quota-place-alone-is-no-news',
    invariants: ['nothing-new-changes-nothing'],
    parity: { 'parity.result': ['half', 'published', 'nothing', 'cut'], 'parity.stored': ['half', 'cut', 'off', 'on'] },
    scenario: collectionCodexQuotas,
  },
  {
    fault: {
      file: REFRESH,
      from: 'const lastSuccess = liveState?.lastSuccessAt ? Date.parse(liveState.lastSuccessAt) : Number.NEGATIVE_INFINITY;',
      kind: 'source',
      to: 'const lastSuccess = liveState?.lastAttemptAt ? Date.parse(liveState.lastAttemptAt) : Number.NEGATIVE_INFINITY;',
    },
    id: 'quota-is-asked-after-a-failure-only-in-time',
    invariants: ['switched-off-and-on-again', 'when-codex-is-asked'],
    parity: { 'parity.calls': ['on'], 'parity.stored': ['on'] },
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
    invariants: [
      'codex-itself-comes-first',
      'nothing-new-changes-nothing',
      'place-that-another-version-left',
      'rollout-written-anew',
      'two-mebibytes-at-a-time',
      'when-a-reading-was',
      'when-codex-is-asked',
      'which-rollouts-are-read',
    ],
    parity: {
      'parity.result': ['rest', 'mixed', 'later', 'shown-confirmed', 'half', 'published', 'nothing', 'cut'],
      'parity.stored': ['rest', 'mixed', 'later', 'half', 'cut', 'off', 'on'],
    },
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
      'history-of-the-readings',
      'nothing-new-changes-nothing',
      'place-that-another-version-left',
      'rollout-written-anew',
      'switched-off-and-on-again',
      'twenty-rollouts-at-a-time',
      'two-mebibytes-at-a-time',
      'when-a-reading-was',
      'which-rollouts-are-read',
    ],
    parity: {
      'parity.result': [
        'grown',
        'shown-with-answer',
        'damaged',
        'mixed',
        'later',
        'shown-confirmed',
        'half',
        'published',
        'nothing',
        'cut',
        'history',
      ],
      'parity.stored': [
        'grown',
        'damaged',
        'long',
        'rest',
        'mixed',
        'later',
        'half',
        'published',
        'nothing',
        'cut',
        'off',
        'on',
      ],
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
    invariants: ['codex-itself-comes-first', 'history-of-the-readings'],
    parity: {
      'parity.stored': ['first', 'grown', 'damaged', 'long', 'rest', 'mixed', 'later', 'half', 'cut', 'off', 'on'],
      'parity.result': ['shown-without-answer', 'shown-with-answer', 'shown-confirmed', 'history'],
    },
    scenario: collectionCodexQuotas,
  },
  {
    fault: {
      file: POLICY,
      from: 'overrides?.[id]?.enabled ?? getCollectionSourceDefinition(id).defaultEnabled;',
      kind: 'source',
      to: `id === 'codex.usage-limits' || (overrides?.[id]?.enabled ?? getCollectionSourceDefinition(id).defaultEnabled);`,
    },
    id: 'quota-is-collected-in-any-case',
    invariants: [
      'history-of-the-readings',
      'switched-off-and-on-again',
      'two-mebibytes-at-a-time',
      'when-codex-is-asked',
    ],
    parity: {
      'parity.calls': ['off', 'on'],
      'parity.result': ['off', 'on', 'history'],
      'parity.stored': ['off', 'on'],
    },
    scenario: collectionCodexQuotas,
  },
  {
    fault: {
      file: HISTORY,
      from: 'const record = decodeCodexRateLimitLine(line);',
      kind: 'source',
      to: `const record = decodeCodexRateLimitLine(line);
  if (record && line.includes('willow')) console.error(line);`,
    },
    id: 'quota-line-of-an-archive-is-repeated',
    invariants: ['what-was-asked-is-not-repeated'],
    parity: { 'parity.result': ['first', 'grown'] },
    scenario: collectionCodexQuotas,
  },
];
