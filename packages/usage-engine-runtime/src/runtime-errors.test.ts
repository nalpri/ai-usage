import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { BoundedProcessError } from '@ai-usage/local-machine/bounded-process';
import { LocalHistoryError } from '@ai-usage/local-machine/errors';
import { ServedRevisionQueryError } from '@ai-usage/report-data/served-revision-query';
import { UsageMergeError } from '@ai-usage/usage-merge';
import { UsageStoreError } from '@ai-usage/usage-store/writer';
import { ProviderQuotaRefreshAborted } from './provider-quota';
import { projectEngineFailureCause, UsageEngineCommandError, UsageEngineFatalConsistencyError } from './runtime-errors';
import { SourceRunError } from './source-adapters';
import { SourceControlCommandError } from './source-control';

const PRIVATE_ROOT = '/tmp/ai-usage-private-root';
const PRIVATE_PATH = `${PRIVATE_ROOT}/projects/session.jsonl`;
const PRIVATE_DB = `${PRIVATE_ROOT}/usage.sqlite`;

const errno = (code: string): Error =>
  Object.assign(new Error(`${code}: no such file or directory, open '${PRIVATE_PATH}'`), { code });

// Mirrors `usageStoreError(...)`: its message embeds the database path and the cause text.
const storeError = (operation: string, reason: UsageStoreError['reason'], cause: unknown): UsageStoreError =>
  new UsageStoreError({
    cause,
    message: `${operation} ${PRIVATE_DB}: ${cause instanceof Error ? cause.message : String(cause)}`,
    operation,
    reason,
  });

const wrapped = (cause: unknown): SourceRunError =>
  new SourceRunError({ cause, message: `Claude history failed at ${PRIVATE_PATH}`, sourceId: 'claude.sessions' });

const leakedPrivateText = (value: unknown): string[] => {
  const serialized = JSON.stringify(value);
  return [PRIVATE_ROOT, 'no such file', 'Claude history failed', 'Bearer', 'SELECT', 'claude.sessions'].filter(
    (leaked) => serialized.includes(leaked),
  );
};

const sqliteFailure = (): unknown => {
  const database = new Database(':memory:');
  try {
    database.run('SELEC private_column FROM private_table');
  } catch (error) {
    return error;
  } finally {
    database.close();
  }
  throw new Error('The invalid statement unexpectedly succeeded.');
};

describe('engine failure-cause rules', () => {
  test('a source run that wraps a local-history read projects the read, its operation and its errno', () => {
    const projected = projectEngineFailureCause(
      wrapped(new LocalHistoryError({ cause: errno('ENOENT'), operation: 'readLines', path: PRIVATE_PATH })),
    );
    expect(projected).toEqual({ code: 'ENOENT', operation: 'readLines', tag: 'LocalHistoryError' });
    expect(leakedPrivateText(projected)).toEqual([]);
  });

  test('a local-history SQL failure never projects its statement', () => {
    const projected = projectEngineFailureCause(
      wrapped(
        new LocalHistoryError({
          cause: sqliteFailure(),
          operation: 'sqlite.all',
          path: PRIVATE_DB,
          sql: 'SELECT private_column FROM private_table',
        }),
      ),
    );
    expect(projected).toEqual({ code: 'SQLITE_ERROR', operation: 'sqlite.all', tag: 'LocalHistoryError' });
    expect(leakedPrivateText(projected)).toEqual([]);
  });

  test('a usage-store failure projects its operation and closed reason, never its path-bearing message', () => {
    const projected = projectEngineFailureCause(
      storeError('publishServedReportRevision', 'busy', new Error('Bearer private-token')),
    );
    expect(projected).toEqual({ code: 'busy', operation: 'publishServedReportRevision', tag: 'UsageStoreError' });
    expect(leakedPrivateText(projected)).toEqual([]);
    expect(projectEngineFailureCause(wrapped(storeError('importMergeRows', 'storage-failure', 'x')))).toEqual({
      code: 'storage-failure',
      operation: 'importMergeRows',
      tag: 'UsageStoreError',
    });
  });

  test('merge, process, command and query failures project their closed reasons', () => {
    expect(
      projectEngineFailureCause(
        new UsageMergeError({
          cause: storeError('importMergeRows', 'busy', 'x'),
          message: `merge ${PRIVATE_PATH}`,
          operation: 'confirmManualMergeBundle',
          reason: 'store-failed',
        }),
      ),
    ).toEqual({ code: 'store-failed', operation: 'confirmManualMergeBundle', tag: 'UsageMergeError' });
    expect(
      projectEngineFailureCause(wrapped(new BoundedProcessError({ kind: 'timed-out', message: 'Bounded process' }))),
    ).toEqual({ code: 'timed-out', tag: 'BoundedProcessError' });
    expect(
      projectEngineFailureCause(new UsageEngineCommandError('merge-invalid-json', `The file ${PRIVATE_PATH} failed.`)),
    ).toEqual({ code: 'merge-invalid-json', tag: 'UsageEngineCommandError' });
    expect(
      projectEngineFailureCause(
        new SourceControlCommandError({ message: 'Unknown collection source.', reason: 'unknown-source' }),
      ),
    ).toEqual({ code: 'unknown-source', tag: 'SourceControlCommandError' });
    expect(
      projectEngineFailureCause(
        new ServedRevisionQueryError({ message: `query ${PRIVATE_DB}`, reason: 'revision-mismatch' }),
      ),
    ).toEqual({ code: 'revision-mismatch', tag: 'ServedRevisionQueryError' });
    expect(projectEngineFailureCause(new ProviderQuotaRefreshAborted({ message: 'aborted' }))).toEqual({
      tag: 'ProviderQuotaRefreshAborted',
    });
    expect(projectEngineFailureCause(new UsageEngineFatalConsistencyError([new Error(PRIVATE_PATH)], 'x'))).toEqual({
      tag: 'UsageEngineFatalConsistencyError',
    });
  });

  test('a Bun SQLite failure projects its result code', () => {
    expect(projectEngineFailureCause(sqliteFailure())).toEqual({ code: 'SQLITE_ERROR', tag: 'SQLiteError' });
  });

  test('builtins project their name only, and unknown values are visible as unclassified', () => {
    const syntax = projectEngineFailureCause(new SyntaxError(`Unexpected token in ${PRIVATE_PATH}`));
    expect(syntax).toEqual({ tag: 'SyntaxError' });
    expect(leakedPrivateText(syntax)).toEqual([]);
    const aborted = new Error('The usage engine operation was aborted.');
    aborted.name = 'AbortError';
    expect(projectEngineFailureCause(aborted)).toEqual({ tag: 'AbortError' });
    expect(projectEngineFailureCause(new DOMException('timed out', 'TimeoutError'))).toEqual({ tag: 'TimeoutError' });
    expect(projectEngineFailureCause(wrapped({ code: 'ENOENT', reason: PRIVATE_PATH }))).toEqual({
      tag: 'SourceRunError',
    });
    expect(projectEngineFailureCause(PRIVATE_PATH)).toEqual({ tag: 'unclassified' });
  });
});
