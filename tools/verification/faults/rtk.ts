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
  'other tokens',
  'other number',
  'damaged',
  'foreign',
  'short of a column',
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
const READ = [
  'first',
  'unchanged',
  'open',
  'let go',
  'other tokens',
  'other number',
  'back',
  'enable',
  'resumed',
  'codex alone',
  'served',
];

const fault = (
  id: string,
  file: string,
  [from, to]: readonly [string, string],
  { invariants, parity }: Pick<Mutation, 'invariants' | 'parity'>,
): Mutation => ({ fault: { file, from, kind: 'source', to }, id, invariants, parity, scenario: collectionRtkSavings });

export const RTK_MUTATIONS: readonly Mutation[] = [
  fault('command-that-saved-nothing-counts', MATCH, [' WHERE saved_tokens > 0', ''], {
    invariants: [
      'commands-of-a-session',
      'engine-that-serves',
      'savings-as-they-are-printed',
      'source-states',
      'what-was-left-out-is-said',
    ],
    parity: { 'parity.result': ['elsewhere', 'served'], 'parity.stored': STORED },
  }),
  fault(
    'longest-session-is-given-a-command',
    MATCH,
    ['a.endMs - a.startMs - (b.endMs - b.startMs)', 'b.endMs - b.startMs - (a.endMs - a.startMs)'],
    {
      invariants: [
        'savings-are-read-back',
        'served-savings',
        'session-that-is-retired',
        'sessions-that-overlap',
        'shorter-session-that-comes-later',
        'shortest-session',
        'source-states',
      ],
      parity: { 'parity.result': READ, 'parity.stored': STORED },
    },
  ),
  fault(
    'first-session-is-given-a-command',
    MATCH,
    ['matches.sort((a, b) => a.endMs - a.startMs - (b.endMs - b.startMs))[0]', 'matches[0]'],
    {
      invariants: [
        'savings-are-read-back',
        'served-savings',
        'session-that-is-retired',
        'sessions-that-overlap',
        'shorter-session-that-comes-later',
        'shortest-session',
        'source-states',
      ],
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
    {
      invariants: ['savings-that-change-in-part', 'sessions-of-the-same-length', 'sessions-that-overlap'],
      parity: { 'parity.result': ['served'], 'parity.stored': STORED },
    },
  ),
  fault('no-minutes-around-a-session', MATCH, ['const MATCH_PADDING_MS = 2 * 60_000;', 'const MATCH_PADDING_MS = 0;'], {
    invariants: [
      'dates-as-they-are-written',
      'minutes-around-a-session',
      'savings-are-read-back',
      'served-savings',
      'shortest-session',
      'source-states',
    ],
    parity: { 'parity.result': READ, 'parity.stored': STORED },
  }),
  fault(
    'one-millisecond-more-around-a-session',
    MATCH,
    ['const MATCH_PADDING_MS = 2 * 60_000;', 'const MATCH_PADDING_MS = 2 * 60_000 + 1;'],
    {
      invariants: ['dates-as-they-are-written', 'minutes-around-a-session'],
      parity: { 'parity.result': ['served'], 'parity.stored': STORED },
    },
  ),
  fault('first-instant-is-left-out', MATCH, ['time >= candidate.startMs', 'time > candidate.startMs'], {
    invariants: ['minutes-around-a-session'],
    parity: { 'parity.result': ['served'], 'parity.stored': STORED },
  }),
  fault('last-instant-is-left-out', MATCH, ['time <= candidate.endMs', 'time < candidate.endMs'], {
    invariants: [
      'dates-as-they-are-written',
      'minutes-around-a-session',
      'savings-are-read-back',
      'served-savings',
      'source-states',
    ],
    parity: { 'parity.result': READ, 'parity.stored': STORED },
  }),
  fault(
    'directory-with-the-same-beginning',
    MATCH,
    ['path.sep}`) || right.startsWith(', "''}`) || right.startsWith("],
    {
      invariants: ['directories-above-and-below', 'directories-as-they-are-spelled'],
      parity: { 'parity.result': ['served'], 'parity.stored': STORED },
    },
  ),
  fault('directory-above-is-left-out', MATCH, ['|| right.startsWith(', "|| ''.startsWith("], {
    invariants: [
      'directories-above-and-below',
      'directories-as-they-are-spelled',
      'savings-are-read-back',
      'served-savings',
      'source-states',
    ],
    parity: { 'parity.result': READ, 'parity.stored': STORED },
  }),
  fault('directory-below-is-left-out', MATCH, ['|| left.startsWith(', "|| ''.startsWith("], {
    invariants: [
      'directories-above-and-below',
      'directories-as-they-are-spelled',
      'savings-are-read-back',
      'served-savings',
      'sessions-that-overlap',
      'source-states',
    ],
    parity: { 'parity.result': READ, 'parity.stored': STORED },
  }),
  fault(
    'directory-as-it-was-written',
    MATCH,
    ['projectPath ? path.normalize(projectPath) : null', 'projectPath ? projectPath : null'],
    {
      invariants: [
        'directories-above-and-below',
        'directories-as-they-are-spelled',
        'savings-are-read-back',
        'served-savings',
        'source-states',
      ],
      parity: { 'parity.result': READ, 'parity.stored': STORED },
    },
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
    'sum-that-is-too-large-drops-the-session',
    MATCH,
    [
      'if (!(nextSaved.ok && nextInput.ok && nextOutput.ok && nextCommands.ok)) {',
      'if (!(nextSaved.ok && nextInput.ok && nextOutput.ok && nextCommands.ok) && totals.delete(candidate.index)) {',
    ],
    { invariants: ['counts-that-are-none'], parity: { 'parity.result': ['served'], 'parity.stored': STORED } },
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
      parity: { 'parity.result': ['damaged', 'foreign', 'locked', 'short of a column'] },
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
        'savings-are-read-back',
        'savings-as-they-are-printed',
        'savings-that-change-in-part',
        'savings-that-stay',
        'served-savings',
        'session-that-codex-alone-tells',
        'session-that-is-retired',
        'source-states',
        'what-was-left-out-is-said',
      ],
      parity: {
        'parity.result': [
          'back',
          'codex alone',
          'damaged',
          'enable',
          'foreign',
          'resumed',
          'served',
          'short of a column',
        ],
        'parity.stored': since('damaged'),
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
      invariants: ['database-at-another-place', 'savings-that-change-in-part', 'source-states'],
      parity: { 'parity.result': ['elsewhere'], 'parity.stored': since('elsewhere') },
    },
  ),
  fault(
    'savings-are-stored-once',
    STORED_SAVINGS,
    ['existing.content_hash === contentHash', 'existing.content_hash.length === contentHash.length'],
    {
      invariants: [
        'database-at-another-place',
        'savings-that-change-in-part',
        'savings-that-stay',
        'session-that-goes-on',
      ],
      parity: {
        'parity.result': ['elsewhere', 'other number', 'other tokens', 'served'],
        'parity.stored': since('open'),
      },
    },
  ),
  fault(
    'savings-are-stored-from-nothing',
    STORE,
    [
      'inTransaction(db, () => {\n          for (const [rowKey, contribution] of unique) {',
      "inTransaction(db, () => {\n          db.query('DELETE FROM usage_row_enrichments').run();\n          for (const [rowKey, contribution] of unique) {",
    ],
    {
      invariants: [
        'database-at-another-place',
        'log-of-a-running-rtk',
        'savings-are-read-back',
        'savings-that-change-in-part',
        'savings-that-stay',
        'served-savings',
        'session-that-goes-on',
        'session-that-is-retired',
        'shorter-session-that-comes-later',
      ],
      parity: { 'parity.result': ['resumed', 'served', 'unchanged'], 'parity.stored': since('unchanged') },
    },
  ),
  fault(
    'savings-in-another-order-than-their-hash',
    STORED_SAVINGS,
    [
      'contentHash,\n      JSON.stringify(contribution),\n      now,\n      now,\n      now,',
      'contentHash,\n      JSON.stringify(Object.fromEntries(Object.entries(contribution).reverse())),\n      now,\n      now,\n      now,',
    ],
    {
      invariants: [
        'database-at-another-place',
        'engine-that-serves',
        'savings-are-read-back',
        'savings-that-change-in-part',
        'served-savings',
        'session-that-codex-alone-tells',
      ],
      parity: {
        'parity.result': ['enable', 'first', 'let go', 'resumed', 'served', 'unchanged'],
        'parity.stored': STORED,
      },
    },
  ),
  fault(
    'number-of-commands-alone-is-compared',
    STORED_SAVINGS,
    [
      'existing.content_hash === contentHash',
      'JSON.parse(existing.payload_json).rtkCommandCount === contribution.rtkCommandCount',
    ],
    {
      invariants: ['savings-that-change-in-part'],
      parity: { 'parity.result': ['other tokens', 'served'], 'parity.stored': since('other tokens') },
    },
  ),
  fault(
    'saved-tokens-alone-are-compared',
    STORED_SAVINGS,
    [
      'existing.content_hash === contentHash',
      'JSON.parse(existing.payload_json).rtkSavedTokens === contribution.rtkSavedTokens',
    ],
    {
      invariants: ['savings-that-change-in-part'],
      parity: { 'parity.result': ['other number', 'served'], 'parity.stored': since('other number') },
    },
  ),
  fault(
    'session-of-the-very-directory-goes-first',
    MATCH,
    [
      'matches.sort((a, b) => ',
      'matches.sort((a, b) => Number(b.projectPath === projectPath) - Number(a.projectPath === projectPath) || ',
    ],
    {
      invariants: ['savings-are-read-back', 'served-savings', 'sessions-that-overlap', 'source-states'],
      parity: { 'parity.result': READ, 'parity.stored': STORED },
    },
  ),
  fault(
    'retired-session-is-given-a-command',
    STORE,
    ['let where = "status = \'active\'"', 'let where = "status <> \'superseded\'"'],
    {
      invariants: ['savings-are-read-back', 'served-savings', 'session-that-is-retired'],
      parity: {
        'parity.result': ['back', 'codex alone', 'enable', 'resumed', 'served'],
        'parity.stored': since('back'),
      },
    },
  ),
  fault(
    'equal-commands-count-once',
    MATCH,
    ['SELECT timestamp, project_path', 'SELECT DISTINCT timestamp, project_path'],
    { invariants: ['many-commands-that-are-alike'], parity: { 'parity.result': ['served'], 'parity.stored': STORED } },
  ),
  fault(
    'a-thousand-commands-are-read',
    MATCH,
    ['FROM commands WHERE saved_tokens > 0', 'FROM commands WHERE saved_tokens > 0 LIMIT 1000'],
    {
      invariants: [
        'engine-that-serves',
        'log-of-a-running-rtk',
        'many-commands-that-are-alike',
        'new-while-disabled',
        'savings-are-read-back',
        'savings-that-change-in-part',
        'savings-that-stay',
        'served-savings',
        'session-that-codex-alone-tells',
        'source-states',
        'what-was-left-out-is-said',
      ],
      parity: {
        'parity.result': [
          'back',
          'codex alone',
          'damaged',
          'enable',
          'let go',
          'open',
          'other number',
          'other tokens',
          'resumed',
          'served',
        ],
        'parity.stored': STORED,
      },
    },
  ),
  fault(
    'letters-are-composed',
    MATCH,
    ['path.normalize(projectPath)', "path.normalize(projectPath).normalize('NFC')"],
    {
      invariants: ['directories-as-they-are-spelled'],
      parity: { 'parity.result': ['served'], 'parity.stored': STORED },
    },
  ),
  fault(
    'directories-are-compared-by-their-parts',
    MATCH,
    [
      'left === right || left',
      "((a: string[], b: string[]) => a.every((part, at) => at >= b.length || part === b[at]))(left.split('/').filter(Boolean), right.split('/').filter(Boolean)) || left",
    ],
    {
      invariants: ['directories-as-they-are-spelled'],
      parity: { 'parity.result': ['served'], 'parity.stored': STORED },
    },
  ),
  fault(
    'date-without-a-zone-is-none',
    MATCH,
    ['new Date(timestamp).getTime()', "new Date(timestamp.includes('T') ? timestamp : '').getTime()"],
    { invariants: ['dates-as-they-are-written'], parity: { 'parity.result': ['served'], 'parity.stored': STORED } },
  ),
  fault(
    'session-without-a-directory-takes-all',
    MATCH,
    [
      'normalizeProjectPath(row.projectPath);\n  const start = row.date;\n  const end = rowActiveEnd(row);\n  if (!(projectPath && start && end)) {',
      "normalizeProjectPath(row.projectPath) ?? '';\n  const start = row.date;\n  const end = rowActiveEnd(row);\n  if (!(start && end)) {",
    ],
    {
      invariants: [
        'commands-of-a-session',
        'database-at-another-place',
        'engine-that-serves',
        'savings-as-they-are-printed',
      ],
      parity: { 'parity.result': ['served'], 'parity.stored': STORED },
    },
  ),
  fault(
    'directory-of-a-session-as-it-was-written',
    MATCH,
    ['normalizeProjectPath(row.projectPath);', 'row.projectPath || null;'],
    {
      invariants: ['directories-as-they-are-spelled', 'savings-are-read-back', 'served-savings', 'source-states'],
      parity: { 'parity.result': READ, 'parity.stored': STORED },
    },
  ),
  fault(
    'command-without-a-directory-ends-the-read',
    MATCH,
    [
      'const saved = parseNonNegativeSafeInteger(command.saved_tokens);',
      "if (command.project_path === null) {\n              return yield* db.all<never>('SELECT * FROM a_directory_that_is_none');\n            }\n            const saved = parseNonNegativeSafeInteger(command.saved_tokens);",
    ],
    {
      invariants: [
        'commands-of-a-session',
        'counts-that-are-none',
        'database-at-another-place',
        'dates-as-they-are-written',
        'directories-above-and-below',
        'directories-as-they-are-spelled',
        'engine-that-serves',
        'log-of-a-running-rtk',
        'many-commands-that-are-alike',
        'minutes-around-a-session',
        'new-while-disabled',
        'savings-are-read-back',
        'savings-as-they-are-printed',
        'savings-that-change-in-part',
        'savings-that-stay',
        'served-savings',
        'session-that-codex-alone-tells',
        'session-that-goes-on',
        'session-that-is-retired',
        'sessions-of-the-same-length',
        'sessions-that-overlap',
        'shorter-session-that-comes-later',
        'shortest-session',
        'source-states',
        'what-was-left-out-is-said',
      ],
      parity: { 'parity.result': READ, 'parity.stored': STORED },
    },
  ),
  fault(
    'damaged-database-is-read-as-far-as-it-goes',
    MATCH,
    [
      'yield* db.all<RtkCommandRow>(RTK_COMMANDS_SQL)',
      '(yield* Effect.forEach(Array.from({ length: 2000 }, (_, id) => id), (id) =>\n            db.all<RtkCommandRow>(RTK_COMMANDS_SQL.concat(" AND rowid = ", String(id))).pipe(Effect.orElseSucceed(() => [])),\n          )).flat()',
    ],
    {
      invariants: [
        'savings-are-read-back',
        'savings-that-change-in-part',
        'savings-that-stay',
        'served-savings',
        'source-states',
        'what-was-left-out-is-said',
      ],
      parity: { 'parity.result': ['damaged', 'foreign', 'short of a column'], 'parity.stored': since('damaged') },
    },
  ),
  fault(
    'next-place-is-asked-when-the-first-cannot-be-read',
    MATCH,
    [
      'yield* firstExisting(storage, ...resolvePathCandidates(storage).rtk.historyDb);',
      'yield* Effect.gen(function* () {\n      for (const place of resolvePathCandidates(storage).rtk.historyDb) {\n        const isRead = yield* Effect.acquireUseRelease(\n          storage.openDatabase(place),\n          (db) => db.all(RTK_COMMANDS_SQL),\n          (db) => db.close,\n        ).pipe(Effect.match({ onFailure: () => false, onSuccess: () => true }));\n        if (isRead) {\n          return place;\n        }\n      }\n      return yield* firstExisting(storage, ...resolvePathCandidates(storage).rtk.historyDb);\n    });',
    ],
    {
      invariants: [
        'database-at-another-place',
        'savings-that-change-in-part',
        'source-states',
        'what-was-left-out-is-said',
      ],
      parity: { 'parity.result': ['damaged', 'foreign', 'short of a column'], 'parity.stored': since('damaged') },
    },
  ),
  fault(
    'command-without-a-date-is-said-to-be-malformed',
    MATCH,
    [
      'const candidate = bestCandidateForCommand(command, candidates);',
      'if (commandTime(command.timestamp) === null) {\n              rejectedMetricRecords++;\n              continue;\n            }\n            const candidate = bestCandidateForCommand(command, candidates);',
    ],
    { invariants: ['source-states', 'what-was-left-out-is-said'], parity: { 'parity.result': ['elsewhere'] } },
  ),
  fault(
    'refused-count-of-no-session-is-not-said',
    MATCH,
    [
      'if (!(saved.ok && input.ok && output.ok)) {',
      'if (!bestCandidateForCommand(command, candidates)) {\n              continue;\n            }\n            if (!(saved.ok && input.ok && output.ok)) {',
    ],
    {
      invariants: ['source-states', 'what-was-left-out-is-said'],
      parity: { 'parity.result': ['back', 'codex alone', 'enable', 'resumed', 'served'] },
    },
  ),
  fault(
    'table-shows-no-savings',
    'apps/cli/src/render/table.ts',
    ['  if (!(r.rtkSavedTokens && r.rtkInputTokens)) {', '  if (r.rtkSavedTokens !== -1) {'],
    { invariants: ['savings-as-they-are-printed'], parity: { 'parity.result': ['served'] } },
  ),
  fault(
    'csv-tells-no-savings',
    'packages/report-core/src/csv.ts',
    ['value: (row) => row.rtkSavedTokens }', 'value: () => null }'],
    { invariants: ['savings-as-they-are-printed'], parity: { 'parity.result': ['served'] } },
  ),
  fault(
    'new-savings-change-no-report',
    STORE,
    [
      "projectionChanged ||= active && classification !== 'unchanged'",
      "projectionChanged ||= active && classification === 'inserted'",
    ],
    {
      invariants: ['database-at-another-place', 'savings-that-change-in-part'],
      parity: {
        'parity.result': ['elsewhere', 'other number', 'other tokens'],
        'parity.stored': since('other tokens'),
      },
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
      parity: {
        'parity.result': [
          'back',
          'codex alone',
          'enable',
          'let go',
          'open',
          'other number',
          'other tokens',
          'resumed',
          'unchanged',
        ],
      },
    },
  ),
];
