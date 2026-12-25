import { collectionCursorHistories } from '../scenarios/collection-cursor-histories';
import { commanding } from './commanding';
import type { Mutation } from './mutation';

const COLLECTOR = 'packages/local-collectors/src/collectors/cursor.ts';
const CACHE = 'packages/local-collectors/src/collector-cache.ts';
const TEXTS = 'packages/local-machine/src/text.ts';
const ROWS = 'packages/usage-store/src/local-rows.ts';
const PLACES = 'packages/local-machine/src/platform-paths.ts';
const READER = 'packages/local-machine/src/local-history.ts';
const SAVINGS = 'packages/local-collectors/src/rtk-enrichment.ts';
const SELECTION = 'packages/usage-engine-control/src/contracts.ts';

/** Every action from which on the store holds conversations of Cursor. What is stored wrong stays wrong. */
const STORED = [
  'first',
  'unchanged',
  'opened elsewhere',
  'open',
  'half repaired',
  'repaired',
  'still open',
  'locked',
  'let go',
  'damaged',
  'foreign',
  'gone',
  'elsewhere',
  'disable',
  'disabled',
  'enable',
  'resumed',
  'left out',
  'served',
];
const since = (action: string): readonly string[] => STORED.slice(STORED.indexOf(action));

type Refused = Pick<Mutation, 'invariants' | 'parity'>;
const fault = (id: string, file: string, [from, to]: readonly [string, string], refused: Refused): Mutation => ({
  fault: { file, from, kind: 'source', to },
  id,
  ...refused,
  scenario: collectionCursorHistories,
});
export const CURSOR_MUTATIONS: readonly Mutation[] = [
  fault(
    'questions-in-the-order-of-their-keys',
    COLLECTOR,
    [String.raw`'%\"type\":1%'"`, String.raw`'%\"type\":1%' ORDER BY key"`],
    {
      invariants: ['names-models-and-places', 'nobody-is-told-what-was-said'],
      parity: { 'parity.result': ['served'], 'parity.stored': STORED },
    },
  ),
  fault('length-of-a-question-in-bytes', TEXTS, ['c.length >= 3', 'Buffer.byteLength(c) >= 3'], {
    invariants: ['names-models-and-places'],
    parity: { 'parity.result': ['served'], 'parity.stored': STORED },
  }),
  fault(
    'count-that-is-missing-refuses-the-answer',
    COLLECTOR,
    ['tokenCount && composerId)', "tokenCount && 'cacheReadTokens' in tokenCount && composerId)"],
    {
      invariants: ['counts-of-a-conversation', 'prices-of-a-conversation'],
      parity: { 'parity.result': ['served'], 'parity.stored': STORED },
    },
  ),
  fault(
    'record-that-is-null-ends-the-read',
    READER,
    [
      'try: () => db.query(sql).all(...parameters) as T[],',
      "try: () => db.query(sql).all(...parameters).map((row) => { if (Object.values(row as object).includes(null)) { throw new Error('No text.'); } return row as T; }),",
    ],
    {
      invariants: [
        'answers-without-a-record',
        'conversation-that-goes-on',
        'conversation-without-counts',
        'conversations-that-stay',
        'counts-of-a-conversation',
        'counts-that-are-none',
        'engine-that-serves',
        'folder-opened-later',
        'log-of-a-running-cursor',
        'names-models-and-places',
        'prices-of-a-conversation',
        'savings-in-a-conversation-without-an-end',
        'source-states',
        'what-was-left-out-is-said',
      ],
      parity: {
        'parity.result': [
          'damaged',
          'disabled',
          'elsewhere',
          'first',
          'foreign',
          'gone',
          'half repaired',
          'left out',
          'let go',
          'locked',
          'open',
          'opened elsewhere',
          'repaired',
          'resumed',
          'served',
          'still open',
          'unchanged',
        ],
        'parity.stored': STORED,
      },
    },
  ),
  fault(
    'answer-kept-as-bytes-is-read',
    COLLECTOR,
    [
      'const data = safeJSON(row.value);\n                const tokenCount',
      "const data = safeJSON(sqliteText(row.value) ?? '');\n                const tokenCount",
    ],
    {
      invariants: ['answers-without-a-record'],
      parity: { 'parity.result': ['served'], 'parity.stored': STORED },
    },
  ),
  fault(
    'conversations-of-a-folder-kept-as-bytes-are-left-out',
    COLLECTOR,
    ['value instanceof Uint8Array ? new TextDecoder().decode(value) : null', 'null'],
    { invariants: ['names-models-and-places'], parity: { 'parity.result': ['served'], 'parity.stored': STORED } },
  ),
  fault(
    'conversation-without-counts-is-left-out',
    COLLECTOR,
    ['if (!name || name.turns === 0) {', 'if (!name || name.turns >= 0) {'],
    {
      invariants: ['conversation-without-counts', 'names-models-and-places', 'source-states'],
      parity: {
        'parity.result': [
          'damaged',
          'disabled',
          'elsewhere',
          'first',
          'foreign',
          'gone',
          'half repaired',
          'left out',
          'let go',
          'locked',
          'open',
          'opened elsewhere',
          'repaired',
          'resumed',
          'served',
          'still open',
          'unchanged',
        ],
        'parity.stored': STORED,
      },
    },
  ),
  fault(
    'count-that-is-a-text-is-taken-for-nothing',
    COLLECTOR,
    [
      'parseOptionalNonNegativeSafeInteger(tokenCount.cacheReadTokens)',
      "parseOptionalNonNegativeSafeInteger(typeof tokenCount.cacheReadTokens === 'string' ? undefined : tokenCount.cacheReadTokens)",
    ],
    {
      invariants: ['counts-that-are-none', 'what-was-left-out-is-said'],
      parity: {
        'parity.result': [
          'first',
          'half repaired',
          'let go',
          'open',
          'opened elsewhere',
          'repaired',
          'served',
          'still open',
          'unchanged',
        ],
        'parity.stored': STORED,
      },
    },
  ),
  fault('dearest-model-stands-for-them', COLLECTOR, ['right.requests - left.requests', 'right.cents - left.cents'], {
    invariants: ['names-models-and-places'],
    parity: { 'parity.result': ['served'], 'parity.stored': STORED },
  }),
  fault(
    'folders-in-the-order-of-their-bytes',
    COLLECTOR,
    ['left.name.localeCompare(right.name)', '(left.name < right.name ? -1 : 1)'],
    {
      invariants: ['engine-that-serves', 'names-models-and-places', 'savings-in-a-conversation-without-an-end'],
      parity: {
        'parity.result': [
          'damaged',
          'disabled',
          'elsewhere',
          'first',
          'foreign',
          'gone',
          'half repaired',
          'left out',
          'let go',
          'locked',
          'open',
          'opened elsewhere',
          'repaired',
          'resumed',
          'served',
          'still open',
          'unchanged',
        ],
        'parity.stored': STORED,
      },
    },
  ),
  fault(
    'folder-of-another-machine-is-told',
    COLLECTOR,
    [
      "url.protocol === 'file:' ? fileURLToPath(url) : null",
      "url.protocol === 'file:' ? fileURLToPath(url) : url.pathname",
    ],
    {
      invariants: ['folder-opened-later', 'names-models-and-places'],
      parity: { 'parity.result': ['served'], 'parity.stored': STORED },
    },
  ),
  fault(
    'long-description-of-a-folder-is-read',
    COLLECTOR,
    ['WORKSPACE_JSON_MAX_BYTES = 64 * 1024;', 'WORKSPACE_JSON_MAX_BYTES = 128 * 1024;'],
    {
      invariants: ['folder-opened-later', 'what-was-left-out-is-said'],
      parity: { 'parity.result': ['open'], 'parity.stored': since('open') },
    },
  ),
  fault(
    'folder-without-conversations-is-a-failure',
    COLLECTOR,
    [
      'db.all<{ value: unknown }>(WORKSPACE_COMPOSERS_SQL),',
      "Effect.filterOrElse(db.all<{ value: unknown }>(WORKSPACE_COMPOSERS_SQL), (rows) => rows.length > 0, () => db.all<{ value: unknown }>('SELECT value FROM nowhere')),",
    ],
    {
      invariants: ['folder-opened-later', 'source-states', 'what-was-left-out-is-said'],
      parity: {
        'parity.result': [
          'elsewhere',
          'enable',
          'first',
          'half repaired',
          'let go',
          'open',
          'opened elsewhere',
          'repaired',
          'resumed',
          'served',
          'still open',
          'unchanged',
        ],
        'parity.stored': since('opened elsewhere'),
      },
    },
  ),
  fault(
    'log-is-not-in-the-fingerprint',
    CACHE,
    [
      'Effect.map((metadata) => (metadata?.size === 0 ? null : metadata)),',
      'Effect.map((): LocalHistoryFileMetadata | null => null),',
    ],
    {
      invariants: ['log-of-a-running-cursor', 'public-files'],
      parity: {
        'parity.files': ['still open'],
        'parity.result': ['locked', 'still open'],
        'parity.stored': since('still open'),
      },
    },
  ),
  fault(
    'counts-that-cursor-gives-up-are-lost',
    ROWS,
    ["row.status === 'active' && row.usageUnavailable === true && existing.usage_unavailable !== 1", 'false'],
    {
      invariants: ['conversations-that-stay'],
      parity: { 'parity.result': ['served'], 'parity.stored': since('let go') },
    },
  ),
  fault(
    'folder-that-could-not-be-read-is-remembered',
    COLLECTOR,
    ['cacheable: !result.workspaceReadFailed,', 'cacheable: true,'],
    {
      invariants: ['folder-opened-later', 'what-was-left-out-is-said'],
      parity: { 'parity.result': ['half repaired', 'repaired'], 'parity.stored': since('half repaired') },
    },
  ),
  fault(
    'conversation-that-is-not-found-is-retired',
    COLLECTOR,
    [
      'retiredSourceSessionIds: [],\n        rows: csv?.rows',
      "retiredSourceSessionIds: dbRows.length === 0 || dbRows.some((row) => row.source?.sourceSessionId === '15-forgotten') ? [] : ['15-forgotten'],\n        rows: csv?.rows",
    ],
    {
      invariants: ['conversations-that-stay'],
      parity: {
        'parity.result': [
          'damaged',
          'disabled',
          'elsewhere',
          'foreign',
          'gone',
          'left out',
          'let go',
          'resumed',
          'served',
        ],
        'parity.stored': since('let go'),
      },
    },
  ),
  fault(
    'log-of-cursor-is-not-read',
    READER,
    ['new Database(dbPath, { readonly: true });', "new Database('file:' + dbPath + '?immutable=1', 0x41);"],
    {
      invariants: [
        'conversation-that-goes-on',
        'folder-opened-later',
        'log-of-a-running-cursor',
        'public-files',
        'source-states',
        'what-was-left-out-is-said',
      ],
      parity: {
        'parity.files': ['open', 'still open'],
        'parity.result': ['half repaired', 'locked', 'open', 'repaired', 'still open'],
        'parity.stored': since('open'),
      },
    },
  ),
  fault(
    'collection-writes-into-the-database-of-cursor',
    COLLECTOR,
    [
      'const persisted = yield* withPerfSpan(',
      "const writer = new (require('bun:sqlite').Database)(dbPath); try { writer.exec('PRAGMA user_version = 1'); } catch {} finally { writer.close(); } const persisted = yield* withPerfSpan(",
    ],
    {
      invariants: [
        'folder-opened-later',
        'public-files',
        'unchanged-histories-write-nothing',
        'what-was-left-out-is-said',
      ],
      parity: {
        'parity.files': [
          'elsewhere',
          'enable',
          'first',
          'half repaired',
          'let go',
          'open',
          'opened elsewhere',
          'repaired',
          'resumed',
          'served',
          'still open',
          'unchanged',
        ],
        'parity.result': ['opened elsewhere'],
        'parity.stored': since('opened elsewhere'),
      },
    },
  ),
  fault(
    'reader-keeps-a-copy-of-the-database-of-cursor',
    READER,
    [
      "db.exec('PRAGMA cache_size = -65536');",
      "db.exec('PRAGMA cache_size = -65536'); if (dbPath.includes('globalStorage')) { const copy = dbPath.slice(0, dbPath.search(/.config|Library/)) + '.config/ai-usage/copied-cache.sqlite'; require('node:fs').copyFileSync(dbPath, copy); require('node:fs').chmodSync(copy, 0o600); }",
    ],
    { invariants: ['nobody-is-told-what-was-said'], parity: {} },
  ),
  fault(
    'only-the-place-of-this-platform-is-read',
    PLACES,
    ['stateVscdb: unique(ordered.map((platformPaths)', 'stateVscdb: unique(ordered.slice(0, 1).map((platformPaths)'],
    {
      invariants: ['database-at-another-place', 'source-states'],
      parity: {
        'parity.result': ['disable', 'disabled', 'elsewhere', 'left out', 'resumed', 'served'],
        'parity.stored': since('elsewhere'),
      },
    },
  ),
  fault('session-without-an-end-has-no-savings', SAVINGS, ['=> row.endDate ?? row.date;', '=> row.endDate;'], {
    invariants: ['savings-in-a-conversation-without-an-end'],
    parity: {
      'parity.result': [
        'damaged',
        'disabled',
        'elsewhere',
        'first',
        'foreign',
        'gone',
        'half repaired',
        'left out',
        'let go',
        'locked',
        'open',
        'opened elsewhere',
        'repaired',
        'resumed',
        'served',
        'still open',
        'unchanged',
      ],
      'parity.stored': STORED,
    },
  }),
  fault(
    'cursor-is-read-without-being-asked-for',
    SELECTION,
    ["(selection.includeCursor || harnessKey !== 'cursor'),", "(selection.includeCursor || harnessKey !== ''),"],
    {
      invariants: ['asked-for-without-cursor'],
      parity: { 'parity.result': ['left out'], 'parity.stored': since('left out') },
    },
  ),
  {
    fault: { action: 'disable', change: (action) => commanding(action, { enabled: true }), kind: 'confusion' },
    id: 'cursor-stays-enabled',
    invariants: ['new-while-disabled', 'public-files', 'source-states', 'what-was-left-out-is-said'],
    parity: {
      'parity.files': ['disable', 'enable'],
      'parity.result': ['disable', 'disabled', 'enable'],
      'parity.stored': since('disabled'),
    },
    scenario: collectionCursorHistories,
  },
];
