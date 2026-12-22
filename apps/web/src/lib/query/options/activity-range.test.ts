import { describe, expect, test } from 'bun:test';
import {
  buildReportActivityRange,
  defaultReportActivitySelection,
  type ReportActivitySelection,
} from '@ai-usage/report-core/report-activity-range';
import type { ReportActivityRangeResult } from '@ai-usage/web-contract/report';
import { isCancelledError, QueryObserver } from '@tanstack/svelte-query';
import { ReportBootstrapUnavailableError } from '../../features/report/core/report-errors';
import { dashboardSearchCodec } from '../../features/shell/navigation';
import { parseDashboardSearchUrl } from '../../foundation/navigation/svelte/dashboard-url';
import { createWebQueryClient } from '../client';
import { queryPolicy, webQueryPolicies } from '../policies';
import { publicationInvalidatedKeys, publicationKeyCoversFamily } from '../publication';
import {
  type ActivityRangeQueryClient,
  activityRangeQueryOptions,
  activitySelectionForSearch,
  activitySelectionIdentity,
  prefetchActivityRange,
  reportActivityRangeKey,
  reportActivityRangeSelectionKey,
} from './activity-range';

const rangeFor = (day: string, sessions: number) =>
  buildReportActivityRange({
    generatedAt: '2026-08-01T10:00:00.000Z',
    hours: [{ day, hour: 9, latest: Date.parse(`${day}T09:30:00.000Z`), sessions }],
    period: { from: '2026-07-02', to: null, today: '2026-08-01' },
    revision: 'revision-a',
  });
const range = rangeFor('2026-08-01', 3);
const selection = defaultReportActivitySelection;
const week: ReportActivitySelection = { ...selection, harness: ['Codex'], range: '7d' };
const keyOf = (value: ReportActivitySelection) => reportActivityRangeSelectionKey(activitySelectionIdentity(value));

interface Call {
  readonly selection: ReportActivitySelection;
  readonly signal: AbortSignal | undefined;
}

const clientAnswering = (
  answer: (call: Call) => Promise<ReportActivityRangeResult>,
  calls: Call[] = [],
): ActivityRangeQueryClient => ({
  getReportActivityRange: (requested, options) => {
    const call = { selection: requested, signal: options?.signal };
    calls.push(call);
    return answer(call);
  },
});

const selectionOf = (address: string): ReportActivitySelection =>
  activitySelectionForSearch(parseDashboardSearchUrl(new URL(address, 'http://127.0.0.1'), dashboardSearchCodec));

describe('activity selection of an address', () => {
  test('an address that names no selection reads the default period, nothing filtered', () => {
    expect(selectionOf('/')).toEqual(defaultReportActivitySelection);
    expect(selectionOf('/work')).toEqual(defaultReportActivitySelection);
  });

  test('carries the period in its URL form and the three filters', () => {
    expect(selectionOf('/?range=7d&harness=Codex&machine=machine-a&origin=human')).toEqual({
      harness: ['Codex'],
      machine: ['machine-a'],
      origin: ['human'],
      range: '7d',
    });
    expect(selectionOf('/?range=2026-07-01..2026-07-15').range).toBe('2026-07-01..2026-07-15');
    expect(selectionOf('/?range=2026-07-01..').range).toBe('2026-07-01..');
    expect(selectionOf('/?range=today').range).toBe('today');
    expect(selectionOf('/?range=all').range).toBe('all');
  });

  test('includes search text but ignores presentation settings', () => {
    expect(selectionOf('/?tab=models&q=refactor&range=90d')).toEqual({
      ...defaultReportActivitySelection,
      query: 'refactor',
      range: '90d',
    });
  });

  test('two addresses that select the same sessions name one selection', () => {
    const one = selectionOf('/?harness=Codex&harness=Claude%20Code&origin=subagent&origin=human');
    const other = selectionOf('/models?origin=human&origin=subagent&harness=Claude%20Code&harness=Codex&harness=Codex');

    expect(one).toEqual({
      ...defaultReportActivitySelection,
      harness: ['Claude Code', 'Codex'],
      origin: ['human', 'subagent'],
    });
    expect(activitySelectionIdentity(one)).toBe(activitySelectionIdentity(other));
    expect(activitySelectionIdentity(one)).not.toBe(activitySelectionIdentity(defaultReportActivitySelection));
  });

  test('an address with an unreadable period falls back to the default one', () => {
    expect(selectionOf('/?range=fortnight').range).toBe('30d');
  });
});

describe('activity range query options', () => {
  test('dispatches the same mutable search and exact field lists the activity key captured', async () => {
    const queryClient = createWebQueryClient();
    const calls: Call[] = [];
    const client = clientAnswering(() => Promise.resolve({ ok: true, range }), calls);
    const input = {
      ...selection,
      query: 'İ'.repeat(300),
      fields: { project: ['one', 'two'] },
      harness: ['Codex'],
      localTimeCell: { hour: 9, weekday: 0 },
    };
    const original = structuredClone(input);
    const options = activityRangeQueryOptions(client, input, { browser: true });
    input.query = 'later';
    input.fields.project.push('later');
    input.harness.push('later');
    input.localTimeCell.hour++;
    try {
      await queryClient.query(options);
      expect(calls[0]?.selection).toEqual(original);
      expect<readonly unknown[]>(options.queryKey).toEqual(keyOf(original));
    } finally {
      queryClient.clear();
    }
  });

  test('reads one current-alias key per selection on the named current-alias-swr policy, browser only', () => {
    const client = clientAnswering(() => Promise.resolve({ ok: true, range }));
    const browser = activityRangeQueryOptions(client, selection, { browser: true });
    const server = activityRangeQueryOptions(client, selection, { browser: false });
    const other = activityRangeQueryOptions(client, week, { browser: true });

    expect(reportActivityRangeKey()).toEqual(['web', 'current-alias', 'report-activity-range']);
    expect<readonly unknown[]>(browser.queryKey).toEqual([
      ...reportActivityRangeKey(),
      activitySelectionIdentity(selection),
    ]);
    expect<readonly unknown[]>(other.queryKey).toEqual(keyOf(week));
    expect<readonly unknown[]>(other.queryKey).not.toEqual(browser.queryKey);
    expect(browser).toMatchObject({ ...queryPolicy('current-alias-swr'), enabled: true, retryOnMount: false });
    expect(queryPolicy('current-alias-swr')).toBe(webQueryPolicies.currentAliasSwr);
    expect(server.enabled).toBe(false);
  });

  test('a completed publication invalidates the range of every selection with the report aliases', async () => {
    const queryClient = createWebQueryClient();
    const client = clientAnswering(({ selection: requested }) =>
      Promise.resolve({ ok: true, range: requested.range === '7d' ? rangeFor('2026-07-30', 1) : range }),
    );
    await prefetchActivityRange(queryClient, client, selection);
    await prefetchActivityRange(queryClient, client, week);

    expect(publicationInvalidatedKeys()).toContainEqual(reportActivityRangeKey());
    for (const queryKey of publicationInvalidatedKeys()) {
      await queryClient.invalidateQueries({
        exact: !publicationKeyCoversFamily(queryKey),
        queryKey,
        refetchType: 'none',
      });
    }

    expect(queryClient.getQueryState(keyOf(selection))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(keyOf(week))?.isInvalidated).toBe(true);
    expect(publicationInvalidatedKeys().filter(publicationKeyCoversFamily)).toEqual([reportActivityRangeKey()]);
    queryClient.clear();
  });

  test('caches the range of an available answer under its selection and forwards the Query signal', async () => {
    const calls: Call[] = [];
    const queryClient = createWebQueryClient();

    await prefetchActivityRange(
      queryClient,
      clientAnswering(() => Promise.resolve({ ok: true, range }), calls),
      week,
    );

    expect(queryClient.getQueryData(keyOf(week))).toEqual(range);
    expect(queryClient.getQueryData(keyOf(selection))).toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.selection).toEqual(week);
    expect(calls[0]?.signal).toBeInstanceOf(AbortSignal);
    queryClient.clear();
  });

  test('keeps the previous selection on screen while the next one is read', async () => {
    const next = Promise.withResolvers<ReportActivityRangeResult>();
    const nextRange = rangeFor('2026-07-30', 1);
    const queryClient = createWebQueryClient();
    const client = clientAnswering(({ selection: requested }) =>
      requested.range === '7d' ? next.promise : Promise.resolve({ ok: true, range }),
    );
    const observer = new QueryObserver(queryClient, activityRangeQueryOptions(client, selection, { browser: true }));
    const unsubscribe = observer.subscribe(() => undefined);
    await queryClient.fetchQuery(activityRangeQueryOptions(client, selection, { browser: true }));

    observer.setOptions(activityRangeQueryOptions(client, week, { browser: true }));

    expect(observer.getCurrentResult()).toMatchObject({ data: range, isPlaceholderData: true });
    next.resolve({ ok: true, range: nextRange });
    await queryClient.fetchQuery(activityRangeQueryOptions(client, week, { browser: true }));
    expect(observer.getCurrentResult()).toMatchObject({ data: nextRange, isPlaceholderData: false });
    unsubscribe();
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
      selection,
      { browser: true },
    );

    const failure = await queryClient.fetchQuery(options).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ReportBootstrapUnavailableError);
    expect(failure).toMatchObject({ reason: 'no-store' });
    expect(queryClient.getQueryData(keyOf(selection))).toBeUndefined();
    queryClient.clear();
  });

  test('keeps the last good range when a revalidation fails', async () => {
    let fail = false;
    const queryClient = createWebQueryClient();
    const options = activityRangeQueryOptions(
      clientAnswering(() => (fail ? Promise.reject(new Error('engine down')) : Promise.resolve({ ok: true, range }))),
      selection,
      { browser: true },
    );
    await queryClient.fetchQuery(options);
    const observer = new QueryObserver(queryClient, options);
    const unsubscribe = observer.subscribe(() => undefined);

    fail = true;
    await queryClient.invalidateQueries({ queryKey: reportActivityRangeKey(), refetchType: 'none' });
    await expect(queryClient.fetchQuery(options)).rejects.toThrow('engine down');

    expect(observer.getCurrentResult().data).toEqual(range);
    unsubscribe();
    queryClient.clear();
  });

  test('cancels through the exact Query signal', async () => {
    const started = Promise.withResolvers<AbortSignal>();
    const queryClient = createWebQueryClient();
    const options = activityRangeQueryOptions(
      clientAnswering(({ signal }) => {
        if (!signal) {
          return Promise.reject(new Error('Missing Query signal'));
        }
        started.resolve(signal);
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      }),
      selection,
      { browser: true },
    );
    const pending = queryClient.fetchQuery(options).catch((error: unknown) => error);
    const querySignal = await started.promise;

    await queryClient.cancelQueries({ exact: true, queryKey: keyOf(selection) });

    expect(querySignal.aborted).toBe(true);
    expect(isCancelledError(await pending)).toBe(true);
    queryClient.clear();
  });
});

test('inspected activity is cached by exact revision and cannot receive a different revision', async () => {
  const queryClient = createWebQueryClient();
  const client = clientAnswering(async () => ({ ok: true, range }));
  const pinned = activityRangeQueryOptions(client, { ...week, revision: 'revision-a' }, { browser: true });
  expect(pinned.queryKey[1]).toBe('immutable-revision');
  expect(await queryClient.fetchQuery(pinned)).toEqual(range);
  const other = activityRangeQueryOptions(client, { ...week, revision: 'revision-b' }, { browser: true });
  expect(other.queryKey).not.toEqual(pinned.queryKey);
  await expect(queryClient.fetchQuery(other)).rejects.toThrow();
  queryClient.clear();
});
