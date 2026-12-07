import { readLocalSessionAnalysis } from '@ai-usage/local-machine/session-detail';
import { harnessDisplayLabel } from '@ai-usage/report-core/harness-metadata';
import {
  compareSessionProjectionFacts,
  type LocalSessionAnalysis,
  parseSessionDetailRequest,
  parseSessionDetailResponse,
  type SessionDetailAnchorResult,
  type SessionDetailHarnessKey,
  type SessionDetailRequest,
  type SessionDetailResponse,
  supportsSessionDetailHarness,
} from '@ai-usage/report-core/session-detail';
import type { SessionQueryServerResult } from '@ai-usage/report-core/session-query';
import { authorizeLocalSessionAnchor } from './local-session-authority.server';
import { runRevisionQueryForServer } from './revision-query-runner.server';
import type { UsageLocalRowIdentity } from './usage-read-model.server';
import { resolveUsageReadModelForServer } from './usage-read-model-resolver.server';

export interface SessionDetailServerDependencies {
  readAnalysis: (
    harnessKey: SessionDetailHarnessKey,
    sourceSessionId: string,
    signal?: AbortSignal,
  ) => Promise<LocalSessionAnalysis | null>;
  /** When local history last confirmed this machine's stored row of the session (`last_seen_at`); `null` without one. */
  readLastSeen: (identity: UsageLocalRowIdentity, signal?: AbortSignal) => Promise<string | null>;
  readMachine: () => Promise<{ id: string }>;
  resolveAnchor: (request: SessionDetailRequest) => Promise<SessionQueryServerResult<SessionDetailAnchorResult>>;
}

const defaultDependencies = (signal?: AbortSignal): SessionDetailServerDependencies => ({
  readAnalysis: async (harnessKey, sourceSessionId, requestSignal) => {
    signal?.throwIfAborted();
    const analysis = await readLocalSessionAnalysis(
      { harnessKey, sourceSessionId },
      requestSignal === undefined ? {} : { signal: requestSignal },
    );
    signal?.throwIfAborted();
    return analysis;
  },
  readLastSeen: async (identity, requestSignal) =>
    await (await resolveUsageReadModelForServer()).readLocalRowLastSeen(
      identity,
      requestSignal === undefined ? {} : { signal: requestSignal },
    ),
  readMachine: async () =>
    await (await resolveUsageReadModelForServer()).readLocalMachine(signal === undefined ? {} : { signal }),
  resolveAnchor: (request) =>
    runRevisionQueryForServer('session-detail-anchor', request, undefined, signal === undefined ? {} : { signal }),
});

const unavailable = (
  reason: Extract<SessionDetailResponse, { status: 'unavailable' }>['reason'],
  message: string,
): SessionDetailResponse => ({ message, reason, status: 'unavailable' });

/**
 * The `not-found` answer, dated with the stored row's last confirmation by local history when the store has
 * one. The date is supplementary to a fact already stated, so a store read failure is the one tolerated
 * omission: the answer keeps today's message without it (plan 155, design decision 3). An abort still wins.
 */
const notFound = async (
  identity: UsageLocalRowIdentity & { readonly harnessKey: SessionDetailHarnessKey },
  readLastSeen: SessionDetailServerDependencies['readLastSeen'],
  signal: AbortSignal | undefined,
): Promise<SessionDetailResponse> => {
  const response = unavailable(
    'not-found',
    `The local ${harnessDisplayLabel(identity.harnessKey)} history for this session is no longer available.`,
  );
  let dated: SessionDetailResponse = response;
  try {
    const lastReadFromLocalHistoryAt = await readLastSeen(identity, signal);
    if (lastReadFromLocalHistoryAt !== null) {
      dated = parseSessionDetailResponse({ ...response, lastReadFromLocalHistoryAt });
    }
  } catch {
    // Tolerated omission, see above.
  }
  signal?.throwIfAborted();
  return dated;
};

export const getLocalSessionDetailForServer = async (
  input: SessionDetailRequest,
  dependencies?: SessionDetailServerDependencies,
  options: { readonly signal?: AbortSignal } = {},
): Promise<SessionDetailResponse> => {
  options.signal?.throwIfAborted();
  const activeDependencies = dependencies ?? defaultDependencies(options.signal);
  const request = parseSessionDetailRequest(input);
  const anchorResult = await activeDependencies.resolveAnchor(request);
  options.signal?.throwIfAborted();
  if (!anchorResult.ok) {
    if (anchorResult.error.tag === 'RevisionExpired') {
      return unavailable('revision-expired', 'This report revision is no longer available.');
    }
    return unavailable('history-unavailable', 'The report row could not be read safely.');
  }
  const anchor = anchorResult.data.anchor;
  if (!anchor) {
    return unavailable('report-row-not-found', 'This row does not exist in the requested report revision.');
  }
  if (!(anchor.harnessKey && anchor.machineId && anchor.sourceSessionId)) {
    return unavailable(
      'report-provenance-unavailable',
      'This report row does not include enough provenance to find local history.',
    );
  }
  if (!supportsSessionDetailHarness(anchor.harnessKey)) {
    return unavailable('unsupported', 'Detailed chronology is not available for this harness yet.');
  }

  const authorization = await authorizeLocalSessionAnchor(anchor, activeDependencies.readMachine);
  options.signal?.throwIfAborted();
  if (authorization.status === 'unauthorized') {
    if (authorization.reason === 'not-local') {
      return unavailable('not-local', 'Detailed chronology is only available on the session source machine.');
    }
    if (authorization.reason === 'provenance-unavailable') {
      return unavailable(
        'report-provenance-unavailable',
        'This report row does not include enough provenance to find local history.',
      );
    }
    return unavailable('history-unavailable', 'The local machine identity could not be read safely.');
  }

  try {
    const analysis = await activeDependencies.readAnalysis(anchor.harnessKey, anchor.sourceSessionId, options.signal);
    options.signal?.throwIfAborted();
    if (!analysis) {
      const identity = {
        harnessKey: anchor.harnessKey,
        machineId: anchor.machineId,
        sourceSessionId: anchor.sourceSessionId,
      };
      return await notFound(identity, activeDependencies.readLastSeen, options.signal);
    }
    return parseSessionDetailResponse({
      consistency: compareSessionProjectionFacts(anchor.projection, analysis.projection),
      detail: analysis.detail,
      revision: request.revision,
      status: 'available',
    });
  } catch {
    options.signal?.throwIfAborted();
    return unavailable(
      'history-unavailable',
      `The local ${harnessDisplayLabel(anchor.harnessKey)} history could not be read safely.`,
    );
  }
};
