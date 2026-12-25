import { collectionCursorHistories } from '../scenarios/collection-cursor-histories';
import { commanding } from './commanding';
import type { Mutation } from './mutation';

const COLLECTOR = 'packages/local-collectors/src/collectors/cursor.ts';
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
  'repaired',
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
    'question-goes-before-the-name',
    COLLECTOR,
    ['name: composer?.name || name?.first ||', 'name: name?.first || composer?.name ||'],
    {
      invariants: [
        'conversation-that-goes-on',
        'engine-that-serves',
        'names-models-and-places',
        'what-was-left-out-is-said',
      ],
      parity: { 'parity.result': ['served'], 'parity.stored': STORED },
    },
  ),
  fault(
    'question-names-a-conversation-however-short',
    COLLECTOR,
    [
      "current.first = usablePrompt(typeof data.text === 'string' ? data.text : null);",
      "current.first = typeof data.text === 'string' ? data.text : null;",
    ],
    { invariants: ['names-models-and-places'], parity: { 'parity.result': ['served'], 'parity.stored': STORED } },
  ),
  fault('answer-is-taken-for-a-question', COLLECTOR, ['if (data?.type !== 1) {', 'if (!data) {'], {
    invariants: ['counts-of-a-conversation'],
    parity: { 'parity.result': ['served'], 'parity.stored': STORED },
  }),
  fault(
    'answer-kept-as-bytes-is-read',
    COLLECTOR,
    [
      'const data = safeJSON(row.value);\n                const tokenCount',
      "const data = safeJSON(sqliteText(row.value) ?? '');\n                const tokenCount",
    ],
    {
      invariants: ['counts-that-are-none', 'names-models-and-places', 'source-states'],
      parity: {
        'parity.result': [
          'damaged',
          'disabled',
          'elsewhere',
          'enable',
          'first',
          'foreign',
          'gone',
          'left out',
          'let go',
          'locked',
          'open',
          'opened elsewhere',
          'repaired',
          'resumed',
          'served',
          'unchanged',
        ],
        'parity.stored': STORED,
      },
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
          'enable',
          'first',
          'foreign',
          'gone',
          'left out',
          'let go',
          'locked',
          'open',
          'opened elsewhere',
          'repaired',
          'resumed',
          'served',
          'unchanged',
        ],
        'parity.stored': STORED,
      },
    },
  ),
  fault('answer-that-took-nothing-counts', COLLECTOR, ['if (total.value === 0) {', 'if (total.value < 0) {'], {
    invariants: ['conversation-without-counts'],
    parity: { 'parity.result': ['served'], 'parity.stored': STORED },
  }),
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
          'enable',
          'first',
          'let go',
          'open',
          'opened elsewhere',
          'repaired',
          'resumed',
          'served',
          'unchanged',
        ],
        'parity.stored': STORED,
      },
    },
  ),
  fault(
    'model-that-was-chosen-goes-before-the-billed-one',
    COLLECTOR,
    [
      'composer?.usage?.dominantModel ?? composer?.selectedModel',
      'composer?.selectedModel ?? composer?.usage?.dominantModel',
    ],
    { invariants: ['names-models-and-places'], parity: { 'parity.result': ['served'], 'parity.stored': STORED } },
  ),
  fault('dearest-model-stands-for-them', COLLECTOR, ['right.requests - left.requests', 'right.cents - left.cents'], {
    invariants: ['names-models-and-places'],
    parity: { 'parity.result': ['served'], 'parity.stored': STORED },
  }),
  fault('bill-is-told-in-cents', COLLECTOR, ['composer.usage.costCents / 100', 'composer.usage.costCents'], {
    invariants: ['conversation-without-counts', 'counts-of-a-conversation'],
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
          'left out',
          'let go',
          'locked',
          'open',
          'opened elsewhere',
          'repaired',
          'resumed',
          'served',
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
    'folder-that-could-not-be-read-is-remembered',
    COLLECTOR,
    ['cacheable: !result.workspaceReadFailed,', 'cacheable: true,'],
    {
      invariants: ['folder-opened-later', 'what-was-left-out-is-said'],
      parity: { 'parity.result': ['locked', 'repaired'], 'parity.stored': since('repaired') },
    },
  ),
  fault(
    'conversation-that-is-not-found-is-retired',
    COLLECTOR,
    [
      'retiredSourceSessionIds: [],\n        rows: csv?.rows',
      "retiredSourceSessionIds: dbRows.some((row) => row.source?.sourceSessionId === '15-forgotten') ? [] : ['15-forgotten'],\n        rows: csv?.rows",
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
          'locked',
          'resumed',
          'served',
        ],
        'parity.stored': since('locked'),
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
        'parity.files': ['open'],
        'parity.result': ['locked', 'open', 'repaired'],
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
          'let go',
          'open',
          'opened elsewhere',
          'repaired',
          'resumed',
          'served',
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
    { invariants: ['what-was-left-out-is-said'], parity: {} },
  ),
  fault(
    'only-the-place-of-this-platform-is-read',
    PLACES,
    ['stateVscdb: unique(ordered.map((platformPaths)', 'stateVscdb: unique(ordered.slice(0, 1).map((platformPaths)'],
    {
      invariants: ['database-at-another-place', 'source-states', 'what-was-left-out-is-said'],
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
        'left out',
        'let go',
        'locked',
        'open',
        'opened elsewhere',
        'repaired',
        'resumed',
        'served',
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
