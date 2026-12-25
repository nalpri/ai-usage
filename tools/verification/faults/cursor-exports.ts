import { collectionCursorExports } from '../scenarios/collection-cursor-exports';
import type { Mutation } from './mutation';

const LINES = 'packages/local-collectors/src/collectors/cursor-csv.ts';
const JOINED = 'packages/local-collectors/src/collectors/cursor-reconcile.ts';
const COLLECTOR = 'packages/local-collectors/src/collectors/cursor.ts';
const READ = 'packages/local-machine/src/local-history.ts';
const IMPORT = 'packages/usage-engine-runtime/src/input-file.ts';
const ENGINE = 'packages/usage-engine-runtime/src/live.ts';
const RECORDS = 'packages/usage-store/src/source-turn-records.ts';
const PRINTED = 'packages/report-core/src/csv.ts';

/** Every action after which the store holds what the exports tell. What is stored wrong stays wrong. */
const STORED = [
  'import',
  'again',
  'later',
  'unchanged',
  'next hour',
  'locked',
  'let go',
  'gone',
  'back',
  'disabled',
  'cut',
  'enabled',
  'refused',
  'asked',
  'settings',
  'replaced',
  'short',
  'served',
  'restored',
];
const since = (action: string): readonly string[] => STORED.slice(STORED.indexOf(action));

const fault = (
  id: string,
  file: string,
  [from, to]: readonly [string, string],
  refused: Pick<Mutation, 'invariants' | 'parity'>,
): Mutation => ({ fault: { file, from, kind: 'source', to }, id, ...refused, scenario: collectionCursorExports });

export const CURSOR_EXPORT_MUTATIONS: readonly Mutation[] = [
  fault('quoted-comma-ends-a-cell', LINES, ["char === ',' && !quoted", "char === ','"], {
    invariants: [
      'cells-as-they-are-written',
      'engine-that-serves',
      'export-without-its-columns',
      'lines-of-a-conversation',
      'settings-of-an-installation',
      'source-states',
      'what-was-left-out-is-said',
    ],
    parity: {
      'parity.result': [
        'back',
        'enabled',
        'gone',
        'later',
        'let go',
        'locked',
        'next hour',
        'replaced',
        'restored',
        'served',
        'settings',
        'unchanged',
      ],
      'parity.stored': STORED,
    },
  }),
  fault('line-that-is-not-included-is-paid-for', LINES, ['isOnDemand ? cost : 0', 'isIncluded ? 0 : cost'], {
    invariants: ['cells-as-they-are-written', 'lines-of-a-conversation'],
    parity: { 'parity.result': ['served'], 'parity.stored': STORED },
  }),
  fault(
    'number-that-is-none-is-taken-for-nothing',
    LINES,
    [
      'if (!INTEGER_FIELD_PATTERN.test(value)) {\n    return null;',
      'if (!INTEGER_FIELD_PATTERN.test(value)) {\n    return 0;',
    ],
    {
      invariants: ['source-states', 'what-was-left-out-is-said'],
      parity: {
        'parity.result': ['back', 'enabled', 'gone', 'let go', 'locked', 'replaced', 'restored', 'served', 'settings'],
        'parity.stored': since('let go'),
      },
    },
  ),
  fault('line-of-somebody-else-counts', LINES, ['user && row.User !== user', 'user && row.User === undefined'], {
    invariants: ['settings-of-an-installation', 'source-states', 'what-was-left-out-is-said'],
    parity: { 'parity.result': ['replaced', 'served', 'settings'], 'parity.stored': since('settings') },
  }),
  fault(
    'line-in-two-exports-counts-twice',
    LINES,
    ['const key = cursorCsvTurnKey(turn);', "const key = [cursorCsvTurnKey(turn), file.filePath].join('|');"],
    {
      invariants: [
        'conversation-that-comes-later',
        'conversations-that-are-gone',
        'endings',
        'export-for-a-disabled-source',
        'export-that-is-cut',
        'export-that-is-replaced',
        'export-that-is-taken-away',
        'export-that-waits-for-the-database',
        'exports-that-overlap',
        'settings-of-an-installation',
        'source-states',
        'sums-that-are-too-large',
        'what-was-left-out-is-said',
      ],
      parity: {
        'parity.result': [
          'back',
          'cut',
          'disabled',
          'enabled',
          'gone',
          'later',
          'let go',
          'locked',
          'next hour',
          'replaced',
          'restored',
          'served',
          'settings',
          'short',
          'unchanged',
        ],
        'parity.stored': since('later'),
      },
    },
  ),
  fault(
    'line-given-twice-in-an-export-counts-twice',
    LINES,
    [
      '      if (!seen.has(key)) {\n        seen.add(key);\n        turns.push(turn);\n      }',
      '      const kept = file.turns.find((other) => cursorCsvTurnKey(other) === key);\n      if (!seen.has(key)) {\n        seen.add(key);\n        turns.push(turn);\n      } else if (kept && kept !== turn) {\n        kept.tokens = addTokens(kept.tokens, turn.tokens);\n      }',
    ],
    {
      invariants: ['cells-as-they-are-written'],
      parity: { 'parity.result': ['served'], 'parity.stored': STORED },
    },
  ),
  fault(
    'last-line-without-an-end-is-dropped',
    READ,
    ['      } else if (pendingPieces.length > 0) {', '      } else if (pendingPieces.length > 10_000) {'],
    {
      invariants: ['export-for-a-disabled-source', 'export-that-is-cut'],
      parity: { 'parity.stored': since('enabled') },
    },
  ),
  fault(
    'price-of-the-day-it-is-read',
    LINES,
    ['priceFor(model, { at: date })', 'priceFor(model, { at: new Date() })'],
    {
      invariants: ['days-and-their-prices'],
      parity: { 'parity.result': ['served'], 'parity.stored': STORED },
    },
  ),
  fault('missing-column-is-taken-for-an-empty-one', LINES, ['if (missing.length) {', 'if (missing.length < 0) {'], {
    invariants: ['export-without-its-columns', 'source-states', 'what-was-left-out-is-said'],
    parity: { 'parity.result': ['asked', 'served', 'short'], 'parity.stored': since('refused') },
  }),
  fault(
    'refused-line-is-printed',
    LINES,
    ['rejectedMetricRecords++;', 'rejectedMetricRecords++;\n          console.error("Refused:", JSON.stringify(row));'],
    {
      invariants: ['what-was-left-out-is-said'],
      parity: {
        'parity.result': [
          'back',
          'enabled',
          'gone',
          'let go',
          'locked',
          'refused',
          'replaced',
          'restored',
          'served',
          'settings',
        ],
      },
    },
  ),
  fault('last-instant-after-a-conversation-is-left-out', JOINED, ['time <= window.endMs', 'time < window.endMs'], {
    invariants: ['conversations-that-are-gone', 'lines-of-a-conversation', 'lines-of-nobody'],
    parity: { 'parity.result': ['served'], 'parity.stored': STORED },
  }),
  fault(
    'line-in-the-middle-goes-to-the-first',
    JOINED,
    [' || tokenTotal(a.session.tokens) - tokenTotal(b.session.tokens)', ''],
    {
      invariants: ['conversations-that-lie-close'],
      parity: {
        'parity.result': ['served'],
        'parity.stored': [
          'again',
          'asked',
          'back',
          'cut',
          'disabled',
          'enabled',
          'gone',
          'import',
          'later',
          'let go',
          'locked',
          'next hour',
          'refused',
          'restored',
          'served',
          'unchanged',
        ],
      },
    },
  ),
  fault(
    'session-of-nobody-ends-when-it-is-read',
    JOINED,
    ["endDate: cluster.endDate,\n    provider: 'Cursor sub',", "endDate: new Date(),\n    provider: 'Cursor sub',"],
    {
      invariants: [
        'conversation-that-comes-later',
        'conversations-that-are-gone',
        'days-and-their-prices',
        'export-that-is-given-again',
        'export-that-is-replaced',
        'export-that-is-taken-away',
        'exports-that-overlap',
        'lines-of-nobody',
        'settings-of-an-installation',
        'sums-that-are-too-large',
        'unchanged-exports-write-nothing',
      ],
      parity: { 'parity.result': ['cut', 'served', 'unchanged'], 'parity.stored': STORED },
    },
  ),
  fault(
    'model-of-the-most-tokens-without-the-cache',
    LINES,
    [
      '(modelTokens.get(turn.model) ?? 0) + (tokenTotal(turn.tokens) ?? 0)',
      '(modelTokens.get(turn.model) ?? 0) + turn.tokens.in + turn.tokens.out',
    ],
    {
      invariants: ['cells-as-they-are-written', 'requests-of-one-instant'],
      parity: { 'parity.result': ['served'], 'parity.stored': STORED },
    },
  ),
  fault(
    'locked-database-is-taken-for-none',
    COLLECTOR,
    ['    if (dbReadFailed) {', '    if (dbReadFailed && dbRows.length < 0) {'],
    {
      invariants: [
        'conversations-that-are-gone',
        'export-that-waits-for-the-database',
        'source-states',
        'what-was-left-out-is-said',
      ],
      parity: { 'parity.result': ['locked'], 'parity.stored': since('locked') },
    },
  ),
  fault(
    'line-that-another-session-counts-stays',
    RECORDS,
    ['if (heldCount === keys.length) {', 'if (heldCount < 0) {'],
    {
      invariants: [
        'conversation-that-comes-later',
        'conversations-that-are-gone',
        'engine-that-serves',
        'export-for-a-disabled-source',
        'export-that-is-replaced',
        'export-that-is-taken-away',
        'exports-that-overlap',
      ],
      parity: { 'parity.result': ['back', 'cut', 'disabled', 'served'], 'parity.stored': since('later') },
    },
  ),
  fault(
    'session-that-came-back-is-not-replaced-again',
    RECORDS,
    [
      "AND status = 'active'\n        ORDER BY row_key",
      "AND status = 'active' AND updated_at = first_seen_at\n        ORDER BY row_key",
    ],
    {
      invariants: ['conversation-that-comes-later', 'export-for-a-disabled-source', 'export-that-is-taken-away'],
      parity: { 'parity.result': ['served'], 'parity.stored': since('back') },
    },
  ),
  fault(
    'line-that-nobody-counts-stays-lost',
    RECORDS,
    ['if (record.keys.every((key) => counted.has(key))) {', 'if (record.keys.length > 0) {'],
    {
      invariants: ['export-that-is-taken-away'],
      parity: { 'parity.result': ['served'], 'parity.stored': since('served') },
    },
  ),
  fault('export-is-kept-under-each-name', IMPORT, ['if (matchingPath) {', "if (matchingPath === '') {"], {
    invariants: [
      'conversations-that-are-gone',
      'export-that-is-given-again',
      'public-files',
      'what-was-left-out-is-said',
    ],
    parity: {
      'parity.files': ['again'],
      'parity.result': ['again', 'served', 'settings'],
      'parity.stored': since('again'),
    },
  }),
  fault(
    'sixty-fifth-export-is-compared-too',
    COLLECTOR,
    ['CURSOR_SUPERSESSION_MAX_INPUTS = 64', 'CURSOR_SUPERSESSION_MAX_INPUTS = 65'],
    { invariants: ['what-was-left-out-is-said'], parity: { 'parity.result': ['replaced'] } },
  ),
  fault(
    'import-runs-a-disabled-source',
    ENGINE,
    ['Effect.map((config) => config.sourcePolicies ?? {})', 'Effect.map(() => ({}))'],
    {
      invariants: ['export-for-a-disabled-source', 'source-states', 'what-was-left-out-is-said'],
      parity: { 'parity.result': ['cut', 'enabled'], 'parity.stored': since('cut') },
    },
  ),
  fault(
    'any-file-is-an-export',
    IMPORT,
    [
      'if (CURSOR_HEADER_COLUMNS.some((column) => !header.includes(column))) {',
      'if (CURSOR_HEADER_COLUMNS.length === 0 && header) {',
    ],
    {
      invariants: [
        'endings',
        'engine-that-serves',
        'export-that-is-replaced',
        'export-that-is-taken-away',
        'export-without-its-columns',
        'files-that-are-no-export',
        'public-files',
        'settings-of-an-installation',
        'source-states',
        'sums-that-are-too-large',
        'what-was-left-out-is-said',
      ],
      parity: {
        'parity.files': ['asked', 'refused'],
        'parity.result': since('refused'),
        'parity.stored': since('settings'),
      },
    },
  ),
  fault(
    'copy-of-a-refused-file-is-left-behind',
    IMPORT,
    [
      '        await unlink(temporaryPath).catch(() => undefined);\n      }\n    },',
      "        const place = path.join(importDirectory, 'left-behind');\n        await (temporaryFile ? rename(temporaryPath, place) : unlink(temporaryPath)).catch(() => undefined);\n      }\n    },",
    ],
    { invariants: ['public-files', 'what-was-left-out-is-said'], parity: { 'parity.files': ['asked', 'refused'] } },
  ),
  fault(
    'formula-is-printed-as-it-is',
    PRINTED,
    ['textual && CSV_FORMULA_PREFIX.test(text)', 'textual && text.length < 0 && CSV_FORMULA_PREFIX.test(text)'],
    { invariants: ['engine-that-serves'], parity: { 'parity.result': ['served'] } },
  ),
];
