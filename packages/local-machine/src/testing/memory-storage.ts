import path from 'node:path';
import { LocalHistoryError } from '@ai-usage/local-machine/errors';
import {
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

const TRAILING_CARRIAGE_RETURN = /\r$/;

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

const decodeFixture = (content: string | Uint8Array): string =>
  typeof content === 'string' ? content : new TextDecoder('utf-8', { fatal: true }).decode(content);

export class TestMemoryStorage implements LocalHistoryStorage {
  readonly home: string;
  private readonly files = new Map<string, string | Uint8Array>();
  private readonly mtimes = new Map<string, number>();
  private readonly databases = new Map<string, Map<string, Record<string, unknown>[]>>();
  private readonly databaseRowsMatchers = new Map<string, TestDatabaseRowsMatcher[]>();
  /** A stable inode per fixture path, so a fixture removed and written again reads as a new file. */
  private readonly inodes = new Map<string, number>();
  private nextInode = 1;

  constructor(home = '/home/test') {
    this.home = home;
  }

  writeText(relativePath: string, content: string) {
    this.files.set(this.named(relativePath), content);
  }

  /** Remove a fixture, as a harness does when it compresses or moves a file after a scan listed it. */
  remove(relativePath: string) {
    this.files.delete(path.join(this.home, relativePath));
    this.mtimes.delete(path.join(this.home, relativePath));
    this.inodes.delete(path.join(this.home, relativePath));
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
    if (!this.inodes.has(filePath)) {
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
    return Effect.succeed(
      this.files.has(filePath) ||
        this.databases.has(filePath) ||
        [...this.files.keys(), ...this.databases.keys()].some((storedPath) =>
          storedPath.startsWith(filePath.endsWith(path.sep) ? filePath : `${filePath}${path.sep}`),
        ),
    );
  }

  readText(filePath: string, maxBytes = Number.POSITIVE_INFINITY) {
    const content = this.files.get(filePath);
    if (content == null) {
      return Effect.fail(
        new LocalHistoryError({
          operation: 'readText',
          path: filePath,
          cause: new Error(`Missing fixture file: ${filePath}`),
        }),
      );
    }
    if (fixtureByteLength(content) > maxBytes) {
      return Effect.fail(
        new LocalHistoryError({ operation: 'readText', path: filePath, cause: new Error('Fixture exceeds limit') }),
      );
    }
    // Like the real reader, the text read never decompresses: a byte fixture
    // is decoded as it is stored.
    return Effect.try({
      try: () => decodeFixture(content),
      catch: (cause) => new LocalHistoryError({ operation: 'readText', path: filePath, cause }),
    });
  }

  readConfigText(filePath: string, maxBytes?: number) {
    // The in-memory fixture store has no symlinks, so config reads behave
    // exactly like plain reads.
    return this.readText(filePath, maxBytes);
  }

  readLines(
    filePath: string,
    visit: (line: string) => void,
    limits: { maxBytes?: number; maxLineBytes?: number } = {},
  ) {
    const stored = this.files.get(filePath);
    if (stored == null) {
      return Effect.fail(
        // Coded like the real reader's failure, so a vanished file is told
        // apart from an unreadable one.
        new LocalHistoryError({
          operation: 'readLines',
          path: filePath,
          cause: Object.assign(new Error(`Missing fixture file: ${filePath}`), { code: 'ENOENT' }),
        }),
      );
    }
    const maxBytes = limits.maxBytes ?? Number.POSITIVE_INFINITY;
    const visitFixture = (bytes: string | Uint8Array) => {
      if (fixtureByteLength(bytes) > maxBytes) {
        throw new Error('Fixture exceeds limit');
      }
      const content = decodeFixture(bytes);
      let carriageReturns = 0;
      let lines = 0;
      let oversizedLines = 0;
      for (const record of content.split('\n')) {
        // Mirrors the real reader: a trailing carriage return is stripped and
        // counted, and an oversized record is dropped and counted, never thrown.
        const line = record.replace(TRAILING_CARRIAGE_RETURN, '');
        if (Buffer.byteLength(line, 'utf8') > (limits.maxLineBytes ?? Number.POSITIVE_INFINITY)) {
          oversizedLines++;
          continue;
        }
        carriageReturns += Number(line.length < record.length);
        visit(line);
        lines++;
      }
      return { bytes: Buffer.byteLength(content, 'utf8'), carriageReturns, lines, oversizedLines };
    };
    if (!filePath.endsWith('.zst')) {
      return Effect.try({
        try: () => visitFixture(stored),
        catch: (cause) => new LocalHistoryError({ operation: 'readLines', path: filePath, cause }),
      });
    }
    // Mirrors the real reader: a `.zst` path is a zstd archive of the text
    // decoded through the reader's own frame walk, streaming decoder and size
    // checks, so a fixture fails exactly as a file would (and, like the real
    // archive read, asynchronously): the limits apply to the compressed and
    // the declared bytes, a malformed, truncated or corrupt archive is its own
    // typed failure, and a budget breach is a plain read error.
    const archive = typeof stored === 'string' ? Buffer.from(stored, 'utf8') : Buffer.from(stored);
    if (archive.byteLength > maxBytes) {
      return Effect.fail(
        new LocalHistoryError({ operation: 'readLines', path: filePath, cause: new Error('Fixture exceeds limit') }),
      );
    }
    return Effect.tryPromise({
      try: async (signal) => {
        const chunks: Uint8Array[] = [];
        await streamHistoryArchive(archive, filePath, maxBytes, (chunk) => chunks.push(chunk.slice()), signal);
        return visitFixture(Buffer.concat(chunks));
      },
      catch: (cause) =>
        new LocalHistoryError({
          operation: cause instanceof HistoryArchiveError ? 'readLines.decompress' : 'readLines',
          path: filePath,
          cause,
        }),
    });
  }

  /** A stored fixture, or the real adapter's missing-file failure (coded `ENOENT`) under `operation`. */
  private storedFile(operation: string, filePath: string): Effect.Effect<string | Uint8Array, LocalHistoryError> {
    const stored = this.files.get(filePath);
    return stored == null
      ? Effect.fail(
          new LocalHistoryError({
            operation,
            path: filePath,
            cause: Object.assign(new Error(`Missing fixture file: ${filePath}`), { code: 'ENOENT' }),
          }),
        )
      : Effect.succeed(stored);
  }

  /**
   * Mirrors the real adapter: the fixture's inode (device 0), byte size and the modification time `setMtime` gave
   * it, 0 otherwise. A database fixture's size is the byte length of its row sets as JSON, so new rows change it.
   */
  readFileMetadata(filePath: string): Effect.Effect<LocalHistoryFileMetadata, LocalHistoryError> {
    const identity = { dev: 0, ino: this.inodes.get(filePath) ?? 0, mtimeMs: this.mtimes.get(filePath) ?? 0 };
    const database = this.databases.get(filePath);
    if (database && !this.files.has(filePath)) {
      const rowSets = [...database.entries(), ...(this.databaseRowsMatchers.get(filePath) ?? [])];
      return Effect.succeed({ ...identity, size: Buffer.byteLength(JSON.stringify(rowSets), 'utf8') });
    }
    return this.storedFile('readFileMetadata', filePath).pipe(
      Effect.map((stored) => ({ ...identity, size: fixtureByteLength(stored) })),
    );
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
    return this.storedFile('readTextRange', filePath).pipe(
      Effect.flatMap((stored) =>
        Effect.try({
          try: () => {
            if (
              !(Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(maximumBytes) && maximumBytes >= 0)
            ) {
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
        }),
      ),
    );
  }

  readDir(dirPath: string): Effect.Effect<LocalHistoryDirEntry[], LocalHistoryError> {
    const prefix = dirPath.endsWith(path.sep) ? dirPath : `${dirPath}${path.sep}`;
    const entries = new Map<string, boolean>();
    for (const filePath of [...this.files.keys(), ...this.databases.keys()]) {
      if (!filePath.startsWith(prefix)) {
        continue;
      }
      const rest = filePath.slice(prefix.length);
      const [name, ...remaining] = rest.split(path.sep);
      if (!name) {
        continue;
      }
      entries.set(name, remaining.length > 0);
    }
    return Effect.succeed(
      [...entries.entries()]
        .map(([name, isDirectory]) => ({
          name,
          isDirectory,
          isRegularFile: !isDirectory,
          mtimeMs: isDirectory ? 0 : (this.mtimes.get(path.join(dirPath, name)) ?? 0),
          size: isDirectory ? 0 : fixtureByteLength(this.files.get(path.join(dirPath, name)) ?? ''),
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    );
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
