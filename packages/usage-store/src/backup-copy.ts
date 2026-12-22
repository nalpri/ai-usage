import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';
import fs from 'node:fs';
import path from 'node:path';
import { isRecord } from '@ai-usage/report-core/datasets';
import { syncDirectory, syncPath } from './private-storage';
import type { SqliteDatabase } from './sqlite-database';

// Store backups (ADR 0094). A copy is written with `VACUUM INTO`, which reads the source in one read
// transaction: it is consistent on a live WAL store and never writes the source. It is written to a partial
// file beside the name it will take, both created empty and owner-only first, so it is private from its
// first byte, and is renamed onto that name once it was synced and verified. Its manifest is the commit
// marker: it is written last, and a failure removes everything this attempt created, so no manifest ever
// stands beside a bad copy. The manifest holds no path.

export const PRIVATE_DIRECTORY_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;
// biome-ignore lint/suspicious/noBitwiseOperators: Node file-open flags are a documented bitmask API.
const CREATE_NEW_FILE_FLAGS = fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY;
const ATTACHED_COPY_SCHEMA = 'usage_store_backup_copy';
const DIGEST_CHUNK_BYTES = 1024 * 1024;
const TIMESTAMP_SEPARATORS = /[-:.]/g;
const MAX_SNAPSHOT_NAME_ATTEMPTS = 1000;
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

/** The destination cannot hold a private backup; the manual backup reports it as `invalid-input`. */
export class BackupDestinationError extends Error {
  override readonly name = 'BackupDestinationError';
}

export const isCurrentUser = (stat: Stats): boolean => {
  const currentUserId = typeof process.getuid === 'function' ? process.getuid() : undefined;
  return currentUserId === undefined || stat.uid === currentUserId;
};

export const isRealDirectory = (stat: Stats): boolean => stat.isDirectory() && !stat.isSymbolicLink();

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

export const readUserVersion = (db: SqliteDatabase, schema: string): number => {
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
export const storeKeyOf = (dbPath: string): string =>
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

export const writeVerifiedCopy = (db: SqliteDatabase, options: VerifiedCopyOptions): UsageStoreBackupResult => {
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
