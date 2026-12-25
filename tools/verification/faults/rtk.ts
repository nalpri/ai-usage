import { collectionRtkSavings } from '../scenarios/collection-rtk-savings';
import type { Mutation } from './mutation';

const MATCH = 'packages/local-collectors/src/rtk-enrichment.ts';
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
  fault('command-that-saved-nothing-counts', MATCH, [' WHERE saved_tokens > 0', ' WHERE saved_tokens >= 0'], {
    invariants: [
      'commands-of-a-session',
      'database-at-another-place',
      'engine-that-serves',
      'savings-as-they-are-printed',
      'savings-that-change-in-part',
    ],
    parity: { 'parity.result': ['served'], 'parity.stored': STORED },
  }),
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
    'sum-that-is-too-large-is-not-said',
    MATCH,
    ['nextCommands.ok)) {\n              rejectedMetricRecords++;', 'nextCommands.ok)) {'],
    { invariants: ['source-states', 'what-was-left-out-is-said'], parity: { 'parity.result': ['other number'] } },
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
        'unchanged-histories-write-nothing',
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
      parity: { 'parity.result': ['enable', 'first', 'resumed', 'served', 'unchanged'], 'parity.stored': STORED },
    },
  ),
  fault(
    'another-output-makes-the-same-savings',
    STORED_SAVINGS,
    [
      'existing.content_hash === contentHash',
      "['rtkCommandCount', 'rtkInputTokens', 'rtkSavedTokens'].every((key) => JSON.parse(existing.payload_json)[key] === contribution[key])",
    ],
    {
      invariants: ['savings-that-change-in-part'],
      parity: { 'parity.result': ['served'], 'parity.stored': since('let go') },
    },
  ),
  fault(
    'another-input-is-stored-and-not-told',
    STORED_SAVINGS,
    [
      "return 'updated';",
      "return JSON.parse(existing.payload_json).rtkInputTokens === contribution.rtkInputTokens ? 'updated' : 'unchanged';",
    ],
    {
      invariants: ['database-at-another-place', 'savings-that-change-in-part'],
      parity: { 'parity.result': ['elsewhere'], 'parity.stored': since('elsewhere') },
    },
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
    'date-without-a-zone-is-none',
    MATCH,
    [
      'new Date(timestamp).getTime()',
      "new Date(timestamp.length === '2026-07-15 10:15:00'.length ? '' : timestamp).getTime()",
    ],
    { invariants: ['dates-as-they-are-written'], parity: { 'parity.result': ['served'], 'parity.stored': STORED } },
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
      parity: {
        'parity.result': [
          'back',
          'codex alone',
          'elsewhere',
          'enable',
          'first',
          'let go',
          'open',
          'other number',
          'other tokens',
          'resumed',
          'served',
          'unchanged',
        ],
        'parity.stored': STORED,
      },
    },
  ),
  fault(
    'damaged-database-is-read-as-far-as-it-goes',
    MATCH,
    [
      'yield* db.all<RtkCommandRow>(RTK_COMMANDS_SQL)',
      '(yield* db.all<RtkCommandRow>(RTK_COMMANDS_SQL.concat(" LIMIT 1")).pipe(Effect.andThen(Effect.forEach(Array.from({ length: 2000 }, (_, id) => id), (id) =>\n            db.all<RtkCommandRow>(RTK_COMMANDS_SQL.concat(" AND rowid = ", String(id))).pipe(Effect.orElseSucceed(() => [])),\n          )))).flat()',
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
      parity: { 'parity.result': ['damaged'], 'parity.stored': since('damaged') },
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
      invariants: ['database-at-another-place', 'source-states', 'what-was-left-out-is-said'],
      parity: { 'parity.result': ['damaged', 'foreign', 'short of a column'], 'parity.stored': since('damaged') },
    },
  ),
  fault(
    'same-savings-advance-the-generation',
    STORE,
    ["projectionChanged ||= active && classification !== 'unchanged'", 'projectionChanged ||= active'],
    {
      invariants: ['unchanged-histories-write-nothing'],
      parity: { 'parity.result': ['resumed', 'unchanged'], 'parity.stored': since('unchanged') },
    },
  ),
];
