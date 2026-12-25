import { collectionCursorExports } from '../scenarios/collection-cursor-exports';
import type { Mutation } from './mutation';

const LINES = 'packages/local-collectors/src/collectors/cursor-csv.ts';
const JOINED = 'packages/local-collectors/src/collectors/cursor-reconcile.ts';
const COLLECTOR = 'packages/local-collectors/src/collectors/cursor.ts';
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
  'locked',
  'let go',
  'gone',
  'back',
  'disabled',
  'cut',
  'enabled',
  'refused',
  'settings',
  'short',
  'served',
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
      'what-was-left-out-is-said',
    ],
    parity: { 'parity.result': ['served', 'settings'], 'parity.stored': STORED },
  }),
  fault('line-that-is-not-included-is-paid-for', LINES, ['isOnDemand ? cost : 0', 'isIncluded ? 0 : cost'], {
    invariants: ['lines-of-a-conversation'],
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
      invariants: ['what-was-left-out-is-said'],
      parity: { 'parity.result': ['back', 'enabled', 'gone', 'let go', 'locked', 'served', 'settings'] },
    },
  ),
  fault('line-of-somebody-else-counts', LINES, ['user && row.User !== user', 'user && row.User === undefined'], {
    invariants: ['settings-of-an-installation', 'source-states', 'what-was-left-out-is-said'],
    parity: { 'parity.result': ['served', 'settings'], 'parity.stored': since('settings') },
  }),
  fault('line-in-two-exports-counts-twice', LINES, ['if (!seen.has(key)) {', 'if (seen.size >= 0) {'], {
    invariants: [
      'cells-as-they-are-written',
      'conversation-that-comes-later',
      'conversations-that-are-gone',
      'conversations-that-lie-close',
      'endings',
      'engine-that-serves',
      'export-for-a-disabled-source',
      'export-that-is-cut',
      'export-that-is-taken-away',
      'export-that-waits-for-the-database',
      'export-without-its-columns',
      'exports-that-overlap',
      'lines-of-a-conversation',
      'lines-of-nobody',
      'settings-of-an-installation',
      'source-states',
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
        'refused',
        'served',
        'settings',
        'unchanged',
      ],
      'parity.stored': STORED,
    },
  }),
  fault('five-minutes-divide-a-session', LINES, ['> clusterGapMs', '>= clusterGapMs'], {
    invariants: [
      'conversation-that-comes-later',
      'conversations-that-are-gone',
      'exports-that-overlap',
      'lines-of-nobody',
      'settings-of-an-installation',
      'source-states',
    ],
    parity: { 'parity.result': ['gone', 'later', 'served', 'settings', 'unchanged'], 'parity.stored': STORED },
  }),
  fault('missing-column-is-taken-for-an-empty-one', LINES, ['if (missing.length) {', 'if (missing.length < 0) {'], {
    invariants: ['export-without-its-columns', 'source-states', 'what-was-left-out-is-said'],
    parity: { 'parity.result': ['short'], 'parity.stored': since('short') },
  }),
  fault(
    'refused-line-is-printed',
    LINES,
    ['rejectedMetricRecords++;', 'rejectedMetricRecords++;\n          console.error("Refused:", JSON.stringify(row));'],
    {
      invariants: ['what-was-left-out-is-said'],
      parity: { 'parity.result': ['back', 'enabled', 'gone', 'let go', 'locked', 'served', 'settings', 'short'] },
    },
  ),
  fault(
    'first-instant-before-a-conversation-is-left-out',
    JOINED,
    ['startMs: start - options.reconcileWindowMs', 'startMs: start - options.reconcileWindowMs + 1'],
    {
      invariants: ['lines-of-a-conversation', 'lines-of-nobody', 'settings-of-an-installation'],
      parity: { 'parity.result': ['served'], 'parity.stored': STORED },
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
      parity: { 'parity.result': ['served'], 'parity.stored': STORED },
    },
  ),
  fault(
    'line-three-minutes-from-another-conversation-is-certain',
    JOINED,
    [
      'turnDistance(session, turn) <= options.reconcileWindowMs',
      'turnDistance(session, turn) < options.reconcileWindowMs',
    ],
    {
      invariants: ['conversations-that-lie-close'],
      parity: {
        'parity.result': ['served'],
        'parity.stored': [
          'again',
          'back',
          'cut',
          'disabled',
          'enabled',
          'gone',
          'import',
          'later',
          'let go',
          'locked',
          'refused',
          'served',
          'settings',
          'unchanged',
        ],
      },
    },
  ),
  fault(
    'locked-database-is-taken-for-none',
    COLLECTOR,
    ['    if (dbReadFailed) {', '    if (dbReadFailed && dbRows.length < 0) {'],
    {
      invariants: ['export-that-waits-for-the-database', 'source-states', 'what-was-left-out-is-said'],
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
        'export-for-a-disabled-source',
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
    { invariants: ['export-that-is-taken-away'], parity: { 'parity.result': ['served'], 'parity.stored': ['served'] } },
  ),
  fault(
    'session-of-nobody-ends-when-it-is-read',
    JOINED,
    ["endDate: cluster.endDate,\n    provider: 'Cursor sub',", "endDate: new Date(),\n    provider: 'Cursor sub',"],
    {
      invariants: [
        'conversations-that-are-gone',
        'export-that-is-given-again',
        'exports-that-overlap',
        'lines-of-nobody',
        'settings-of-an-installation',
        'unchanged-exports-write-nothing',
      ],
      parity: { 'parity.result': ['cut', 'locked', 'served', 'unchanged'], 'parity.stored': STORED },
    },
  ),
  fault('export-is-kept-under-each-name', IMPORT, ['if (matchingPath) {', "if (matchingPath === '') {"], {
    invariants: [
      'conversations-that-are-gone',
      'export-that-is-given-again',
      'public-files',
      'what-was-left-out-is-said',
    ],
    parity: { 'parity.files': ['again'], 'parity.result': ['again', 'served'], 'parity.stored': since('again') },
  }),
  fault(
    'sixty-fifth-export-is-compared-too',
    COLLECTOR,
    ['CURSOR_SUPERSESSION_MAX_INPUTS = 64', 'CURSOR_SUPERSESSION_MAX_INPUTS = 65'],
    { invariants: ['what-was-left-out-is-said'], parity: { 'parity.result': ['settings'] } },
  ),
  fault(
    'import-runs-a-disabled-source',
    ENGINE,
    ['Effect.map((config) => config.sourcePolicies ?? {})', 'Effect.map(() => ({}))'],
    {
      invariants: ['export-for-a-disabled-source', 'source-states', 'what-was-left-out-is-said'],
      parity: { 'parity.result': ['cut', 'enabled'], 'parity.stored': ['cut', 'enabled', 'refused', 'settings'] },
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
        'export-that-is-taken-away',
        'export-without-its-columns',
        'files-that-are-no-export',
        'public-files',
        'settings-of-an-installation',
        'source-states',
        'what-was-left-out-is-said',
      ],
      parity: { 'parity.files': ['refused'], 'parity.result': since('refused'), 'parity.stored': since('refused') },
    },
  ),
  fault(
    'copy-of-a-refused-file-is-left-behind',
    IMPORT,
    [
      'await unlink(temporaryPath).catch(() => undefined);\n      }\n    },',
      "await rename(temporaryPath, path.join(importDirectory, 'left-behind')).catch(() => undefined);\n      }\n    },",
    ],
    { invariants: ['public-files', 'what-was-left-out-is-said'], parity: { 'parity.files': ['again', 'refused'] } },
  ),
  fault(
    'formula-is-printed-as-it-is',
    PRINTED,
    ['textual && CSV_FORMULA_PREFIX.test(text)', 'textual && text.length < 0 && CSV_FORMULA_PREFIX.test(text)'],
    { invariants: ['engine-that-serves'], parity: { 'parity.result': ['served'] } },
  ),
];
