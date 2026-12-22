import { prepareFocusedOverview } from '@ai-usage/report-core/focused-report-query';
import { prepareSessionQuery } from '@ai-usage/report-core/session-query';
import { type QueryClient, queryOptions } from '@tanstack/svelte-query';
import type {
  FocusedReportCommit,
  FocusedReportDescriptor,
  FocusedReportDestination,
} from '../../features/report/composition/report-destination';
import {
  destinationFingerprint,
  FocusedReportRevisionExpiredError,
  initialFocusedReportDescriptor,
  overviewRequestFor,
} from '../../features/report/composition/report-destination';
import type { SessionClientAdapter } from '../../rpc/session-client';
import { currentAliasKey } from '../keys';
import { queryPolicy } from '../policies';
import type { ReportQueryClient } from './report';
import { reportBootstrapQueryOptions, reportBreakdownQueryOptions, reportOverviewQueryOptions } from './report';
import {
  ensureSessionWindow,
  initialSessionWindowIntent,
  SessionRevisionExpiredError,
  type SessionWindowIntent,
  type SessionWindowQueryData,
  sessionWindowIntentFingerprint,
  snapshotSessionWindowIntent,
} from './session-window';

export type ReportDestinationQueryKey = ReturnType<typeof currentAliasKey>;
export type ReportDestinationExactQueryKey = readonly [
  'web',
  'immutable-revision',
  'report-destination',
  revision: string,
  captureFingerprint: string,
  destinationFingerprint: string,
  sessionWindowFingerprint: string,
];

export interface ReportDestinationQueryData extends FocusedReportCommit {
  readonly sessions?: SessionWindowQueryData;
}

export interface ReportDestinationQueryExecution {
  readonly browser: boolean;
  readonly preserveSessionRevision?: boolean;
}

export interface ReportDestinationQueryDependencies {
  readonly queryClient: QueryClient;
  readonly reportClient: ReportQueryClient;
  readonly sessionClient: SessionClientAdapter;
}

export const reportDestinationKey = (): ReportDestinationQueryKey => currentAliasKey('report-destination');

export const reportDestinationExactKey = (
  destination: FocusedReportDestination,
  descriptor: FocusedReportDescriptor,
  intent: SessionWindowIntent = initialSessionWindowIntent(),
): ReportDestinationExactQueryKey => [
  'web',
  'immutable-revision',
  'report-destination',
  descriptor.revision,
  descriptor.captureFingerprint,
  destinationFingerprint(destination),
  destination.kind === 'sessions' ? sessionWindowIntentFingerprint(intent) : 'no-session-window',
];

// The failures of the shared bootstrap Query met while reading a destination, kept as the same
// objects so every classification of their type still applies.
const bootstrapReadFailures = new WeakSet<object>();

/**
 * Whether a destination read failed because it could not read the bootstrap, whatever the type of
 * that failure (a typed refusal, a transport or server failure). The bootstrap Query owns such a
 * failure, and the surface that observes it shows it and its Retry.
 */
export const isReportBootstrapReadFailure = (cause: unknown): boolean =>
  typeof cause === 'object' && cause !== null && bootstrapReadFailures.has(cause);

const descriptorFor = async (
  dependencies: ReportDestinationQueryDependencies,
  force: boolean,
): Promise<FocusedReportDescriptor> => {
  const bootstrapOptions = reportBootstrapQueryOptions(dependencies.reportClient, { browser: true });
  if (force) {
    await dependencies.queryClient.invalidateQueries({
      exact: true,
      queryKey: bootstrapOptions.queryKey,
      refetchType: 'none',
    });
  }
  const bootstrap = await dependencies.queryClient.query(bootstrapOptions).catch((cause: unknown) => {
    if (typeof cause === 'object' && cause !== null) {
      bootstrapReadFailures.add(cause);
    }
    throw cause;
  });
  return initialFocusedReportDescriptor(bootstrap);
};

const loadDestination = async (
  dependencies: ReportDestinationQueryDependencies,
  destination: FocusedReportDestination,
  descriptor: FocusedReportDescriptor,
  signal: AbortSignal,
  sessionWindowIntent: SessionWindowIntent,
): Promise<ReportDestinationQueryData> => {
  const overviewRequest = overviewRequestFor(destination, descriptor.revision);
  const overviewPromise = dependencies.queryClient.query(
    reportOverviewQueryOptions(dependencies.reportClient, overviewRequest, { browser: true }),
  );
  if (destination.kind === 'overview') {
    const overview = await overviewPromise;
    signal.throwIfAborted();
    return { descriptor, destination, overview };
  }
  if (destination.kind === 'sessions') {
    const [overview, sessions] = await Promise.all([
      overviewPromise,
      ensureSessionWindow({
        client: dependencies.sessionClient,
        intent: sessionWindowIntent,
        queryClient: dependencies.queryClient,
        revision: descriptor.revision,
        scope: destination.sessions,
        signal,
      }),
    ]);
    signal.throwIfAborted();
    return {
      descriptor,
      destination,
      overview,
      sessions,
    };
  }
  const breakdownRequest = {
    query: { ...destination.query, revision: descriptor.revision },
  };
  const [overview, breakdown] = await Promise.all([
    overviewPromise,
    dependencies.queryClient.query(
      reportBreakdownQueryOptions(dependencies.reportClient, breakdownRequest, { browser: true }),
    ),
  ]);
  signal.throwIfAborted();
  return {
    breakdown,
    descriptor,
    destination,
    overview,
  };
};

// The descriptor may arrive after the caller has already edited the next search.
const snapshotDestination = (source: FocusedReportDestination): FocusedReportDestination => {
  const revision = 'destination-snapshot';
  const { transport } = prepareFocusedOverview(overviewRequestFor(source, revision));
  const {
    timeline,
    query: { filters, range },
  } = transport;
  const query = { filters, range };
  if (source.kind === 'sessions') {
    const {
      cursor: _cursor,
      revision: _revision,
      ...sessions
    } = prepareSessionQuery({ ...source.sessions, cursor: null, revision }).transport;
    return { kind: 'sessions', query, sessions, timeline };
  }
  if (source.kind === 'overview') {
    return { kind: 'overview', includeAdvanced: transport.includeAdvanced, query, timeline };
  }
  return { kind: 'breakdown', query, timeline };
};

const exactOptionsForSnapshot = (
  dependencies: ReportDestinationQueryDependencies,
  destination: FocusedReportDestination,
  descriptor: FocusedReportDescriptor,
  intent: SessionWindowIntent,
) =>
  queryOptions({
    ...queryPolicy('immutable-revision'),
    queryFn: async ({ signal }) => await loadDestination(dependencies, destination, descriptor, signal, intent),
    queryKey: reportDestinationExactKey(destination, descriptor, intent),
  });

export const exactDestinationQueryOptions = (
  dependencies: ReportDestinationQueryDependencies,
  source: FocusedReportDestination,
  descriptor: FocusedReportDescriptor,
  intent: SessionWindowIntent,
) =>
  exactOptionsForSnapshot(
    dependencies,
    snapshotDestination(source),
    structuredClone(descriptor),
    snapshotSessionWindowIntent(intent),
  );

export const reportDestinationQueryOptions = (
  dependencies: ReportDestinationQueryDependencies,
  source: FocusedReportDestination,
  execution: ReportDestinationQueryExecution,
  intent: SessionWindowIntent = initialSessionWindowIntent(),
) => {
  const destination = snapshotDestination(source);
  const sessionWindowIntent = snapshotSessionWindowIntent(intent);
  const { browser, preserveSessionRevision } = execution;
  return queryOptions({
    ...queryPolicy('current-alias-swr'),
    enabled: browser,
    queryFn: async ({ signal }) => {
      const visible = dependencies.queryClient.getQueryData<ReportDestinationQueryData>(reportDestinationKey());
      // Drawer filters change the destination while the reader still inspects this revision.
      // Reproject the requested scope at that descriptor until preservation is released.
      const preservedDescriptor = preserveSessionRevision ? visible?.descriptor : undefined;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const descriptor = preservedDescriptor ?? (await descriptorFor(dependencies, attempt > 0));
          signal.throwIfAborted();
          const result = await dependencies.queryClient.query(
            exactOptionsForSnapshot(dependencies, destination, descriptor, sessionWindowIntent),
          );
          signal.throwIfAborted();
          return result;
        } catch (error) {
          signal.throwIfAborted();
          const expired =
            error instanceof FocusedReportRevisionExpiredError || error instanceof SessionRevisionExpiredError;
          if (!(expired && attempt === 0) || preservedDescriptor !== undefined) {
            throw error;
          }
        }
      }
      throw new Error('Report destination revision retry budget exhausted');
    },
    queryKey: reportDestinationKey(),
  });
};

export const REPORT_INTENT_ERROR_COOLDOWN_MS = 5000;

/** Warm only the exact entry; do not mutate or cancel the report currently being read. */
export const prefetchReportDestinationIntent = async (
  dependencies: ReportDestinationQueryDependencies,
  source: FocusedReportDestination,
  execution: ReportDestinationQueryExecution,
  intent: SessionWindowIntent = initialSessionWindowIntent(),
): Promise<ReportDestinationQueryData | undefined> => {
  const destination = snapshotDestination(source);
  const sessionWindowIntent = snapshotSessionWindowIntent(intent);
  const visible = dependencies.queryClient.getQueryData<ReportDestinationQueryData>(reportDestinationKey());
  const descriptor =
    execution.preserveSessionRevision && visible ? visible.descriptor : await descriptorFor(dependencies, false);
  const options = exactOptionsForSnapshot(dependencies, destination, descriptor, sessionWindowIntent);
  const state = dependencies.queryClient.getQueryState(options.queryKey);
  if (state?.status === 'error' && Date.now() - state.errorUpdatedAt < REPORT_INTENT_ERROR_COOLDOWN_MS) {
    return undefined;
  }
  return await dependencies.queryClient.query(options);
};

export const refreshReportDestination = async (
  dependencies: ReportDestinationQueryDependencies,
  destination: FocusedReportDestination,
  sessionWindowIntent: SessionWindowIntent = initialSessionWindowIntent(),
  preserveSessionRevision = false,
): Promise<ReportDestinationQueryData> => {
  const options = reportDestinationQueryOptions(
    dependencies,
    destination,
    { browser: true, preserveSessionRevision },
    sessionWindowIntent,
  );
  // The shared alias can still be acquiring another destination. Supersede it
  // synchronously so a new intent cannot join the obsolete acquisition.
  const cancellation = dependencies.queryClient.cancelQueries(
    { exact: true, queryKey: options.queryKey },
    { silent: true },
  );
  const invalidation = dependencies.queryClient.invalidateQueries({
    exact: true,
    queryKey: options.queryKey,
    refetchType: 'none',
  });
  const acquisition = dependencies.queryClient.query(options);
  const [, , result] = await Promise.all([cancellation, invalidation, acquisition]);
  return result;
};
