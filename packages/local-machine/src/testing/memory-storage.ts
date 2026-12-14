import path from 'node:path';
import { LocalHistoryError } from '@ai-usage/local-machine/errors';
import {
  HISTORY_FILE_MAX_BYTES,
  HISTORY_JSONL_MAX_BYTES,
  HISTORY_LINE_MAX_BYTES,
} from '@ai-usage/local-machine/history-budgets';
import {
  createBoundedLineEmitter,
  HistoryArchiveError,
  type LocalHistoryDatabase,
  type LocalHistoryDirEntry,
  type LocalHistoryFileMetadata,
  type LocalHistorySqlParameter,
  type LocalHistoryStorage,
  type LocalHistoryTextRange,
  streamHistoryArchive,
} from '@ai-usage/local-machine/local-history';
import { Effect } from 'effect';
import { createHistoryLineDecoder, READ_CHUNK_BYTES } from '../internal/history-line-decoder';

const databaseParameterKey = (parameter: LocalHistorySqlParameter): unknown => {
  if (typeof parameter === 'bigint') {
    return { type: 'bigint', value: parameter.toString() };
  }
  if (parameter instanceof Uint8Array) {
    return { type: 'bytes', value: [...parameter] };
  }
  return { type: typeof parameter, value: parameter };
};

const databaseStatementKey = (sql: string, parameters: readonly LocalHistorySqlParameter[]): string =>
  JSON.stringify([sql, parameters.map(databaseParameterKey)]);

const databaseParametersKey = (parameters: readonly LocalHistorySqlParameter[]): string =>
  JSON.stringify(parameters.map(databaseParameterKey));

export interface TestSqlMatcher {
  includes: readonly string[];
}

interface TestDatabaseRowsMatcher extends TestSqlMatcher {
  parametersKey: string;
  rows: Record<string, unknown>[];
}

const fixtureByteLength = (content: string | Uint8Array): number =>
  typeof content === 'string' ? Buffer.byteLength(content, 'utf8') : content.byteLength;

const missingFixture = (filePath: string) =>
  Object.assign(new Error(`Missing fixture: ${filePath}`), { code: 'ENOENT' });

export class TestMemoryStorage implements LocalHistoryStorage {
  readonly home: string;
  private readonly directories = new Map<string, Set<string>>();
  private readonly files = new Map<string, string | Uint8Array>();
  private readonly mtimes = new Map<string, number>();
  private readonly databases = new Map<string, Map<string, Record<string, unknown>[]>>();
  private readonly databaseRowsMatchers = new Map<string, TestDatabaseRowsMatcher[]>();
  /** A stable inode per fixture path, so a fixture removed and written again reads as a new file. */
  private readonly inodes = new Map<string, number>();
  private nextInode = 1;

  constructor(home = '/home/test') {
    this.home = home;
    this.directories.set(path.join(home, '.'), new Set());
  }

  /** Keep empty directories, including parents left behind when a fixture disappears. */
  createDirectory(relativePath: string) {
    this.ensureDirectory(path.join(this.home, relativePath, '.'));
  }

  private ensureDirectory(directory: string): Set<string> {
    const existing = this.directories.get(directory);
    if (existing) {
      return existing;
    }
    if (this.inodes.has(directory)) {
      throw new Error(`Fixture is not a directory: ${directory}`);
    }
    const parent = path.dirname(directory);
    if (parent !== directory) {
      this.ensureDirectory(parent).add(path.basename(directory));
    }
    const entries = new Set<string>();
    this.directories.set(directory, entries);
    return entries;
  }

  writeText(relativePath: string, content: string) {
    this.files.set(this.named(relativePath), content);
  }

  /** Remove a fixture, as a harness does when it compresses or moves a file after a scan listed it. */
  remove(relativePath: string) {
    const file = path.join(this.home, relativePath);
    if (!this.inodes.delete(file)) {
      return;
    }
    this.directories.get(path.dirname(file))?.delete(path.basename(file));
    this.files.delete(file);
    this.databases.delete(file);
    this.databaseRowsMatchers.delete(file);
    this.mtimes.delete(file);
  }

  /** Give a fixture file the modification time `readDir` reports for it; a file never given one reports 0. */
  setMtime(relativePath: string, mtimeMs: number) {
    this.mtimes.set(path.join(this.home, relativePath), mtimeMs);
  }

  /** A binary fixture, such as a zstd archive of newline-delimited text. */
  writeBytes(relativePath: string, bytes: Uint8Array) {
    this.files.set(this.named(relativePath), bytes);
  }

  /** The absolute path of a fixture, given an inode the first time it is written. */
  private named(relativePath: string): string {
    const filePath = path.join(this.home, relativePath);
    if (this.directories.has(filePath)) {
      throw new Error(`Fixture is a directory: ${filePath}`);
    }
    if (!this.inodes.has(filePath)) {
      this.ensureDirectory(path.dirname(filePath)).add(path.basename(filePath));
      this.inodes.set(filePath, this.nextInode++);
    }
    return filePath;
  }

  writeDatabaseRows(
    relativePath: string,
    sql: string | TestSqlMatcher,
    rows: Record<string, unknown>[],
    parameters: readonly LocalHistorySqlParameter[] = [],
  ) {
    const dbPath = this.named(relativePath);
    const database = this.databases.get(dbPath) ?? new Map<string, Record<string, unknown>[]>();
    this.databases.set(dbPath, database);
    if (typeof sql === 'string') {
      database.set(databaseStatementKey(sql, parameters), rows);
      return;
    }
    if (sql.includes.length === 0) {
      throw new Error('A database SQL matcher must contain at least one required fragment');
    }
    const matchers = this.databaseRowsMatchers.get(dbPath) ?? [];
    matchers.push({ includes: [...sql.includes], parametersKey: databaseParametersKey(parameters), rows });
    this.databaseRowsMatchers.set(dbPath, matchers);
  }

  exists(filePath: string) {
    return Effect.sync(() => this.inodes.has(filePath) || this.directories.has(path.join(filePath, '.')));
  }

  readText(filePath: string, maxBytes = HISTORY_FILE_MAX_BYTES) {
    return this.readFixtureText('readText', filePath, maxBytes);
  }

  readConfigText(filePath: string, maxBytes = HISTORY_FILE_MAX_BYTES) {
    return this.readFixtureText('readConfigText', filePath, maxBytes);
  }

  private readFixtureText(operation: string, filePath: string, maxBytes: number) {
    return Effect.try({
      try: () => {
        const content = this.storedFile(filePath, maxBytes);
        const bytes = typeof content === 'string' ? Buffer.from(content) : content;
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      },
      catch: (cause) => new LocalHistoryError({ operation, path: filePath, cause }),
    });
  }

  readLines(
    filePath: string,
    visit: (line: string) => void,
    limits: { maxBytes?: number; maxLineBytes?: number } = {},
  ) {
    const maxBytes = limits.maxBytes ?? HISTORY_JSONL_MAX_BYTES;
    const maxLineBytes = limits.maxLineBytes ?? HISTORY_LINE_MAX_BYTES;
    const readFailure = (cause: unknown) =>
      new LocalHistoryError({
        operation: cause instanceof HistoryArchiveError ? 'readLines.decompress' : 'readLines',
        path: filePath,
        cause,
      });
    if (filePath.endsWith('.zst')) {
      return Effect.tryPromise({
        try: async (signal) => {
          const stored = this.storedFile(filePath, maxBytes);
          const compressed = typeof stored === 'string' ? Buffer.from(stored, 'utf8') : Buffer.from(stored);
          const decoder = createHistoryLineDecoder(createBoundedLineEmitter(visit, maxLineBytes));
          const bytes = await streamHistoryArchive(compressed, filePath, maxBytes, decoder.push, signal);
          return decoder.finish(bytes);
        },
        catch: readFailure,
      });
    }
    return Effect.try({
      try: () => {
        const stored = this.storedFile(filePath, maxBytes);
        const bytes = typeof stored === 'string' ? Buffer.from(stored) : stored;
        const decoder = createHistoryLineDecoder(createBoundedLineEmitter(visit, maxLineBytes));
        for (let offset = 0; offset < bytes.length; offset += READ_CHUNK_BYTES) {
          decoder.push(bytes.subarray(offset, offset + READ_CHUNK_BYTES));
        }
        return decoder.finish(bytes.byteLength);
      },
      catch: readFailure,
    });
  }

  /** Resolve inside the read Effect, before decoding or allocating a buffer. */
  private storedFile(filePath: string, maxBytes?: number): string | Uint8Array {
    const stored = this.files.get(filePath);
    if (stored === undefined) {
      if (this.directories.has(path.join(filePath, '.'))) {
        throw new Error(`History input is not a regular file: ${filePath}`);
      }
      throw missingFixture(filePath);
    }
    if (maxBytes !== undefined && fixtureByteLength(stored) > maxBytes) {
      throw new Error(`History input exceeds its ${maxBytes}-byte limit: ${filePath}`);
    }
    return stored;
  }

  /** Database fixtures use their row sets as JSON for both listing and file metadata. */
  private fixtureSize(filePath: string): number {
    const database = this.databases.get(filePath);
    if (database && !this.files.has(filePath)) {
      const rowSets = [...database.entries(), ...(this.databaseRowsMatchers.get(filePath) ?? [])];
      const serialized = JSON.stringify(rowSets, (_key, value: unknown) => {
        if (typeof value === 'bigint') {
          return databaseParameterKey(value);
        }
        return value;
      });
      return Buffer.byteLength(serialized, 'utf8');
    }
    return fixtureByteLength(this.storedFile(filePath));
  }

  readFileMetadata(filePath: string): Effect.Effect<LocalHistoryFileMetadata, LocalHistoryError> {
    return Effect.try({
      try: () => ({
        dev: 0,
        ino: this.inodes.get(filePath) ?? 0,
        mtimeMs: this.mtimes.get(filePath) ?? 0,
        size: this.fixtureSize(filePath),
      }),
      catch: (cause) => new LocalHistoryError({ operation: 'readFileMetadata', path: filePath, cause }),
    });
  }

  /**
   * Mirrors the real adapter: the stored bytes from `offset`, never decompressed, decoded as strict UTF-8
   * with an incomplete trailing code point held back.
   */
  readTextRange(
    filePath: string,
    offset: number,
    maximumBytes: number,
  ): Effect.Effect<LocalHistoryTextRange, LocalHistoryError> {
    return Effect.try({
      try: () => {
        const stored = this.storedFile(filePath);
        if (!(Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(maximumBytes) && maximumBytes >= 0)) {
          throw new Error(`History range is invalid for ${filePath}`);
        }
        const bytes = typeof stored === 'string' ? Buffer.from(stored, 'utf8') : Buffer.from(stored);
        const range = bytes.subarray(offset, offset + maximumBytes);
        return {
          bytesRead: range.byteLength,
          text: new TextDecoder('utf-8', { fatal: true }).decode(range, { stream: true }),
        };
      },
      catch: (cause) => new LocalHistoryError({ operation: 'readTextRange', path: filePath, cause }),
    });
  }

  readDir(dirPath: string): Effect.Effect<LocalHistoryDirEntry[], LocalHistoryError> {
    return Effect.try({
      try: () => {
        const directory = path.join(dirPath, '.');
        const entries = this.directories.get(directory);
        if (!entries) {
          if (this.inodes.has(directory)) {
            throw new Error(`History scan root is not a directory: ${dirPath}`);
          }
          throw missingFixture(dirPath);
        }
        return [...entries]
          .sort((a, b) => a.localeCompare(b))
          .map((name) => {
            const filePath = path.join(directory, name);
            const isDirectory = this.directories.has(filePath);
            return {
              name,
              isDirectory,
              isRegularFile: !isDirectory,
              mtimeMs: this.mtimes.get(filePath) ?? 0,
              size: isDirectory ? 0 : this.fixtureSize(filePath),
            };
          });
      },
      catch: (cause) => new LocalHistoryError({ operation: 'readDir', path: dirPath, cause }),
    });
  }

  openDatabase(dbPath: string): Effect.Effect<LocalHistoryDatabase, LocalHistoryError> {
    const database = this.databases.get(dbPath);
    if (!database) {
      return Effect.fail(
        new LocalHistoryError({
          operation: 'openDatabase',
          path: dbPath,
          cause: new Error(`Missing fixture database: ${dbPath}`),
        }),
      );
    }

    return Effect.succeed({
      all: <T extends object = Record<string, unknown>>(
        sql: string,
        parameters: readonly LocalHistorySqlParameter[] = [],
      ) => {
        const exactRows = database.get(databaseStatementKey(sql, parameters));
        const matchingRows = (this.databaseRowsMatchers.get(dbPath) ?? []).filter(
          (fixture) =>
            fixture.parametersKey === databaseParametersKey(parameters) &&
            fixture.includes.every((fragment) => sql.includes(fragment)),
        );
        if (exactRows === undefined && matchingRows.length > 1) {
          return Effect.fail(
            new LocalHistoryError({
              operation: 'sqlite.all',
              path: dbPath,
              sql,
              cause: new Error(`Multiple fixture row sets match SQL: ${sql}`),
            }),
          );
        }
        const rows = exactRows ?? matchingRows[0]?.rows;
        if (!rows) {
          return Effect.fail(
            new LocalHistoryError({
              operation: 'sqlite.all',
              path: dbPath,
              sql,
              cause: new Error(`Missing fixture rows for SQL: ${sql}`),
            }),
          );
        }
        return Effect.succeed(rows as T[]);
      },
      close: Effect.succeed(undefined),
    });
  }
}
