import { describe, expect, it, spyOn } from 'bun:test';
import {
  focusedBreakdownFingerprint,
  focusedOverviewFingerprint,
  projectFocusedBreakdown,
  projectFocusedOverview,
  projectFocusedSupport,
} from '@ai-usage/report-core/focused-report-query';
import {
  buildCampaignChronology,
  enrichSessionPresentationRow,
  parseSessionQueryRequest,
  projectSessionLookup,
  projectSessionPage,
  type SessionLookupRequest,
  type SessionQueryRequest,
  sessionQueryFingerprint,
  sessionRowIdentity,
} from '@ai-usage/report-core/session-query';
import { type ReportRevisionBootstrapResult, reportUnavailableReasons } from '@ai-usage/web-contract/report';
import { ORPCError } from '@orpc/client';
import { parseDashboardSearchUrl } from '../../../foundation/navigation/svelte/dashboard-url';
import { demoReportPayload } from '../../../foundation/report-data';
import { countDehydratedSessionPagePayloads, createHydratedWebQueryClient } from '../../../query/client';
import { createWebQueryRuntime } from '../../../query/composition';
import { type ReportQueryClient, reportBootstrapKey } from '../../../query/options/report';
import {
  exactDestinationQueryOptions,
  prefetchReportDestinationIntent,
  REPORT_INTENT_ERROR_COOLDOWN_MS,
  refreshReportDestination,
  reportDestinationExactKey,
  reportDestinationKey,
  reportDestinationQueryOptions,
} from '../../../query/options/report-destination';
import {
  sessionLookupKey,
  sessionLookupQueryOptions,
  sessionPageKey,
  sessionPageQueryOptions,
} from '../../../query/options/session';
import { initialSessionWindowIntent } from '../../../query/options/session-window';
import { FINITE_SWR_STALE_TIME_MS } from '../../../query/policies';
import { createWebRpcClient } from '../../../rpc/client';
import type { SessionClientAdapter } from '../../../rpc/session-client';
import { dashboardSearchCodec } from '../../shell/navigation';
import { initialFocusedReportDescriptor } from '../composition/report-destination';
import { initialReportTimelineFor, reportDestinationForSearch } from '../composition/report-search';
import { reportTabTargetFor, reportTimelineForSearch } from '../composition/report-tab-target';
import {
  acquireLiveReportQueryState,
  deferredLiveReportQueryState,
  prefetchReportRoute,
  ReportBootstrapUnavailableError,
  reportPageDataFor,
  SyntheticReportUnavailableError,
} from './report-bootstrap';
import { reportUnavailableCopy } from './report-errors';

const liveOptions = () => ({
  detail: null,
  pageUrl: new URL('http://report.invalid/'),
  rpc: createWebRpcClient({
    fetch: () => Promise.reject(new Error('The injected report client owns this test acquisition')),
    url: 'http://report.invalid/rpc',
  }),
});

const unavailableResult: ReportRevisionBootstrapResult = {
  error: { message: 'private engine detail', reason: 'read-failed', tag: 'RevisionUnavailable' },
  ok: false,
  requestFingerprint: 'report-manifest:v1:{}',
};

const successfulResult = (
  revision = 'compatible-last-revision',
): Extract<ReportRevisionBootstrapResult, { readonly ok: true }> => {
  const { rows: _rows, tableRows: _tableRows, ...reportSupport } = demoReportPayload;
  return {
    bootstrap: projectFocusedSupport(
      reportSupport,
      { harness: ['claude-code'], machine: [{ label: 'Laptop', value: 'machine-a' }], truncated: false },
      { revision },
      { dateDomain: { first: '2026-07-01', last: '2026-08-01' } },
    ),
    manifest: {
      captureFingerprint: 'c'.repeat(64),
      expiresAt: 2,
      generatedAt: '2026-08-01T10:00:00.000Z',
      publishedAt: 1,
      revision,
      rowsBytes: 1,
      supportBytes: 1,
    },
    ok: true,
    requestFingerprint: 'report-manifest:v1:{}',
  };
};

const reportClientFixture = (
  result: ReportRevisionBootstrapResult,
  overview: ReportQueryClient['getFocusedReportOverview'] = () => Promise.reject(new Error('Unexpected report query')),
  breakdown: ReportQueryClient['getFocusedReportBreakdown'] = () =>
    Promise.reject(new Error('Unexpected report query')),
): ReportQueryClient => {
  const unavailable = () => Promise.reject(new Error('Unexpected report query'));
  return {
    getFocusedReportBreakdown: breakdown,
    getFocusedReportOverview: overview,
    getFocusedReportSupport: unavailable,
    getReportRevisionBootstrap: () => Promise.resolve(result),
    getReportRevisionManifest: unavailable,
  };
};

const sessionClientFixture = (overrides: Partial<SessionClientAdapter>): SessionClientAdapter => {
  const unavailable = () => Promise.reject(new Error('Unexpected Sessions query'));
  return {
    campaignChildren: unavailable,
    detail: unavailable,
    lookup: unavailable,
    neighbors: unavailable,
    page: unavailable,
    vcs: unavailable,
    ...overrides,
  };
};

const successfulOverviewClient = (result = successfulResult()): ReportQueryClient =>
  reportClientFixture(result, (request) => {
    const data = projectFocusedOverview(demoReportPayload.rows, result.bootstrap.support, request);
    return Promise.resolve({
      data,
      ok: true,
      requestFingerprint: focusedOverviewFingerprint(request),
      revision: request.query.revision,
    });
  });

describe('report bootstrap', () => {
  it('uses the mounted known date domain for automatic all-time granularity', () => {
    const url = new URL('http://report.invalid/?range=all&tab=sessions');
    const state = {
      dimension: 'project' as const,
      granularityPreference: 'auto' as const,
      knownDateDomain: { first: '2020-01-01', last: '2026-08-01' },
      generatedAt: successfulResult().bootstrap.support.generatedAt,
      sessionWindowState: { destinationFingerprint: '', intent: initialSessionWindowIntent() },
      pendingRevisionApply: false,
    };
    const target = reportTabTargetFor(url, state);
    expect(target?.destination.timeline).toEqual({ dimension: 'project', granularity: 'month' });
    const remounted = reportTabTargetFor(url, { ...state, knownDateDomain: null, dimension: 'harness' });
    expect(remounted?.destination.timeline).toEqual({ dimension: 'harness', granularity: 'day' });
  });
  it.each([false, true])(
    'warms the mounted destination key after timeline changes (preserve revision: %s)',
    async (preserve) => {
      const runtime = createWebQueryRuntime(liveOptions());
      const old = successfulResult('visible-revision');
      const latest = successfulResult('latest-revision');
      const reportClient = successfulOverviewClient(latest);
      const sessionClient = sessionClientFixture({});
      const dependencies = { queryClient: runtime.queryClient, reportClient, sessionClient };
      const url = new URL(`http://report.invalid/${preserve ? 'sessions/row-id' : ''}?tab=overview`);
      const search = parseDashboardSearchUrl(url, dashboardSearchCodec);
      const state = {
        dimension: 'model' as const,
        granularityPreference: 'week' as const,
        knownDateDomain: { first: '2025-01-01', last: '2026-08-01' },
        generatedAt: latest.bootstrap.support.generatedAt,
        sessionWindowState: { destinationFingerprint: '', intent: initialSessionWindowIntent() },
        pendingRevisionApply: false,
      };
      try {
        const target = reportTabTargetFor(url, state);
        if (!target) {
          throw new Error('Expected a focused target');
        }
        const mounted = reportDestinationForSearch(
          search,
          state.generatedAt,
          reportTimelineForSearch(search, state.generatedAt, state),
        ).focused;
        if (!mounted) {
          throw new Error('Expected a mounted destination');
        }
        expect(target.destination).toEqual(mounted);
        expect(target.destination.timeline).toEqual({ dimension: 'model', granularity: 'week' });
        expect(target.preserveSessionRevision).toBe(preserve);
        expect(reportTabTargetFor(new URL('http://report.invalid/?tab=overview'), state)?.preserveSessionRevision).toBe(
          false,
        );
        // The visible report predates the bootstrap alias (e.g. a pending publication in a drawer).
        const initial = await runtime.queryClient.query(
          exactDestinationQueryOptions(
            dependencies,
            { ...target.destination, timeline: initialReportTimelineFor(search.range, state.generatedAt) },
            initialFocusedReportDescriptor(old),
            target.sessionWindowIntent,
          ),
        );
        runtime.queryClient.setQueryData(reportDestinationKey(), initial);
        runtime.queryClient.setQueryData(reportBootstrapKey(), latest);
        const warmed = await prefetchReportDestinationIntent(
          dependencies,
          target.destination,
          { browser: true, preserveSessionRevision: target.preserveSessionRevision },
          target.sessionWindowIntent,
        );
        if (!warmed) {
          throw new Error('Expected the changed timeline to be warmed');
        }
        const observed = await refreshReportDestination(
          dependencies,
          mounted,
          target.sessionWindowIntent,
          target.preserveSessionRevision,
        );
        expect(observed).toBe(warmed);
        expect(warmed).not.toBe(initial);
        expect(observed.descriptor.revision).toBe(preserve ? 'visible-revision' : 'latest-revision');
        const expectedKey = reportDestinationExactKey(
          target.destination,
          observed.descriptor,
          target.sessionWindowIntent,
        );
        expect(runtime.queryClient.getQueryData(expectedKey)).toBe(warmed);
        expect(expectedKey).not.toEqual(
          reportDestinationExactKey(
            { ...target.destination, timeline: initialReportTimelineFor(search.range, state.generatedAt) },
            observed.descriptor,
          ),
        );
      } finally {
        runtime.queryClient.clear();
      }
    },
  );

  it.each(['age', 'invalidation'] as const)(
    'refreshes a bootstrap made stale by %s before warming a report route',
    async (staleness) => {
      const runtime = createWebQueryRuntime(liveOptions());
      const latest = successfulResult('new-publication');
      let calls = 0;
      const client: ReportQueryClient = {
        ...successfulOverviewClient(latest),
        getReportRevisionBootstrap: () => {
          calls += 1;
          return Promise.resolve(latest);
        },
      };
      runtime.queryClient.setQueryData(reportBootstrapKey(), successfulResult('old-publication'), {
        updatedAt: Date.now() - (staleness === 'age' ? FINITE_SWR_STALE_TIME_MS + 1 : 0),
      });
      if (staleness === 'invalidation') {
        await runtime.queryClient.invalidateQueries({
          queryKey: reportBootstrapKey(),
          exact: true,
          refetchType: 'none',
        });
      }
      try {
        await prefetchReportRoute(
          runtime,
          { detail: null, pageUrl: new URL('http://report.invalid/') },
          { createClient: () => client, createSessionClient: () => sessionClientFixture({}) },
          true,
        );
        expect(calls).toBe(1);
        expect(runtime.queryClient.getQueryData(reportBootstrapKey())).toEqual(latest);
        const exact = runtime.queryClient
          .getQueryCache()
          .getAll()
          .filter((query) => query.queryKey[2] === 'report-destination');
        expect(exact).toHaveLength(1);
        expect(exact[0]?.queryKey[3]).toBe('new-publication');
      } finally {
        runtime.queryClient.clear();
      }
    },
  );

  it('cools down failed exact entries across repeated hovers without preventing a later retry', async () => {
    const runtime = createWebQueryRuntime(liveOptions());
    const result = successfulResult();
    let calls = 0;
    const failure = new ORPCError('Unavailable');
    const reportClient = reportClientFixture(result, () => {
      calls += 1;
      return Promise.reject(failure);
    });
    const dependencies = { queryClient: runtime.queryClient, reportClient, sessionClient: sessionClientFixture({}) };
    const url = new URL('http://report.invalid/');
    const search = parseDashboardSearchUrl(url, dashboardSearchCodec);
    const destination = reportDestinationForSearch(
      search,
      result.bootstrap.support.generatedAt,
      initialReportTimelineFor(search.range, result.bootstrap.support.generatedAt),
    ).focused;
    if (!destination) {
      throw new Error('Expected an Overview destination');
    }
    try {
      await expect(prefetchReportDestinationIntent(dependencies, destination, { browser: true })).rejects.toBe(failure);
      await prefetchReportDestinationIntent(dependencies, destination, { browser: true });
      await prefetchReportDestinationIntent(dependencies, destination, { browser: true });
      expect(calls).toBe(1);
      const key = reportDestinationExactKey(destination, initialFocusedReportDescriptor(result));
      const query = runtime.queryClient.getQueryCache().find({ queryKey: key, exact: true });
      if (!query) {
        throw new Error('Expected failed exact entry');
      }
      query.setState({ errorUpdatedAt: Date.now() - REPORT_INTENT_ERROR_COOLDOWN_MS - 1 });
      await expect(prefetchReportDestinationIntent(dependencies, destination, { browser: true })).rejects.toBe(failure);
      expect(calls).toBe(2);
    } finally {
      runtime.queryClient.clear();
    }
  });
  it('warms the exact destination read by the mounted tab without changing the visible alias', async () => {
    const runtime = createWebQueryRuntime(liveOptions());
    const result = successfulResult();
    let overviewCalls = 0;
    const reportClient = successfulOverviewClient(result);
    const countedClient: ReportQueryClient = {
      ...reportClient,
      getFocusedReportOverview: (request, options) => {
        overviewCalls += 1;
        return reportClient.getFocusedReportOverview(request, options);
      },
    };
    const sessionClient = sessionClientFixture({});
    const url = new URL('http://report.invalid/?tab=overview');
    try {
      await prefetchReportRoute(
        runtime,
        { detail: null, pageUrl: url },
        { createClient: () => countedClient, createSessionClient: () => sessionClient },
        true,
      );
      const search = parseDashboardSearchUrl(url, dashboardSearchCodec);
      const generatedAt = result.bootstrap.support.generatedAt;
      const destination = reportDestinationForSearch(
        search,
        generatedAt,
        initialReportTimelineFor(search.range, generatedAt),
      ).focused;
      expect(destination).not.toBeNull();
      if (!destination) {
        throw new Error('Expected an Overview destination');
      }
      const descriptor = initialFocusedReportDescriptor(result);
      const key = reportDestinationExactKey(destination, descriptor);
      const dependencies = { queryClient: runtime.queryClient, reportClient: countedClient, sessionClient };
      const exactOptions = exactDestinationQueryOptions(
        dependencies,
        destination,
        descriptor,
        initialSessionWindowIntent(),
      );
      expect([...exactOptions.queryKey]).toEqual([...key]);
      const exact = runtime.queryClient.getQueryData(exactOptions.queryKey);
      expect(exact).toBeDefined();
      if (exact === undefined) {
        throw new Error('Intent did not populate the exact destination');
      }
      expect(runtime.queryClient.getQueryData(reportDestinationKey())).toBeUndefined();
      const adopted = await runtime.queryClient.query(
        reportDestinationQueryOptions(dependencies, destination, { browser: true }),
      );
      expect(adopted).toBe(exact);
      expect(overviewCalls).toBe(1);
    } finally {
      runtime.queryClient.clear();
    }
  });
  it('turns typed unavailability into a bounded route error that names its reason', async () => {
    const failure = await acquireLiveReportQueryState(liveOptions(), {
      createClient: () =>
        reportClientFixture({ ...unavailableResult, error: { ...unavailableResult.error, reason: 'store-older' } }),
    }).then(
      () => {
        throw new Error('An unavailable bootstrap must reject the route acquisition');
      },
      (cause: unknown) => cause,
    );
    expect(failure).toBeInstanceOf(ReportBootstrapUnavailableError);
    expect(failure).toMatchObject({ reason: 'store-older', status: 503 });
    expect((failure as Error).message).toBe(reportUnavailableCopy('store-older'));
    expect((failure as Error).message).not.toContain('private engine detail');
  });

  it.each(reportUnavailableReasons)('gives the %s reason one fixed sentence', (reason) => {
    const error = new ReportBootstrapUnavailableError(reason);
    expect(error.message).toBe(reportUnavailableCopy(reason));
    expect(error.message.length).toBeGreaterThan(0);
  });

  it.each(['demo', 'e2e'] as const)('selects the %s payload without acquiring server state', (mode) => {
    const data = reportPageDataFor(mode, undefined, { developmentServer: true });

    expect(data.mode).toBe(mode);
    expect(data.queryState.dehydratedState.queries).toHaveLength(0);
    expect(data.mode === 'live' ? undefined : data.payload.rows.length).toBeGreaterThan(0);
  });

  it.each(['demo', 'e2e'] as const)(
    'refuses the %s report in a production build, which compiles the synthetic destination out',
    (mode) => {
      expect(() => reportPageDataFor(mode, undefined, { developmentServer: false })).toThrow(
        SyntheticReportUnavailableError,
      );
      expect(() => reportPageDataFor(mode, undefined, { developmentServer: false })).toThrow(
        `The ${mode} report runs on the development server only; a production build serves the live report.`,
      );
    },
  );

  it('serves the live report from a production build', () => {
    const queryState = deferredLiveReportQueryState();

    expect(reportPageDataFor('live', queryState, { developmentServer: false })).toEqual({ mode: 'live', queryState });
  });

  it('represents SPA entry as an empty hydration delta for the persistent browser cache', () => {
    expect(deferredLiveReportQueryState()).toEqual({
      dehydratedState: { mutations: [], queries: [] },
    });
  });

  it('refuses live page data the server never acquired', () => {
    expect(() => reportPageDataFor('live', undefined, { developmentServer: false })).toThrow(
      ReportBootstrapUnavailableError,
    );
  });

  it('awaits a successful compatible publication and dehydrates the exact current alias key', async () => {
    let acquisitionCount = 0;
    const result = successfulResult();
    const queryState = await acquireLiveReportQueryState(liveOptions(), {
      createClient: () => {
        acquisitionCount += 1;
        return reportClientFixture(result);
      },
    });

    expect(acquisitionCount).toBe(1);
    const [query] = queryState.dehydratedState.queries;
    expect(query?.queryKey).toEqual(reportBootstrapKey());
    expect(query?.state.data).toEqual(result);
  });

  it('rejects typed live unavailability without dehydrating it as successful report data', async () => {
    await expect(
      acquireLiveReportQueryState(liveOptions(), { createClient: () => reportClientFixture(unavailableResult) }),
    ).rejects.toBeInstanceOf(ReportBootstrapUnavailableError);
  });

  it('dehydrates the landing Overview beside the bootstrap so the first paint needs no round trip', async () => {
    let overviewCount = 0;
    const queryState = await acquireLiveReportQueryState(liveOptions(), {
      createClient: () =>
        reportClientFixture(successfulResult(), (request) => {
          overviewCount += 1;
          return successfulOverviewClient().getFocusedReportOverview(request);
        }),
    });

    expect(overviewCount).toBe(1);
    const keys = queryState.dehydratedState.queries.map((query) => query.queryKey);
    expect(keys).toContainEqual(reportBootstrapKey());
    expect(keys.some((key) => key[2] === 'report' && key[5] === 'overview')).toBe(true);
  });

  it('keeps the route usable when the Overview prefetch fails', async () => {
    const queryState = await acquireLiveReportQueryState(liveOptions(), {
      createClient: () =>
        reportClientFixture(successfulResult(), () =>
          Promise.reject(new ORPCError('Unavailable', { message: 'Overview acquisition failed' })),
        ),
    });

    const keys = queryState.dehydratedState.queries.map((query) => query.queryKey);
    expect(keys).toEqual([reportBootstrapKey()]);
  });

  it('keeps best-effort SSR semantics but reports programming defects instead of silently hiding them', async () => {
    const logged = spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = new Error('Overview invariant violated');
    try {
      const state = await acquireLiveReportQueryState(liveOptions(), {
        createClient: () => reportClientFixture(successfulResult(), () => Promise.reject(failure)),
      });
      expect(state.dehydratedState.queries.map((query) => query.queryKey)).toEqual([reportBootstrapKey()]);
      expect(logged).toHaveBeenCalledWith('Unexpected navigation prefetch failure', failure);
    } finally {
      logged.mockRestore();
    }
  });

  it('dehydrates both exact legs for a Breakdown deep link', async () => {
    const result = successfulResult();
    let breakdownCount = 0;
    const queryState = await acquireLiveReportQueryState(
      { ...liveOptions(), pageUrl: new URL('http://report.invalid/?tab=projects') },
      {
        createClient: () =>
          reportClientFixture(
            result,
            (request) => {
              const data = projectFocusedOverview(demoReportPayload.rows, result.bootstrap.support, request);
              return Promise.resolve({
                data,
                ok: true,
                requestFingerprint: focusedOverviewFingerprint(request),
                revision: request.query.revision,
              });
            },
            (request) => {
              breakdownCount += 1;
              const data = projectFocusedBreakdown(demoReportPayload.rows, result.bootstrap.support, request);
              return Promise.resolve({
                data,
                ok: true,
                requestFingerprint: focusedBreakdownFingerprint(request),
                revision: request.query.revision,
              });
            },
          ),
      },
    );

    expect(breakdownCount).toBe(1);
    expect(queryState.dehydratedState.queries).toHaveLength(5);
    expect(queryState.dehydratedState.queries.map((query) => query.queryKey)).toContainEqual(reportDestinationKey());
  });

  it('dehydrates the exact first page for a Sessions deep link', async () => {
    const result = successfulResult();
    let sessionPageCount = 0;
    const queryState = await acquireLiveReportQueryState(
      { ...liveOptions(), pageUrl: new URL('http://report.invalid/?tab=sessions') },
      {
        createClient: () =>
          reportClientFixture(result, (request) => {
            const data = projectFocusedOverview(demoReportPayload.rows, result.bootstrap.support, request);
            return Promise.resolve({
              data,
              ok: true,
              requestFingerprint: focusedOverviewFingerprint(request),
              revision: request.query.revision,
            });
          }),
        createSessionClient: () => {
          const unavailable = () => Promise.reject(new Error('Unexpected Sessions query'));
          return {
            campaignChildren: unavailable,
            detail: unavailable,
            lookup: unavailable,
            neighbors: unavailable,
            page: (request) => {
              sessionPageCount += 1;
              const requestFingerprint = sessionQueryFingerprint(request);
              const sourceRow = demoReportPayload.rows[0];
              if (!sourceRow) {
                throw new Error('Demo payload must include a Sessions row for hydration coverage');
              }
              const row = enrichSessionPresentationRow(sourceRow);
              return Promise.resolve({
                data: {
                  itemCount: 1,
                  items: [
                    {
                      campaignKey: row.campaignKey ?? `campaign:${row.rowId}`,
                      chronology: buildCampaignChronology([row]),
                      kind: 'campaign' as const,
                      row,
                    },
                  ],
                  nextCursor: null,
                  requestFingerprint,
                  revision: request.revision,
                  sessionCount: 1,
                },
                ok: true,
                requestFingerprint,
                revision: request.revision,
              });
            },
            vcs: unavailable,
          };
        },
      },
    );

    expect(sessionPageCount).toBe(1);
    expect(queryState.dehydratedState.queries).toHaveLength(5);
    expect(queryState.dehydratedState.queries.map((query) => query.queryKey)).toContainEqual(reportDestinationKey());
    // Production invariant: Session row payloads serialize once (canonical session-pages).
    expect(countDehydratedSessionPagePayloads(queryState)).toBe(1);

    let browserRequests = 0;
    const browserClient = createHydratedWebQueryClient(queryState);
    const destination = browserClient.getQueryData<{ sessions?: { topLevel: { pages: { items: unknown[] }[] } } }>(
      reportDestinationKey(),
    );
    browserClient.getQueryCache().subscribe(() => {
      browserRequests += 1;
    });
    expect(destination?.sessions?.topLevel.pages[0]?.items).toHaveLength(1);
    expect(browserRequests).toBe(0);
    browserClient.clear();
  });

  it.each(['campaign-root', 'campaign-child'])(
    'hydrates one exact metadata lookup for a directly addressed %s outside the Session window',
    async (sourceSessionId) => {
      const sourceRow = demoReportPayload.rows.find((row) => row.source?.sourceSessionId === sourceSessionId);
      if (!sourceRow) {
        throw new Error('Expected the directly addressed Session fixture');
      }
      const request = { revision: successfulResult().manifest.revision, rowId: sessionRowIdentity(sourceRow) };
      const lookups: SessionLookupRequest[] = [];
      let pages = 0;
      let nativeReads = 0;
      const sessionClient = sessionClientFixture({
        detail: () => {
          nativeReads += 1;
          return Promise.reject(new Error('Native history must not be prefetched for SSR'));
        },
        lookup: (input) => {
          lookups.push(input);
          const data = projectSessionLookup(demoReportPayload.rows, input);
          return Promise.resolve({
            data,
            ok: true,
            requestFingerprint: data.requestFingerprint,
            revision: data.revision,
          });
        },
        page: (input) => {
          pages += 1;
          const data = projectSessionPage(demoReportPayload.rows, input);
          return Promise.resolve({
            data,
            ok: true,
            requestFingerprint: data.requestFingerprint,
            revision: data.revision,
          });
        },
      });
      const queryState = await acquireLiveReportQueryState(
        {
          ...liveOptions(),
          detail: { kind: 'session', rowId: request.rowId },
          pageUrl: new URL(`http://report.invalid/sessions/${request.rowId}?tab=sessions&range=all`),
        },
        { createClient: () => successfulOverviewClient(), createSessionClient: () => sessionClient },
      );
      expect(lookups).toEqual([request]);
      expect(pages).toBe(1);
      expect(nativeReads).toBe(0);
      const lookup = queryState.dehydratedState.queries.find(
        (query) => JSON.stringify(query.queryKey) === JSON.stringify(sessionLookupKey(request)),
      );
      expect(lookup?.state.data).toMatchObject({
        data: { found: true, row: { rowId: request.rowId } },
        ok: true,
        revision: request.revision,
      });
      expect(countDehydratedSessionPagePayloads(queryState)).toBe(1);
      const browserClient = createHydratedWebQueryClient(queryState);
      try {
        const hydrated = await browserClient.fetchQuery(
          sessionLookupQueryOptions(sessionClient, request, { browser: true }),
        );
        expect(lookup?.state.data).toEqual(hydrated);
        expect(lookups).toEqual([request]);
        expect(nativeReads).toBe(0);
      } finally {
        browserClient.clear();
      }
    },
  );

  it.each(['sessions', 'overview'])('reuses a directly addressed singleton already present in %s', async (tab) => {
    const sourceRow = demoReportPayload.rows.find((row) => row.source?.sourceSessionId === 'claude-history-fallback');
    if (!sourceRow) {
      throw new Error('Expected a standalone Session fixture');
    }
    let lookups = 0;
    const queryState = await acquireLiveReportQueryState(
      {
        ...liveOptions(),
        detail: { kind: 'session', rowId: sessionRowIdentity(sourceRow) },
        pageUrl: new URL(`http://report.invalid/sessions/${sessionRowIdentity(sourceRow)}?tab=${tab}&range=all`),
      },
      {
        createClient: () => successfulOverviewClient(),
        createSessionClient: () =>
          sessionClientFixture({
            lookup: () => {
              lookups += 1;
              return Promise.reject(new Error('Already acquired session metadata must not be fetched again'));
            },
            page: (input) => {
              const data = projectSessionPage(demoReportPayload.rows, input);
              return Promise.resolve({
                data,
                ok: true,
                requestFingerprint: data.requestFingerprint,
                revision: data.revision,
              });
            },
          }),
      },
    );
    expect(queryState.dehydratedState.queries.map((query) => query.queryKey)).toContainEqual(reportDestinationKey());
    expect(lookups).toBe(0);
  });

  it.each(['sessions', 'overview'])(
    'hydrates one bounded campaign projection outside the acquired %s scope',
    async (tab) => {
      const revision = successfulResult().manifest.revision;
      const campaign = projectSessionPage(
        demoReportPayload.rows,
        parseSessionQueryRequest({
          cursor: null,
          filters: { fields: {}, harness: [], machine: [], origin: [], query: '' },
          pageSize: 100,
          range: { from: null, to: null },
          revision,
          sort: [{ desc: true, id: 'date' }],
        }),
      ).items.find((item) => (item.row.campaignTotalCount ?? 1) > 1);
      if (!campaign) {
        throw new Error('Expected the multi-session campaign fixture');
      }
      const pages: SessionQueryRequest[] = [];
      let nativeReads = 0;
      const sessionClient = sessionClientFixture({
        detail: () => {
          nativeReads += 1;
          return Promise.reject(new Error('SSR must not read native detail'));
        },
        page: (pageRequest) => {
          pages.push(pageRequest);
          const data = projectSessionPage(demoReportPayload.rows, pageRequest);
          return Promise.resolve({ data, ok: true, requestFingerprint: data.requestFingerprint, revision });
        },
      });
      const queryState = await acquireLiveReportQueryState(
        {
          ...liveOptions(),
          detail: { campaignKey: campaign.campaignKey, kind: 'campaign' },
          pageUrl: new URL(
            `http://report.invalid/campaigns/${encodeURIComponent(campaign.campaignKey)}?tab=${tab}&range=all&q=missing-campaign-background&origin=%5B%5D`,
          ),
        },
        { createClient: () => successfulOverviewClient(), createSessionClient: () => sessionClient },
      );
      const projections = pages.filter((pageRequest) => pageRequest.filters.fields.campaign === campaign.campaignKey);
      expect(projections).toHaveLength(1);
      const request = projections[0]!;
      expect(request).toMatchObject({ cursor: null, pageSize: 1, revision });
      const hydrated = queryState.dehydratedState.queries.find(
        (query) => JSON.stringify(query.queryKey) === JSON.stringify(sessionPageKey(request)),
      );
      expect(hydrated?.state.data).toMatchObject({
        data: { items: [{ campaignKey: campaign.campaignKey }] },
        ok: true,
        revision,
      });
      expect(pages).toHaveLength(tab === 'sessions' ? 2 : 1);
      expect(nativeReads).toBe(0);
      const browserClient = createHydratedWebQueryClient(queryState);
      try {
        expect(
          await browserClient.fetchQuery(sessionPageQueryOptions(sessionClient, request, { browser: true })),
        ).toEqual(hydrated?.state.data);
        expect(pages).toHaveLength(tab === 'sessions' ? 2 : 1);
      } finally {
        browserClient.clear();
      }
    },
  );

  it('prefetches deep session metadata at the acquired destination revision after bootstrap expiry recovery', async () => {
    const sourceRow = demoReportPayload.rows.find((row) => row.source?.sourceSessionId === 'campaign-child');
    if (!sourceRow) {
      throw new Error('Expected a child Session fixture');
    }
    const oldBootstrap = successfulResult('expired-revision');
    const newBootstrap = successfulResult('replacement-revision');
    const reportClient = successfulOverviewClient(newBootstrap);
    const lookups: SessionLookupRequest[] = [];
    let bootstraps = 0;
    const rowId = sessionRowIdentity(sourceRow);
    const queryState = await acquireLiveReportQueryState(
      {
        ...liveOptions(),
        detail: { kind: 'session', rowId },
        pageUrl: new URL(`http://report.invalid/sessions/${rowId}?range=all`),
      },
      {
        createClient: () => ({
          ...reportClient,
          getFocusedReportOverview: (overviewRequest) =>
            overviewRequest.query.revision === oldBootstrap.manifest.revision
              ? Promise.resolve({
                  error: { message: 'expired', revision: overviewRequest.query.revision, tag: 'RevisionExpired' },
                  ok: false,
                  requestFingerprint: focusedOverviewFingerprint(overviewRequest),
                  revision: overviewRequest.query.revision,
                })
              : reportClient.getFocusedReportOverview(overviewRequest),
          getReportRevisionBootstrap: () => Promise.resolve(++bootstraps === 1 ? oldBootstrap : newBootstrap),
        }),
        createSessionClient: () =>
          sessionClientFixture({
            lookup: (lookupRequest) => {
              lookups.push(lookupRequest);
              const data = projectSessionLookup(demoReportPayload.rows, lookupRequest);
              return Promise.resolve({
                data,
                ok: true,
                requestFingerprint: data.requestFingerprint,
                revision: data.revision,
              });
            },
          }),
      },
    );
    const request = { revision: newBootstrap.manifest.revision, rowId };
    expect(bootstraps).toBe(2);
    expect(lookups).toEqual([request]);
    expect(queryState.dehydratedState.queries.map((query) => query.queryKey)).toContainEqual(sessionLookupKey(request));
    expect(queryState.dehydratedState.queries.map((query) => query.queryKey)).not.toContainEqual(
      sessionLookupKey({ ...request, revision: oldBootstrap.manifest.revision }),
    );
  });
});
