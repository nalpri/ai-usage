import { collectionOpencodeHistories } from '../scenarios/collection-opencode-histories';
import { commanding } from './commanding';
import type { Mutation } from './mutation';

const COLLECTOR = 'packages/local-collectors/src/collectors/opencode.ts';
const FACTS = 'packages/local-machine/src/opencode-session-facts.ts';
const FINGERPRINT = 'packages/local-collectors/src/collector-cache.ts';
const READER = 'packages/local-machine/src/local-history.ts';
const SCHEMA = 'packages/local-machine/src/opencode-schema.ts';

/** Every action from which on the store holds Sessions of OpenCode. What is stored wrong stays wrong. */
const STORED = [
  'closed',
  'unchanged',
  'locked',
  'open',
  'emptied',
  'gone',
  'back',
  'disable',
  'disabled',
  'enable',
  'resumed',
  'served',
];
const since = (action: string): readonly string[] => STORED.slice(STORED.indexOf(action));
/** Every action that reads a database of OpenCode, and says what it found. */
const READ = ['closed', 'unchanged', 'locked', 'open', 'back', 'enable', 'resumed', 'served'];

export const OPENCODE_MUTATIONS: readonly Mutation[] = [
  {
    fault: {
      file: SCHEMA,
      from: "if (tables.has('session_v2') && ",
      kind: 'source',
      to: "if (kinds.length < 0 && tables.has('session_v2') && ",
    },
    id: 'later-layout-is-not-read',
    invariants: [
      'engine-that-serves',
      'later-layout',
      'log-of-a-killed-opencode',
      'migrated-database',
      'served-sessions',
      'session-in-both-databases',
      'source-states',
      'what-was-left-out-is-said',
      'who-and-where',
    ],
    parity: {
      'parity.result': ['closed', 'unchanged', 'locked', 'open', 'emptied', 'back', 'enable', 'resumed', 'served'],
      'parity.stored': STORED,
    },
    scenario: collectionOpencodeHistories,
  },
  {
    fault: {
      file: SCHEMA,
      from: 'if (claimedByEarlierSchemas.has(messageId)) {',
      kind: 'source',
      to: 'if (claimedByEarlierSchemas.size < 0) {',
    },
    id: 'migrated-call-counts-twice',
    invariants: ['migrated-database'],
    parity: { 'parity.result': ['served'], 'parity.stored': STORED },
    scenario: collectionOpencodeHistories,
  },
  {
    fault: { file: COLLECTOR, from: 'rows: [...liveRows, ...stableRows],', kind: 'source', to: 'rows: [...liveRows],' },
    id: 'second-database-is-left-out',
    invariants: [
      'engine-that-serves',
      'later-layout',
      'log-of-a-killed-opencode',
      'served-sessions',
      'session-in-both-databases',
      'source-states',
      'who-and-where',
    ],
    parity: { 'parity.result': READ, 'parity.stored': STORED },
    scenario: collectionOpencodeHistories,
  },
  {
    fault: {
      file: COLLECTOR,
      from: 'if (sessionId && seen.has(sessionId)) {',
      kind: 'source',
      to: 'if (sessionId && seen.size < 0) {',
    },
    id: 'session-in-both-databases-comes-twice',
    invariants: ['session-in-both-databases', 'source-states', 'unchanged-histories-write-nothing'],
    parity: { 'parity.result': ['closed', 'unchanged', 'open'], 'parity.stored': STORED },
    scenario: collectionOpencodeHistories,
  },
  {
    fault: { file: FACTS, from: "new Set(['claude-agent'])", kind: 'source', to: 'new Set([])' },
    id: 'handed-over-work-counts',
    invariants: [
      'engine-that-serves',
      'served-sessions',
      'session-handed-over-later',
      'source-states',
      'who-and-where',
      'work-that-claude-code-tells',
    ],
    parity: {
      'parity.result': ['closed', 'unchanged', 'open', 'back', 'enable', 'resumed', 'served'],
      'parity.stored': STORED,
    },
    scenario: collectionOpencodeHistories,
  },
  {
    fault: { file: COLLECTOR, from: 'retiredSourceSessionIds.push(sid);', kind: 'source', to: '' },
    id: 'session-handed-over-later-stays',
    invariants: ['engine-that-serves', 'served-sessions', 'session-handed-over-later'],
    parity: { 'parity.result': ['back', 'served'], 'parity.stored': since('back') },
    scenario: collectionOpencodeHistories,
  },
  {
    fault: {
      file: COLLECTOR,
      from: "(type != 'compaction' OR (",
      kind: 'source',
      to: "(type != 'compaction' AND (",
    },
    id: 'summary-of-opencode-is-not-counted',
    invariants: ['later-layout'],
    parity: { 'parity.result': ['served'], 'parity.stored': STORED },
    scenario: collectionOpencodeHistories,
  },
  {
    // The database is taken for one that nobody writes to.
    fault: {
      file: READER,
      from: 'new Database(dbPath, { readonly: true });',
      kind: 'source',
      to: "new Database('file:' + dbPath + '?immutable=1', 0x41);",
    },
    id: 'log-of-opencode-is-not-read',
    invariants: [
      'engine-that-serves',
      'log-of-a-killed-opencode',
      'log-of-a-running-opencode',
      'public-files',
      'served-sessions',
      'session-in-both-databases',
      'source-states',
      'what-was-left-out-is-said',
    ],
    parity: {
      'parity.files': ['closed', 'open', 'emptied', 'served'],
      'parity.result': ['locked', 'open', 'emptied', 'served'],
      'parity.stored': since('locked'),
    },
    scenario: collectionOpencodeHistories,
  },
  {
    // Its last reader copies the log into the database and takes it away, as SQLite does for whoever may write.
    fault: {
      file: READER,
      from: 'new Database(dbPath, { readonly: true });',
      kind: 'source',
      to: 'new Database(dbPath, { readwrite: true });',
    },
    id: 'reader-changes-the-database-of-opencode',
    invariants: ['public-files'],
    parity: { 'parity.files': ['closed', 'open'] },
    scenario: collectionOpencodeHistories,
  },
  {
    fault: {
      file: READER,
      from: "db.exec('PRAGMA cache_size = -65536');",
      kind: 'source',
      to: "db.exec('PRAGMA cache_size = -65536'); if (dbPath.includes('opencode')) { const writer = new Database(dbPath); try { writer.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } finally { writer.close(); } }",
    },
    id: 'reader-empties-the-log-of-opencode',
    invariants: [
      'engine-that-serves',
      'locked-database-is-read-later',
      'log-of-a-killed-opencode',
      'log-of-a-running-opencode',
      'public-files',
      'served-sessions',
      'session-in-both-databases',
      'source-states',
      'what-was-left-out-is-said',
    ],
    parity: {
      'parity.files': ['open', 'served'],
      'parity.result': ['open', 'emptied', 'gone', 'served'],
      'parity.stored': since('open'),
    },
    scenario: collectionOpencodeHistories,
  },
  {
    fault: {
      file: FINGERPRINT,
      from: 'Effect.map((metadata) => (metadata?.size === 0 ? null : metadata)),',
      kind: 'source',
      to: 'Effect.map(() => null),',
    },
    id: 'growing-log-is-no-change',
    invariants: [
      'engine-that-serves',
      'log-of-a-killed-opencode',
      'public-files',
      'served-sessions',
      'session-in-both-databases',
      'source-states',
      'what-was-left-out-is-said',
    ],
    parity: {
      'parity.files': ['open'],
      'parity.result': ['locked', 'open', 'served'],
      'parity.stored': since('locked'),
    },
    scenario: collectionOpencodeHistories,
  },
  {
    fault: {
      file: COLLECTOR,
      from: "message: 'Failed to read OpenCode live database',\n          }),\n        );",
      kind: 'source',
      to: "message: 'Failed to read OpenCode live database',\n          }),\n        );\n        warnings.pop();",
    },
    id: 'database-that-cannot-be-read-is-not-said',
    invariants: ['what-was-left-out-is-said'],
    parity: { 'parity.result': ['locked', 'emptied'] },
    scenario: collectionOpencodeHistories,
  },
  {
    fault: {
      file: COLLECTOR,
      from: 'reject(row.session_id);\n              continue;\n            }\n            tokenRows++;',
      kind: 'source',
      to: 'continue;\n            }\n            tokenRows++;',
    },
    id: 'refused-call-is-not-said',
    invariants: ['what-was-left-out-is-said'],
    parity: { 'parity.result': ['closed', 'unchanged', 'open'] },
    scenario: collectionOpencodeHistories,
  },
  {
    fault: {
      file: COLLECTOR,
      from: 'if (unrecognizedWarning) {',
      kind: 'source',
      to: 'if (unrecognizedWarning === undefined) {',
    },
    id: 'unknown-record-is-not-said',
    invariants: ['source-states', 'what-was-left-out-is-said'],
    parity: { 'parity.result': READ },
    scenario: collectionOpencodeHistories,
  },
  {
    fault: { file: COLLECTOR, from: 'turns: turnCount.get(sid) || 0,', kind: 'source', to: 'turns: 0,' },
    id: 'question-is-not-counted',
    invariants: ['first-layout', 'later-layout', 'migrated-database', 'work-that-claude-code-tells'],
    parity: { 'parity.result': ['served'], 'parity.stored': STORED },
    scenario: collectionOpencodeHistories,
  },
  {
    fault: {
      file: COLLECTOR,
      from: 'const repository = readLocalGitRepository(directory || null);',
      kind: 'source',
      to: 'const repository = null;',
    },
    id: 'repository-of-a-session-is-not-told',
    invariants: ['who-and-where'],
    parity: { 'parity.result': ['served'], 'parity.stored': STORED },
    scenario: collectionOpencodeHistories,
  },
  {
    // As if what is not found were gone for good.
    fault: {
      file: COLLECTOR,
      from: 'retiredSourceSessionIds: [...retired].filter(',
      kind: 'source',
      to: "retiredSourceSessionIds: [...retired, 'ses_gonelater'].filter(",
    },
    id: 'session-that-is-not-found-is-retired',
    invariants: ['engine-that-serves', 'served-sessions', 'session-no-longer-there'],
    parity: { 'parity.result': ['locked', 'emptied', 'gone', 'served'], 'parity.stored': since('locked') },
    scenario: collectionOpencodeHistories,
  },
  {
    fault: { action: 'disable', change: (action) => commanding(action, { enabled: true }), kind: 'confusion' },
    id: 'disabled-databases-are-read',
    invariants: ['new-while-disabled', 'public-files', 'served-sessions', 'source-states', 'what-was-left-out-is-said'],
    parity: {
      'parity.files': ['disable', 'enable'],
      'parity.result': ['disable', 'disabled', 'enable'],
      'parity.stored': ['disabled', 'enable', 'resumed', 'served'],
    },
    scenario: collectionOpencodeHistories,
  },
  {
    fault: {
      file: COLLECTOR,
      from: "return cost > 0 ? 'OpenAI API' : 'Codex sub (OC)';",
      kind: 'source',
      to: "return 'OpenAI API';",
    },
    id: 'subscription-reads-as-paid-by-the-call',
    invariants: ['who-and-where'],
    parity: { 'parity.result': ['served'], 'parity.stored': STORED },
    scenario: collectionOpencodeHistories,
  },
];
