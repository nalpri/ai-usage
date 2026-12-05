import path from 'node:path';
import { Effect, Result } from 'effect';
import { isMissingHistoryFileError, LocalHistoryError } from './errors';
import { HISTORY_SCAN_MAX_DEPTH, HISTORY_SCAN_MAX_FILES } from './history-budgets';
import type { LocalHistoryDirEntry, LocalHistoryStorage } from './local-history';

/**
 * List one directory of a walk. A subdirectory its parent listed and that is
 * gone by the time it is read was removed in between (a harness pruning or
 * moving history mid-scan): it holds nothing to collect and is skipped. The
 * walk's root, and any other failure, still fail the walk (ADR 0095).
 */
const readWalkedDirectory = (
  storage: LocalHistoryStorage,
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

export const walkFiles = (
  storage: LocalHistoryStorage,
  dirPath: string,
  include: (fileName: string, filePath: string) => boolean,
  budgets: { maxBytes?: number; maxDepth?: number; maxFiles?: number } = {},
): Effect.Effect<string[], LocalHistoryError> =>
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
  Effect.gen(function* () {
    if (!(yield* storage.exists(dirPath))) {
      return [];
    }

    const maxBytes = budgets.maxBytes;
    const maxDepth = budgets.maxDepth ?? HISTORY_SCAN_MAX_DEPTH;
    const maxFiles = budgets.maxFiles ?? HISTORY_SCAN_MAX_FILES;
    const files: string[] = [];
    const pending = [{ depth: 0, directory: dirPath }];
    let aggregateBytes = 0;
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
      const entries = (yield* readWalkedDirectory(storage, current.directory, dirPath)).sort((left, right) =>
        right.name.localeCompare(left.name),
      );
      for (const entry of entries) {
        const filePath = path.join(current.directory, entry.name);
        if (entry.isDirectory) {
          pending.push({ depth: current.depth + 1, directory: filePath });
        } else if (entry.isRegularFile && include(entry.name, filePath)) {
          files.push(filePath);
          aggregateBytes += entry.size;
          if (files.length > maxFiles || (maxBytes !== undefined && aggregateBytes > maxBytes)) {
            return yield* Effect.fail(
              new LocalHistoryError({
                operation: 'walkFiles.completenessLimit',
                path: dirPath,
                cause: new Error('History scan exceeds its file or aggregate-byte limit.'),
              }),
            );
          }
        }
      }
    }
    return files;
  });
