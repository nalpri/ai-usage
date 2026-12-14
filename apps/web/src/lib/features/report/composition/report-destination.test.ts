import { describe, expect, test } from 'bun:test';
import {
  type FocusedReportSupport,
  focusedBreakdownFingerprint,
  focusedOverviewFingerprint,
  projectFocusedBreakdown,
  projectFocusedOverview,
  projectFocusedSupport,
} from '@ai-usage/report-core/focused-report-query';
import {
  buildCampaignChronology,
  parseSessionQueryRequest,
  type SessionPageItem,
  type SessionQueryRequest,
  sessionQueryFingerprint,
} from '@ai-usage/report-core/session-query';
import type { ReportRevisionBootstrapResult } from '@ai-usage/web-contract/report';
import { QueryObserver } from '@tanstack/svelte-query';
import { demoReportPayload } from '../../../foundation/report-data';
import { createWebQueryClient } from '../../../query/client';
import type { ReportQueryClient } from '../../../query/options/report';
import { reportBootstrapKey, reportBootstrapQueryOptions, reportOverviewKey } from '../../../query/options/report';
import {
  exactDestinationQueryOptions,
  isReportBootstrapReadFailure,
  prefetchReportDestinationIntent,
  type ReportDestinationQueryData,
  refreshReportDestination,
  reportDestinationExactKey,
  reportDestinationKey,
  reportDestinationQueryOptions,
} from '../../../query/options/report-destination';
import { initialSessionWindowIntent } from '../../../query/options/session-window';
import { resetReportRegionQueries } from '../../../query/report-region-recovery';
import type { SessionClientAdapter } from '../../../rpc/session-client';
import { syntheticCampaignRow } from '../../sessions/table/session-table.fixtures';
import { isExpectedPrefetchFailure } from '../../shell/prefetch-errors';
import { ReportBootstrapUnavailableError, ReportReadUnavailableError } from '../core/report-errors';
import {
  type FocusedReportDestination,
  FocusedReportRevisionExpiredError,
  initialFocusedReportDescriptor,
  overviewRequestFor,
  requireFocusedBreakdown,
} from './report-destination';

const { rows, tableRows: _tableRows, ...reportSupport } = demoReportPayload;

const bootstrap = (revision: string): Extract<ReportRevisionBootstrapResult, { readonly ok: true }> => ({
  bootstrap: projectFocusedSupport(reportSupport, { harness: ['codex'], machine: [], truncated: false }, { revision }),
  manifest: {
    captureFingerprint: `${revision}-capture`,
    expiresAt: 2,
    generatedAt: reportSupport.generatedAt,
    publishedAt: 1,
    revision,
    rowsBytes: 1,
    supportBytes: 1,
  },
  ok: true,
  requestFingerprint: 'report-manifest:v1:{}',
});
const sessionRow = syntheticCampaignRow(1);
const sessionItem: SessionPageItem = {
  campaignKey: 'campaign-1',
  chronology: buildCampaignChronology([sessionRow]),
  kind: 'campaign',
  row: sessionRow,
};
const sessionScope = (query = '') => {
  const request = parseSessionQueryRequest({
    cursor: null,
    filters: { fields: {}, harness: [], machine: [], origin: [], query },
    pageSize: 100,
    range: { from: null, to: null },
    revision: 'scope-placeholder',
    sort: [{ desc: true, id: 'date' }],
  });
  const { cursor: _cursor, revision: _revision, ...scope } = request;
  return scope;
};

const sessionsDestination = (query = '') => ({
  kind: 'sessions' as const,
  query: { filters: sessionScope(query).filters, range: sessionScope(query).range },
  sessions: sessionScope(query),
  timeline: { dimension: 'harness' as const, granularity: 'day' as const },
});

const overviewDestination = (query = '') => ({
  includeAdvanced: true,
  kind: 'overview' as const,
  query: { filters: sessionScope(query).filters, range: sessionScope(query).range },
  timeline: { dimension: 'harness' as const, granularity: 'day' as const },
});

const breakdownDestination = (query = '') => ({
  kind: 'breakdown' as const,
  query: { filters: sessionScope(query).filters, range: sessionScope(query).range },
  timeline: { dimension: 'harness' as const, granularity: 'day' as const },
});

const successfulOverview = (request: Parameters<ReportQueryClient['getFocusedReportOverview']>[0]) => ({
  data: projectFocusedOverview(rows, reportSupport as FocusedReportSupport, request),
  ok: true as const,
  requestFingerprint: focusedOverviewFingerprint(request),
  revision: request.query.revision,
});

const successfulBreakdown = (request: Parameters<ReportQueryClient['getFocusedReportBreakdown']>[0]) => ({
  data: projectFocusedBreakdown(rows, reportSupport as FocusedReportSupport, request),
  ok: true as const,
  requestFingerprint: focusedBreakdownFingerprint(request),
  revision: request.query.revision,
});

const successfulSessionPage = (request: SessionQueryRequest, nextCursor: string | null = null) => {
  const requestFingerprint = sessionQueryFingerprint(request);
  return {
    data: {
      itemCount: 1,
      items: [sessionItem],
      nextCursor,
      requestFingerprint,
      revision: request.revision,
      sessionCount: 1,
    },
    ok: true as const,
    requestFingerprint,
    revision: request.revision,
  };
};

const sessionClientWithPage = (page: SessionClientAdapter['page']): SessionClientAdapter => {
  const unexpected = () => Promise.reject(new Error('Unexpected Session operation'));
  return {
    campaignChildren: unexpected,
    detail: unexpected,
    lookup: unexpected,
    neighbors: unexpected,
    page,
    vcs: unexpected,
  };
};

const overviewDependencies = (getFocusedReportOverview: ReportQueryClient['getFocusedReportOverview']) => ({
  queryClient: createWebQueryClient(),
  reportClient: {
    getFocusedReportOverview,
    getFocusedReportBreakdown: () => Promise.reject(new Error('Unexpected Breakdown query')),
    getFocusedReportSupport: () => Promise.reject(new Error('Unexpected support query')),
    getReportRevisionBootstrap: () => Promise.resolve(bootstrap('revision-refresh')),
    getReportRevisionManifest: () => Promise.reject(new Error('Unexpected manifest query')),
  },
  sessionClient: sessionClientWithPage(() => Promise.reject(new Error('Unexpected Session query'))),
});

describe('report destination Query', () => {
  for (const entry of ['exact', 'alias', 'prefetch'] as const) {
    test(`keeps the original descriptor and page depths for ${entry} reads`, async () => {
      const deps = overviewDependencies((input) => Promise.resolve(successfulOverview(input)));
      deps.sessionClient = sessionClientWithPage((input) =>
        Promise.resolve(successfulSessionPage(input, input.cursor === null ? 'sq1.0000000000000000.1' : null)),
      );
      const source = sessionsDestination();
      const descriptor = { ...initialFocusedReportDescriptor(bootstrap('revision-refresh')) };
      const intent = {
        topLevelDepth: 2,
        campaignChildrenDepth: { 'campaign-1': 0 },
        campaignSessionsDepth: { 'campaign-1': 0 },
      };
      const expected = structuredClone(descriptor);
      const key = reportDestinationExactKey(source, descriptor, intent);
      const prepareRead = () => {
        if (entry === 'exact') {
          const exact = exactDestinationQueryOptions(deps, source, descriptor, intent);
          return () => deps.queryClient.query(exact);
        }
        if (entry === 'alias') {
          const alias = reportDestinationQueryOptions(deps, source, { browser: true }, intent);
          return () => deps.queryClient.query(alias);
        }
        const prefetch = prefetchReportDestinationIntent(deps, source, { browser: true }, intent);
        return () => prefetch;
      };
      const read = prepareRead();
      descriptor.revision = 'revision-later';
      descriptor.captureFingerprint = 'changed';
      descriptor.bootstrap.filterOptions.harness.push('later');
      intent.topLevelDepth = 1;
      intent.campaignChildrenDepth['campaign-1'] = 1;
      intent.campaignSessionsDepth['campaign-1'] = 1;
      try {
        const result = await read();
        expect(result?.descriptor).toEqual(expected);
        expect(result?.sessions?.topLevel.pages).toHaveLength(2);
        expect(result?.sessions?.query.revision).toBe(expected.revision);
        expect(deps.queryClient.getQueryData(key)).toEqual(result);
      } finally {
        deps.queryClient.clear();
      }
    });
  }

  test('captures the destination before an asynchronous bootstrap or retry', async () => {
    const seen: unknown[] = [];
    const deps = overviewDependencies((input) => {
      seen.push(input);
      return Promise.resolve(successfulOverview(input));
    });
    const destination = overviewDestination('report');
    const original = structuredClone(destination);
    const options = reportDestinationQueryOptions(deps, destination, { browser: true });
    destination.query.filters.harness.push('later');
    destination.query.filters.query = 'changed';
    try {
      const result = await deps.queryClient.query(options);
      expect(result.destination).toEqual(original);
      expect(seen).toMatchObject([{ query: { filters: original.query.filters } }]);
    } finally {
      deps.queryClient.clear();
    }
  });

  test('region recovery resets its exact read and composite without discarding unrelated cache data', async () => {
    let calls = 0;
    const dependencies = overviewDependencies((request) => {
      calls += 1;
      return Promise.resolve(successfulOverview(request));
    });
    const destination = overviewDestination();
    try {
      const commit = await dependencies.queryClient.query(
        reportDestinationQueryOptions(dependencies, destination, { browser: true }),
      );
      expect(commit.overview.summary.pricedMeasuredSessions).toBeDefined();
      expect(commit.overview.view.records?.busiest?.unmeasuredSessions).toBe(0);
      const other = ['web', 'immutable-revision', 'report', 'unrelated-revision', 'unrelated-fingerprint', 'overview'];
      dependencies.queryClient.setQueryData(other, 'retained');
      const key = reportOverviewKey(overviewRequestFor(destination, commit.descriptor.revision));
      expect(dependencies.queryClient.getQueryData(key)).toBeDefined();
      await resetReportRegionQueries(dependencies, commit, initialSessionWindowIntent(), 'overview');
      expect(dependencies.queryClient.getQueryData(key)).toBeUndefined();
      expect(dependencies.queryClient.getQueryData(other)).toBe('retained');
      await refreshReportDestination(dependencies, destination);
      expect(calls).toBe(2);
      expect(dependencies.queryClient.getQueryData(key)).toBeDefined();
    } finally {
      dependencies.queryClient.clear();
    }
  });
  test('supersedes a retained Day refresh when its date domain requests Week', async () => {
    const calls: string[] = [];
    const dependencies = overviewDependencies((request) => {
      calls.push(request.timeline.granularity);
      return Promise.resolve(successfulOverview(request));
    });
    const day = overviewDestination();
    const week = { ...day, timeline: { ...day.timeline, granularity: 'week' as const } };
    try {
      await dependencies.queryClient.fetchQuery(reportDestinationQueryOptions(dependencies, day, { browser: true }));
      const pendingDay = refreshReportDestination(dependencies, day);
      await Promise.resolve();
      const pendingWeek = refreshReportDestination(dependencies, week);
      const [, result] = await Promise.all([pendingDay, pendingWeek]);
      expect(result.destination.timeline.granularity).toBe('week');
      expect(dependencies.queryClient.getQueryData<ReportDestinationQueryData>(reportDestinationKey())).toEqual(result);
      expect(calls).toEqual(['day', 'week']);
    } finally {
      dependencies.queryClient.clear();
    }
  });

  test('supersedes an unseeded pending Day and never publishes its late result over Week', async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const calls: string[] = [];
    const dependencies = overviewDependencies(async (request) => {
      calls.push(request.timeline.granularity);
      if (request.timeline.granularity === 'day') {
        started.resolve();
        await release.promise;
      }
      return successfulOverview(request);
    });
    const day = overviewDestination();
    const week = { ...day, timeline: { ...day.timeline, granularity: 'week' as const } };
    try {
      const pendingDay = refreshReportDestination(dependencies, day);
      await started.promise;
      const pendingWeek = refreshReportDestination(dependencies, week);
      // Week must acquire without waiting for the obsolete transport to finish.
      const result = await pendingWeek;
      expect(result.destination.timeline.granularity).toBe('week');
      const accepted = dependencies.queryClient.getQueryData<ReportDestinationQueryData>(reportDestinationKey());
      const obsolete = dependencies.queryClient.getQueryCache().find({
        exact: true,
        queryKey: reportDestinationExactKey(day, result.descriptor),
      })?.promise;
      expect(obsolete).toBeDefined();
      release.resolve();
      await Promise.all([pendingDay, obsolete]);
      expect(dependencies.queryClient.getQueryData<ReportDestinationQueryData>(reportDestinationKey())).toBe(accepted);
      expect(calls).toEqual(['day', 'week']);
    } finally {
      release.resolve();
      dependencies.queryClient.clear();
    }
  });

  test('deduplicates concurrent refreshes for the same exact Week request', async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let calls = 0;
    const dependencies = overviewDependencies(async (request) => {
      calls += 1;
      started.resolve();
      await release.promise;
      return successfulOverview(request);
    });
    const day = overviewDestination();
    const week = { ...day, timeline: { ...day.timeline, granularity: 'week' as const } };
    try {
      const first = refreshReportDestination(dependencies, week);
      await started.promise;
      const second = refreshReportDestination(dependencies, week);
      const third = refreshReportDestination(dependencies, week);
      release.resolve();
      const results = await Promise.all([first, second, third]);
      expect(calls).toBe(1);
      expect(results.every((result) => result.destination.timeline.granularity === 'week')).toBe(true);
      expect(dependencies.queryClient.getQueryData<ReportDestinationQueryData>(reportDestinationKey())).toBe(
        results[2],
      );
    } finally {
      release.resolve();
      dependencies.queryClient.clear();
    }
  });

  test('does not reacquire bootstrap when an obsolete destination expires after cancellation', async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let bootstrapCalls = 0;
    const dependencies = overviewDependencies(async (request) => {
      if (request.timeline.granularity === 'day') {
        started.resolve();
        await release.promise;
        return {
          error: { message: 'expired', revision: request.query.revision, tag: 'RevisionExpired' as const },
          ok: false as const,
          requestFingerprint: focusedOverviewFingerprint(request),
          revision: request.query.revision,
        };
      }
      return successfulOverview(request);
    });
    dependencies.reportClient.getReportRevisionBootstrap = () => {
      bootstrapCalls += 1;
      return Promise.resolve(bootstrap('revision-refresh'));
    };
    const day = overviewDestination();
    const week = { ...day, timeline: { ...day.timeline, granularity: 'week' as const } };
    try {
      const pendingDay = refreshReportDestination(dependencies, day);
      await started.promise;
      const accepted = await refreshReportDestination(dependencies, week);
      const obsolete = dependencies.queryClient.getQueryCache().find({
        exact: true,
        queryKey: reportDestinationExactKey(day, accepted.descriptor),
      })?.promise;
      expect(obsolete).toBeDefined();
      release.resolve();
      await expect(obsolete).rejects.toThrow('expired');
      await pendingDay;
      await Bun.sleep(0);
      expect(bootstrapCalls).toBe(1);
      expect(dependencies.queryClient.getQueryData<ReportDestinationQueryData>(reportDestinationKey())).toBe(accepted);
    } finally {
      release.resolve();
      dependencies.queryClient.clear();
    }
  });

  test('acquires the latest destination when two cold intents arrive in the same turn', async () => {
    const calls: string[] = [];
    const dependencies = overviewDependencies((request) => {
      calls.push(request.timeline.granularity);
      return Promise.resolve(successfulOverview(request));
    });
    const day = overviewDestination();
    const week = { ...day, timeline: { ...day.timeline, granularity: 'week' as const } };
    try {
      const pendingDay = refreshReportDestination(dependencies, day);
      const pendingWeek = refreshReportDestination(dependencies, week);
      const results = await Promise.all([pendingDay, pendingWeek]);
      expect(calls).toEqual(['week']);
      expect(results.every((result) => result.destination.timeline.granularity === 'week')).toBe(true);
      expect(dependencies.queryClient.getQueryData<ReportDestinationQueryData>(reportDestinationKey())).toEqual(
        results[1],
      );
    } finally {
      dependencies.queryClient.clear();
    }
  });

  test('does not replace an inspected expired revision while acquiring the next Session page', async () => {
    const queryClient = createWebQueryClient();
    let bootstrapCalls = 0;
    const calls: string[] = [];
    const client: ReportQueryClient = {
      getFocusedReportBreakdown: () => Promise.reject(new Error('Unexpected Breakdown query')),
      getFocusedReportOverview: (request) => Promise.resolve(successfulOverview(request)),
      getFocusedReportSupport: () => Promise.reject(new Error('Unexpected support query')),
      getReportRevisionBootstrap: () => {
        bootstrapCalls += 1;
        return Promise.resolve(bootstrap(bootstrapCalls === 1 ? 'revision-one' : 'revision-two'));
      },
      getReportRevisionManifest: () => Promise.reject(new Error('Unexpected manifest query')),
    };
    const dependencies = {
      queryClient,
      reportClient: client,
      sessionClient: sessionClientWithPage((request) => {
        calls.push(request.revision);
        return Promise.resolve(
          request.cursor === null
            ? successfulSessionPage(request, 'sq1.0000000000000000.1')
            : {
                error: { message: 'expired', revision: request.revision, tag: 'RevisionExpired' as const },
                ok: false as const,
                requestFingerprint: sessionQueryFingerprint(request),
                revision: request.revision,
              },
        );
      }),
    };
    const destination = sessionsDestination();
    const initial = reportDestinationQueryOptions(dependencies, destination, { browser: true });
    try {
      const old = await queryClient.fetchQuery(initial);
      await queryClient.invalidateQueries({ exact: true, queryKey: initial.queryKey, refetchType: 'none' });
      await expect(
        queryClient.fetchQuery(
          reportDestinationQueryOptions(
            dependencies,
            destination,
            { browser: true, preserveSessionRevision: true },
            { ...initialSessionWindowIntent(), topLevelDepth: 2 },
          ),
        ),
      ).rejects.toThrow('expired');
      expect(bootstrapCalls).toBe(1);
      expect(calls).toEqual(['revision-one', 'revision-one']);
      expect(queryClient.getQueryData<typeof old>(initial.queryKey)).toBe(old);
    } finally {
      queryClient.clear();
    }
  });
  test('keeps an inspected Session revision for depth growth until explicit refresh', async () => {
    const queryClient = createWebQueryClient();
    const calls: string[] = [];
    const client: ReportQueryClient = {
      getFocusedReportBreakdown: () => Promise.reject(new Error('Unexpected Breakdown query')),
      getFocusedReportOverview: (request) => Promise.resolve(successfulOverview(request)),
      getFocusedReportSupport: () => Promise.reject(new Error('Unexpected support query')),
      getReportRevisionBootstrap: () => Promise.resolve(bootstrap('revision-one')),
      getReportRevisionManifest: () => Promise.reject(new Error('Unexpected manifest query')),
    };
    const dependencies = {
      queryClient,
      reportClient: client,
      sessionClient: sessionClientWithPage((request) => {
        calls.push(`${request.revision}:${request.cursor ?? 'first'}`);
        return Promise.resolve(
          successfulSessionPage(request, request.cursor === null ? 'sq1.0000000000000000.1' : null),
        );
      }),
    };
    const destination = sessionsDestination();
    const initial = reportDestinationQueryOptions(dependencies, destination, { browser: true });
    try {
      await queryClient.fetchQuery(initial);
      queryClient.setQueryData(
        reportBootstrapQueryOptions(client, { browser: true }).queryKey,
        bootstrap('revision-two'),
      );
      await queryClient.invalidateQueries({ exact: true, queryKey: initial.queryKey, refetchType: 'none' });
      const depth = { ...initialSessionWindowIntent(), topLevelDepth: 2 };
      const preserved = await queryClient.fetchQuery(
        reportDestinationQueryOptions(
          dependencies,
          destination,
          { browser: true, preserveSessionRevision: true },
          depth,
        ),
      );
      expect(preserved.descriptor.revision).toBe('revision-one');
      expect(preserved.sessions?.topLevel.pages).toHaveLength(2);
      expect(calls).toEqual(['revision-one:first', 'revision-one:sq1.0000000000000000.1']);
      await queryClient.invalidateQueries({ exact: true, queryKey: initial.queryKey, refetchType: 'none' });
      const refreshed = await queryClient.fetchQuery(
        reportDestinationQueryOptions(dependencies, destination, { browser: true }, depth),
      );
      expect(refreshed.descriptor.revision).toBe('revision-two');
      expect(refreshed.sessions?.topLevel.pages).toHaveLength(2);
    } finally {
      queryClient.clear();
    }
  });

  test.each([
    ['Overview', overviewDestination()],
    ['Breakdown', breakdownDestination()],
  ] as const)('keeps the inspected %s revision until an explicit refresh', async (_name, destination) => {
    const dependencies = overviewDependencies((request) => Promise.resolve(successfulOverview(request)));
    const reportClient: ReportQueryClient = {
      ...dependencies.reportClient,
      getFocusedReportBreakdown: (request) => Promise.resolve(successfulBreakdown(request)),
    };
    const scoped = { ...dependencies, reportClient };
    try {
      const original = await refreshReportDestination(scoped, destination);
      dependencies.queryClient.setQueryData(
        reportBootstrapQueryOptions(reportClient, { browser: true }).queryKey,
        bootstrap('new-publication'),
      );
      const preserved = await refreshReportDestination(scoped, destination, initialSessionWindowIntent(), true);
      expect(preserved).toBe(original);
      expect(preserved.descriptor.revision).toBe('revision-refresh');
      const refreshed = await refreshReportDestination(scoped, destination);
      expect(refreshed.descriptor.revision).toBe('new-publication');
      expect(refreshed.overview.revision).toBe(refreshed.descriptor.revision);
      if (destination.kind === 'breakdown') {
        expect(refreshed.breakdown?.revision).toBe(refreshed.descriptor.revision);
      }
    } finally {
      dependencies.queryClient.clear();
    }
  });

  test.each([
    ['Overview project', 'project', overviewDestination()],
    ['Overview model', 'model', overviewDestination()],
    ['Sessions project', 'project', sessionsDestination()],
    ['Breakdown model', 'model', breakdownDestination()],
  ] as const)('keeps the inspected revision when filtering %s', async (_name, field, destination) => {
    const requests: string[] = [];
    const overview = overviewDependencies((request) => {
      requests.push(request.query.revision);
      return Promise.resolve(successfulOverview(request));
    });
    const dependencies = {
      ...overview,
      reportClient: {
        ...overview.reportClient,
        getFocusedReportBreakdown: (request: Parameters<ReportQueryClient['getFocusedReportBreakdown']>[0]) =>
          Promise.resolve(successfulBreakdown(request)),
      },
      sessionClient: sessionClientWithPage((request) => Promise.resolve(successfulSessionPage(request))),
    };
    try {
      const original = await refreshReportDestination(dependencies, destination);
      dependencies.queryClient.setQueryData(
        reportBootstrapQueryOptions(dependencies.reportClient, { browser: true }).queryKey,
        bootstrap('new-publication'),
      );
      const filters = { ...destination.query.filters, fields: { [field]: 'selected-value' } };
      const filtered: FocusedReportDestination = {
        ...destination,
        query: { ...destination.query, filters },
        ...(destination.kind === 'sessions' ? { sessions: { ...destination.sessions, filters } } : {}),
      };
      const changed = await refreshReportDestination(dependencies, filtered, initialSessionWindowIntent(), true);
      expect(changed.descriptor).toBe(original.descriptor);
      expect(changed.overview.revision).toBe('revision-refresh');
      expect(changed.destination.query.filters.fields).toEqual({ [field]: 'selected-value' });
      if (filtered.kind === 'sessions') {
        expect(changed.sessions?.query.revision).toBe('revision-refresh');
      } else if (filtered.kind === 'breakdown') {
        expect(changed.breakdown?.revision).toBe('revision-refresh');
      }
      expect(requests).toEqual(['revision-refresh', 'revision-refresh']);
      const refreshed = await refreshReportDestination(dependencies, filtered);
      expect(refreshed.descriptor.revision).toBe('new-publication');
      expect(refreshed.destination.query.filters.fields).toEqual({ [field]: 'selected-value' });
    } finally {
      dependencies.queryClient.clear();
    }
  });

  test.each(['', 'changed-filter'])(
    'surfaces an inspected Overview expiry for scope "%s" without substituting the current revision',
    async (filter) => {
      let expire = false;
      const calls: string[] = [];
      const dependencies = overviewDependencies((request) => {
        calls.push(request.query.revision);
        return Promise.resolve(
          expire && request.query.revision === 'revision-refresh'
            ? {
                error: { message: 'expired', revision: request.query.revision, tag: 'RevisionExpired' as const },
                ok: false as const,
                requestFingerprint: focusedOverviewFingerprint(request),
                revision: request.query.revision,
              }
            : successfulOverview(request),
        );
      });
      const destination = overviewDestination();
      try {
        const original = await refreshReportDestination(dependencies, destination);
        dependencies.queryClient.setQueryData(
          reportBootstrapQueryOptions(dependencies.reportClient, { browser: true }).queryKey,
          bootstrap('new-publication'),
        );
        // The visible alias may outlive its inactive exact entries during a long read.
        dependencies.queryClient.removeQueries({ queryKey: ['web', 'immutable-revision'] });
        expire = true;
        const requested = overviewDestination(filter);
        await expect(
          refreshReportDestination(dependencies, requested, initialSessionWindowIntent(), true),
        ).rejects.toThrow(FocusedReportRevisionExpiredError);
        expect(calls).toEqual(['revision-refresh', 'revision-refresh']);
        expect(dependencies.queryClient.getQueryData<ReportDestinationQueryData>(reportDestinationKey())).toBe(
          original,
        );
        expect((await refreshReportDestination(dependencies, requested)).descriptor.revision).toBe('new-publication');
      } finally {
        dependencies.queryClient.clear();
      }
    },
  );

  test('a Breakdown read outage is an expected read failure, not a prefetch defect', async () => {
    const request = { query: { ...breakdownDestination().query, revision: 'revision-outage' } };
    const outage = {
      error: { message: 'Breakdown read unavailable', revision: 'revision-outage', tag: 'QueryFailed' as const },
      ok: false as const,
      requestFingerprint: focusedBreakdownFingerprint(request),
      revision: 'revision-outage',
    };
    const readFailure = (() => {
      try {
        requireFocusedBreakdown(outage, request);
      } catch (cause) {
        return cause;
      }
      throw new Error('A failed Breakdown result must throw');
    })();
    expect(readFailure).toBeInstanceOf(ReportReadUnavailableError);
    expect((readFailure as Error).message).toBe('Breakdown read unavailable');
    expect(isExpectedPrefetchFailure(readFailure)).toBe(true);
    expect(() =>
      requireFocusedBreakdown(
        { ...outage, error: { ...outage.error, message: 'expired', tag: 'RevisionExpired' as const } },
        request,
      ),
    ).toThrow(FocusedReportRevisionExpiredError);

    const overview = overviewDependencies((overviewRequest) => Promise.resolve(successfulOverview(overviewRequest)));
    const reportClient: ReportQueryClient = {
      ...overview.reportClient,
      getFocusedReportBreakdown: (breakdownRequest) =>
        Promise.resolve({ ...outage, requestFingerprint: focusedBreakdownFingerprint(breakdownRequest) }),
      getReportRevisionBootstrap: () => Promise.resolve(bootstrap('revision-outage')),
    };
    const dependencies = { ...overview, reportClient };
    try {
      const prefetchFailure = await prefetchReportDestinationIntent(dependencies, breakdownDestination(), {
        browser: true,
      }).then(
        () => {
          throw new Error('An intent prefetch over a Breakdown outage must reject');
        },
        (cause: unknown) => cause,
      );
      expect(prefetchFailure).toBeInstanceOf(ReportReadUnavailableError);
      expect(isExpectedPrefetchFailure(prefetchFailure)).toBe(true);
    } finally {
      dependencies.queryClient.clear();
    }
  });

  test('QUERY-REPORT-DESTINATION: caches one complete Breakdown value and reuses it while fresh', async () => {
    const queryClient = createWebQueryClient();
    const calls = { bootstrap: 0, breakdown: 0, overview: 0 };
    const client: ReportQueryClient = {
      getFocusedReportBreakdown: (request) => {
        calls.breakdown += 1;
        return Promise.resolve(successfulBreakdown(request));
      },
      getFocusedReportOverview: (request) => {
        calls.overview += 1;
        return Promise.resolve(successfulOverview(request));
      },
      getFocusedReportSupport: () => Promise.reject(new Error('Unexpected support query')),
      getReportRevisionBootstrap: () => {
        calls.bootstrap += 1;
        return Promise.resolve(bootstrap('revision-query'));
      },
      getReportRevisionManifest: () => Promise.reject(new Error('Unexpected manifest query')),
    };
    const destination = breakdownDestination();
    const dependencies = {
      queryClient,
      reportClient: client,
      sessionClient: sessionClientWithPage(() => Promise.reject(new Error('Unexpected Session query'))),
    };
    const options = reportDestinationQueryOptions(dependencies, destination, { browser: true });

    const first = await queryClient.fetchQuery(options);
    const second = await queryClient.fetchQuery(options);

    expect(second).toBe(first);
    expect(calls).toEqual({ bootstrap: 1, breakdown: 1, overview: 1 });
    expect(first.breakdown?.revision).toBe(first.overview.revision);
    expect(queryClient.getQueryData<typeof first>(reportDestinationExactKey(destination, first.descriptor))).toBe(
      first,
    );
    queryClient.clear();
  });

  test('QUERY-REPORT-DESTINATION-ATOMIC: exposes neither Breakdown nor Sessions before both exact legs resolve', async () => {
    const queryClient = createWebQueryClient();
    const overviewGate = Promise.withResolvers<Awaited<ReturnType<ReportQueryClient['getFocusedReportOverview']>>>();
    const breakdownGate = Promise.withResolvers<Awaited<ReturnType<ReportQueryClient['getFocusedReportBreakdown']>>>();
    const pageGate = Promise.withResolvers<Awaited<ReturnType<SessionClientAdapter['page']>>>();
    const client: ReportQueryClient = {
      getFocusedReportBreakdown: () => breakdownGate.promise,
      getFocusedReportOverview: () => overviewGate.promise,
      getFocusedReportSupport: () => Promise.reject(new Error('Unexpected support query')),
      getReportRevisionBootstrap: () => Promise.resolve(bootstrap('revision-atomic')),
      getReportRevisionManifest: () => Promise.reject(new Error('Unexpected manifest query')),
    };
    const dependencies = {
      queryClient,
      reportClient: client,
      sessionClient: sessionClientWithPage(() => pageGate.promise),
    };
    const breakdown = breakdownDestination();
    const pendingBreakdown = queryClient.fetchQuery(
      reportDestinationQueryOptions(dependencies, breakdown, { browser: true }),
    );
    let breakdownSettled = false;
    const markBreakdownSettled = (): void => {
      breakdownSettled = true;
    };
    // Observes settlement only; a rejection still fails the test at `await pendingBreakdown`.
    pendingBreakdown.then(markBreakdownSettled, markBreakdownSettled);
    await Promise.resolve();
    const breakdownOverviewRequest = {
      includeAdvanced: false,
      query: { ...breakdown.query, revision: 'revision-atomic' },
      timeline: breakdown.timeline,
    };
    overviewGate.resolve(successfulOverview(breakdownOverviewRequest));
    await Promise.resolve();
    expect(breakdownSettled).toBe(false);
    const breakdownRequest = { query: { ...breakdown.query, revision: 'revision-atomic' } };
    breakdownGate.resolve(successfulBreakdown(breakdownRequest));
    const breakdownResult = await pendingBreakdown;
    expect(breakdownResult.breakdown?.revision).toBe(breakdownResult.overview.revision);

    await queryClient.invalidateQueries({
      exact: true,
      queryKey: reportDestinationQueryOptions(dependencies, sessionsDestination(), { browser: true }).queryKey,
      refetchType: 'none',
    });
    const sessions = sessionsDestination();
    const pendingSessions = queryClient.fetchQuery(
      reportDestinationQueryOptions(dependencies, sessions, { browser: true }),
    );
    let sessionsSettled = false;
    const markSessionsSettled = (): void => {
      sessionsSettled = true;
    };
    // Observes settlement only; a rejection still fails the test at `await pendingSessions`.
    pendingSessions.then(markSessionsSettled, markSessionsSettled);
    await Promise.resolve();
    expect(sessionsSettled).toBe(false);
    const sessionsOverviewRequest = {
      includeAdvanced: false,
      query: { ...sessions.query, revision: 'revision-atomic' },
      timeline: sessions.timeline,
    };
    overviewGate.resolve(successfulOverview(sessionsOverviewRequest));
    pageGate.resolve(successfulSessionPage({ ...sessions.sessions, cursor: null, revision: 'revision-atomic' }));
    const sessionsResult = await pendingSessions;
    expect(sessionsResult.sessions?.query.revision).toBe(sessionsResult.overview.revision);
    queryClient.clear();
  });

  test('QUERY-REPORT-DESTINATION-EXPIRY: reacquires once and stores only the accepted exact revision', async () => {
    const queryClient = createWebQueryClient();
    let bootstrapCalls = 0;
    let overviewCalls = 0;
    const client: ReportQueryClient = {
      getFocusedReportBreakdown: () => Promise.reject(new Error('Unexpected Breakdown query')),
      getFocusedReportOverview: (request) => {
        overviewCalls += 1;
        if (request.query.revision === 'revision-expired') {
          return Promise.resolve({
            error: { message: 'expired', revision: request.query.revision, tag: 'RevisionExpired' as const },
            ok: false as const,
            requestFingerprint: focusedOverviewFingerprint(request),
            revision: request.query.revision,
          });
        }
        return Promise.resolve(successfulOverview(request));
      },
      getFocusedReportSupport: () => Promise.reject(new Error('Unexpected support query')),
      getReportRevisionBootstrap: () => {
        bootstrapCalls += 1;
        return Promise.resolve(bootstrap(bootstrapCalls === 1 ? 'revision-expired' : 'revision-accepted'));
      },
      getReportRevisionManifest: () => Promise.reject(new Error('Unexpected manifest query')),
    };
    const destination = overviewDestination();
    const dependencies = {
      queryClient,
      reportClient: client,
      sessionClient: sessionClientWithPage(() => Promise.reject(new Error('Unexpected Session query'))),
    };

    const result = await queryClient.fetchQuery(
      reportDestinationQueryOptions(dependencies, destination, { browser: true }),
    );

    expect(result.descriptor.revision).toBe('revision-accepted');
    expect(result.overview.revision).toBe('revision-accepted');
    expect(bootstrapCalls).toBe(2);
    expect(overviewCalls).toBe(2);
    queryClient.clear();
  });

  test('QUERY-REPORT-DESTINATION-LAST-GOOD: keeps the prior value through failure and supersedes late work', async () => {
    const queryClient = createWebQueryClient();
    const oldGate = Promise.withResolvers<Awaited<ReturnType<ReportQueryClient['getFocusedReportOverview']>>>();
    const client: ReportQueryClient = {
      getFocusedReportBreakdown: () => Promise.reject(new Error('Unexpected Breakdown query')),
      getFocusedReportOverview: (request) => {
        const query = request.query.filters.query;
        if (query === 'old-pending') {
          return oldGate.promise;
        }
        if (query === 'failing') {
          return Promise.reject(new Error('background refresh failed'));
        }
        return Promise.resolve(successfulOverview(request));
      },
      getFocusedReportSupport: () => Promise.reject(new Error('Unexpected support query')),
      getReportRevisionBootstrap: () => Promise.resolve(bootstrap('revision-stable')),
      getReportRevisionManifest: () => Promise.reject(new Error('Unexpected manifest query')),
    };
    const dependencies = {
      queryClient,
      reportClient: client,
      sessionClient: sessionClientWithPage(() => Promise.reject(new Error('Unexpected Session query'))),
    };
    const initial = overviewDestination('initial');
    const observer = new QueryObserver(
      queryClient,
      reportDestinationQueryOptions(dependencies, initial, { browser: true }),
    );
    const unsubscribe = observer.subscribe(() => undefined);
    await observer.refetch();
    expect(observer.getCurrentResult().data?.destination.query.filters.query).toBe('initial');

    const failing = overviewDestination('failing');
    observer.setOptions(reportDestinationQueryOptions(dependencies, failing, { browser: true }));
    const failed = await observer.refetch();
    expect(failed.error?.message).toBe('background refresh failed');
    expect(failed.data?.destination.query.filters.query).toBe('initial');

    const oldPending = overviewDestination('old-pending');
    observer.setOptions(reportDestinationQueryOptions(dependencies, oldPending, { browser: true }));
    const oldRefresh = observer.refetch();
    await Promise.resolve();
    const accepted = overviewDestination('accepted');
    observer.setOptions(reportDestinationQueryOptions(dependencies, accepted, { browser: true }));
    await observer.refetch();
    expect(observer.getCurrentResult().data?.destination.query.filters.query).toBe('accepted');

    const oldRequest = {
      includeAdvanced: true,
      query: { ...oldPending.query, revision: 'revision-stable' },
      timeline: oldPending.timeline,
    };
    oldGate.resolve(successfulOverview(oldRequest));
    await oldRefresh;
    expect(observer.getCurrentResult().data?.destination.query.filters.query).toBe('accepted');
    unsubscribe();
    queryClient.clear();
  });

  test("marks every failure of its bootstrap read as the bootstrap's, whatever its type, and no other failure", async () => {
    const transport = new TypeError('Failed to fetch');
    const bootstrapAnswers: Array<() => ReturnType<ReportQueryClient['getReportRevisionBootstrap']>> = [
      () => Promise.reject(transport),
      () =>
        Promise.resolve({
          error: { message: 'Report data is unavailable.', reason: 'store-busy', tag: 'RevisionUnavailable' },
          ok: false,
          requestFingerprint: 'report-bootstrap:v1:{}',
        }),
      () => Promise.resolve(bootstrap('revision-refresh')),
    ];
    const overview = overviewDependencies((request) =>
      Promise.resolve({
        error: { message: 'Overview read unavailable', revision: request.query.revision, tag: 'QueryFailed' as const },
        ok: false as const,
        requestFingerprint: focusedOverviewFingerprint(request),
        revision: request.query.revision,
      }),
    );
    const dependencies = {
      ...overview,
      reportClient: {
        ...overview.reportClient,
        getReportRevisionBootstrap: () => {
          const answer = bootstrapAnswers.shift();
          if (answer === undefined) {
            return Promise.reject(new Error('Unexpected bootstrap read'));
          }
          return answer();
        },
      },
    };
    const destination = overviewDestination();
    const failureOf = async (): Promise<unknown> => {
      try {
        await refreshReportDestination(dependencies, destination);
      } catch (cause) {
        return cause;
      }
      throw new Error('The destination read was expected to fail.');
    };
    try {
      // A transport failure is not a typed refusal, yet it is the bootstrap's failure all the same.
      const transportFailure = await failureOf();
      expect(transportFailure).toBe(transport);
      expect(dependencies.queryClient.getQueryState(reportBootstrapKey())?.error).toBe(transport);
      expect(isReportBootstrapReadFailure(transportFailure)).toBe(true);

      const refusal = await failureOf();
      expect(refusal).toBeInstanceOf(ReportBootstrapUnavailableError);
      expect(isReportBootstrapReadFailure(refusal)).toBe(true);

      const readFailure = await failureOf();
      expect(readFailure).toBeInstanceOf(ReportReadUnavailableError);
      expect(isReportBootstrapReadFailure(readFailure)).toBe(false);
      expect(isReportBootstrapReadFailure(new TypeError('Failed to fetch'))).toBe(false);
    } finally {
      dependencies.queryClient.clear();
    }
  });

  test('a failed Overview read is not served from cache: the next refresh calls the server again', async () => {
    let calls = 0;
    const dependencies = overviewDependencies((request) => {
      calls += 1;
      if (calls === 1) {
        return Promise.resolve({
          error: {
            message: 'Overview read unavailable',
            revision: request.query.revision,
            tag: 'QueryFailed' as const,
          },
          ok: false as const,
          requestFingerprint: focusedOverviewFingerprint(request),
          revision: request.query.revision,
        });
      }
      return Promise.resolve(successfulOverview(request));
    });
    const destination = overviewDestination();
    try {
      await expect(refreshReportDestination(dependencies, destination)).rejects.toBeInstanceOf(
        ReportReadUnavailableError,
      );
      const result = await refreshReportDestination(dependencies, destination);
      expect(result.descriptor.revision).toBe('revision-refresh');
      expect(result.overview.revision).toBe('revision-refresh');
      expect(calls).toBe(2);
    } finally {
      dependencies.queryClient.clear();
    }
  });

  test('a failed Breakdown read is not served from cache: the next refresh calls the server again', async () => {
    let breakdownCalls = 0;
    const overview = overviewDependencies((request) => Promise.resolve(successfulOverview(request)));
    const reportClient: ReportQueryClient = {
      ...overview.reportClient,
      getFocusedReportBreakdown: (request) => {
        breakdownCalls += 1;
        if (breakdownCalls === 1) {
          return Promise.resolve({
            error: {
              message: 'Breakdown read unavailable',
              revision: request.query.revision,
              tag: 'QueryFailed' as const,
            },
            ok: false as const,
            requestFingerprint: focusedBreakdownFingerprint(request),
            revision: request.query.revision,
          });
        }
        return Promise.resolve(successfulBreakdown(request));
      },
    };
    const dependencies = { ...overview, reportClient };
    const destination = breakdownDestination();
    try {
      await expect(refreshReportDestination(dependencies, destination)).rejects.toBeInstanceOf(
        ReportReadUnavailableError,
      );
      const result = await refreshReportDestination(dependencies, destination);
      expect(result.breakdown?.revision).toBe('revision-refresh');
      expect(breakdownCalls).toBe(2);
    } finally {
      dependencies.queryClient.clear();
    }
  });
});
