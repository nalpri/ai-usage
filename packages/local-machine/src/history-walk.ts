import path from 'node:path';
import { Effect, Result } from 'effect';
import { isMissingHistoryFileError, LocalHistoryError } from './errors';
import { HISTORY_SCAN_MAX_DEPTH, HISTORY_SCAN_MAX_FILES, HISTORY_SCAN_MAX_VISITED_FILES } from './history-budgets';
import type { LocalHistoryDirEntry, LocalHistoryStorage } from './local-history';

/**
 * List one directory of a walk. A subdirectory its parent listed and that is
 * gone by the time it is read was removed in between (a harness pruning or
 * moving history mid-scan): it holds nothing to collect and is skipped. The
 * walk's root, and any other failure, still fail the walk (ADR 0095).
 */
const readWalkedDirectory = (
  storage: Pick<LocalHistoryStorage, 'readDir'>,
  directory: string,
  root: string,
): Effect.Effect<LocalHistoryDirEntry[], LocalHistoryError> =>
  Effect.gen(function* () {
    const listed = yield* Effect.result(storage.readDir(directory));
    if (Result.isSuccess(listed)) {
      return listed.success;
    }
    if (directory !== root && isMissingHistoryFileError(listed.failure)) {
      return [];
    }
    return yield* Effect.fail(listed.failure);
  });

const completenessLimit = (dirPath: string, limit: string): LocalHistoryError =>
  new LocalHistoryError({
    operation: 'walkFiles.completenessLimit',
    path: dirPath,
    cause: new Error(`History scan exceeds its ${limit} limit.`),
  });

/** Returns a failure to stop the walk with it, `null` to continue. */
type HistoryFileVisitor = (filePath: string, entry: LocalHistoryDirEntry) => LocalHistoryError | null;

type HistoryDirectories = Pick<LocalHistoryStorage, 'exists' | 'readDir'>;

interface PendingDirectory {
  depth: number;
  directory: string;
}

/** Queue the subdirectories of one listed directory and visit its matching files, stopping at a visitor failure. */
const visitListedEntries = (
  current: PendingDirectory,
  entries: readonly LocalHistoryDirEntry[],
  include: (fileName: string, filePath: string) => boolean,
  pending: PendingDirectory[],
  visit: HistoryFileVisitor,
): LocalHistoryError | null => {
  for (const entry of [...entries].sort((left, right) => right.name.localeCompare(left.name))) {
    const filePath = path.join(current.directory, entry.name);
    if (entry.isDirectory) {
      pending.push({ depth: current.depth + 1, directory: filePath });
    } else if (entry.isRegularFile && include(entry.name, filePath)) {
      const failure = visit(filePath, entry);
      if (failure) {
        return failure;
      }
    }
  }
  return null;
};

/**
 * Visit every regular file under `dirPath` that `include` accepts, depth-first in a stable order,
 * never following a symlink and within `maxDepth`; a subdirectory that vanished mid-walk is
 * skipped (see `readWalkedDirectory`). A missing root is an empty history.
 */
const visitHistoryFiles = (
  storage: HistoryDirectories,
  dirPath: string,
  include: (fileName: string, filePath: string) => boolean,
  maxDepth: number,
  visit: HistoryFileVisitor,
): Effect.Effect<void, LocalHistoryError> =>
  Effect.gen(function* () {
    if (!(yield* storage.exists(dirPath))) {
      return;
    }
    const pending: PendingDirectory[] = [{ depth: 0, directory: dirPath }];
    while (pending.length > 0) {
      const current = pending.pop();
      if (!current) {
        break;
      }
      if (current.depth > maxDepth) {
        return yield* Effect.fail(
          new LocalHistoryError({
            operation: 'walkFiles.depthLimit',
            path: current.directory,
            cause: new Error(`History scan exceeds its depth limit of ${maxDepth}.`),
          }),
        );
      }
      const entries = yield* readWalkedDirectory(storage, current.directory, dirPath);
      const failure = visitListedEntries(current, entries, include, pending, visit);
      if (failure) {
        return yield* Effect.fail(failure);
      }
    }
  });

/**
 * Every matching history file, or a `walkFiles.completenessLimit` failure past `maxFiles` files or
 * `maxBytes` aggregate bytes: for callers that must see the whole tree or nothing.
 */
export const walkFiles = (
  storage: HistoryDirectories,
  dirPath: string,
  include: (fileName: string, filePath: string) => boolean,
  budgets: { maxBytes?: number; maxDepth?: number; maxFiles?: number } = {},
): Effect.Effect<string[], LocalHistoryError> =>
  Effect.gen(function* () {
    const maxBytes = budgets.maxBytes;
    const maxFiles = budgets.maxFiles ?? HISTORY_SCAN_MAX_FILES;
    const files: string[] = [];
    let aggregateBytes = 0;
    yield* visitHistoryFiles(
      storage,
      dirPath,
      include,
      budgets.maxDepth ?? HISTORY_SCAN_MAX_DEPTH,
      (filePath, entry) => {
        files.push(filePath);
        aggregateBytes += entry.size;
        return files.length > maxFiles || (maxBytes !== undefined && aggregateBytes > maxBytes)
          ? completenessLimit(dirPath, 'file or aggregate-byte')
          : null;
      },
    );
    return files;
  });

export interface NewestHistoryFiles {
  /** The kept files, in walk order. */
  files: string[];
  /** Matching files left out for the file budget. */
  omittedFiles: number;
  /** `omittedKey(fileName)` of every omitted file; the paths themselves are not kept. */
  omittedKeys: ReadonlySet<string>;
}

interface NewestCandidate {
  filePath: string;
  mtimeMs: number;
  name: string;
  order: number;
}

const newestFirst = (left: NewestCandidate, right: NewestCandidate): number =>
  right.mtimeMs - left.mtimeMs || left.filePath.localeCompare(right.filePath);

/**
 * The `maxFiles` most recently modified matching history files (ties by path), for a collector that
 * reads what it can past the file budget instead of failing (ADR 0095). Every matching file is
 * visited; at most twice `maxFiles` candidates are held at once. Past `maxVisitedFiles` matching
 * files the walk fails with `walkFiles.completenessLimit`, so the work stays bounded. A caller
 * that omitted files must treat its listing as incomplete: an omitted file is indistinguishable
 * from a pruned one.
 */
export const walkNewestFiles = (
  storage: HistoryDirectories,
  dirPath: string,
  include: (fileName: string, filePath: string) => boolean,
  omittedKey: (fileName: string) => string,
  budgets: { maxDepth?: number; maxFiles?: number; maxVisitedFiles?: number } = {},
): Effect.Effect<NewestHistoryFiles, LocalHistoryError> =>
  Effect.gen(function* () {
    const maxFiles = budgets.maxFiles ?? HISTORY_SCAN_MAX_FILES;
    const maxVisitedFiles = budgets.maxVisitedFiles ?? HISTORY_SCAN_MAX_VISITED_FILES;
    const omittedKeys = new Set<string>();
    let candidates: NewestCandidate[] = [];
    let visited = 0;
    const keepNewest = (): void => {
      candidates.sort(newestFirst);
      for (const omitted of candidates.slice(maxFiles)) {
        omittedKeys.add(omittedKey(omitted.name));
      }
      candidates = candidates.slice(0, maxFiles);
    };
    yield* visitHistoryFiles(
      storage,
      dirPath,
      include,
      budgets.maxDepth ?? HISTORY_SCAN_MAX_DEPTH,
      (filePath, entry) => {
        visited += 1;
        if (visited > maxVisitedFiles) {
          return completenessLimit(dirPath, 'visited-file');
        }
        candidates.push({ filePath, mtimeMs: entry.mtimeMs, name: entry.name, order: visited });
        if (candidates.length >= Math.max(1, 2 * maxFiles)) {
          keepNewest();
        }
        return null;
      },
    );
    keepNewest();
    return {
      files: candidates.sort((left, right) => left.order - right.order).map(({ filePath }) => filePath),
      omittedFiles: visited - candidates.length,
      omittedKeys,
    };
  });
