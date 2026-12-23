import type { JsonValue } from '../digest';
import { storeRefusedVersions } from '../scenarios/store-refused-versions';
import type { Mutation } from './mutation';

const CONNECTIONS = 'packages/usage-store/src/connections.ts';
const MIGRATION = 'packages/usage-store/src/migration.ts';

/** There is a store where there was none to be read, and it stays until another action has the store looked at. */
const READ_AFTER_THE_DAMAGED = ['older', 'newer'].flatMap((store) =>
  ['delegations', 'feed', 'pages', 'report'].map((reader) => `${store}-${reader}`),
);

export const REFUSED_STORE_MUTATIONS: readonly Mutation[] = [
  {
    fault: {
      file: CONNECTIONS,
      from: 'if (schemaVersion.user_version > USAGE_STORE_SCHEMA_VERSION) {',
      kind: 'source',
      to: 'if (schemaVersion.user_version > USAGE_STORE_SCHEMA_VERSION + 1) {',
    },
    id: 'reader-takes-a-later-version-for-its-own',
    invariants: ['commands'],
    parity: { 'parity.result': ['newer-feed', 'newer-report'] },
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
    parity: { 'parity.result': ['newer-writer'], 'parity.stored': ['newer-writer'] },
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
    invariants: ['endings', 'writers'],
    parity: { 'parity.result': ['damaged-writer'], 'parity.stored': ['damaged-writer', ...READ_AFTER_THE_DAMAGED] },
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
