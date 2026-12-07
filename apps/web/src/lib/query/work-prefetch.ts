import type { FetchStatus, QueryStatus } from '@tanstack/svelte-query';
import { ReportBootstrapUnavailableError, reportUnavailableCopy } from '../features/report/core/report-errors';
import { createReportClient } from '../rpc/report-client';
import { createSessionClientAdapter, type SessionClientAdapter } from '../rpc/session-client';
import { resolveWorkAttentionClient, type WorkAttentionClient } from '../rpc/work-attention-client';
import type { WebQueryRuntime } from './composition';
import { reportBootstrapQueryOptions } from './options/report';
import { SessionRevisionExpiredError } from './options/session-window';
import { workSessionsOptions } from './options/work';
import {
  WorkAttentionQueryError,
  type WorkContextSearchRead,
  workAttentionQueryOptions,
  workAttentionRequest,
} from './options/work-attention';
import { type QueryFailureObservation, retainedServerFailureFor } from './retained-failure.svelte';

export interface WorkLoadFailure {
  readonly kind: 'attention-unavailable' | 'bootstrap-unavailable' | 'revision-expired' | 'session-unavailable';
  readonly message: string;
}

/**
 * The request the Work sessions list reads, as the server and the page compare it: the bootstrap read
 * while no revision is known (`revision` is `null`), then the sessions read of that revision.
 */
export const workSessionsRequestKey = (revision: string | null): string =>
  JSON.stringify(revision === null ? { stage: 'bootstrap' } : { revision, stage: 'sessions' });

/** The served session roots could not be prefetched for `request` (`workSessionsRequestKey`). */
export interface WorkSessionsLoadFailure extends WorkLoadFailure {
  readonly request: string;
}

/** The Work sessions list is unavailable; `message` is the reason it names, when one is known. */
export interface WorkSessionsFailure {
  readonly message: string | null;
}

/** What the browser observes of the two reads behind the Work sessions list. */
export interface WorkSessionsObservation {
  /** The browser bootstrap read; `failure` is kept as `createRetainedQueryFailure` keeps it, through a pending Retry. */
  readonly bootstrap: { readonly failure: unknown; readonly status: QueryStatus };
  /** The revision the sessions list reads; `null` while no bootstrap has answered one. */
  readonly revision: string | null;
  /**
   * The browser sessions read of `revision`, as its infinite query reports it; `failure` is kept as
   * `createRetainedQueryFailure` keeps it, keyed by that revision, through a pending Retry.
   */
  readonly sessions: { readonly failure: unknown; readonly isPlaceholderData: boolean; readonly status: QueryStatus };
}

/** A read whose failure is kept, even through a pending Retry, has failed. */
const readStatus = (failure: unknown, status: QueryStatus): QueryStatus => (failure ? 'error' : status);

/** A list shown as a placeholder from another revision (`keepPreviousData`) is not an answer: the read is pending. */
const sessionsReadStatus = (isPlaceholderData: boolean, status: QueryStatus): QueryStatus =>
  isPlaceholderData ? 'pending' : status;

/**
 * The sessions read of the revision the page reads, as its failure is kept (`sessionsReadStatus`). The page
 * keeps its sessions failure over this observation (`createRetainedQueryFailure`), so the failure, its region
 * and its focused Retry stay until the read of the same revision answers.
 */
export const workSessionsReadObservation = (sessions: {
  readonly error: Error | null;
  readonly fetchStatus: FetchStatus;
  readonly isPlaceholderData: boolean;
  readonly status: QueryStatus;
}): QueryFailureObservation => ({
  error: sessions.error,
  fetchStatus: sessions.fetchStatus,
  status: sessionsReadStatus(sessions.isPlaceholderData, sessions.status),
});

/**
 * The request the page observes and the browser state of its read: the bootstrap read until it answers a
 * revision, then the sessions read of that revision. A read whose failure is kept through its pending Retry
 * has failed. A list still shown from the previous revision (`keepPreviousData`) has not read the new one:
 * it is pending (`workSessionsReadObservation`).
 */
export const observedWorkSessionsRequest = (
  observation: WorkSessionsObservation,
): { readonly request: string; readonly status: QueryStatus } => {
  if (observation.revision === null) {
    const { failure, status } = observation.bootstrap;
    return { request: workSessionsRequestKey(null), status: readStatus(failure, status) };
  }
  const { failure, isPlaceholderData, status } = observation.sessions;
  return {
    request: workSessionsRequestKey(observation.revision),
    status: readStatus(failure, sessionsReadStatus(isPlaceholderData, status)),
  };
};

/**
 * Whether the Work sessions list is unavailable (`null` when it is not): a failed browser bootstrap
 * read, with its refusal's sentence; else the server's failure while the browser observes the request it
 * names and has neither read nor failed it (`retainedServerFailureFor`); else a failed browser sessions
 * read. A request that is only pending is being read, which is not a failure.
 */
export const workSessionsFailure = (
  serverFailure: WorkSessionsLoadFailure | null,
  observation: WorkSessionsObservation,
): WorkSessionsFailure | null => {
  const bootstrapFailure = observation.bootstrap.failure;
  if (bootstrapFailure) {
    return {
      message:
        bootstrapFailure instanceof ReportBootstrapUnavailableError
          ? reportUnavailableCopy(bootstrapFailure.reason)
          : null,
    };
  }
  const observed = observedWorkSessionsRequest(observation);
  const server = retainedServerFailureFor(serverFailure, observed.request, observed.status);
  if (server) {
    return { message: server.message };
  }
  return observation.sessions.failure ? { message: null } : null;
};

/**
 * The server's failure as the page keeps it after one more observation: still kept only while it is shown
 * (`retainedServerFailureFor` over the observed request), dropped otherwise. The page feeds the result back
 * as `kept`, so a request the browser has read, failed or left never shows the server's failure again.
 */
export const keptWorkSessionsServerFailure = (
  kept: WorkSessionsLoadFailure | null,
  observation: WorkSessionsObservation,
): WorkSessionsLoadFailure | null => {
  const observed = observedWorkSessionsRequest(observation);
  return retainedServerFailureFor(kept, observed.request, observed.status);
};

/** Each Work surface fails on its own: a missing dataset never hides the served session roots, nor the reverse. */
export interface WorkPrefetchFailures {
  readonly attention: WorkLoadFailure | null;
  readonly sessions: WorkSessionsLoadFailure | null;
}

/**
 * Where each surface reads from. `null` means the runtime's RPC client; a synthetic source never
 * touches a transport. The demo runs both synthetic; the e2e runtime keeps synthetic session roots
 * while the attention dataset comes from the served read model.
 */
export interface WorkPrefetchSources {
  readonly attention: WorkAttentionClient | null;
  readonly sessions: { readonly client: SessionClientAdapter; readonly revision: string } | null;
}

export const LIVE_WORK_SOURCES: WorkPrefetchSources = { attention: null, sessions: null };

const serverContext = { browser: false, enabled: false } as const;

const isAbort = (cause: unknown): boolean => cause instanceof Error && cause.name === 'AbortError';

/** Typed, fixed wording per failure class; no transport or server message reaches the page payload. */
const attentionFailureFor = (cause: unknown): WorkLoadFailure => {
  if (cause instanceof WorkAttentionQueryError) {
    switch (cause.tag) {
      case 'ForbiddenDemo':
        return { kind: 'attention-unavailable', message: 'The demo runtime serves no declared outcomes.' };
      case 'IncompatibleStore':
        return {
          kind: 'attention-unavailable',
          message: 'The local store is older than this build; declared outcomes cannot be read until it is upgraded.',
        };
      case 'MalformedResponse':
        return {
          kind: 'attention-unavailable',
          message: 'The declared outcomes response did not match the shared contract and was not displayed.',
        };
      default:
        break;
    }
  }
  return { kind: 'attention-unavailable', message: 'Declared outcomes could not be read from the local store.' };
};

const prefetchAttention = async (
  runtime: WebQueryRuntime,
  client: WorkAttentionClient,
  context: WorkContextSearchRead,
): Promise<WorkLoadFailure | null> => {
  if (!context.ok) {
    return { kind: 'attention-unavailable', message: context.error.message };
  }
  try {
    await runtime.queryClient.query(workAttentionQueryOptions(client, context.input, serverContext));
    return null;
  } catch (cause) {
    if (isAbort(cause)) {
      throw cause;
    }
    return attentionFailureFor(cause);
  }
};

/** Typed, fixed wording per failure class of the session roots; `null` when there is nothing to show yet. */
const sessionsFailureFor = (cause: unknown, stage: 'bootstrap' | 'sessions'): WorkLoadFailure | null => {
  if (cause instanceof ReportBootstrapUnavailableError) {
    // No store or no report yet: the Work page has no session roots to show, which is not a failure.
    if (cause.reason === 'no-publication' || cause.reason === 'no-store') {
      return null;
    }
    return { kind: 'bootstrap-unavailable', message: reportUnavailableCopy(cause.reason) };
  }
  if (cause instanceof SessionRevisionExpiredError) {
    return {
      kind: 'revision-expired',
      message: 'The stored session revision expired before it could be read.',
    };
  }
  return stage === 'bootstrap'
    ? {
        kind: 'bootstrap-unavailable',
        message: 'The report observation could not be read from the local store.',
      }
    : {
        kind: 'session-unavailable',
        message: 'Session observations could not be read from the stored revision.',
      };
};

const prefetchSessions = async (
  runtime: WebQueryRuntime,
  synthetic: WorkPrefetchSources['sessions'],
): Promise<WorkSessionsLoadFailure | null> => {
  if (synthetic) {
    await runtime.queryClient.infiniteQuery(workSessionsOptions(synthetic.client, synthetic.revision));
    return null;
  }
  // The request a failure is met for: the bootstrap read, then the sessions read of its revision.
  let revision: string | null = null;
  try {
    const bootstrap = await runtime.queryClient.query(
      reportBootstrapQueryOptions(createReportClient(runtime.rpc), { browser: false }),
    );
    revision = bootstrap.manifest.revision;
    await runtime.queryClient.infiniteQuery(
      workSessionsOptions(createSessionClientAdapter(runtime.rpc.session), revision),
    );
    return null;
  } catch (cause) {
    if (isAbort(cause)) {
      throw cause;
    }
    const failure = sessionsFailureFor(cause, revision === null ? 'bootstrap' : 'sessions');
    return failure && { ...failure, request: workSessionsRequestKey(revision) };
  }
};

/**
 * One bounded Work page, acquired and hydrated under the existing named Query policies: the
 * attention dataset on the collection cadence, the served session roots on their immutable revision.
 */
export const prefetchWorkQueries = async (
  runtime: WebQueryRuntime,
  sources: WorkPrefetchSources = LIVE_WORK_SOURCES,
  context: WorkContextSearchRead = { ok: true, input: workAttentionRequest() },
): Promise<WorkPrefetchFailures> => {
  const attention = await prefetchAttention(
    runtime,
    sources.attention ?? resolveWorkAttentionClient(runtime.rpc),
    context,
  );
  const sessions = await prefetchSessions(runtime, sources.sessions);
  return { attention, sessions };
};
