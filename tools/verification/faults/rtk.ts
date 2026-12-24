import { collectionRtkSavings } from '../scenarios/collection-rtk-savings';
import type { Mutation } from './mutation';

const MATCH = 'packages/local-collectors/src/rtk-enrichment.ts';
const PLACES = 'packages/local-machine/src/platform-paths.ts';
const SOURCE = 'packages/usage-engine-runtime/src/rtk-source.ts';
const STORE = 'packages/usage-store/src/enrichment.ts';
const STORED_SAVINGS = 'packages/usage-store/src/rtk-savings.ts';

/** Every action from which on the store holds what RTK saved. What is stored wrong stays wrong. */
const STORED = [
  'first',
  'unchanged',
  'open',
  'locked',
  'let go',
  'damaged',
  'foreign',
  'gone',
  'elsewhere',
  'back',
  'disable',
  'disabled',
  'enable',
  'resumed',
  'codex alone',
  'served',
];
const since = (action: string): readonly string[] => STORED.slice(STORED.indexOf(action));
/** Every action that reads the database of the platform, and says what it found. */
const READ = ['first', 'unchanged', 'open', 'let go', 'back', 'enable', 'resumed', 'codex alone', 'served'];

const fault = (
  id: string,
  file: string,
  [from, to]: readonly [string, string],
  { invariants, parity }: Pick<Mutation, 'invariants' | 'parity'>,
): Mutation => ({ fault: { file, from, kind: 'source', to }, id, invariants, parity, scenario: collectionRtkSavings });

export const RTK_MUTATIONS: readonly Mutation[] = [
  fault('command-that-saved-nothing-counts', MATCH, [' WHERE saved_tokens > 0', ''], {
    invariants: ['commands-of-a-session', 'engine-that-serves'],
    parity: { 'parity.result': ['served'], 'parity.stored': STORED },
  }),
  fault(
    'longest-session-is-given-a-command',
    MATCH,
    ['a.endMs - a.startMs - (b.endMs - b.startMs)', 'b.endMs - b.startMs - (a.endMs - a.startMs)'],
    {
      invariants: ['served-savings', 'shortest-session', 'source-states'],
      parity: { 'parity.result': READ, 'parity.stored': STORED },
    },
  ),
  fault(
    'first-session-is-given-a-command',
    MATCH,
    ['matches.sort((a, b) => a.endMs - a.startMs - (b.endMs - b.startMs))[0]', 'matches[0]'],
    {
      invariants: ['served-savings', 'shortest-session', 'source-states'],
      parity: { 'parity.result': READ, 'parity.stored': STORED },
    },
  ),
  fault(
    'session-that-began-last-is-asked-last',
    STORE,
    ["COALESCE(active_date, '') DESC, row_key ASC", 'row_key ASC'],
    { invariants: ['sessions-of-the-same-length'], parity: { 'parity.result': ['served'], 'parity.stored': STORED } },
  ),
  fault(
    'last-name-is-asked-first',
    STORE,
    ["COALESCE(active_date, '') DESC, row_key ASC", "COALESCE(active_date, '') DESC, row_key DESC"],
    { invariants: ['sessions-of-the-same-length'], parity: { 'parity.result': ['served'], 'parity.stored': STORED } },
  ),
  fault('no-minutes-around-a-session', MATCH, ['const MATCH_PADDING_MS = 2 * 60_000;', 'const MATCH_PADDING_MS = 0;'], {
    invariants: ['minutes-around-a-session', 'served-savings', 'shortest-session', 'source-states'],
    parity: { 'parity.result': READ, 'parity.stored': STORED },
  }),
  fault(
    'one-millisecond-more-around-a-session',
    MATCH,
    ['const MATCH_PADDING_MS = 2 * 60_000;', 'const MATCH_PADDING_MS = 2 * 60_000 + 1;'],
    { invariants: ['minutes-around-a-session'], parity: { 'parity.result': ['served'], 'parity.stored': STORED } },
  ),
  fault('first-instant-is-left-out', MATCH, ['time >= candidate.startMs', 'time > candidate.startMs'], {
    invariants: ['minutes-around-a-session'],
    parity: { 'parity.result': ['served'], 'parity.stored': STORED },
  }),
  fault('last-instant-is-left-out', MATCH, ['time <= candidate.endMs', 'time < candidate.endMs'], {
    invariants: ['minutes-around-a-session'],
    parity: { 'parity.result': ['served'], 'parity.stored': STORED },
  }),
  fault(
    'directory-with-the-same-beginning',
    MATCH,
    ['path.sep}`) || right.startsWith(', "''}`) || right.startsWith("],
    { invariants: ['directories-above-and-below'], parity: { 'parity.result': ['served'], 'parity.stored': STORED } },
  ),
  fault('directory-above-is-left-out', MATCH, ['|| right.startsWith(', "|| ''.startsWith("], {
    invariants: ['directories-above-and-below'],
    parity: { 'parity.result': ['served'], 'parity.stored': STORED },
  }),
  fault('directory-below-is-left-out', MATCH, ['|| left.startsWith(', "|| ''.startsWith("], {
    invariants: ['directories-above-and-below'],
    parity: { 'parity.result': ['served'], 'parity.stored': STORED },
  }),
  fault(
    'directory-as-it-was-written',
    MATCH,
    ['projectPath ? path.normalize(projectPath) : null', 'projectPath ? projectPath : null'],
    { invariants: ['directories-above-and-below'], parity: { 'parity.result': ['served'], 'parity.stored': STORED } },
  ),
  fault(
    'refused-count-is-taken-for-nothing',
    MATCH,
    [
      'const input = parseNonNegativeSafeInteger(command.input_tokens);',
      'const input = { ok: true, value: Math.max(0, Number(command.input_tokens)) } as const;',
    ],
    { invariants: ['counts-that-are-none'], parity: { 'parity.result': ['served'], 'parity.stored': STORED } },
  ),
  fault(
    'sum-that-is-too-large-is-taken',
    MATCH,
    [
      'if (!(nextSaved.ok && nextInput.ok && nextOutput.ok && nextCommands.ok)) {',
      'if (!(nextSaved.ok && nextInput.ok && nextOutput.ok && nextCommands.ok) && totals.delete(candidate.index)) {',
    ],
    {
      invariants: ['counts-that-are-none', 'served-savings', 'source-states'],
      parity: { 'parity.result': READ, 'parity.stored': STORED },
    },
  ),
  fault(
    'refused-counts-are-not-said',
    MATCH,
    ['warnings: rejectedMetricRecords', 'warnings: rejectedMetricRecords < 0'],
    { invariants: ['source-states', 'what-was-left-out-is-said'], parity: { 'parity.result': READ } },
  ),
  fault(
    'unread-database-of-rtk-is-not-said',
    MATCH,
    ['warnings: [rtkReadFailureWarning(readResult.error)]', 'warnings: []'],
    {
      invariants: ['source-states', 'what-was-left-out-is-said'],
      parity: { 'parity.result': ['locked', 'damaged', 'foreign'] },
    },
  ),
  fault(
    'database-of-another-platform-is-asked-first',
    PLACES,
    [
      'historyDb: unique(ordered.map((platformPaths) => platformPaths.rtk.historyDb))',
      'historyDb: unique(ordered.map((platformPaths) => platformPaths.rtk.historyDb)).reverse()',
    ],
    {
      invariants: [
        'database-at-another-place',
        'engine-that-serves',
        'new-while-disabled',
        'savings-that-stay',
        'served-savings',
        'session-that-codex-alone-tells',
        'source-states',
        'what-was-left-out-is-said',
      ],
      parity: {
        'parity.result': ['back', 'disable', 'enable', 'resumed', 'codex alone', 'served'],
        'parity.stored': since('back'),
      },
    },
  ),
  fault(
    'database-of-this-platform-alone',
    PLACES,
    [
      'historyDb: unique(ordered.map((platformPaths) => platformPaths.rtk.historyDb))',
      'historyDb: unique(ordered.map((platformPaths) => platformPaths.rtk.historyDb)).slice(0, 1)',
    ],
    {
      invariants: ['database-at-another-place', 'source-states'],
      parity: { 'parity.result': ['elsewhere'], 'parity.stored': since('elsewhere') },
    },
  ),
  fault(
    'savings-are-stored-once',
    STORED_SAVINGS,
    ['existing.content_hash === contentHash', 'existing.content_hash.length === contentHash.length'],
    {
      invariants: ['database-at-another-place', 'savings-that-stay', 'session-that-goes-on'],
      parity: { 'parity.result': ['elsewhere', 'served'], 'parity.stored': since('open') },
    },
  ),
  fault(
    'what-is-not-found-again-is-taken-away',
    STORE,
    [
      'inTransaction(db, () => {\n          for (const [rowKey, contribution] of unique) {',
      "inTransaction(db, () => {\n          db.query('DELETE FROM usage_row_enrichments').run();\n          for (const [rowKey, contribution] of unique) {",
    ],
    {
      invariants: [
        'database-at-another-place',
        'log-of-a-running-rtk',
        'savings-that-stay',
        'served-savings',
        'session-that-goes-on',
      ],
      parity: { 'parity.result': ['unchanged', 'resumed', 'served'], 'parity.stored': since('unchanged') },
    },
  ),
  fault(
    'new-savings-change-no-report',
    STORE,
    [
      "projectionChanged ||= active && classification !== 'unchanged'",
      "projectionChanged ||= active && classification === 'inserted'",
    ],
    {
      invariants: ['database-at-another-place'],
      parity: { 'parity.result': ['elsewhere'], 'parity.stored': since('elsewhere') },
    },
  ),
  fault(
    'same-savings-count-as-new',
    SOURCE,
    [
      'outputCount: imported.inserted + imported.updated + imported.unchanged',
      'outputCount: imported.inserted + imported.updated',
    ],
    {
      invariants: ['source-states'],
      parity: { 'parity.result': ['unchanged', 'open', 'let go', 'back', 'enable', 'resumed', 'codex alone'] },
    },
  ),
];
