import { Data } from 'effect';

export class LocalHistoryError extends Data.TaggedError('LocalHistoryError')<{
  readonly operation: string;
  readonly path?: string;
  readonly sql?: string;
  readonly cause: unknown;
}> {}

export interface LocalHistoryWarning {
  readonly affectedSessions?: number;
  readonly harness?: string;
  readonly lastObservedAt?: string;
  readonly message: string;
  readonly operation: string;
  readonly path?: string;
  // How many local records the collector rejected. A message may be built from a path or a SQL
  // statement, so the control plane cannot forward it; a count carries no local detail and can.
  readonly rejectedRecords?: number;
  readonly sql?: string;
  // How many sessions the pass held back because a copy of them sat in a file it did not read.
  // Like `rejectedRecords`, a count carries no local detail, so the control plane can publish it.
  readonly withheldSessions?: number;
}

/**
 * The read failed because the path no longer exists (`ENOENT`): the file was
 * listed and then removed or moved, as Codex does when it compresses or
 * archives a rollout, rather than being unreadable where it stands.
 */
export const isMissingHistoryFileError = (error: LocalHistoryError): boolean => {
  const { cause } = error;
  return typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT';
};

const causeMessage = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export const formatLocalHistoryError = (error: LocalHistoryError) => {
  const target = localHistoryErrorTarget(error);
  return `${error.operation}${target}: ${causeMessage(error.cause)}`;
};

const localHistoryErrorTarget = (error: LocalHistoryError) => {
  if (error.path) {
    return ` ${error.path}`;
  }
  if (error.sql) {
    return ` SQL ${JSON.stringify(error.sql)}`;
  }
  return '';
};

export const localHistoryWarningFromError = (
  error: LocalHistoryError,
  options: { harness?: string; message?: string } = {},
): LocalHistoryWarning => ({
  operation: error.operation,
  message: options.message ? `${options.message}: ${formatLocalHistoryError(error)}` : formatLocalHistoryError(error),
  ...(options.harness ? { harness: options.harness } : {}),
  ...(error.path ? { path: error.path } : {}),
  ...(error.sql ? { sql: error.sql } : {}),
});
