import { describe, expect, test } from 'bun:test';
import { buildReportActivityRange } from '@ai-usage/report-core/report-activity-range';
import type { ReportActivityRangeResult } from '@ai-usage/web-contract/report';
import { isCancelledError, QueryObserver } from '@tanstack/svelte-query';
import { ReportBootstrapUnavailableError } from '../../features/report/core/report-errors';
import { createWebQueryClient } from '../client';
import { queryPolicy, webQueryPolicies } from '../policies';
import { publicationInvalidatedKeys } from '../publication';
import {
  type ActivityRangeQueryClient,
  activityRangeQueryOptions,
  prefetchActivityRange,
  reportActivityRangeKey,
} from './activity-range';

const range = buildReportActivityRange({
  generatedAt: '2026-08-01T10:00:00.000Z',
  revision: 'revision-a',
  sessionsByDay: new Map([['2026-08-01', 3]]),
  to: '2026-08-01',
});

const clientAnswering = (
  answer: (signal: AbortSignal | undefined) => Promise<ReportActivityRangeResult>,
  calls: (AbortSignal | undefined)[] = [],
): ActivityRangeQueryClient => ({
  getReportActivityRange: (options) => {
    calls.push(options?.signal);
    return answer(options?.signal);
  },
});

describe('activity range query options', () => {
  test('reads one current-alias key on the named current-alias-swr policy, browser only', () => {
    const browser = activityRangeQueryOptions(
      clientAnswering(() => Promise.resolve({ ok: true, range })),
      {
        browser: true,
      },
    );
    const server = activityRangeQueryOptions(
      clientAnswering(() => Promise.resolve({ ok: true, range })),
      {
        browser: false,
      },
    );

    expect(reportActivityRangeKey()).toEqual(['web', 'current-alias', 'report-activity-range']);
    expect<readonly unknown[]>(browser.queryKey).toEqual(reportActivityRangeKey());
    expect(browser).toMatchObject({ ...queryPolicy('current-alias-swr'), enabled: true, retryOnMount: false });
    expect(queryPolicy('current-alias-swr')).toBe(webQueryPolicies.currentAliasSwr);
    expect(server.enabled).toBe(false);
  });

  test('a completed publication invalidates the activity range with the report aliases', () => {
    expect(publicationInvalidatedKeys()).toContainEqual(reportActivityRangeKey());
  });

  test('caches the range of an available answer and forwards the Query signal', async () => {
    const calls: (AbortSignal | undefined)[] = [];
    const queryClient = createWebQueryClient();

    await prefetchActivityRange(
      queryClient,
      clientAnswering(() => Promise.resolve({ ok: true, range }), calls),
    );

    expect(queryClient.getQueryData(reportActivityRangeKey())).toEqual(range);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toBeInstanceOf(AbortSignal);
    queryClient.clear();
  });

  test('an unavailable report rejects with its closed reason and caches no range', async () => {
    const queryClient = createWebQueryClient();
    const options = activityRangeQueryOptions(
      clientAnswering(() =>
        Promise.resolve({
          error: { message: 'Report data is unavailable.', reason: 'no-store', tag: 'RevisionUnavailable' },
          ok: false,
        }),
      ),
      { browser: true },
    );

    const failure = await queryClient.fetchQuery(options).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ReportBootstrapUnavailableError);
    expect(failure).toMatchObject({ reason: 'no-store' });
    expect(queryClient.getQueryData(reportActivityRangeKey())).toBeUndefined();
    queryClient.clear();
  });

  test('keeps the last good range when a revalidation fails', async () => {
    let fail = false;
    const queryClient = createWebQueryClient();
    const options = activityRangeQueryOptions(
      clientAnswering(() => (fail ? Promise.reject(new Error('engine down')) : Promise.resolve({ ok: true, range }))),
      { browser: true },
    );
    await queryClient.fetchQuery(options);
    const observer = new QueryObserver(queryClient, options);
    const unsubscribe = observer.subscribe(() => undefined);

    fail = true;
    await queryClient.invalidateQueries({ exact: true, queryKey: reportActivityRangeKey(), refetchType: 'none' });
    await expect(queryClient.fetchQuery(options)).rejects.toThrow('engine down');

    expect(observer.getCurrentResult().data).toEqual(range);
    unsubscribe();
    queryClient.clear();
  });

  test('cancels through the exact Query signal', async () => {
    const started = Promise.withResolvers<AbortSignal>();
    const queryClient = createWebQueryClient();
    const options = activityRangeQueryOptions(
      clientAnswering((signal) => {
        if (!signal) {
          return Promise.reject(new Error('Missing Query signal'));
        }
        started.resolve(signal);
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      }),
      { browser: true },
    );
    const pending = queryClient.fetchQuery(options).catch((error: unknown) => error);
    const querySignal = await started.promise;

    await queryClient.cancelQueries({ exact: true, queryKey: reportActivityRangeKey() });

    expect(querySignal.aborted).toBe(true);
    expect(isCancelledError(await pending)).toBe(true);
    queryClient.clear();
  });
});
