import { type CampaignLabelOverrideMutation, parseCampaignLabelOverrides } from '@ai-usage/report-core/campaign-label';
import {
  focusedRevisionFingerprint,
  parseFocusedRevisionRequest,
  prepareFocusedBreakdown,
  prepareFocusedOverview,
} from '@ai-usage/report-core/focused-report-query';
import type {
  FocusedBreakdownRequest,
  FocusedOverviewRequest,
  FocusedRevisionRequest,
  ReportRevisionBootstrapResult,
  ReportRevisionManifestResult,
  RevisionUnavailableError,
  SaveProjectGroupsInput,
} from '@ai-usage/web-contract/report';
import { ORPCError } from '@orpc/client';
import { mutationOptions, type QueryClient, queryOptions } from '@tanstack/svelte-query';
import {
  requireFocusedBreakdown,
  requireFocusedOverview,
  requireFocusedSupport,
} from '../../features/report/composition/report-destination';
import { ReportBootstrapUnavailableError } from '../../features/report/core/report-errors';
import type { ReportClient } from '../../rpc/report-client';
import { finiteSwrKey, immutableRevisionKey } from '../keys';
import { webQueryPolicies } from '../policies';
import { currentReportAliasKeys, reportActivityRangeKey } from '../publication';

const reportExactFamily = 'report';

export interface ReportQueryExecution {
  readonly browser: boolean;
}

export type ReportQueryClient = Pick<
  ReportClient,
  | 'getFocusedReportBreakdown'
  | 'getFocusedReportOverview'
  | 'getFocusedReportSupport'
  | 'getReportRevisionBootstrap'
  | 'getReportRevisionManifest'
>;

export type ReportMutationClient = Pick<
  ReportClient,
  'getCampaignLabelOverrides' | 'saveProjectGroups' | 'setCampaignLabelOverride'
>;

export const reportManifestKey = () => currentReportAliasKeys()[0];
export const reportBootstrapKey = () => currentReportAliasKeys()[1];
export const campaignLabelOverridesKey = () => finiteSwrKey('campaign-label-overrides');

export const reportSupportKey = (request: FocusedRevisionRequest) =>
  immutableRevisionKey(reportExactFamily, request.revision, focusedRevisionFingerprint('support', request), 'support');

const overviewKey = ({ request, fingerprint }: ReturnType<typeof prepareFocusedOverview>) =>
  immutableRevisionKey(reportExactFamily, request.query.revision, fingerprint, 'overview');
export const reportOverviewKey = (request: FocusedOverviewRequest) => overviewKey(prepareFocusedOverview(request));

const breakdownKey = ({ request, fingerprint }: ReturnType<typeof prepareFocusedBreakdown>) =>
  immutableRevisionKey(reportExactFamily, request.query.revision, fingerprint, 'breakdown');
export const reportBreakdownKey = (request: FocusedBreakdownRequest) => breakdownKey(prepareFocusedBreakdown(request));

export const campaignLabelOverridesQueryOptions = (
  client: Pick<ReportMutationClient, 'getCampaignLabelOverrides'>,
  execution: ReportQueryExecution,
) =>
  queryOptions({
    ...webQueryPolicies.finiteSwr,
    enabled: execution.browser,
    // A page reads the names with the first campaign it draws. They can come before it, and a query tells only of what was
    // read.
    notifyOnChangeProps: 'all',
    queryFn: async ({ signal }) =>
      parseCampaignLabelOverrides((await client.getCampaignLabelOverrides({ signal })).campaignLabelOverrides),
    queryKey: campaignLabelOverridesKey(),
  });

export type AvailableReportManifest = Extract<ReportRevisionManifestResult, { readonly ok: true }>;
export type AvailableReportBootstrap = Extract<ReportRevisionBootstrapResult, { readonly ok: true }>;

/**
 * The current alias caches only an available answer. An unavailable one rejects with its closed
 * reason, so Query keeps the last good report and exposes the failure as `error`.
 * The failure is an answer too: a destination that mounts after a navigation prefetch was refused
 * shows that refusal and its Retry instead of silently asking again (`retryOnMount: false`). Focus,
 * reconnect, a publication and Retry still ask again.
 */
const unavailableReport = (result: { readonly error: RevisionUnavailableError }): ReportBootstrapUnavailableError =>
  new ReportBootstrapUnavailableError(result.error.reason);

export const reportManifestQueryOptions = (client: ReportQueryClient, execution: ReportQueryExecution) =>
  queryOptions({
    ...webQueryPolicies.currentAliasSwr,
    enabled: execution.browser,
    retryOnMount: false,
    queryFn: async ({ signal }): Promise<AvailableReportManifest> => {
      const result = await client.getReportRevisionManifest({ signal });
      if (!result.ok) {
        throw unavailableReport(result);
      }
      return result;
    },
    queryKey: reportManifestKey(),
  });

export const reportBootstrapQueryOptions = (client: ReportQueryClient, execution: ReportQueryExecution) =>
  queryOptions({
    ...webQueryPolicies.currentAliasSwr,
    enabled: execution.browser,
    retryOnMount: false,
    queryFn: async ({ signal }): Promise<AvailableReportBootstrap> => {
      const result = await client.getReportRevisionBootstrap({ signal });
      if (!result.ok) {
        throw unavailableReport(result);
      }
      return result;
    },
    queryKey: reportBootstrapKey(),
  });

export const reportSupportQueryOptions = (
  client: ReportQueryClient,
  request: FocusedRevisionRequest,
  execution: ReportQueryExecution,
) => {
  const parsed = parseFocusedRevisionRequest(request);
  return queryOptions({
    ...webQueryPolicies.immutableRevision,
    enabled: execution.browser,
    queryFn: async ({ signal }) =>
      requireFocusedSupport(await client.getFocusedReportSupport(parsed, { signal }), parsed),
    queryKey: reportSupportKey(parsed),
  });
};

export const reportOverviewQueryOptions = (
  client: ReportQueryClient,
  request: FocusedOverviewRequest,
  execution: ReportQueryExecution,
) => {
  const prepared = prepareFocusedOverview(request);
  return queryOptions({
    ...webQueryPolicies.immutableRevision,
    enabled: execution.browser,
    queryFn: async ({ signal }) =>
      requireFocusedOverview(await client.getFocusedReportOverview(prepared.transport, { signal }), prepared.transport),
    queryKey: overviewKey(prepared),
  });
};

export const reportBreakdownQueryOptions = (
  client: ReportQueryClient,
  request: FocusedBreakdownRequest,
  execution: ReportQueryExecution,
) => {
  const prepared = prepareFocusedBreakdown(request);
  return queryOptions({
    ...webQueryPolicies.immutableRevision,
    enabled: execution.browser,
    queryFn: async ({ signal }) =>
      requireFocusedBreakdown(
        await client.getFocusedReportBreakdown(prepared.transport, { signal }),
        prepared.transport,
      ),
    queryKey: breakdownKey(prepared),
  });
};

export const fetchReportBreakdown = async (
  queryClient: QueryClient,
  client: ReportQueryClient,
  request: FocusedBreakdownRequest,
) => await queryClient.query(reportBreakdownQueryOptions(client, request, { browser: true }));

export const setCampaignLabelOverrideMutationOptions = (
  client: Pick<ReportMutationClient, 'setCampaignLabelOverride'>,
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: async (input: CampaignLabelOverrideMutation) =>
      parseCampaignLabelOverrides((await client.setCampaignLabelOverride(input)).campaignLabelOverrides),
    mutationKey: ['web', 'mutation', 'campaign-label-override'],
    onSuccess: (overrides) => {
      queryClient.setQueryData(campaignLabelOverridesKey(), overrides);
    },
    retry: false,
  });

/** The engine refused the save because the groups changed after the report read them (ADR 0116). */
const isProjectGroupsStale = (error: unknown): boolean =>
  error instanceof ORPCError &&
  error.defined &&
  error.code === 'Conflict' &&
  typeof error.data === 'object' &&
  error.data !== null &&
  Reflect.get(error.data, 'reason') === 'project-groups-stale';

/**
 * Every current alias except the activity range: groups relabel projects but never change sessions per
 * day. After an accepted save the publication that follows invalidates the range on its own; a refused
 * save wrote nothing, so the range has nothing new to read.
 */
const invalidateReportAliasesExceptActivityRange = async (queryClient: QueryClient): Promise<void> => {
  const activityRangeFamily = reportActivityRangeKey()[2];
  await queryClient.invalidateQueries({
    predicate: ({ queryKey }) =>
      queryKey[0] === 'web' && queryKey[1] === 'current-alias' && queryKey[2] !== activityRangeFamily,
  });
};

/**
 * A project group save. Its success, and the engine's refusal of groups that changed after they were
 * read, both ask the current report aliases again (all but the activity range); the save stays pending
 * until that read has landed.
 * The read brings the current groups only when the view may move: while a session detail keeps the
 * revision on screen, it returns that revision's groups again (ADR 0116).
 */
export const saveProjectGroupsMutationOptions = (
  client: Pick<ReportMutationClient, 'saveProjectGroups'>,
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: async (input: SaveProjectGroupsInput) => await client.saveProjectGroups(input),
    mutationKey: ['web', 'mutation', 'project-groups'],
    onError: async (error) => {
      if (isProjectGroupsStale(error)) {
        await invalidateReportAliasesExceptActivityRange(queryClient);
      }
    },
    onSuccess: async () => {
      await invalidateReportAliasesExceptActivityRange(queryClient);
    },
    retry: false,
  });
