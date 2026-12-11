import type { WorkJournalSessionCard } from '@ai-usage/report-core/work-journal-session';
import { queryWorkJournalSessionCard } from '@ai-usage/report-data/work-journal-session-read';
import { usageStoreErrorReasonFrom } from '@ai-usage/usage-store/reader';
import type { WorkJournalSessionInput } from '@ai-usage/web-contract/work';
import { Effect, type Result } from 'effect';
import type { RuntimeMode } from '../lib/foundation/runtime-mode';
import { WorkAttentionReadError } from '../lib/server/rpc/work';
import { getServerRuntimeMode } from './runtime-mode.server';
import { resolveUsageWebRuntimePaths } from './usage-runtime-paths.server';

/**
 * The server side of `work.journalSession` (ADR 0120): the card of one Journal session, read from
 * the usage store read-only through the one read model in `report-data`. The Journal itself stays a
 * live disk read; this is the only place where it joins the store. The demo has no store to read,
 * and the e2e runtime answers a synthetic card instead of opening one.
 * A failure throws a `WorkAttentionReadError` naming one of the procedure's declared errors, with a
 * public message that never carries a path; the store's failure stays its cause.
 */

export interface WorkJournalSessionServerOptions {
  /** Overrides the runtime database path; tests point it at a disposable store. */
  readonly dbPath?: string;
  readonly mode?: RuntimeMode;
  readonly signal?: AbortSignal;
}

const INCOMPATIBLE_STORE_REASONS = new Set(['corrupt', 'schema-too-new', 'schema-too-old']);

const readCard = async (input: {
  readonly dbPath: string;
  readonly request: WorkJournalSessionInput;
  readonly signal?: AbortSignal;
}): Promise<WorkJournalSessionCard> => {
  input.signal?.throwIfAborted();
  let result: Result.Result<WorkJournalSessionCard, unknown>;
  try {
    result = await Effect.runPromise(
      Effect.result(queryWorkJournalSessionCard({ cliSessionId: input.request.cliSessionId, dbPath: input.dbPath })),
      input.signal === undefined ? undefined : { signal: input.signal },
    );
  } catch (error) {
    input.signal?.throwIfAborted();
    throw error;
  }
  input.signal?.throwIfAborted();
  if (result._tag === 'Success') {
    return result.success;
  }
  const cause = { cause: result.failure };
  const reason = usageStoreErrorReasonFrom(result.failure);
  if (reason === 'schema-too-old') {
    throw new WorkAttentionReadError(
      'IncompatibleStore',
      'The usage store has not been upgraded for this version yet; the engine upgrades it when it next starts.',
      cause,
    );
  }
  if (reason !== undefined && INCOMPATIBLE_STORE_REASONS.has(reason)) {
    throw new WorkAttentionReadError(
      'IncompatibleStore',
      'The usage store is not compatible with this version of the application.',
      cause,
    );
  }
  throw new WorkAttentionReadError('Unavailable', 'The session could not be read from the usage store.', cause);
};

export const readWorkJournalSessionForServer = async (
  request: WorkJournalSessionInput,
  options: WorkJournalSessionServerOptions = {},
): Promise<WorkJournalSessionCard> => {
  const mode = options.mode ?? getServerRuntimeMode();
  if (mode === 'demo') {
    throw new WorkAttentionReadError('ForbiddenDemo', 'Session cards are unavailable in demo mode.');
  }
  if (mode === 'e2e') {
    const fixture = await import('./work-journal-e2e-fixture.server');
    return fixture.e2eWorkJournalSessionCard(request.cliSessionId, Date.now());
  }
  return await readCard({
    dbPath: options.dbPath ?? resolveUsageWebRuntimePaths().databasePath,
    request,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
};
