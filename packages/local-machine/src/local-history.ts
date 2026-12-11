import fs, { type BigIntStats } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Context, Effect, Layer } from 'effect';
import { LocalHistoryError } from './errors';
import {
  HISTORY_ARCHIVE_MAX_DECOMPRESSED_BYTES,
  HISTORY_FILE_MAX_BYTES,
  HISTORY_JSONL_MAX_BYTES,
  HISTORY_LINE_MAX_BYTES,
} from './history-budgets';

export { type NewestHistoryFiles, walkFiles, walkNewestFiles } from './history-walk';

const TRAILING_CARRIAGE_RETURN = /\r$/;

const READ_CHUNK_BYTES = 64 * 1024;

const ZSTD_FRAME_MAGIC = 0xfd_2f_b5_28;

export interface LocalHistoryDirEntry {
  isDirectory: boolean;
  isRegularFile: boolean;
  /** The entry's own modification time (`lstat`, never a symlink's target). */
  mtimeMs: number;
  name: string;
  size: number;
}

export type LocalHistorySqlParameter = bigint | boolean | null | number | string | Uint8Array;

export interface LocalHistoryDatabase {
  all: <T extends object = Record<string, unknown>>(
    sql: string,
    parameters?: readonly LocalHistorySqlParameter[],
  ) => Effect.Effect<T[], LocalHistoryError>;
  close: Effect.Effect<void>;
}

/** A regular file's own `lstat` facts; `dev` and `ino` tell a replaced file from the one it replaced. */
export interface LocalHistoryFileMetadata {
  dev: number;
  ino: number;
  mtimeMs: number;
  size: number;
}

export interface LocalHistoryTextRange {
  bytesRead: number;
  text: string;
}

export interface LocalHistoryStorage {
  exists: (filePath: string) => Effect.Effect<boolean, LocalHistoryError>;
  home: string;
  openDatabase: (dbPath: string) => Effect.Effect<LocalHistoryDatabase, LocalHistoryError>;
  /**
   * Read a user-managed config file, following symlinks. Dotfiles managers
   * (home-manager, stow, …) commonly install configs as symlinks, so unlike
   * history inputs these must be resolved before the hardened regular-file
   * read applies to the target.
   */
  readConfigText: (filePath: string, maxBytes?: number) => Effect.Effect<string, LocalHistoryError>;
  readDir: (dirPath: string) => Effect.Effect<LocalHistoryDirEntry[], LocalHistoryError>;
  /** Identity, size and modification time of a regular history file; a symlink or a non-file fails it. */
  readFileMetadata: (filePath: string) => Effect.Effect<LocalHistoryFileMetadata, LocalHistoryError>;
  /**
   * `oversizedLines` counts records dropped for exceeding `maxLineBytes`. They
   * are reported rather than thrown so one unreadable record costs its own
   * session detail instead of the whole collection source. `carriageReturns`
   * counts visited records whose trailing `\r` was stripped, so a caller that
   * tracks byte offsets from the visited lines can tell its total is short.
   *
   * A path ending in `.zst` is read as a zstd archive of newline-delimited
   * text: `bytes` and both limits apply to the decompressed content, and a
   * corrupt or truncated archive fails with operation `readLines.decompress`.
   * An archive decodes as a stream, so its read is asynchronous: run it with
   * `Effect.runPromise`, never `Effect.runSync`. Only this reader understands
   * archives; `readText` and `readTextRange` never decompress.
   */
  readLines: (
    filePath: string,
    visit: (line: string) => void,
    limits?: { maxBytes?: number; maxLineBytes?: number },
  ) => Effect.Effect<LocalHistoryLinesRead, LocalHistoryError>;
  readText: (filePath: string, maxBytes?: number) => Effect.Effect<string, LocalHistoryError>;
  /** At most `maximumBytes` bytes of a regular file from `offset`, decoded as UTF-8; never decompresses. */
  readTextRange: (
    filePath: string,
    offset: number,
    maximumBytes: number,
  ) => Effect.Effect<LocalHistoryTextRange, LocalHistoryError>;
}

export const LocalHistoryStorage = Context.Service<LocalHistoryStorage>('@ai-usage/LocalHistoryStorage');

interface LocalHistoryErrorDetails {
  readonly path?: string;
  readonly sql?: string;
}

const localHistoryError =
  (operation: string, details: LocalHistoryErrorDetails = {}) =>
  (cause: unknown) =>
    new LocalHistoryError({ operation, cause, ...details });

interface SqliteFileIdentity {
  readonly dev: bigint;
  readonly ino: bigint;
  readonly mtimeNs: bigint;
  readonly size: bigint;
}

interface SqliteHistoryIdentity {
  readonly main: SqliteFileIdentity;
  readonly wal: SqliteFileIdentity | null;
}

const sqliteIdentityError = (
  operation: string,
  filePath: string,
  message: string,
  options?: ErrorOptions,
): LocalHistoryError =>
  new LocalHistoryError({
    operation,
    path: filePath,
    cause: new Error(message, options),
  });

const lstatSqlitePath = (filePath: string): BigIntStats | undefined => {
  try {
    return fs.lstatSync(filePath, { bigint: true, throwIfNoEntry: false });
  } catch (error) {
    throw sqliteIdentityError('sqlite.identity', filePath, 'SQLite history identity could not be inspected.', {
      cause: error,
    });
  }
};

const readPresentSqliteFileIdentity = (filePath: string): SqliteFileIdentity | null => {
  const stat = lstatSqlitePath(filePath);
  if (!stat) {
    return null;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw sqliteIdentityError(
      'sqlite.identity',
      filePath,
      'SQLite history identity is not a non-symlink regular file.',
    );
  }
  return {
    dev: stat.dev,
    ino: stat.ino,
    mtimeNs: stat.mtimeNs,
    size: stat.size,
  };
};

/** Capture the regular-file identities SQLite may read for one database. */
const readSqliteHistoryIdentity = (dbPath: string): SqliteHistoryIdentity => {
  const main = readPresentSqliteFileIdentity(dbPath);
  if (!main) {
    throw sqliteIdentityError('sqlite.identity', dbPath, 'SQLite history identity is unavailable.');
  }
  return {
    main,
    wal: readPresentSqliteFileIdentity(`${dbPath}-wal`),
  };
};

const sqliteFileIdentitiesMatch = (left: SqliteFileIdentity, right: SqliteFileIdentity): boolean =>
  left.dev === right.dev && left.ino === right.ino && left.mtimeNs === right.mtimeNs && left.size === right.size;

const changedSqliteIdentityPath = (
  dbPath: string,
  before: SqliteHistoryIdentity,
  after: SqliteHistoryIdentity,
): string | null => {
  if (!sqliteFileIdentitiesMatch(before.main, after.main)) {
    return dbPath;
  }
  // A read-only open of a WAL-mode database creates an empty `-wal` when the last writer
  // closed cleanly. It holds no frame, so the snapshot is the main file checked above.
  if (before.wal === null && after.wal?.size === 0n) {
    return null;
  }
  if (before.wal === null || after.wal === null) {
    return before.wal === after.wal ? null : `${dbPath}-wal`;
  }
  return sqliteFileIdentitiesMatch(before.wal, after.wal) ? null : `${dbPath}-wal`;
};

const assertStableSqliteHistoryIdentity = (
  dbPath: string,
  before: SqliteHistoryIdentity,
  after: SqliteHistoryIdentity,
): void => {
  const changedPath = changedSqliteIdentityPath(dbPath, before, after);
  if (changedPath) {
    throw sqliteIdentityError('sqlite.identityChanged', changedPath, 'SQLite history identity changed while opening.');
  }
};

/**
 * Read an opened descriptor to its end in bounded chunks. Reading at most
 * `maxBytes + 1` bytes detects a file that grew past the bound without
 * allocating for it.
 */
const readDescriptorBounded = (descriptor: number, filePath: string, maxBytes: number): Buffer<ArrayBuffer> => {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  while (totalBytes <= maxBytes) {
    const chunk = Buffer.alloc(Math.min(READ_CHUNK_BYTES, maxBytes + 1 - totalBytes));
    const bytesRead = fs.readSync(descriptor, chunk, 0, chunk.length, null);
    if (bytesRead === 0) {
      break;
    }
    chunks.push(chunk.subarray(0, bytesRead));
    totalBytes += bytesRead;
  }
  if (totalBytes > maxBytes) {
    throw new Error(`History input exceeds its ${maxBytes}-byte limit: ${filePath}`);
  }
  return Buffer.concat(chunks, totalBytes);
};

export const readRegularFileText = (filePath: string, maxBytes: number): string => {
  const before = fs.lstatSync(filePath);
  if (before.isSymbolicLink() || !before.isFile()) {
    throw new Error(`History input is not a regular file: ${filePath}`);
  }
  if (before.size > maxBytes) {
    throw new Error(`History input exceeds its ${maxBytes}-byte limit: ${filePath}`);
  }
  // biome-ignore lint/suspicious/noBitwiseOperators: Node combines open flags as a bit mask.
  const descriptor = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const opened = fs.fstatSync(descriptor);
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) {
      throw new Error(`History input changed while it was opened: ${filePath}`);
    }
    const content = readDescriptorBounded(descriptor, filePath, maxBytes);
    const after = fs.lstatSync(filePath);
    if (after.isSymbolicLink() || after.dev !== opened.dev || after.ino !== opened.ino) {
      throw new Error(`History input changed while it was read: ${filePath}`);
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(content);
  } finally {
    fs.closeSync(descriptor);
  }
};

export const readRegularFileMetadata = (filePath: string): LocalHistoryFileMetadata => {
  const metadata = fs.lstatSync(filePath);
  if (metadata.isSymbolicLink() || !metadata.isFile()) {
    throw new Error(`History input is not a regular file: ${filePath}`);
  }
  return { dev: metadata.dev, ino: metadata.ino, mtimeMs: metadata.mtimeMs, size: metadata.size };
};

export const readRegularFileTextRange = (
  filePath: string,
  offset: number,
  maximumBytes: number,
): LocalHistoryTextRange => {
  if (!(Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(maximumBytes) && maximumBytes >= 0)) {
    throw new Error(`History range is invalid for ${filePath}`);
  }
  const before = fs.lstatSync(filePath);
  if (before.isSymbolicLink() || !before.isFile()) {
    throw new Error(`History input is not a regular file: ${filePath}`);
  }
  // biome-ignore lint/suspicious/noBitwiseOperators: Node combines open flags as a bit mask.
  const descriptor = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const opened = fs.fstatSync(descriptor);
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) {
      throw new Error(`History input changed while it was opened: ${filePath}`);
    }
    const buffer = Buffer.alloc(Math.min(maximumBytes, Math.max(0, opened.size - offset)));
    const bytesRead = buffer.length === 0 ? 0 : fs.readSync(descriptor, buffer, 0, buffer.length, offset);
    const after = fs.lstatSync(filePath);
    if (after.isSymbolicLink() || after.dev !== opened.dev || after.ino !== opened.ino) {
      throw new Error(`History input changed while it was read: ${filePath}`);
    }
    return {
      bytesRead,
      // A bounded byte range may end between the bytes of one UTF-8 code point.
      // Streaming decode retains that incomplete suffix while still rejecting
      // invalid byte sequences inside the range. Callers commit only complete
      // newline-delimited records and will reread the retained suffix.
      text: new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead), { stream: true }),
    };
  } finally {
    fs.closeSync(descriptor);
  }
};

/** What one `readLines` read: decoded bytes, visited and oversized records, and stripped carriage returns. */
export interface LocalHistoryLinesRead {
  bytes: number;
  carriageReturns: number;
  lines: number;
  oversizedLines: number;
}

export interface BoundedLineEmitter {
  /** Visited records whose trailing carriage return was stripped. */
  readonly carriageReturns: number;
  /**
   * Close the stream: an unterminated trailing record is emitted, or counted
   * as oversized when it had already passed the bound.
   */
  finish: () => void;
  readonly lines: number;
  readonly oversizedLines: number;
  /** Append decoded text and emit every newline-terminated record it completes. */
  push: (text: string) => void;
}

/**
 * Newline-delimited record emission shared by the plain and the archive
 * reader: CRLF stripping, a per-record byte bound, and discarding of a record
 * over that bound as its bytes arrive, so peak memory stays at the bound
 * rather than following the size of the offending record.
 *
 * The unterminated record is kept as the pieces it arrived in and joined once,
 * when its newline arrives; only the newly pushed text is searched, and each
 * piece is measured once. Appending to one string and searching it again on
 * every push re-copied the whole buffered record per chunk (JSC flattens the
 * rope to search it), which made a multi-megabyte record quadratic and drove a
 * cold Codex pass to gigabytes of discarded copies. Pushed text comes from a
 * streaming `TextDecoder`, so a piece never splits a surrogate pair and the
 * per-piece UTF-8 byte counts add up to the record's.
 */
export const createBoundedLineEmitter = (visit: (line: string) => void, maxLineBytes: number): BoundedLineEmitter => {
  let carriageReturns = 0;
  let lines = 0;
  let oversizedLines = 0;
  let pendingPieces: string[] = [];
  let pendingBytes = 0;
  // Set once the buffered record has already passed `maxLineBytes`. Its bytes
  // are discarded as they arrive instead of being retained until the closing
  // newline.
  let discardingOversizedLine = false;
  const clearPending = (): void => {
    pendingPieces = [];
    pendingBytes = 0;
  };
  return {
    push: (text) => {
      let start = 0;
      for (;;) {
        const separatorIndex = text.indexOf('\n', start);
        if (separatorIndex < 0) {
          break;
        }
        const tail = text.slice(start, separatorIndex);
        start = separatorIndex + 1;
        if (discardingOversizedLine) {
          discardingOversizedLine = false;
          oversizedLines++;
          continue;
        }
        let record = tail;
        if (pendingPieces.length > 0) {
          pendingPieces.push(tail);
          record = pendingPieces.join('');
        }
        clearPending();
        const line = record.replace(TRAILING_CARRIAGE_RETURN, '');
        if (Buffer.byteLength(line, 'utf8') > maxLineBytes) {
          oversizedLines++;
          continue;
        }
        carriageReturns += Number(line.length < record.length);
        visit(line);
        lines++;
      }
      if (discardingOversizedLine || start === text.length) {
        return;
      }
      const rest = text.slice(start);
      pendingPieces.push(rest);
      pendingBytes += Buffer.byteLength(rest, 'utf8');
      // Nothing arriving later can shrink an unterminated record that is
      // already over the bound, so commit to discarding it now.
      if (pendingBytes > maxLineBytes) {
        discardingOversizedLine = true;
        clearPending();
      }
    },
    finish: () => {
      if (discardingOversizedLine) {
        // The trailing record ran past the bound and the input ended before
        // its newline, so it closes here.
        oversizedLines++;
        discardingOversizedLine = false;
      } else if (pendingPieces.length > 0) {
        const record = pendingPieces.join('');
        const line = record.replace(TRAILING_CARRIAGE_RETURN, '');
        carriageReturns += Number(line.length < record.length);
        visit(line);
        lines++;
      }
      clearPending();
    },
    get carriageReturns() {
      return carriageReturns;
    },
    get lines() {
      return lines;
    },
    get oversizedLines() {
      return oversizedLines;
    },
  };
};

export const visitRegularFileLines = (
  filePath: string,
  visit: (line: string) => void,
  maxBytes: number,
  maxLineBytes: number,
): LocalHistoryLinesRead => {
  const before = fs.lstatSync(filePath);
  if (before.isSymbolicLink() || !before.isFile()) {
    throw new Error(`History input is not a regular file: ${filePath}`);
  }
  if (before.size > maxBytes) {
    throw new Error(`History input exceeds its ${maxBytes}-byte limit: ${filePath}`);
  }
  // biome-ignore lint/suspicious/noBitwiseOperators: Node combines open flags as a bit mask.
  const descriptor = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const emitter = createBoundedLineEmitter(visit, maxLineBytes);
  let bytes = 0;
  try {
    const opened = fs.fstatSync(descriptor);
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) {
      throw new Error(`History input changed while it was opened: ${filePath}`);
    }
    while (bytes <= maxBytes) {
      const chunk = Buffer.alloc(Math.min(READ_CHUNK_BYTES, maxBytes + 1 - bytes));
      const bytesRead = fs.readSync(descriptor, chunk, 0, chunk.length, null);
      if (bytesRead === 0) {
        break;
      }
      bytes += bytesRead;
      if (bytes > maxBytes) {
        throw new Error(`History input exceeds its ${maxBytes}-byte limit: ${filePath}`);
      }
      emitter.push(decoder.decode(chunk.subarray(0, bytesRead), { stream: true }));
    }
    emitter.push(decoder.decode());
    emitter.finish();
    const after = fs.lstatSync(filePath);
    if (after.isSymbolicLink() || after.dev !== opened.dev || after.ino !== opened.ino) {
      throw new Error(`History input changed while it was read: ${filePath}`);
    }
    return {
      bytes,
      carriageReturns: emitter.carriageReturns,
      lines: emitter.lines,
      oversizedLines: emitter.oversizedLines,
    };
  } finally {
    fs.closeSync(descriptor);
  }
};

/**
 * A history archive that is not one well-formed zstd frame with a declared
 * content size, whose bytes the decoder refused, or whose decoded length
 * disagrees with its declaration; `cause` names the reason.
 */
export class HistoryArchiveError extends Error {
  constructor(filePath: string, cause: unknown) {
    super(`History archive could not be decompressed: ${filePath}`, { cause });
    this.name = 'HistoryArchiveError';
  }
}

const zstdDictionaryIdBytes = (flag: number, filePath: string): number => {
  switch (flag) {
    case 0:
      return 0;
    case 1:
      return 1;
    case 2:
      return 2;
    case 3:
      return 4;
    default:
      throw new HistoryArchiveError(filePath, new Error(`Invalid zstd Dictionary_ID_Flag ${flag}`));
  }
};

const zstdContentSizeBytes = (flag: number, singleSegment: boolean, filePath: string): number => {
  switch (flag) {
    case 0:
      return singleSegment ? 1 : 0;
    case 1:
      return 2;
    case 2:
      return 4;
    case 3:
      return 8;
    default:
      throw new HistoryArchiveError(filePath, new Error(`Invalid zstd Frame_Content_Size_Flag ${flag}`));
  }
};

const readZstdContentSize = (archive: Buffer, offset: number, width: number): number => {
  switch (width) {
    case 1:
      return archive.readUInt8(offset);
    case 2:
      return archive.readUInt16LE(offset) + 256;
    case 4:
      return archive.readUInt32LE(offset);
    default:
      // Above 2^53 the conversion is lossy, but any such size already exceeds
      // every bound a caller can pass.
      return Number(archive.readBigUInt64LE(offset));
  }
};

interface ZstdFrameLayout {
  /**
   * The Frame_Content_Size the frame declares, which the decompressed length
   * must equal; `null` when the frame omits it, so only the running decoded
   * total can bound the read.
   */
  readonly declaredContentSize: number | null;
  /** Offset one past the frame's last byte (its checksum when present). */
  readonly frameEnd: number;
}

/**
 * Lay out the zstd frame at the start of `archive` without decompressing it
 * (RFC 8878 §3.1.1): the content size it declares, refused above `maxBytes`
 * before any block is walked, and where the frame ends, found by walking its
 * block headers. The caller requires that end to be the end of the archive, so
 * the declaration bounds everything the decompressor can emit. A missing
 * magic number, a reserved bit or block type, or a header or block running
 * past the end is refused like any corrupt archive. A frame that omits its
 * content size (Codex 0.163 wrote a few such archives in October 2026) is laid
 * out with `declaredContentSize: null`; the caller then bounds the decoded
 * bytes as they stream.
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
const zstdSingleFrameLayout = (archive: Buffer, filePath: string, maxBytes: number): ZstdFrameLayout => {
  const malformed = (reason: string): HistoryArchiveError => new HistoryArchiveError(filePath, new Error(reason));
  if (archive.length < 5 || archive.readUInt32LE(0) !== ZSTD_FRAME_MAGIC) {
    throw malformed('Missing zstd frame magic number');
  }
  const descriptor = archive.readUInt8(4);
  // biome-ignore lint/suspicious/noBitwiseOperators: Frame_Header_Descriptor bit 3 is reserved and must be clear.
  if ((descriptor & 0x08) !== 0) {
    throw malformed('Reserved zstd frame header bit set');
  }
  // biome-ignore lint/suspicious/noBitwiseOperators: Frame_Content_Size_Flag is bits 7-6.
  const contentSizeFlag = descriptor >>> 6;
  // biome-ignore lint/suspicious/noBitwiseOperators: Single_Segment_Flag is bit 5.
  const singleSegment = (descriptor & 0x20) !== 0;
  // biome-ignore lint/suspicious/noBitwiseOperators: Content_Checksum_Flag is bit 2.
  const contentChecksum = (descriptor & 0x04) !== 0;
  // biome-ignore lint/suspicious/noBitwiseOperators: Dictionary_ID_Flag is bits 1-0.
  const dictionaryIdFlag = descriptor & 0x03;
  const contentSizeBytes = zstdContentSizeBytes(contentSizeFlag, singleSegment, filePath);
  let offset = 5 + (singleSegment ? 0 : 1) + zstdDictionaryIdBytes(dictionaryIdFlag, filePath);
  if (archive.length < offset + contentSizeBytes) {
    throw malformed('Truncated zstd frame header');
  }
  const declaredContentSize = contentSizeBytes === 0 ? null : readZstdContentSize(archive, offset, contentSizeBytes);
  offset += contentSizeBytes;
  if (declaredContentSize !== null && declaredContentSize > maxBytes) {
    throw new Error(`History input exceeds its ${maxBytes}-byte limit: ${filePath}`);
  }
  for (;;) {
    if (archive.length < offset + 3) {
      throw malformed('Truncated zstd frame');
    }
    const blockHeader = archive.readUIntLE(offset, 3);
    // biome-ignore lint/suspicious/noBitwiseOperators: Last_Block is bit 0 of the Block_Header.
    const lastBlock = (blockHeader & 0x01) !== 0;
    // biome-ignore lint/suspicious/noBitwiseOperators: Block_Type is bits 2-1.
    const blockType = (blockHeader >>> 1) & 0x03;
    // biome-ignore lint/suspicious/noBitwiseOperators: Block_Size is bits 23-3.
    const blockSize = blockHeader >>> 3;
    if (blockType === 3) {
      throw malformed('Reserved zstd block type');
    }
    // An RLE block stores its one repeated byte; Raw and Compressed blocks
    // store Block_Size bytes.
    offset += 3 + (blockType === 1 ? 1 : blockSize);
    if (offset > archive.length) {
      throw malformed('Truncated zstd frame');
    }
    if (lastBlock) {
      break;
    }
  }
  if (contentChecksum) {
    offset += 4;
    if (offset > archive.length) {
      throw malformed('Truncated zstd frame');
    }
  }
  return { declaredContentSize, frameEnd: offset };
};

const ignoreCancellationOutcome = (): void => undefined;

/**
 * Bun's runtime implements zstd for the compression streams (`bun-types`
 * declares it in `Bun.CompressionFormat`), but `lib.dom`'s narrower
 * `CompressionFormat`, which predates it, is the one the constructor is typed
 * with whenever the DOM library is loaded.
 */
const ZSTD_STREAM_FORMAT = 'zstd' satisfies Bun.CompressionFormat as CompressionFormat;

/**
 * Decode a history archive as a stream and hand its decoded bytes to
 * `onChunk` in order. The archive must be exactly one zstd frame: the frame is
 * walked before anything is decoded, and a declared content size is refused
 * above `maxBytes` and above `HISTORY_ARCHIVE_MAX_DECOMPRESSED_BYTES`. The
 * compressed bytes are fed to `DecompressionStream('zstd')` 64 KiB at a time
 * and its output is pulled one chunk at a time, so memory follows the
 * compressed archive plus one decoded chunk rather than the whole decoded
 * content. A decoded chunk reaches `onChunk` only while the running total is
 * still within the bound — the declaration when the frame carries one, the
 * smaller of the two limits otherwise — and a declared total must be met
 * exactly when the stream ends; the decoder itself refuses truncated input,
 * trailing bytes, a bad content checksum and an output that disagrees with a
 * declared size. Resolves to the decoded byte count.
 *
 * Every failure of the archive itself (the frame walk, the decoder, the size
 * checks) is a `HistoryArchiveError`; a failure thrown by `onChunk` passes
 * through unchanged. Chunks before a failure may already have been handed
 * out: every caller discards a failed read whole, as it does for a plain file
 * that fails part-way. Pure over its input so the test double reads fixtures
 * through the same path. A zero-byte archive is refused with the rest: zstd of
 * empty input is a 9-byte frame, and Codex removes the plain source only after
 * writing the archive, so an empty one is damage rather than an empty history.
 *
 * Neither Bun's own one-shot zstd decoder nor the one-shot `node:zlib` one:
 * the former corrupted the heap on Bun 1.3.13 (2026-10-19) and takes no
 * output bound, the latter holds the whole output at once. This decoder was
 * re-qualified on Bun 1.4.3 (ADR 0047, amendment of 2026-10-24) and on 1.4.4
 * (ADR 0070, amendment of 2026-10-28), and the reader test keeps it the only
 * one these packages reach.
 */
export const streamHistoryArchive = async (
  compressed: Buffer<ArrayBuffer>,
  filePath: string,
  maxBytes: number,
  onChunk: (chunk: Uint8Array) => void,
  signal?: AbortSignal,
): Promise<number> => {
  const decodedBound = Math.min(maxBytes, HISTORY_ARCHIVE_MAX_DECOMPRESSED_BYTES);
  const layout = zstdSingleFrameLayout(compressed, filePath, decodedBound);
  if (layout.frameEnd !== compressed.length) {
    throw new HistoryArchiveError(filePath, new Error(`History archive is not a single zstd frame: ${filePath}`));
  }
  let fed = 0;
  const source = new ReadableStream<BufferSource>(
    {
      pull: (controller) => {
        if (fed >= compressed.length) {
          controller.close();
          return;
        }
        const next = Math.min(compressed.length, fed + READ_CHUNK_BYTES);
        controller.enqueue(compressed.subarray(fed, next));
        fed = next;
      },
    },
    { highWaterMark: 0 },
  );
  const reader = source.pipeThrough(new DecompressionStream(ZSTD_STREAM_FORMAT)).getReader();
  let decoded = 0;
  let streamEnded = false;
  const readDecoded = async () => {
    try {
      return await reader.read();
    } catch (cause) {
      streamEnded = true;
      throw new HistoryArchiveError(filePath, cause);
    }
  };
  try {
    for (;;) {
      signal?.throwIfAborted();
      const next = await readDecoded();
      if (next.done) {
        streamEnded = true;
        break;
      }
      decoded += next.value.byteLength;
      if (layout.declaredContentSize !== null && decoded > layout.declaredContentSize) {
        throw new HistoryArchiveError(
          filePath,
          new Error(`History archive content exceeds its declared size: ${filePath}`),
        );
      }
      if (decoded > decodedBound) {
        throw new HistoryArchiveError(
          filePath,
          new Error(`History archive content exceeds its ${decodedBound}-byte limit: ${filePath}`),
        );
      }
      onChunk(next.value);
    }
  } finally {
    if (!streamEnded) {
      // The failure that left the loop propagates; cancelling only releases
      // the decoder, and its own outcome adds nothing to that failure.
      await reader.cancel().then(ignoreCancellationOutcome, ignoreCancellationOutcome);
    }
  }
  if (layout.declaredContentSize !== null && decoded !== layout.declaredContentSize) {
    throw new HistoryArchiveError(
      filePath,
      new Error(`History archive content does not match its declared size: ${filePath}`),
    );
  }
  return decoded;
};

/**
 * Read a zstd archive of newline-delimited text with the same file hardening
 * and per-line bound as the plain reader. A readable archive is exactly one
 * zstd frame. `maxBytes` bounds the compressed file, which is read whole (the
 * frame walk needs all of it); a declared size is refused above the smaller of
 * `maxBytes` and `HISTORY_ARCHIVE_MAX_DECOMPRESSED_BYTES` before any decoding
 * and the decoded length must equal it, while a frame without a declaration
 * is cut off at that same bound as it decodes, so the bound holds for every
 * archive. Its lines then stream past a constant buffer like a plain
 * file's (see `streamHistoryArchive`). `bytes` reports the decoded count so
 * byte budgets follow what the parser saw. `signal` stops decoding between
 * chunks when the read is interrupted.
 */
export const visitCompressedFileLines = async (
  filePath: string,
  visit: (line: string) => void,
  maxBytes: number,
  maxLineBytes: number,
  signal?: AbortSignal,
): Promise<LocalHistoryLinesRead> => {
  const before = fs.lstatSync(filePath);
  if (before.isSymbolicLink() || !before.isFile()) {
    throw new Error(`History input is not a regular file: ${filePath}`);
  }
  if (before.size > maxBytes) {
    throw new Error(`History input exceeds its ${maxBytes}-byte limit: ${filePath}`);
  }
  // biome-ignore lint/suspicious/noBitwiseOperators: Node combines open flags as a bit mask.
  const descriptor = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  let compressed: Buffer<ArrayBuffer>;
  try {
    const opened = fs.fstatSync(descriptor);
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) {
      throw new Error(`History input changed while it was opened: ${filePath}`);
    }
    compressed = readDescriptorBounded(descriptor, filePath, maxBytes);
    const after = fs.lstatSync(filePath);
    if (after.isSymbolicLink() || after.dev !== opened.dev || after.ino !== opened.ino) {
      throw new Error(`History input changed while it was read: ${filePath}`);
    }
  } finally {
    fs.closeSync(descriptor);
  }
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const emitter = createBoundedLineEmitter(visit, maxLineBytes);
  const bytes = await streamHistoryArchive(
    compressed,
    filePath,
    maxBytes,
    (chunk) => emitter.push(decoder.decode(chunk, { stream: true })),
    signal,
  );
  emitter.push(decoder.decode());
  emitter.finish();
  return {
    bytes,
    carriageReturns: emitter.carriageReturns,
    lines: emitter.lines,
    oversizedLines: emitter.oversizedLines,
  };
};

const MAX_CONFIG_SYMLINK_DEPTH = 16;

/**
 * Configuration files are the only local-collector inputs allowed to be
 * symlinks because dotfile managers commonly project them. Inspect every link
 * in the chain before resolving the next path, then apply the normal bounded,
 * no-follow regular-file read to the final target.
 */
export const readConfigFileText = (filePath: string, maxBytes = HISTORY_FILE_MAX_BYTES): string => {
  let currentPath = path.resolve(filePath);
  const visited = new Set<string>();
  for (let depth = 0; depth <= MAX_CONFIG_SYMLINK_DEPTH; depth++) {
    const stat = fs.lstatSync(currentPath);
    if (!stat.isSymbolicLink()) {
      return readRegularFileText(currentPath, maxBytes);
    }
    if (visited.has(currentPath) || depth === MAX_CONFIG_SYMLINK_DEPTH) {
      throw new Error(`Config symlink chain is cyclic or exceeds ${MAX_CONFIG_SYMLINK_DEPTH} links: ${filePath}`);
    }
    visited.add(currentPath);
    const target = fs.readlinkSync(currentPath);
    currentPath = path.resolve(path.dirname(currentPath), target);
  }
  throw new Error(`Config symlink chain could not be resolved: ${filePath}`);
};

export const createLocalHistoryStorage = (home = os.homedir()): LocalHistoryStorage => ({
  home,
  exists: (filePath) =>
    Effect.try({
      try: () => fs.existsSync(filePath),
      catch: localHistoryError('exists', { path: filePath }),
    }),
  readText: (filePath, maxBytes = HISTORY_FILE_MAX_BYTES) =>
    Effect.try({
      try: () => readRegularFileText(filePath, maxBytes),
      catch: localHistoryError('readText', { path: filePath }),
    }),
  readConfigText: (filePath, maxBytes = HISTORY_FILE_MAX_BYTES) =>
    Effect.try({
      try: () => readConfigFileText(filePath, maxBytes),
      catch: localHistoryError('readConfigText', { path: filePath }),
    }),
  readLines: (filePath, visit, limits = {}) => {
    const maxBytes = limits.maxBytes ?? HISTORY_JSONL_MAX_BYTES;
    const maxLineBytes = limits.maxLineBytes ?? HISTORY_LINE_MAX_BYTES;
    const readFailure = (cause: unknown): LocalHistoryError =>
      localHistoryError(cause instanceof HistoryArchiveError ? 'readLines.decompress' : 'readLines', {
        path: filePath,
      })(cause);
    // An archive decodes as a stream, so its read is asynchronous and stops
    // between chunks when the reading fiber is interrupted.
    return filePath.endsWith('.zst')
      ? Effect.tryPromise({
          try: (signal) => visitCompressedFileLines(filePath, visit, maxBytes, maxLineBytes, signal),
          catch: readFailure,
        })
      : Effect.try({
          try: () => visitRegularFileLines(filePath, visit, maxBytes, maxLineBytes),
          catch: readFailure,
        });
  },
  readFileMetadata: (filePath) =>
    Effect.try({
      try: () => readRegularFileMetadata(filePath),
      catch: localHistoryError('readFileMetadata', { path: filePath }),
    }),
  readTextRange: (filePath, offset, maximumBytes) =>
    Effect.try({
      try: () => readRegularFileTextRange(filePath, offset, maximumBytes),
      catch: localHistoryError('readTextRange', { path: filePath }),
    }),
  readDir: (dirPath) =>
    Effect.try({
      try: () => {
        const directory = fs.lstatSync(dirPath);
        if (directory.isSymbolicLink() || !directory.isDirectory()) {
          throw new Error(`History scan root is not a directory: ${dirPath}`);
        }
        return fs.readdirSync(dirPath, { withFileTypes: true }).flatMap((entry) => {
          // An entry removed between the listing and its lstat (a harness
          // compressing or pruning a file mid-scan) is omitted; any other
          // failure still fails the read (ADR 0095).
          const stat = fs.lstatSync(path.join(dirPath, entry.name), { throwIfNoEntry: false });
          if (!stat) {
            return [];
          }
          return [
            {
              name: entry.name,
              isDirectory: stat.isDirectory() && !stat.isSymbolicLink(),
              isRegularFile: stat.isFile() && !stat.isSymbolicLink(),
              mtimeMs: stat.mtimeMs,
              size: stat.isFile() ? stat.size : 0,
            },
          ];
        });
      },
      catch: localHistoryError('readDir', { path: dirPath }),
    }),
  openDatabase: (dbPath) =>
    Effect.tryPromise({
      try: async () => {
        const { Database } = await import('bun:sqlite');
        const beforeIdentity = readSqliteHistoryIdentity(dbPath);
        // Bun 1.3.13 has no supported SQLITE_OPEN_NOFOLLOW option. This
        // lstat/open/post-lstat fallback rejects static redirection and
        // ordinary replacement, but not a hostile same-UID pathname race.
        // Read-only SQLite connections include committed WAL pages without
        // checkpointing or mutating the harness-owned database. On a WAL-mode
        // database without a `-wal` (its last writer closed cleanly), the open
        // creates an empty one; the identity check accepts that transition only.
        const db = new Database(dbPath, { readonly: true });
        // Harness databases reach GBs (Codex logs); with SQLite's default ~2 MB page cache,
        // any sort or group over them spills a transient B-tree to disk on every query.
        db.exec('PRAGMA cache_size = -65536');
        db.exec('PRAGMA temp_store = MEMORY');
        let closed = false;
        const rollbackAndClose = (): void => {
          if (closed) {
            return;
          }
          closed = true;
          let cleanupFailure: unknown;
          try {
            if (db.inTransaction) {
              db.exec('ROLLBACK');
            }
          } catch (cause) {
            cleanupFailure = cause;
          }
          try {
            db.close();
          } catch (cause) {
            cleanupFailure ??= cause;
          }
          if (cleanupFailure !== undefined) {
            throw cleanupFailure;
          }
        };
        try {
          db.exec('BEGIN');
          const afterIdentity = readSqliteHistoryIdentity(dbPath);
          assertStableSqliteHistoryIdentity(dbPath, beforeIdentity, afterIdentity);
        } catch (cause) {
          try {
            rollbackAndClose();
          } catch {
            // Preserve the identity/open failure after attempting both cleanup operations.
          }
          throw cause;
        }
        return {
          all: <T extends object = Record<string, unknown>>(
            sql: string,
            parameters: readonly LocalHistorySqlParameter[] = [],
          ) =>
            Effect.try({
              try: () => db.query(sql).all(...parameters) as T[],
              catch: localHistoryError('sqlite.all', { path: dbPath, sql }),
            }),
          close: Effect.try({
            try: rollbackAndClose,
            catch: localHistoryError('sqlite.close', { path: dbPath }),
          }).pipe(Effect.ignore),
        };
      },
      catch: (cause) =>
        cause instanceof LocalHistoryError ? cause : localHistoryError('openDatabase', { path: dbPath })(cause),
    }),
});

export const LocalHistoryStorageLive = Layer.succeed(LocalHistoryStorage, createLocalHistoryStorage());

export const historyPath = (storage: LocalHistoryStorage, ...segments: string[]) =>
  path.join(storage.home, ...segments);
