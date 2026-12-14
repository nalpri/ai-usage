import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isRecord } from '@ai-usage/report-core/datasets';
import {
  isCurrentUser,
  isRealDirectory,
  PRIVATE_DIRECTORY_MODE,
  readUserVersion,
  storeKeyOf,
  writeVerifiedCopy,
} from './backup-copy';
import { type MigrationChange, USAGE_STORE_SCHEMA_VERSION } from './migration';
import { syncParentsOfCreatedBackupDirectories } from './private-storage';
import { createTrackedSqliteDatabase, type RawSqliteDatabase, type SqliteDatabase } from './sqlite-database';

const SHA256_HEX = /^[0-9a-f]{64}$/;

// Repeated failing starts (ADR 0094, decision 7): at this many pre-migration snapshots of the same
// migration within the window, the open takes no further copy and fails instead.
const PRE_MIGRATION_SNAPSHOT_LIMIT = 3;
const PRE_MIGRATION_SNAPSHOT_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_SNAPSHOT_DIRECTORY_ENTRIES = 10_000;
const MAX_MANIFEST_BYTES = 4096;
// The writer's own busy timeout: a WAL reader waits only on rare checkpoint or recovery locks.
const SNAPSHOT_SOURCE_BUSY_TIMEOUT_MS = 5000;
const PRE_MIGRATION_MANIFEST_NAME = /^usage-store-\d{8}T\d{9}Z-schema\d+-pre-migration\.json$/;
const PRE_MIGRATION_PARTIAL_NAME = /^(usage-store-\d{8}T\d{9}Z-schema\d+-pre-migration)\.([0-9a-f]{16})\.partial$/;

/** A pre-migration snapshot that could not be taken; the writer open reports it as `migration-failure`. */
export class UsageStoreSnapshotError extends Error {
  override readonly name = 'UsageStoreSnapshotError';

  constructor(cause: unknown) {
    super(`The pre-migration snapshot failed: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
}

// `<store dir>/backups/` may already hold the operator's own backups with any mode: it must only be a real
// directory of the current user, and it is never chmodded. `pre-migration/` is the engine's and is kept 0700.
const preparePreMigrationDirectory = (dbPath: string): string => {
  const backups = path.join(path.dirname(dbPath), 'backups');
  const snapshots = path.join(backups, 'pre-migration');
  for (const [directory, owned] of [
    [backups, false],
    [snapshots, true],
  ] as const) {
    const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
    if (stat === undefined) {
      fs.mkdirSync(directory, { mode: PRIVATE_DIRECTORY_MODE });
      syncParentsOfCreatedBackupDirectories(directory, directory);
    } else if (!(isRealDirectory(stat) && isCurrentUser(stat))) {
      throw new Error(`The ${path.basename(directory)} directory beside the usage store is unsafe.`);
    }
    if (owned && process.platform !== 'win32') {
      fs.chmodSync(directory, PRIVATE_DIRECTORY_MODE);
    }
  }
  return snapshots;
};

// Two snapshots are of the same migration when the same store, in the same state, was about to be changed by
// the same steps. A failing start repeats all three; a migration that committed leaves the store in a new
// state, so a later code version's migration, even one under the same schema version, does not count as a
// repeat of an earlier one (ADR 0094, decision 7, names the one exception). The state is the schema, its
// version and the `migration.*` markers; the store is named by its file name, so two stores of one directory
// keep separate counts. Everything is hashed: the manifest still holds no path.
const migrationDigestOf = (
  source: SqliteDatabase,
  dbPath: string,
  sourceSchemaVersion: number,
  change: MigrationChange,
): string => {
  const schema = source.query('SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name').all() as {
    readonly name: unknown;
    readonly type: unknown;
  }[];
  const markers = schema.some((entry) => entry.type === 'table' && entry.name === 'usage_store_metadata')
    ? source.query("SELECT key, value FROM usage_store_metadata WHERE key LIKE 'migration.%' ORDER BY key").all()
    : [];
  return createHash('sha256')
    .update(
      JSON.stringify({
        markers,
        schema,
        sourceSchemaVersion,
        steps: change.steps,
        store: path.basename(dbPath),
        targetSchemaVersion: USAGE_STORE_SCHEMA_VERSION,
      }),
    )
    .digest('hex');
};

// A manifest this module wrote for a pre-migration snapshot, or null. Anything else in the directory, a
// manifest without a migration digest included, is not a snapshot this limit counts.
const readPreMigrationManifest = (
  target: string,
): { readonly createdAt: number; readonly migrationDigest: string } | null => {
  const stat = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > MAX_MANIFEST_BYTES) {
    return null;
  }
  let value: unknown;
  try {
    value = JSON.parse(fs.readFileSync(target, 'utf8')) as unknown;
  } catch {
    return null;
  }
  if (
    !isRecord(value) ||
    value.kind !== 'pre-migration' ||
    typeof value.migrationDigest !== 'string' ||
    !SHA256_HEX.test(value.migrationDigest) ||
    typeof value.createdAt !== 'string'
  ) {
    return null;
  }
  const createdAt = Date.parse(value.createdAt);
  return Number.isFinite(createdAt) ? { createdAt, migrationDigest: value.migrationDigest } : null;
};

const readSnapshotDirectory = (directory: string): readonly string[] => {
  const names = fs.readdirSync(directory);
  if (names.length > MAX_SNAPSHOT_DIRECTORY_ENTRIES) {
    throw new Error('The pre-migration snapshot directory holds too many entries to inspect.');
  }
  return names;
};

// A start killed while it copied leaves a partial copy and the empty file that reserved the copy's name; with
// no manifest, neither is a snapshot. The next snapshot of the same store removes them before it copies, so
// they never pile up (ADR 0094, decision 9). It runs inside that store's migration transaction, so no other
// attempt of the store can be writing them; another store's partial copies carry another key and stay. The
// reserved name goes first: a removal cut short then still leaves the partial copy that finds it again.
const removeAbandonedCopies = (directory: string, names: readonly string[], storeKey: string): void => {
  for (const name of names) {
    const match = PRE_MIGRATION_PARTIAL_NAME.exec(name);
    if (match?.[1] === undefined || match[2] !== storeKey) {
      continue;
    }
    const reserved = path.join(directory, `${match[1]}.sqlite`);
    const reservedStat = fs.lstatSync(reserved, { throwIfNoEntry: false });
    const manifestStat = fs.lstatSync(path.join(directory, `${match[1]}.json`), { throwIfNoEntry: false });
    if (reservedStat?.isFile() && reservedStat.size === 0 && manifestStat === undefined) {
      fs.rmSync(reserved);
    }
    fs.rmSync(path.join(directory, name), { force: true });
  }
};

const assertBelowSnapshotLimit = (
  directory: string,
  names: readonly string[],
  migrationDigest: string,
  now: Date,
): void => {
  const windowStart = now.getTime() - PRE_MIGRATION_SNAPSHOT_WINDOW_MS;
  let recent = 0;
  for (const name of names.filter((candidate) => PRE_MIGRATION_MANIFEST_NAME.test(candidate))) {
    const manifest = readPreMigrationManifest(path.join(directory, name));
    if (manifest !== null && manifest.migrationDigest === migrationDigest && manifest.createdAt > windowStart) {
      recent++;
    }
  }
  if (recent >= PRE_MIGRATION_SNAPSHOT_LIMIT) {
    throw new Error(
      `Pre-migration snapshot limit reached: ${recent} snapshots of this migration in the last 24 hours; inspect the store before starting again.`,
    );
  }
};

// The snapshot runs inside the migration transaction, which `migrate()` holds synchronously, so its own
// read-only connection is opened synchronously too. `bun:sqlite` is resolved at call time, as every opener of
// this package does, never at module load; the writer open has already loaded it.
const openSnapshotSource = (dbPath: string): SqliteDatabase => {
  const { Database } = import.meta.require('bun:sqlite') as typeof import('bun:sqlite');
  const db = createTrackedSqliteDatabase(new Database(dbPath, { readonly: true }) as unknown as RawSqliteDatabase);
  try {
    db.exec(`PRAGMA busy_timeout = ${SNAPSHOT_SOURCE_BUSY_TIMEOUT_MS}`);
    return db;
  } catch (cause) {
    db.close(false);
    throw cause;
  }
};

/**
 * Package internal: the automatic snapshot the writer open takes before a migration changes an existing
 * store, under the writer lease. `migrate()` calls it after its steps and before its commit, with its write
 * transaction held; this reads the store through a read-only connection of its own, which sees only
 * committed data, so the copy is the store as it was before the migration. It goes to
 * `<store dir>/backups/pre-migration/`, verified with `PRAGMA quick_check`, and is never deleted by code; only
 * the partial copy of an attempt that was killed is.
 * Any failure, including the repeated-start limit, throws a `UsageStoreSnapshotError`.
 */
export const snapshotUsageStoreBeforeMigration = (dbPath: string, change: MigrationChange, now = new Date()): void => {
  try {
    const directory = preparePreMigrationDirectory(dbPath);
    const source = openSnapshotSource(dbPath);
    try {
      const digest = migrationDigestOf(source, dbPath, readUserVersion(source, 'main'), change);
      const storeKey = storeKeyOf(dbPath);
      const names = readSnapshotDirectory(directory);
      removeAbandonedCopies(directory, names, storeKey);
      assertBelowSnapshotLimit(directory, names, digest, now);
      writeVerifiedCopy(source, {
        directory,
        kind: 'pre-migration',
        migration: { digest, targetSchemaVersion: USAGE_STORE_SCHEMA_VERSION },
        now,
        storeKey,
        verification: 'quick_check',
      });
    } finally {
      source.close(false);
    }
  } catch (cause) {
    throw new UsageStoreSnapshotError(cause);
  }
};
