import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';
import fs from 'node:fs';
import path from 'node:path';
import { isRecord } from '@ai-usage/report-core/datasets';
import { Effect } from 'effect';
import { withUsageStoreBackupSource } from './connections';
import { UsageStoreError, usageStoreError, usageStoreReadError } from './errors';
import { type MigrationChange, USAGE_STORE_SCHEMA_VERSION } from './migration';
import { createTrackedSqliteDatabase, type RawSqliteDatabase, type SqliteDatabase } from './sqlite-database';

// Store backups (ADR 0094). A copy is written with `VACUUM INTO`, which reads the source in one read
// transaction: it is consistent on a live WAL store and never writes the source. It is written to a partial
// file beside the name it will take, both created empty and owner-only first, so it is private from its
// first byte, and is renamed onto that name once it was synced and verified. Its manifest is the commit
// marker: it is written last, and a failure removes everything this attempt created, so no manifest ever
// stands beside a bad copy. The manifest holds no path.

const PRIVATE_DIRECTORY_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;
// biome-ignore lint/suspicious/noBitwiseOperators: Node file-open flags are a documented bitmask API.
const CREATE_NEW_FILE_FLAGS = fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY;
const ATTACHED_COPY_SCHEMA = 'usage_store_backup_copy';
const DIGEST_CHUNK_BYTES = 1024 * 1024;
const TIMESTAMP_SEPARATORS = /[-:.]/g;
const SHA256_HEX = /^[0-9a-f]{64}$/;

// Repeated failing starts (ADR 0094, decision 7): at this many pre-migration snapshots of the same
// migration within the window, the open takes no further copy and fails instead.
const PRE_MIGRATION_SNAPSHOT_LIMIT = 3;
const PRE_MIGRATION_SNAPSHOT_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_SNAPSHOT_DIRECTORY_ENTRIES = 10_000;
const MAX_MANIFEST_BYTES = 4096;
const MAX_SNAPSHOT_NAME_ATTEMPTS = 1000;
// The writer's own busy timeout: a WAL reader waits only on rare checkpoint or recovery locks.
const SNAPSHOT_SOURCE_BUSY_TIMEOUT_MS = 5000;
const PRE_MIGRATION_MANIFEST_NAME = /^usage-store-\d{8}T\d{9}Z-schema\d+-pre-migration\.json$/;
const PRE_MIGRATION_PARTIAL_NAME = /^(usage-store-\d{8}T\d{9}Z-schema\d+-pre-migration)\.([0-9a-f]{16})\.partial$/;
const STORE_KEY_LENGTH = 16;

export interface UsageStoreBackupManifest {
  readonly bytes: number;
  readonly createdAt: string;
  readonly kind: 'manual' | 'pre-migration';
  /** Which migration followed the snapshot (see `migrationDigestOf`); pre-migration snapshots only. */
  readonly migrationDigest?: string;
  readonly sha256: string;
  readonly sourceSchemaVersion: number;
  /** The schema the migration that followed the snapshot installs; pre-migration snapshots only. */
  readonly targetSchemaVersion?: number;
}

export interface UsageStoreBackupResult {
  /** Base name of the copy; its manifest has the same name with `.json` instead of `.sqlite`. */
  readonly file: string;
  readonly manifest: UsageStoreBackupManifest;
}

interface BackupUsageStoreInput {
  readonly dbPath: string;
  /** Absent: created owner-only. Present: a real directory owned by the current user and owner-only. */
  readonly directory: string;
  readonly kind: 'manual';
  /** Creation time recorded in the manifest and the file name. Defaults to the current time. */
  readonly now?: Date;
}

/** The destination cannot hold a private backup; the manual backup reports it as `invalid-input`. */
class BackupDestinationError extends Error {
  override readonly name = 'BackupDestinationError';
}

/** A pre-migration snapshot that could not be taken; the writer open reports it as `migration-failure`. */
export class UsageStoreSnapshotError extends Error {
  override readonly name = 'UsageStoreSnapshotError';

  constructor(cause: unknown) {
    super(`The pre-migration snapshot failed: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
}

const isCurrentUser = (stat: Stats): boolean => {
  const currentUserId = typeof process.getuid === 'function' ? process.getuid() : undefined;
  return currentUserId === undefined || stat.uid === currentUserId;
};

const isOwnerOnlyDirectory = (stat: Stats): boolean => stat.mode % 0o1_0000 === PRIVATE_DIRECTORY_MODE;

const isRealDirectory = (stat: Stats): boolean => stat.isDirectory() && !stat.isSymbolicLink();

const syncPath = (target: string): void => {
  const descriptor = fs.openSync(target, 'r');
  try {
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
};

// Windows cannot open a directory for fsync; there the files' own syncs are all that is available.
const syncDirectory = (directory: string): void => {
  if (process.platform !== 'win32') {
    syncPath(directory);
  }
};

// A directory's entry lives in its parent, so the parent of every directory created for a backup is synced:
// a power loss must not drop the directory that holds a committed copy. `mkdirSync` with `recursive` returns
// the first directory it created; every one from there down to `directory` is new.
const syncParentsOfCreatedDirectories = (firstCreated: string, directory: string): void => {
  const first = path.resolve(firstCreated);
  for (let created = path.resolve(directory); ; created = path.dirname(created)) {
    const parent = path.dirname(created);
    syncDirectory(parent);
    if (created === first || parent === created) {
      return;
    }
  }
};

const isAlreadyExists = (cause: unknown): boolean => isRecord(cause) && cause.code === 'EEXIST';

const openNewPrivateFile = (target: string): number => {
  try {
    return fs.openSync(target, CREATE_NEW_FILE_FLAGS, PRIVATE_FILE_MODE);
  } catch (cause) {
    if (isAlreadyExists(cause)) {
      throw new BackupDestinationError(`A backup file of the same name already exists: ${path.basename(target)}`);
    }
    throw cause;
  }
};

/** Creates an empty owner-only file; false when the name is taken. */
const createdNewPrivateFile = (target: string): boolean => {
  try {
    fs.closeSync(fs.openSync(target, CREATE_NEW_FILE_FLAGS, PRIVATE_FILE_MODE));
    return true;
  } catch (cause) {
    if (isAlreadyExists(cause)) {
      return false;
    }
    throw cause;
  }
};

const readUserVersion = (db: SqliteDatabase, schema: string): number => {
  const record = db.query(`PRAGMA ${schema}.user_version`).get() as { user_version?: unknown } | null;
  const version = record?.user_version;
  if (!(typeof version === 'number' && Number.isSafeInteger(version) && version >= 0)) {
    throw new Error('SQLite returned an invalid user_version.');
  }
  return version;
};

// The copy is verified as a database of its own, attached read-side to the same connection: the check
// must answer `ok`, and its schema version must be the source's.
const verifyCopy = (
  db: SqliteDatabase,
  copyPath: string,
  verification: 'integrity_check' | 'quick_check',
  sourceSchemaVersion: number,
): void => {
  db.query(`ATTACH DATABASE ? AS ${ATTACHED_COPY_SCHEMA}`).run(copyPath);
  try {
    const results = db.query(`PRAGMA ${ATTACHED_COPY_SCHEMA}.${verification}`).all() as Record<string, unknown>[];
    const verdicts = results.map((result) => Object.values(result)[0]);
    if (!(verdicts.length === 1 && verdicts[0] === 'ok')) {
      throw new Error(`The backup copy failed its ${verification}.`);
    }
    if (readUserVersion(db, ATTACHED_COPY_SCHEMA) !== sourceSchemaVersion) {
      throw new Error('The backup copy does not carry the schema version of its source.');
    }
  } finally {
    db.exec(`DETACH DATABASE ${ATTACHED_COPY_SCHEMA}`);
  }
};

const digestFile = (target: string): { readonly bytes: number; readonly sha256: string } => {
  const hash = createHash('sha256');
  const buffer = Buffer.alloc(DIGEST_CHUNK_BYTES);
  const descriptor = fs.openSync(target, 'r');
  let bytes = 0;
  try {
    for (;;) {
      const read = fs.readSync(descriptor, buffer, 0, buffer.length, null);
      if (read === 0) {
        break;
      }
      hash.update(buffer.subarray(0, read));
      bytes += read;
    }
  } finally {
    fs.closeSync(descriptor);
  }
  return { bytes, sha256: hash.digest('hex') };
};

const writeManifestFile = (descriptor: number, manifest: UsageStoreBackupManifest): void => {
  try {
    fs.writeSync(descriptor, `${JSON.stringify(manifest, null, 2)}\n`);
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
};

// Removes what a failed attempt created, the manifest before the copy. A cleanup failure is reported with
// the original failure instead of hiding either.
const removeFailedBackup = (created: readonly string[], cause: unknown): never => {
  const cleanupFailures: unknown[] = [];
  for (const target of created) {
    try {
      fs.rmSync(target, { force: true });
    } catch (cleanupFailure) {
      cleanupFailures.push(cleanupFailure);
    }
  }
  if (cleanupFailures.length > 0) {
    throw new AggregateError([cause, ...cleanupFailures], 'A failed store backup could not be removed.');
  }
  throw cause;
};

interface VerifiedCopyOptions {
  readonly directory: string;
  readonly kind: UsageStoreBackupManifest['kind'];
  /** Pre-migration snapshots only, with `targetSchemaVersion`. */
  readonly migration?: { readonly digest: string; readonly targetSchemaVersion: number };
  readonly now: Date;
  /** Names the store in a partial copy's file name; see `storeKeyOf`. */
  readonly storeKey: string;
  readonly verification: 'integrity_check' | 'quick_check';
}

// The partial copy of a store is named after it, so the next snapshot of the same store can tell its own
// leftovers from another store's in a shared directory. A hash prefix of the file name: no path is written.
const storeKeyOf = (dbPath: string): string =>
  createHash('sha256').update(path.basename(dbPath)).digest('hex').slice(0, STORE_KEY_LENGTH);

// Reserves the copy's name, the one its time gives, with an empty owner-only file and returns that time; only
// this attempt's verified copy is later renamed onto it. A manual backup never takes another name: an
// existing one is refused. A snapshot moves to the next free millisecond instead, so two stores sharing a
// directory, or a frozen clock, never fail a migration over a name; its manifest name must be free too, since
// that is written later and never overwritten.
const createCopyFile = (
  options: VerifiedCopyOptions,
  sourceSchemaVersion: number,
): { readonly createdAt: string; readonly stem: string } => {
  const attempts = options.kind === 'manual' ? 1 : MAX_SNAPSHOT_NAME_ATTEMPTS;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const createdAt = new Date(options.now.getTime() + attempt).toISOString();
    const stem = `usage-store-${createdAt.replace(TIMESTAMP_SEPARATORS, '')}-schema${sourceSchemaVersion}-${options.kind}`;
    const manifestFree =
      options.kind === 'manual' ||
      fs.lstatSync(path.join(options.directory, `${stem}.json`), { throwIfNoEntry: false }) === undefined;
    if (manifestFree && createdNewPrivateFile(path.join(options.directory, `${stem}.sqlite`))) {
      return { createdAt, stem };
    }
  }
  throw new BackupDestinationError('A backup file of the same name already exists.');
};

const writeVerifiedCopy = (db: SqliteDatabase, options: VerifiedCopyOptions): UsageStoreBackupResult => {
  const sourceSchemaVersion = readUserVersion(db, 'main');
  const { createdAt, stem } = createCopyFile(options, sourceSchemaVersion);
  const file = `${stem}.sqlite`;
  const copyPath = path.join(options.directory, file);
  const partialPath = path.join(options.directory, `${stem}.${options.storeKey}.partial`);
  const manifestPath = path.join(options.directory, `${stem}.json`);
  const created = [copyPath];
  try {
    fs.closeSync(openNewPrivateFile(partialPath));
    created.unshift(partialPath);
    // A start killed from here to the rename leaves a partial file and the empty file that reserves the copy's
    // name, never a complete-looking copy without its manifest.
    db.query('VACUUM INTO ?').run(partialPath);
    syncPath(partialPath);
    verifyCopy(db, partialPath, options.verification, sourceSchemaVersion);
    const digest = digestFile(partialPath);
    fs.renameSync(partialPath, copyPath);
    syncDirectory(options.directory);
    const manifest: UsageStoreBackupManifest = {
      kind: options.kind,
      createdAt,
      sourceSchemaVersion,
      ...(options.migration === undefined
        ? {}
        : {
            migrationDigest: options.migration.digest,
            targetSchemaVersion: options.migration.targetSchemaVersion,
          }),
      ...digest,
    };
    const manifestDescriptor = openNewPrivateFile(manifestPath);
    created.unshift(manifestPath);
    writeManifestFile(manifestDescriptor, manifest);
    syncDirectory(options.directory);
    return { file, manifest };
  } catch (cause) {
    return removeFailedBackup(created, cause);
  }
};

const prepareManualBackupDirectory = (directory: string): void => {
  const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (stat === undefined) {
    const firstCreated = fs.mkdirSync(directory, { mode: PRIVATE_DIRECTORY_MODE, recursive: true });
    if (process.platform !== 'win32') {
      fs.chmodSync(directory, PRIVATE_DIRECTORY_MODE);
    }
    if (firstCreated !== undefined) {
      syncParentsOfCreatedDirectories(firstCreated, directory);
    }
    return;
  }
  if (!isRealDirectory(stat)) {
    throw new BackupDestinationError('The backup destination is not a directory.');
  }
  if (process.platform !== 'win32' && !(isCurrentUser(stat) && isOwnerOnlyDirectory(stat))) {
    throw new BackupDestinationError('The backup destination must be owned by the current user and owner-only.');
  }
};

const nodeFileSystemErrorCode = /^E[A-Z]+$/;

// File-system failures are storage failures whatever their message says: the read classifier matches words
// such as "locked" in a message, and a file-system message carries the path.
const backupFailure = (dbPath: string, cause: unknown): UsageStoreError => {
  if (cause instanceof UsageStoreError) {
    return cause;
  }
  if (cause instanceof BackupDestinationError) {
    return usageStoreError('backupUsageStore', dbPath, cause, 'invalid-input');
  }
  if (isRecord(cause) && typeof cause.code === 'string' && nodeFileSystemErrorCode.test(cause.code)) {
    return usageStoreError('backupUsageStore', dbPath, cause, 'storage-failure');
  }
  return usageStoreReadError('backupUsageStore', dbPath, cause);
};

/**
 * Takes a store backup into `directory` while the engine runs or is stopped. The source is opened read-only
 * at any schema version and the writer lease is never taken, so it cannot contend with a running engine.
 * The copy is checked with `PRAGMA integrity_check` before its manifest is written.
 */
export const backupUsageStore = (
  input: BackupUsageStoreInput,
): Effect.Effect<UsageStoreBackupResult, UsageStoreError> =>
  Effect.try({
    try: () => {
      if (fs.lstatSync(input.dbPath, { throwIfNoEntry: false }) === undefined) {
        throw usageStoreError('backupUsageStore', input.dbPath, 'Usage store does not exist', 'store-missing');
      }
      prepareManualBackupDirectory(input.directory);
    },
    catch: (cause) => backupFailure(input.dbPath, cause),
  }).pipe(
    Effect.flatMap(() =>
      withUsageStoreBackupSource(input.dbPath, (db) =>
        Effect.try({
          try: () =>
            writeVerifiedCopy(db, {
              directory: input.directory,
              kind: input.kind,
              now: input.now ?? new Date(),
              storeKey: storeKeyOf(input.dbPath),
              verification: 'integrity_check',
            }),
          catch: (cause) => backupFailure(input.dbPath, cause),
        }),
      ),
    ),
  );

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
      syncParentsOfCreatedDirectories(directory, directory);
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
