import { afterEach, describe, expect, test } from 'bun:test';
import {
  type FocusedReportSupport,
  focusedOverviewFingerprint,
  projectFocusedOverview,
  projectFocusedSupport,
} from '@ai-usage/report-core/focused-report-query';
import {
  buildCampaignChronology,
  parseSessionQueryRequest,
  type SessionQueryRequest,
  sessionQueryFingerprint,
} from '@ai-usage/report-core/session-query';
import type { ProviderQuotaHistoryResult, ReportRevisionBootstrapResult } from '@ai-usage/web-contract/report';
import { InfiniteQueryObserver, onlineManager, QueryObserver, type QueryObserverResult } from '@tanstack/svelte-query';
import { syntheticCampaignRow } from '../features/sessions/table/session-table.fixtures';
import { syntheticWorkAttentionDataset } from '../features/work/attention/work-attention-synthetic';
import { demoReportPayload } from '../foundation/report-data';
import type { SessionClientAdapter } from '../rpc/session-client';
import { createWebQueryClient } from './client';
import { quotaRailQueryOptions } from './options/quota';
import type { ReportQueryClient } from './options/report';
import { reportDestinationQueryOptions } from './options/report-destination';
import { sessionPagesInfiniteOptions } from './options/session-window';
import { workAttentionQueryOptions, workAttentionRequest } from './options/work-attention';

// The server and engine are on loopback: what the browser says about the network says nothing about
// them, so no read of the web client waits for it. A test that times out must not leave the process
// offline for the next one.
afterEach(() => {
  onlineManager.setOnline(true);
});

/** Lets the read's promise chain run; a paused read stays paused however long this waits. */
const settle = async (result: () => QueryObserverResult<unknown, unknown>): Promise<void> => {
  for (let turn = 0; turn < 50 && result().fetchStatus === 'fetching'; turn += 1) {
    await Bun.sleep(0);
  }
};

/** Subscribes `observer` while the browser reports itself offline and waits for its read to end. */
const observeOffline = async <Result extends QueryObserverResult<unknown, unknown>>(observer: {
  getCurrentResult: () => Result;
  subscribe: (listener: () => void) => () => void;
}): Promise<{ readonly result: Result; readonly unsubscribe: () => void }> => {
  onlineManager.setOnline(false);
  const unsubscribe = observer.subscribe(() => undefined);
  await settle(() => observer.getCurrentResult());
  return { result: observer.getCurrentResult(), unsubscribe };
};

const { rows, tableRows: _tableRows, ...reportSupport } = demoReportPayload;

const reportBootstrap = (revision: string): Extract<ReportRevisionBootstrapResult, { readonly ok: true }> => ({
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

const sessionScope = () => {
  const request = parseSessionQueryRequest({
    cursor: null,
    filters: { fields: {}, harness: [], machine: [], origin: [], query: '' },
    pageSize: 100,
    range: { from: null, to: null },
    revision: 'scope-placeholder',
    sort: [{ desc: true, id: 'date' }],
  });
  const { cursor: _cursor, revision: _revision, ...scope } = request;
  return scope;
};

const unexpected = (): Promise<never> => Promise.reject(new Error('Unexpected call'));

const sessionClientWithPage = (page: SessionClientAdapter['page']): SessionClientAdapter => ({
  campaignChildren: unexpected,
  detail: unexpected,
  lookup: unexpected,
  neighbors: unexpected,
  page,
  vcs: unexpected,
});

const quotaResult: ProviderQuotaHistoryResult = {
  coverage: [],
  generatedAt: '2026-08-02T00:00:00.000Z',
  latest: [],
  points: [],
  skipped: 0,
  truncated: false,
};

describe('web reads while the browser reports itself offline', () => {
  test('the report destination (current-alias-swr) reaches its transport and lands', async () => {
    const reached: string[] = [];
    const queryClient = createWebQueryClient();
    const reportClient: ReportQueryClient = {
      getFocusedReportBreakdown: unexpected,
      getFocusedReportOverview: (request) => {
        reached.push('overview');
        return Promise.resolve({
          data: projectFocusedOverview(rows, reportSupport as FocusedReportSupport, request),
          ok: true as const,
          requestFingerprint: focusedOverviewFingerprint(request),
          revision: request.query.revision,
        });
      },
      getFocusedReportSupport: unexpected,
      getReportRevisionBootstrap: () => {
        reached.push('bootstrap');
        return Promise.resolve(reportBootstrap('revision-offline'));
      },
      getReportRevisionManifest: unexpected,
    };
    const scope = sessionScope();
    const destination = {
      includeAdvanced: true,
      kind: 'overview' as const,
      query: { filters: scope.filters, range: scope.range },
      timeline: { dimension: 'harness' as const, granularity: 'day' as const },
    };
    const observer = new QueryObserver(
      queryClient,
      reportDestinationQueryOptions(
        { queryClient, reportClient, sessionClient: sessionClientWithPage(unexpected) },
        destination,
        { browser: true },
      ),
    );
    const { result, unsubscribe } = await observeOffline(observer);
    try {
      expect(reached).toEqual(['bootstrap', 'overview']);
      expect(result).toMatchObject({ fetchStatus: 'idle', status: 'success' });
      expect(result.data?.descriptor.revision).toBe('revision-offline');
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  test('a Work read (Work attention) reaches its transport and lands', async () => {
    let calls = 0;
    const queryClient = createWebQueryClient();
    const observer = new QueryObserver(
      queryClient,
      workAttentionQueryOptions(
        {
          attention: () => {
            calls += 1;
            return Promise.resolve({ data: syntheticWorkAttentionDataset(), ok: true });
          },
        },
        workAttentionRequest(),
        { browser: true, enabled: true },
      ),
    );
    const { result, unsubscribe } = await observeOffline(observer);
    try {
      expect(calls).toBe(1);
      expect(result).toMatchObject({ fetchStatus: 'idle', status: 'success' });
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  test('the Sessions paging read reaches its transport for the first and the next page', async () => {
    const requests: SessionQueryRequest[] = [];
    const queryClient = createWebQueryClient();
    const row = syntheticCampaignRow(1);
    const client = sessionClientWithPage((request) => {
      requests.push(request);
      const requestFingerprint = sessionQueryFingerprint(request);
      return Promise.resolve({
        data: {
          itemCount: 1,
          items: [{ campaignKey: 'campaign-1', chronology: buildCampaignChronology([row]), kind: 'campaign', row }],
          nextCursor: request.cursor === null ? 'sq1.0000000000000000.1' : null,
          requestFingerprint,
          revision: request.revision,
          sessionCount: 1,
        },
        ok: true as const,
        requestFingerprint,
        revision: request.revision,
      });
    });
    const observer = new InfiniteQueryObserver(
      queryClient,
      sessionPagesInfiniteOptions(client, sessionScope(), 'revision-offline'),
    );
    const { result, unsubscribe } = await observeOffline(observer);
    try {
      expect(result).toMatchObject({ fetchStatus: 'idle', hasNextPage: true, status: 'success' });
      const next = observer.fetchNextPage();
      await settle(() => observer.getCurrentResult());
      expect(requests.map((request) => request.cursor)).toEqual([null, 'sq1.0000000000000000.1']);
      expect((await next).data?.pages).toHaveLength(2);
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  test('a polled collection read (the quota rail) reaches its transport and lands', async () => {
    let calls = 0;
    const queryClient = createWebQueryClient();
    const observer = new QueryObserver(
      queryClient,
      quotaRailQueryOptions(
        {
          getProviderQuotaHistory: () => {
            calls += 1;
            return Promise.resolve(quotaResult);
          },
        },
        { browser: true, enabled: true },
      ),
    );
    const { result, unsubscribe } = await observeOffline(observer);
    try {
      expect(calls).toBe(1);
      expect(result).toMatchObject({ data: quotaResult, fetchStatus: 'idle', status: 'success' });
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  test('a read whose transport fails ends in the error state once, without retrying', async () => {
    let calls = 0;
    const queryClient = createWebQueryClient();
    const observer = new QueryObserver(
      queryClient,
      quotaRailQueryOptions(
        {
          getProviderQuotaHistory: () => {
            calls += 1;
            return Promise.reject(new Error('the loopback server refused the read'));
          },
        },
        { browser: true, enabled: true },
      ),
    );
    const { result, unsubscribe } = await observeOffline(observer);
    try {
      expect(calls).toBe(1);
      expect(result).toMatchObject({ failureCount: 1, fetchStatus: 'idle', isPaused: false, status: 'error' });
      expect(result.error).toEqual(new Error('the loopback server refused the read'));
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });
});
