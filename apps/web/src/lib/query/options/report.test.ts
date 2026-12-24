import { describe, expect, test } from 'bun:test';
import type { CampaignLabelOverride } from '@ai-usage/report-core/campaign-label';
import {
  focusedBreakdownFingerprint,
  focusedOverviewFingerprint,
  focusedRevisionFingerprint,
  projectFocusedBreakdown,
  projectFocusedOverview,
  projectFocusedSupport,
} from '@ai-usage/report-core/focused-report-query';
import type {
  FocusedBreakdownRequest,
  FocusedOverviewRequest,
  FocusedReportServerResult,
  FocusedRevisionRequest,
  FocusedSupportResult,
  ReportRevisionBootstrapResult,
  ReportRevisionManifestResult,
} from '@ai-usage/web-contract/report';
import { ORPCError } from '@orpc/client';
import { isCancelledError, MutationObserver, QueryObserver } from '@tanstack/svelte-query';
import { ReportBootstrapUnavailableError, ReportReadUnavailableError } from '../../features/report/core/report-errors';
import { demoReportPayload } from '../../foundation/report-data';
import { createHydratedWebQueryClient, createWebQueryClient, dehydrateWebQueryClient } from '../client';
import { finiteSwrKey } from '../keys';
import { DEFAULT_BOUNDED_GC_TIME_MS, FINITE_SWR_STALE_TIME_MS } from '../policies';
import { reportActivityRangeKey } from '../publication';
import {
  campaignLabelOverridesKey,
  campaignLabelOverridesQueryOptions,
  type ReportMutationClient,
  type ReportQueryClient,
  reportBootstrapKey,
  reportBootstrapQueryOptions,
  reportBreakdownKey,
  reportBreakdownQueryOptions,
  reportManifestKey,
  reportManifestQueryOptions,
  reportOverviewKey,
  reportOverviewQueryOptions,
  reportSupportKey,
  reportSupportQueryOptions,
  saveProjectGroupsMutationOptions,
  setCampaignLabelOverrideMutationOptions,
} from './report';

const revision = 'revision-1';
const storeBusy: ReportRevisionBootstrapResult = {
  error: { message: 'Report data is unavailable.', reason: 'store-busy', tag: 'RevisionUnavailable' },
  ok: false,
  requestFingerprint: 'report-manifest:v1:{}',
};
const supportUnavailable: FocusedReportServerResult<FocusedSupportResult> = {
  error: { message: 'Expired.', revision, tag: 'RevisionExpired' },
  ok: false,
  requestFingerprint: 'focused-support-v1:fingerprint',
  revision,
};
const { rows: _rows, tableRows: _tableRows, ...demoSupport } = demoReportPayload;
const supportData = projectFocusedSupport(demoSupport, { harness: [], machine: [], truncated: false }, { revision });
const supportAvailable: FocusedReportServerResult<FocusedSupportResult> = {
  data: supportData,
  ok: true,
  requestFingerprint: focusedRevisionFingerprint('support', { revision }),
  revision,
};
const manifestAvailable: Extract<ReportRevisionManifestResult, { readonly ok: true }> = {
  manifest: {
    captureFingerprint: `${revision}-capture`,
    expiresAt: 2,
    generatedAt: demoSupport.generatedAt,
    publishedAt: 1,
    revision,
    rowsBytes: 1,
    supportBytes: 1,
  },
  ok: true,
  requestFingerprint: 'report-manifest:v1:{}',
};
const bootstrapAvailable: ReportRevisionBootstrapResult = { ...manifestAvailable, bootstrap: supportData };
const reportQuery: FocusedOverviewRequest['query'] = {
  filters: { fields: {}, harness: [], machine: [], origin: [], query: '' },
  range: { from: null, to: null },
  revision,
};
const overviewRequest: FocusedOverviewRequest = {
  includeAdvanced: false,
  query: reportQuery,
  timeline: { dimension: 'provider', granularity: 'day' },
};
const breakdownRequest: FocusedBreakdownRequest = { query: reportQuery };

const unusedRpc = (): Promise<never> => Promise.reject(new Error('Unexpected ReportClient call'));

const createReportClientStub = (overrides: Partial<ReportQueryClient> = {}): ReportQueryClient => ({
  getFocusedReportBreakdown: unusedRpc,
  getFocusedReportOverview: unusedRpc,
  getFocusedReportSupport: unusedRpc,
  getReportRevisionBootstrap: unusedRpc,
  getReportRevisionManifest: unusedRpc,
  ...overrides,
});

describe('Report Query options', () => {
  test('keeps partitions, filters and timeline bound to the original cache identity until dispatch', async () => {
    const queryClient = createWebQueryClient();
    const seen: unknown[] = [];
    const client = createReportClientStub({
      getFocusedReportBreakdown: (request) => {
        seen.push(request);
        const data = projectFocusedBreakdown(demoReportPayload.rows, demoSupport, request);
        return Promise.resolve({ ok: true as const, data, requestFingerprint: data.requestFingerprint, revision });
      },
      getFocusedReportOverview: (request) => {
        seen.push(request);
        const data = projectFocusedOverview(demoReportPayload.rows, demoSupport, request);
        return Promise.resolve({ ok: true as const, data, requestFingerprint: data.requestFingerprint, revision });
      },
    });
    const partition: ('model' | 'project')[] = ['model'];
    const timeline = { ...overviewRequest.timeline };
    const harness = ['Codex'];
    const model = ['gpt-5.3-codex', 'unseen'];
    const query = { ...reportQuery, filters: { ...reportQuery.filters, harness, fields: { model } } };
    const breakdown = { query, partition };
    const overview = { ...overviewRequest, query, timeline };
    const original = structuredClone({ breakdown, overview });
    const groups = reportBreakdownQueryOptions(client, breakdown, { browser: true });
    const summary = reportOverviewQueryOptions(client, overview, { browser: true });
    partition.push('project');
    model.push('later');
    harness.push('later');
    timeline.dimension = 'model';
    try {
      const result = await queryClient.query(groups);
      const totals = await queryClient.query(summary);
      expect(seen).toEqual([original.breakdown, original.overview]);
      expect<readonly unknown[]>(groups.queryKey).toEqual(reportBreakdownKey(original.breakdown));
      expect<readonly unknown[]>(summary.queryKey).toEqual(reportOverviewKey(original.overview));
      expect(result.requestFingerprint).toBe(focusedBreakdownFingerprint(original.breakdown));
      expect(totals.requestFingerprint).toBe(focusedOverviewFingerprint(original.overview));
      expect(result.partitions?.map((group) => group.dimension)).toEqual(['model']);
    } finally {
      queryClient.clear();
    }
  });

  test('QUERY-REPORT-EXACT-IMMUTABLE: keys exact revision, fingerprint, and destination without collisions', () => {
    expect(reportManifestKey()).not.toEqual(reportBootstrapKey());
    expect(reportSupportKey({ revision })).toEqual([
      'web',
      'immutable-revision',
      'report',
      revision,
      focusedRevisionFingerprint('support', { revision }),
      'support',
    ]);
    expect(reportOverviewKey(overviewRequest)).not.toEqual(reportSupportKey({ revision }));
    expect(reportBreakdownKey(breakdownRequest)).not.toEqual(reportOverviewKey(overviewRequest));

    const overviewMutations: FocusedOverviewRequest[] = [
      { ...overviewRequest, includeAdvanced: true },
      { ...overviewRequest, query: { ...reportQuery, revision: 'revision-2' } },
      { ...overviewRequest, query: { ...reportQuery, filters: { ...reportQuery.filters, query: 'changed' } } },
      {
        ...overviewRequest,
        query: { ...reportQuery, range: { from: '2026-08-01T00:00:00.000Z', to: null } },
      },
      { ...overviewRequest, timeline: { ...overviewRequest.timeline, dimension: 'model' } },
      { ...overviewRequest, timeline: { ...overviewRequest.timeline, granularity: 'week' } },
    ];
    for (const mutation of overviewMutations) {
      expect(reportOverviewKey(mutation)).not.toEqual(reportOverviewKey(overviewRequest));
    }
    const breakdownMutations: FocusedBreakdownRequest[] = [
      { query: { ...reportQuery, revision: 'revision-2' } },
      { query: { ...reportQuery, filters: { ...reportQuery.filters, query: 'changed' } } },
      { query: { ...reportQuery, range: { from: null, to: '2026-08-02T00:00:00.000Z' } } },
    ];
    for (const mutation of breakdownMutations) {
      expect(reportBreakdownKey(mutation)).not.toEqual(reportBreakdownKey(breakdownRequest));
    }
    expect(reportSupportKey({ revision: 'revision-2' })).not.toEqual(reportSupportKey({ revision }));

    const options = reportSupportQueryOptions(
      createReportClientStub({ getFocusedReportSupport: () => Promise.resolve(supportUnavailable) }),
      { revision },
      { browser: false },
    );
    expect(options).toMatchObject({
      enabled: false,
      gcTime: DEFAULT_BOUNDED_GC_TIME_MS,
      refetchOnMount: false,
      retry: false,
      staleTime: Number.POSITIVE_INFINITY,
    });
  });

  test('captures one canonical request for both the exact key and deferred RPC after caller mutation', async () => {
    const expectedSupport: FocusedRevisionRequest = { revision };
    const mutableSupport: FocusedRevisionRequest = { ...expectedSupport };
    const expectedOverview: FocusedOverviewRequest = {
      ...overviewRequest,
      query: {
        ...overviewRequest.query,
        filters: { ...overviewRequest.query.filters },
        range: { ...overviewRequest.query.range },
      },
      timeline: { ...overviewRequest.timeline },
    };
    const mutableOverview: FocusedOverviewRequest = {
      ...expectedOverview,
      query: {
        ...expectedOverview.query,
        filters: { ...expectedOverview.query.filters },
        range: { ...expectedOverview.query.range },
      },
      timeline: { ...expectedOverview.timeline },
    };
    const expectedBreakdown: FocusedBreakdownRequest = {
      query: {
        ...breakdownRequest.query,
        filters: { ...breakdownRequest.query.filters },
        range: { ...breakdownRequest.query.range },
      },
    };
    const mutableBreakdown: FocusedBreakdownRequest = {
      query: {
        ...expectedBreakdown.query,
        filters: { ...expectedBreakdown.query.filters },
        range: { ...expectedBreakdown.query.range },
      },
    };
    let receivedSupport: FocusedRevisionRequest | undefined;
    let receivedOverview: FocusedOverviewRequest | undefined;
    let receivedBreakdown: FocusedBreakdownRequest | undefined;
    const client = createReportClientStub({
      getFocusedReportBreakdown: (request) => {
        receivedBreakdown = request;
        return Promise.resolve(supportUnavailable);
      },
      getFocusedReportOverview: (request) => {
        receivedOverview = request;
        return Promise.resolve(supportUnavailable);
      },
      getFocusedReportSupport: (request) => {
        receivedSupport = request;
        return Promise.resolve(supportUnavailable);
      },
    });
    const supportOptions = reportSupportQueryOptions(client, mutableSupport, { browser: false });
    const overviewOptions = reportOverviewQueryOptions(client, mutableOverview, { browser: false });
    const breakdownOptions = reportBreakdownQueryOptions(client, mutableBreakdown, { browser: false });

    mutableSupport.revision = 'revision-mutated';
    mutableOverview.query.revision = 'revision-mutated';
    mutableOverview.query.filters.query = 'mutated-filter';
    mutableOverview.timeline.dimension = 'model';
    mutableBreakdown.query.revision = 'revision-mutated';
    mutableBreakdown.query.filters.query = 'mutated-filter';

    const queryClient = createWebQueryClient();
    await Promise.allSettled([
      queryClient.fetchQuery(supportOptions),
      queryClient.fetchQuery(overviewOptions),
      queryClient.fetchQuery(breakdownOptions),
    ]);

    expect(receivedSupport).toEqual(expectedSupport);
    expect(receivedOverview).toEqual(expectedOverview);
    expect(receivedBreakdown).toEqual(expectedBreakdown);
    expect([...supportOptions.queryKey]).toEqual([...reportSupportKey(expectedSupport)]);
    expect([...overviewOptions.queryKey]).toEqual([...reportOverviewKey(expectedOverview)]);
    expect([...breakdownOptions.queryKey]).toEqual([...reportBreakdownKey(expectedBreakdown)]);
    expect([...supportOptions.queryKey]).not.toEqual([...reportSupportKey(mutableSupport)]);
    expect([...overviewOptions.queryKey]).not.toEqual([...reportOverviewKey(mutableOverview)]);
    expect([...breakdownOptions.queryKey]).not.toEqual([...reportBreakdownKey(mutableBreakdown)]);
    queryClient.clear();
  });

  test('QUERY-REPORT-CURRENT-ALIAS: awaits the same SSR options and reuses hydration without a duplicate bootstrap', async () => {
    let serverCalls = 0;
    const serverClient = createWebQueryClient();
    const serverOptions = reportBootstrapQueryOptions(
      createReportClientStub({
        getReportRevisionBootstrap: (_options) => {
          serverCalls += 1;
          return Promise.resolve(bootstrapAvailable);
        },
      }),
      { browser: false },
    );

    expect(serverOptions.enabled).toBe(false);
    expect(serverOptions.staleTime).toBe(FINITE_SWR_STALE_TIME_MS);
    expect(serverOptions.gcTime).toBe(DEFAULT_BOUNDED_GC_TIME_MS);
    expect(await serverClient.fetchQuery(serverOptions)).toEqual(bootstrapAvailable);

    const browserClient = createHydratedWebQueryClient(dehydrateWebQueryClient(serverClient));
    let browserCalls = 0;
    const observer = new QueryObserver(
      browserClient,
      reportBootstrapQueryOptions(
        createReportClientStub({
          getReportRevisionBootstrap: () => {
            browserCalls += 1;
            return Promise.resolve(bootstrapAvailable);
          },
        }),
        { browser: true },
      ),
    );
    const unsubscribe = observer.subscribe(() => undefined);
    await Promise.resolve();

    expect(serverCalls).toBe(1);
    expect(browserCalls).toBe(0);
    expect(observer.getCurrentResult().data).toEqual(bootstrapAvailable);

    unsubscribe();
    serverClient.clear();
    browserClient.clear();
  });

  test('passes the exact Query signal and removes active work on cancellation', async () => {
    const started = Promise.withResolvers<AbortSignal>();
    const client = createWebQueryClient();
    const options = reportSupportQueryOptions(
      createReportClientStub({
        getFocusedReportSupport: (_request, callOptions) => {
          const signal = callOptions?.signal;
          if (!signal) {
            return Promise.reject(new Error('Missing Query signal'));
          }
          started.resolve(signal);
          return new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          });
        },
      }),
      { revision },
      { browser: false },
    );
    const pending = client.fetchQuery(options).catch((error: unknown) => error);
    const signal = await started.promise;

    await client.cancelQueries({ exact: true, queryKey: options.queryKey });
    const cancellation = await pending;

    expect(signal.aborted).toBe(true);
    expect(isCancelledError(cancellation)).toBe(true);
    expect(client.isFetching()).toBe(0);
    client.clear();
  });

  test('QUERY-REPORT-MUTATIONS: updates labels exactly and invalidates only current report aliases', async () => {
    const queryClient = createWebQueryClient();
    const labels = [{ campaignKey: 'campaign-a', label: 'Alpha' }];
    const client: ReportMutationClient = {
      getCampaignLabelOverrides: () => Promise.resolve({ campaignLabelOverrides: [] }),
      saveProjectGroups: () => Promise.resolve({ accepted: true }),
      setCampaignLabelOverride: () => Promise.resolve({ campaignLabelOverrides: labels }),
    };
    const labelOptions = campaignLabelOverridesQueryOptions(client, { browser: true });
    expect(labelOptions).toMatchObject({
      queryKey: campaignLabelOverridesKey(),
      staleTime: FINITE_SWR_STALE_TIME_MS,
    });

    const skillsKey = finiteSwrKey('skills', 'snapshot');
    const exactKey = reportSupportKey({ revision });
    const destinationKey = ['web', 'current-alias', 'report-destination'] as const;
    queryClient.setQueryData(skillsKey, { scope: 'skills' });
    queryClient.setQueryData(exactKey, supportUnavailable);
    queryClient.setQueryData(destinationKey, { scope: 'destination' });

    const labelMutation = new MutationObserver(
      queryClient,
      setCampaignLabelOverrideMutationOptions(client, queryClient),
    );
    await labelMutation.mutate({ campaignKey: 'campaign-a', label: 'Alpha' });

    expect(queryClient.getQueryData<CampaignLabelOverride[]>(campaignLabelOverridesKey())).toEqual(labels);
    expect(queryClient.getQueryState(skillsKey)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(exactKey)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(destinationKey)?.isInvalidated).toBe(false);

    const projectMutation = new MutationObserver(queryClient, saveProjectGroupsMutationOptions(client, queryClient));
    await projectMutation.mutate({
      command: 'replace-project-groups-by-reference',
      projectGroups: [],
      revision,
    });

    expect(queryClient.getQueryState(destinationKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(skillsKey)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(exactKey)?.isInvalidated).toBe(false);
    queryClient.clear();
  });

  test('a project group save the engine refused as stale asks the current report again, not the activity range; another failure does not', async () => {
    const destinationKey = ['web', 'current-alias', 'report-destination'] as const;
    const exactKey = reportSupportKey({ revision });
    const input = { command: 'replace-project-groups-by-reference', projectGroups: [], revision } as const;
    const failedSave = async (failure: Error) => {
      const queryClient = createWebQueryClient();
      queryClient.setQueryData(destinationKey, { scope: 'destination' });
      queryClient.setQueryData(exactKey, supportUnavailable);
      queryClient.setQueryData(reportActivityRangeKey(), { seeded: true });
      const client: Pick<ReportMutationClient, 'saveProjectGroups'> = {
        saveProjectGroups: () => Promise.reject(failure),
      };
      const mutation = new MutationObserver(queryClient, saveProjectGroupsMutationOptions(client, queryClient));
      await expect(mutation.mutate(input)).rejects.toBe(failure);
      const states = {
        activityRange: queryClient.getQueryState(reportActivityRangeKey())?.isInvalidated,
        destination: queryClient.getQueryState(destinationKey)?.isInvalidated,
        exact: queryClient.getQueryState(exactKey)?.isInvalidated,
      };
      queryClient.clear();
      return states;
    };

    expect(
      await failedSave(
        new ORPCError('Conflict', {
          data: { reason: 'project-groups-stale' },
          defined: true,
          message: 'Project groups changed since this report was read. Save again once it shows the new data.',
        }),
      ),
    ).toEqual({ activityRange: false, destination: true, exact: false });
    expect(
      await failedSave(
        new ORPCError('EngineUnavailable', {
          data: {},
          defined: true,
          message: 'Project groups are temporarily unavailable.',
        }),
      ),
    ).toEqual({ activityRange: false, destination: false, exact: false });
    expect(await failedSave(new Error('network down'))).toEqual({
      activityRange: false,
      destination: false,
      exact: false,
    });
  });

  test('a project group save the engine refused as stale stays pending until the report read again has landed', async () => {
    const queryClient = createWebQueryClient();
    const destinationKey = ['web', 'current-alias', 'report-destination'] as const;
    let destinationReads = 0;
    let releaseRead: (value: { scope: string }) => void = () => undefined;
    const destinationObserver = new QueryObserver(queryClient, {
      queryFn: () => {
        destinationReads += 1;
        if (destinationReads === 1) {
          return Promise.resolve({ scope: 'destination' });
        }
        return new Promise<{ scope: string }>((resolve) => {
          releaseRead = resolve;
        });
      },
      queryKey: destinationKey,
    });
    const unsubscribe = destinationObserver.subscribe(() => undefined);
    await destinationObserver.refetch();
    const stale = new ORPCError('Conflict', {
      data: { reason: 'project-groups-stale' },
      defined: true,
      message: 'Project groups changed since this report was read. Save again once it shows the new data.',
    });
    const mutation = new MutationObserver(
      queryClient,
      saveProjectGroupsMutationOptions({ saveProjectGroups: () => Promise.reject(stale) }, queryClient),
    );
    let settled = false;
    const saved = mutation.mutate({ command: 'replace-project-groups-by-reference', projectGroups: [], revision });
    saved.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );

    // A macrotask lets the refusal, its onError and the read it starts all run; the read is then held.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(destinationReads).toBe(2);
    expect(settled).toBe(false);
    expect(mutation.getCurrentResult().isPending).toBe(true);

    releaseRead({ scope: 'destination-again' });
    await expect(saved).rejects.toBe(stale);
    expect(queryClient.getQueryData(destinationKey)).toEqual({ scope: 'destination-again' });
    unsubscribe();
    queryClient.clear();
  });

  test('a project-group save sweeps the report aliases but neither refetches nor awaits the activity range', async () => {
    const queryClient = createWebQueryClient();
    let manifestReads = 0;
    let activityReads = 0;
    let blockActivity = false;
    const activityNeverAnswers = new Promise<never>(() => undefined);
    const manifestObserver = new QueryObserver(queryClient, {
      queryFn: () => {
        manifestReads += 1;
        return Promise.resolve(manifestAvailable);
      },
      queryKey: reportManifestKey(),
    });
    const activityObserver = new QueryObserver(queryClient, {
      queryFn: () => {
        activityReads += 1;
        return blockActivity ? activityNeverAnswers : Promise.resolve({ seeded: true });
      },
      queryKey: reportActivityRangeKey(),
    });
    const unsubscribers = [manifestObserver.subscribe(() => undefined), activityObserver.subscribe(() => undefined)];
    await manifestObserver.refetch();
    await activityObserver.refetch();
    blockActivity = true;
    const manifestReadsBefore = manifestReads;
    const activityReadsBefore = activityReads;

    const projectMutation = new MutationObserver(
      queryClient,
      saveProjectGroupsMutationOptions({ saveProjectGroups: () => Promise.resolve({ accepted: true }) }, queryClient),
    );
    // Resolves even though a refetch of the range would never settle: the save does not await it.
    await projectMutation.mutate({ command: 'replace-project-groups-by-reference', projectGroups: [], revision });

    expect(queryClient.getQueryState(reportManifestKey())?.isInvalidated).toBe(false);
    expect(manifestReads).toBe(manifestReadsBefore + 1);
    expect(queryClient.getQueryState(reportActivityRangeKey())?.isInvalidated).toBe(false);
    expect(activityReads).toBe(activityReadsBefore);
    expect(queryClient.getQueryState(reportActivityRangeKey())?.fetchStatus).toBe('idle');
    for (const unsubscribe of unsubscribers) {
      unsubscribe();
    }
    queryClient.clear();
  });

  test('NUM-13: a failed exact read rejects with its typed error and is fetched again, never cached as data', async () => {
    const queryFailed = (currentRevision: string, requestFingerprint: string) => ({
      error: { message: 'Read unavailable.', revision: currentRevision, tag: 'QueryFailed' as const },
      ok: false as const,
      requestFingerprint,
      revision: currentRevision,
    });
    const calls = { breakdown: 0, overview: 0, support: 0 };
    const client = createReportClientStub({
      getFocusedReportBreakdown: (request) => {
        calls.breakdown += 1;
        return Promise.resolve(queryFailed(request.query.revision, focusedBreakdownFingerprint(request)));
      },
      getFocusedReportOverview: (request) => {
        calls.overview += 1;
        return Promise.resolve(queryFailed(request.query.revision, focusedOverviewFingerprint(request)));
      },
      getFocusedReportSupport: (request) => {
        calls.support += 1;
        if (calls.support > 1) {
          return Promise.resolve(supportAvailable);
        }
        return Promise.resolve(queryFailed(request.revision, focusedRevisionFingerprint('support', request)));
      },
    });
    const queryClient = createWebQueryClient();
    const supportOptions = reportSupportQueryOptions(client, { revision }, { browser: true });
    const overviewOptions = reportOverviewQueryOptions(client, overviewRequest, { browser: true });
    const breakdownOptions = reportBreakdownQueryOptions(client, breakdownRequest, { browser: true });
    try {
      await expect(queryClient.query(supportOptions)).rejects.toBeInstanceOf(ReportReadUnavailableError);
      await expect(queryClient.query(overviewOptions)).rejects.toBeInstanceOf(ReportReadUnavailableError);
      await expect(queryClient.query(breakdownOptions)).rejects.toBeInstanceOf(ReportReadUnavailableError);
      expect(queryClient.getQueryData(supportOptions.queryKey)).toBeUndefined();
      expect(queryClient.getQueryData(overviewOptions.queryKey)).toBeUndefined();
      expect(queryClient.getQueryData(breakdownOptions.queryKey)).toBeUndefined();
      expect(calls).toEqual({ breakdown: 1, overview: 1, support: 1 });
      expect(await queryClient.query(supportOptions)).toEqual(supportData);
      await expect(queryClient.query(overviewOptions)).rejects.toBeInstanceOf(ReportReadUnavailableError);
      await expect(queryClient.query(breakdownOptions)).rejects.toBeInstanceOf(ReportReadUnavailableError);
      expect(calls).toEqual({ breakdown: 2, overview: 2, support: 2 });
    } finally {
      queryClient.clear();
    }
  });

  test('an exact read whose envelope names another revision is rejected, not cached', async () => {
    const queryClient = createWebQueryClient();
    const options = reportSupportQueryOptions(
      createReportClientStub({
        getFocusedReportSupport: () => Promise.resolve({ ...supportAvailable, revision: 'revision-other' }),
      }),
      { revision },
      { browser: true },
    );
    try {
      await expect(queryClient.query(options)).rejects.toThrow('does not match its exact request');
      expect(queryClient.getQueryData(options.queryKey)).toBeUndefined();
    } finally {
      queryClient.clear();
    }
  });

  test('K30: a failed bootstrap refresh keeps the last good report and exposes the closed reason as the error', async () => {
    const answers: ReportRevisionBootstrapResult[] = [bootstrapAvailable, storeBusy];
    let calls = 0;
    const queryClient = createWebQueryClient();
    const observer = new QueryObserver(
      queryClient,
      reportBootstrapQueryOptions(
        createReportClientStub({
          getReportRevisionBootstrap: () => {
            const answer = answers[Math.min(calls, answers.length - 1)];
            calls += 1;
            return answer ? Promise.resolve(answer) : Promise.reject(new Error('No answer'));
          },
        }),
        { browser: true },
      ),
    );
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      await observer.refetch();
      expect(queryClient.getQueryData(reportBootstrapKey())).toEqual(bootstrapAvailable);
      const refreshed = await observer.refetch();
      expect(calls).toBe(2);
      expect(queryClient.getQueryData(reportBootstrapKey())).toEqual(bootstrapAvailable);
      expect(refreshed.data).toEqual(bootstrapAvailable);
      expect(refreshed.error).toBeInstanceOf(ReportBootstrapUnavailableError);
      expect((refreshed.error as ReportBootstrapUnavailableError).reason).toBe('store-busy');
      expect(refreshed.error?.message).toBe('The usage store is busy. Retry in a moment.');
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  test('a navigation prefetch that found the report unavailable is shown by the destination observer, not requested again', async () => {
    let calls = 0;
    const client = createReportClientStub({
      getReportRevisionBootstrap: () => {
        calls += 1;
        return Promise.resolve(storeBusy);
      },
    });
    const queryClient = createWebQueryClient();
    const failure = await queryClient
      .query(reportBootstrapQueryOptions(client, { browser: false }))
      .catch((cause: unknown) => cause);
    expect(failure).toBeInstanceOf(ReportBootstrapUnavailableError);
    const observer = new QueryObserver(queryClient, reportBootstrapQueryOptions(client, { browser: true }));
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      await Bun.sleep(0);
      const mounted = observer.getCurrentResult();
      expect(calls).toBe(1);
      expect(mounted.isPending).toBe(false);
      expect(mounted.error).toBeInstanceOf(ReportBootstrapUnavailableError);
      expect((mounted.error as ReportBootstrapUnavailableError).reason).toBe('store-busy');

      await observer.refetch();
      expect(calls).toBe(2);
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  test('an unavailable manifest rejects with the same typed reason and is never cached as data', async () => {
    const queryClient = createWebQueryClient();
    const options = reportManifestQueryOptions(
      createReportClientStub({ getReportRevisionManifest: () => Promise.resolve(storeBusy) }),
      { browser: true },
    );
    try {
      const failure = await queryClient.query(options).catch((cause: unknown) => cause);
      expect(failure).toBeInstanceOf(ReportBootstrapUnavailableError);
      expect(failure).toMatchObject({ reason: 'store-busy' });
      expect(queryClient.getQueryData(reportManifestKey())).toBeUndefined();
    } finally {
      queryClient.clear();
    }
  });

  test('tells the saved campaign names to a page that read none of them yet', async () => {
    const saved: CampaignLabelOverride[] = [{ campaignKey: 'campaign-a', label: 'Alpha' }];
    const queryClient = createWebQueryClient();
    const observer = new QueryObserver(
      queryClient,
      campaignLabelOverridesQueryOptions(
        { getCampaignLabelOverrides: () => Promise.resolve({ campaignLabelOverrides: saved }) },
        { browser: true },
      ),
    );
    const told: unknown[] = [];
    // A page without a server render draws its error first, and the first name only when a campaign is there.
    const pending = observer.trackResult(observer.getCurrentResult());
    const unsubscribe = observer.subscribe((result) => told.push(result.data));
    expect(pending.error).toBeNull();
    await queryClient.query(
      campaignLabelOverridesQueryOptions(
        { getCampaignLabelOverrides: () => Promise.resolve({ campaignLabelOverrides: saved }) },
        { browser: true },
      ),
    );
    await Promise.resolve();
    expect(told).toContainEqual(saved);
    unsubscribe();
    queryClient.clear();
  });
});
