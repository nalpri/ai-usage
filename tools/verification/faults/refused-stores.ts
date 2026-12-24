import type { JsonValue } from '../digest';
import { storeRefusedVersions } from '../scenarios/store-refused-versions';
import type { Mutation } from './mutation';

const CONNECTIONS = 'packages/usage-store/src/connections.ts';
const MIGRATION = 'packages/usage-store/src/migration.ts';

export const REFUSED_STORE_MUTATIONS: readonly Mutation[] = [
  {
    fault: {
      file: CONNECTIONS,
      from: 'if (schemaVersion.user_version > USAGE_STORE_SCHEMA_VERSION) {',
      kind: 'source',
      to: 'if (schemaVersion.user_version > USAGE_STORE_SCHEMA_VERSION + 1) {',
    },
    id: 'reader-takes-a-later-version-for-its-own',
    invariants: ['commands', 'endings'],
    parity: { 'parity.result': ['newer-delegations', 'newer-feed', 'newer-report'] },
    scenario: storeRefusedVersions,
  },
  {
    fault: {
      file: MIGRATION,
      from: 'if (schemaVersion.user_version > USAGE_STORE_SCHEMA_VERSION) {',
      kind: 'source',
      to: 'if (schemaVersion.user_version > USAGE_STORE_SCHEMA_VERSION + 1) {',
    },
    id: 'writer-lays-its-tables-in-a-later-version',
    invariants: ['endings', 'unsound-stores', 'writers'],
    parity: {
      'parity.calls': ['newer-writer'],
      'parity.result': ['newer-writer'],
      'parity.stored': ['newer-writer'],
    },
    scenario: storeRefusedVersions,
  },
  {
    // No row, no table and no version of it is another one afterwards.
    fault: {
      file: MIGRATION,
      from: 'if (schemaVersion.user_version > USAGE_STORE_SCHEMA_VERSION) {',
      kind: 'source',
      to: "if (schemaVersion.user_version > USAGE_STORE_SCHEMA_VERSION) {\n    db.exec('PRAGMA application_id = 321');",
    },
    id: 'writer-leaves-its-mark-in-a-later-version',
    invariants: ['writers'],
    parity: { 'parity.stored': ['newer-writer'] },
    scenario: storeRefusedVersions,
  },
  {
    fault: {
      file: CONNECTIONS,
      from: 'const db = createTrackedSqliteDatabase(new Database(dbPath) as unknown as RawSqliteDatabase);',
      kind: 'source',
      to: `if ((await Bun.file(dbPath).slice(0, 6).text()) !== 'SQLite') {
        await Bun.write(dbPath, '');
      }
      const db = createTrackedSqliteDatabase(new Database(dbPath) as unknown as RawSqliteDatabase);`,
    },
    id: 'writer-replaces-a-damaged-store',
    invariants: ['endings', 'unsound-stores', 'writers'],
    parity: {
      'parity.calls': ['damaged-writer'],
      'parity.result': ['damaged-writer'],
      'parity.stored': ['damaged-writer'],
    },
    scenario: storeRefusedVersions,
  },
  {
    // Whoever does that destroys the only copy, and says why it could not be read.
    fault: {
      file: CONNECTIONS,
      from: 'const db = createTrackedSqliteDatabase(new Database(dbPath) as unknown as RawSqliteDatabase);',
      kind: 'source',
      to: `if ((await Bun.file(dbPath).slice(0, 6).text()) === 'not a ') {
        await Bun.file(dbPath).delete();
        throw new Error('file is not a database');
      }
      const db = createTrackedSqliteDatabase(new Database(dbPath) as unknown as RawSqliteDatabase);`,
    },
    id: 'writer-removes-a-damaged-store',
    invariants: ['unsound-stores', 'writers'],
    parity: { 'parity.stored': ['damaged-writer'] },
    scenario: storeRefusedVersions,
  },
  {
    fault: {
      action: 'damaged-pages',
      change: (answer: JsonValue) =>
        JSON.parse(JSON.stringify(answer).replace('store-corrupt', 'no-store')) as JsonValue,
      kind: 'answer',
    },
    id: 'page-takes-a-damaged-store-for-none',
    invariants: ['pages'],
    parity: { 'parity.result': ['damaged-pages'] },
    scenario: storeRefusedVersions,
  },
];
