import { describe, expect, test } from 'bun:test';
import type { SerializedRow } from '@ai-usage/report-core/report-data';
import {
  enrichSessionPresentationRow,
  parseSessionLookupRequest,
  parseSessionQueryRequest,
  projectSessionLookup,
  type SessionLookupRequest,
  type SessionLookupResult,
  type SessionPageResult,
  type SessionQueryRequest,
  type SessionQueryServerResult,
  sessionCampaignChildrenFingerprint,
  sessionLookupFingerprint,
  sessionQueryFingerprint,
} from '@ai-usage/report-core/session-query';
import { isCancelledError, QueryObserver } from '@tanstack/svelte-query';
import { sessionDetailFixtureResponse } from '../../features/sessions/detail/session-detail.fixtures';
import { syntheticSessionRow } from '../../features/sessions/table/session-table.fixtures';
import { createSessionClientAdapter, type SessionClientAdapter } from '../../rpc/session-client';
import { createWebQueryClient } from '../client';
import { DEFAULT_BOUNDED_GC_TIME_MS } from '../policies';
import {
  optionalSessionDetailQueryOptions,
  optionalSessionLookupQueryOptions,
  optionalSessionPageQueryOptions,
  sessionCampaignChildrenKey,
  sessionCampaignChildrenQueryOptions,
  sessionDetailKey,
  sessionDetailQueryOptions,
  sessionLookupKey,
  sessionLookupQueryOptions,
  sessionNeighborsKey,
  sessionPageKey,
  sessionPageQueryOptions,
  sessionVcsKey,
} from './session';

const query = parseSessionQueryRequest({
  cursor: null,
  filters: { fields: {}, harness: ['codex'], machine: [], origin: [], query: '' },
  pageSize: 25,
  range: { from: null, to: null },
  revision: 'revision-1',
  sort: [{ desc: true, id: 'date' }],
});
const campaignRequest = { campaignKey: 'campaign-1', query };
const neighborRequest = { query, rowId: 'row-1' };

const pageResult = (request = query): SessionQueryServerResult<SessionPageResult> => {
  const requestFingerprint = sessionQueryFingerprint(request);
  return {
    data: {
      itemCount: 0,
      items: [],
      nextCursor: null,
      requestFingerprint,
      revision: request.revision,
      sessionCount: 0,
    },
    ok: true,
    requestFingerprint,
    revision: request.revision,
  };
};

const unusedRpc = (): Promise<never> => Promise.reject(new Error('Unexpected SessionClientAdapter call'));

const lookupResult = (request: SessionLookupRequest): SessionQueryServerResult<SessionLookupResult> => {
  const requestFingerprint = sessionLookupFingerprint(request);
  return {
    data: { found: false, requestFingerprint, revision: request.revision, row: null },
    ok: true,
    requestFingerprint,
    revision: request.revision,
  };
};

const createSessionClientStub = (overrides: Partial<SessionClientAdapter> = {}): SessionClientAdapter => ({
  campaignChildren: unusedRpc,
  detail: unusedRpc,
  lookup: unusedRpc,
  neighbors: unusedRpc,
  page: unusedRpc,
  vcs: unusedRpc,
  ...overrides,
});

describe('Session Query options', () => {
  test('resolves a lookup that a newer revision answers by the source identity of the session', async () => {
    const queryClient = createWebQueryClient();
    // The session the detail opened at an older revision, and the same session retitled by a newer one.
    const opened = syntheticSessionRow(0);
    const retitled: SerializedRow = { ...opened, name: 'Renamed session', sessionLabel: 'Renamed session' };
    const request = {
      revision: 'revision-b',
      rowId: opened.rowId,
      source: { harness: opened.harness, machineId: 'synthetic-machine', sourceSessionId: 'synthetic-0' },
    };
    const calls: unknown[] = [];
    // The browser adapter validates the transport's answer exactly as it does in production.
    const client = createSessionClientAdapter({
      campaignChildren: unusedRpc,
      detail: unusedRpc,
      lookup: (input) => {
        calls.push(input);
        const data = projectSessionLookup([retitled], parseSessionLookupRequest(input));
        return Promise.resolve({
          data,
          ok: true as const,
          requestFingerprint: data.requestFingerprint,
          revision: data.revision,
        });
      },
      neighbors: unusedRpc,
      page: unusedRpc,
      vcs: unusedRpc,
    });
    try {
      const answer = await queryClient.fetchQuery(sessionLookupQueryOptions(client, request, { browser: true }));
      expect(calls).toEqual([request]);
      expect(answer.ok && answer.data.found).toBe(true);
      expect(answer.ok ? answer.data.row?.rowId : undefined).toBe(enrichSessionPresentationRow(retitled).rowId);
      expect(sessionLookupKey(request)).not.toEqual(
        sessionLookupKey({ revision: request.revision, rowId: request.rowId }),
      );
    } finally {
      queryClient.clear();
    }
  });

  test('never serves a lookup with a source from the cache of a row id that spells the same identity', async () => {
    const opened = syntheticSessionRow(0);
    const retitled: SerializedRow = { ...opened, name: 'Renamed session', sessionLabel: 'Renamed session' };
    const source = { harness: opened.harness, machineId: 'synthetic-machine', sourceSessionId: 'synthetic-0' };
    const withSource = { revision: 'revision-b', rowId: opened.rowId, source };
    // A row id that is itself the text a lookup with a source used to hash.
    const crafted = {
      revision: 'revision-b',
      rowId: JSON.stringify([opened.rowId, source.machineId, source.harness, source.sourceSessionId]),
    };
    expect(sessionLookupFingerprint(withSource)).not.toBe(sessionLookupFingerprint(crafted));
    expect(sessionLookupKey(withSource)).not.toEqual(sessionLookupKey(crafted));
    const answerWith = (queryClient: ReturnType<typeof createWebQueryClient>, calls: unknown[]) => {
      const client = createSessionClientAdapter({
        campaignChildren: unusedRpc,
        detail: unusedRpc,
        lookup: (input) => {
          calls.push(input);
          const data = projectSessionLookup([retitled], parseSessionLookupRequest(input));
          return Promise.resolve({
            data,
            ok: true as const,
            requestFingerprint: data.requestFingerprint,
            revision: data.revision,
          });
        },
        neighbors: unusedRpc,
        page: unusedRpc,
        vcs: unusedRpc,
      });
      return async (request: SessionLookupRequest) =>
        await queryClient.fetchQuery(sessionLookupQueryOptions(client, request, { browser: true }));
    };
    for (const order of [
      [crafted, withSource],
      [withSource, crafted],
    ] as const) {
      const queryClient = createWebQueryClient();
      const calls: unknown[] = [];
      const lookup = answerWith(queryClient, calls);
      try {
        const answers = new Map<SessionLookupRequest, boolean>();
        for (const request of order) {
          const answer = await lookup(request);
          answers.set(request, answer.ok && answer.data.found);
        }
        expect(calls).toEqual([...order]);
        expect(answers.get(withSource)).toBe(true);
        expect(answers.get(crafted)).toBe(false);
      } finally {
        queryClient.clear();
      }
    }
  });

  test('retains lookup data at its original revision only while the same session is requested', () => {
    const queryClient = createWebQueryClient();
    const client = createSessionClientStub({ lookup: () => new Promise(() => undefined) });
    const request = { revision: 'revision-a', rowId: 'row-a' };
    const initial = sessionLookupQueryOptions(client, request, { browser: true });
    const response = lookupResult(request);
    queryClient.setQueryData(initial.queryKey, response);
    const observer = new QueryObserver(queryClient, initial);
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      observer.setOptions(sessionLookupQueryOptions(client, { ...request, revision: 'revision-b' }, { browser: true }));
      expect(observer.getCurrentResult()).toMatchObject({
        data: response,
        isFetching: true,
        isPlaceholderData: true,
      });
      expect(observer.getCurrentResult().data?.revision).toBe('revision-a');
      observer.setOptions(sessionLookupQueryOptions(client, { ...request, rowId: 'row-b' }, { browser: true }));
      expect(observer.getCurrentResult().data).toBeUndefined();
      observer.setOptions(initial);
      observer.setOptions(optionalSessionLookupQueryOptions(client, undefined, { browser: true }));
      expect(observer.getCurrentResult().data).toBeUndefined();
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  test('cancels superseded lookups and never publishes a late response for the previous session', async () => {
    const queryClient = createWebQueryClient();
    const firstRequest = { revision: 'revision-a', rowId: 'row-a' };
    const secondRequest = { revision: 'revision-a', rowId: 'row-b' };
    const firstStarted = Promise.withResolvers<AbortSignal>();
    const secondStarted = Promise.withResolvers<AbortSignal>();
    const firstResponse = Promise.withResolvers<SessionQueryServerResult<SessionLookupResult>>();
    const secondResponse = Promise.withResolvers<SessionQueryServerResult<SessionLookupResult>>();
    const calls: SessionLookupRequest[] = [];
    const client = createSessionClientStub({
      lookup: (request, signal) => {
        if (!signal) {
          throw new Error('Missing lookup cancellation signal');
        }
        calls.push(request);
        if (request.rowId === firstRequest.rowId) {
          firstStarted.resolve(signal);
          // Deliberately finish even after abort: Query must prevent a late transport response from publishing.
          return firstResponse.promise;
        }
        secondStarted.resolve(signal);
        return secondResponse.promise;
      },
    });
    const firstOptions = sessionLookupQueryOptions(client, firstRequest, { browser: true });
    const secondOptions = sessionLookupQueryOptions(client, secondRequest, { browser: true });
    const observer = new QueryObserver(queryClient, firstOptions);
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      const firstSignal = await firstStarted.promise;
      observer.setOptions(secondOptions);
      const secondSignal = await secondStarted.promise;
      expect(firstSignal.aborted).toBe(true);
      expect(secondSignal.aborted).toBe(false);
      expect(observer.getCurrentResult().data).toBeUndefined();
      secondResponse.resolve(lookupResult(secondRequest));
      await queryClient.fetchQuery(secondOptions);
      expect(observer.getCurrentResult().data).toEqual(lookupResult(secondRequest));
      firstResponse.resolve(lookupResult(firstRequest));
      await firstResponse.promise;
      expect(observer.getCurrentResult().data).toEqual(lookupResult(secondRequest));
      expect(queryClient.getQueryData(firstOptions.queryKey)).toBeUndefined();
      expect(calls).toEqual([firstRequest, secondRequest]);
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  test('retains only the same session history through superseding revision reads', () => {
    const queryClient = createWebQueryClient();
    const client = createSessionClientStub({ detail: () => new Promise(() => undefined) });
    const first = { revision: 'revision-1', rowId: 'row-1' };
    const initial = sessionDetailQueryOptions(client, first, { browser: true });
    const response = sessionDetailFixtureResponse(first.revision, first.rowId);
    queryClient.setQueryData(initial.queryKey, response);
    const observer = new QueryObserver(queryClient, initial);
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      for (const revision of ['revision-2', 'revision-3']) {
        observer.setOptions(sessionDetailQueryOptions(client, { ...first, revision }, { browser: true }));
        expect(observer.getCurrentResult()).toMatchObject({
          data: response,
          isFetching: true,
          isPlaceholderData: true,
        });
      }
      observer.setOptions(
        sessionDetailQueryOptions(client, { ...first, revision: 'revision-3', rowId: 'row-2' }, { browser: true }),
      );
      expect(observer.getCurrentResult().data).toBeUndefined();
      observer.setOptions(initial);
      observer.setOptions(optionalSessionDetailQueryOptions(client, undefined, { browser: true }));
      expect(observer.getCurrentResult().data).toBeUndefined();
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  test('keeps route lookup results at their original revision only for the same campaign scope', () => {
    const queryClient = createWebQueryClient();
    const client = createSessionClientStub({ page: () => new Promise(() => undefined) });
    const initial = optionalSessionPageQueryOptions(client, query, { browser: true });
    const response = pageResult(query);
    queryClient.setQueryData(initial.queryKey, response);
    const observer = new QueryObserver(queryClient, initial);
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      observer.setOptions(
        optionalSessionPageQueryOptions(client, { ...query, revision: 'revision-2' }, { browser: true }),
      );
      expect(observer.getCurrentResult()).toMatchObject({ data: response, isPlaceholderData: true });
      observer.setOptions(
        optionalSessionPageQueryOptions(
          client,
          { ...query, filters: { ...query.filters, query: 'another campaign' }, revision: 'revision-2' },
          { browser: true },
        ),
      );
      expect(observer.getCurrentResult().data).toBeUndefined();
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  test('QUERY-SESSION-EXACT-IMMUTABLE: separates revision, fingerprint, destination, cursor, and row identity', () => {
    const pageMutations: SessionQueryRequest[] = [
      { ...query, cursor: 'cursor-1' },
      { ...query, filters: { ...query.filters, query: 'changed' } },
      { ...query, pageSize: 50 },
      { ...query, range: { from: '2026-08-01T00:00:00.000Z', to: null } },
      { ...query, revision: 'revision-2' },
      { ...query, sort: [{ desc: false, id: 'date' }] },
    ];
    for (const mutation of pageMutations) {
      expect(sessionPageKey(mutation)).not.toEqual(sessionPageKey(query));
    }
    expect(sessionPageKey({ ...query, cursor: 'cursor-1' })).not.toEqual(
      sessionPageKey({ ...query, cursor: 'cursor-2' }),
    );
    expect(sessionCampaignChildrenKey(campaignRequest)).not.toEqual(sessionNeighborsKey(neighborRequest));
    expect(sessionCampaignChildrenKey({ ...campaignRequest, campaignKey: 'campaign-2' })).not.toEqual(
      sessionCampaignChildrenKey(campaignRequest),
    );
    const campaignCursorOne = { ...campaignRequest, query: { ...query, cursor: 'cursor-1' } };
    const campaignCursorTwo = { ...campaignRequest, query: { ...query, cursor: 'cursor-2' } };
    expect(sessionCampaignChildrenFingerprint(campaignCursorOne)).toBe(
      sessionCampaignChildrenFingerprint(campaignCursorTwo),
    );
    expect(sessionCampaignChildrenKey(campaignCursorOne)).not.toEqual(sessionCampaignChildrenKey(campaignCursorTwo));
    expect(
      sessionCampaignChildrenKey({
        ...campaignRequest,
        query: { ...query, filters: { ...query.filters, query: 'changed' } },
      }),
    ).not.toEqual(sessionCampaignChildrenKey(campaignRequest));
    expect(sessionNeighborsKey({ ...neighborRequest, rowId: 'row-2' })).not.toEqual(
      sessionNeighborsKey(neighborRequest),
    );
    expect(sessionNeighborsKey({ ...neighborRequest, query: { ...query, revision: 'revision-2' } })).not.toEqual(
      sessionNeighborsKey(neighborRequest),
    );
    const rowRequest = { revision: query.revision, rowId: 'row-1' };
    expect(sessionLookupKey(rowRequest)).not.toEqual(sessionDetailKey(rowRequest));
    expect(sessionLookupKey({ ...rowRequest, rowId: 'row-2' })).not.toEqual(sessionLookupKey(rowRequest));
    expect(sessionLookupKey({ ...rowRequest, revision: 'revision-2' })).not.toEqual(sessionLookupKey(rowRequest));
    expect(sessionDetailKey(rowRequest)).not.toEqual(sessionVcsKey(rowRequest));
    expect(sessionDetailKey({ ...rowRequest, rowId: 'row-2' })).not.toEqual(sessionDetailKey(rowRequest));
    expect(sessionDetailKey({ ...rowRequest, revision: 'revision-2' })).not.toEqual(sessionDetailKey(rowRequest));
    expect(sessionVcsKey({ ...rowRequest, rowId: 'row-2' })).not.toEqual(sessionVcsKey(rowRequest));
    expect(sessionVcsKey({ ...rowRequest, revision: 'revision-2' })).not.toEqual(sessionVcsKey(rowRequest));

    const options = sessionCampaignChildrenQueryOptions(createSessionClientStub(), campaignRequest, {
      browser: false,
    });
    expect(options).toMatchObject({
      enabled: false,
      gcTime: DEFAULT_BOUNDED_GC_TIME_MS,
      refetchOnMount: false,
      retry: false,
      staleTime: Number.POSITIVE_INFINITY,
    });
  });

  test('awaits critical SSR options and forwards the exact cancellation signal', async () => {
    const started = Promise.withResolvers<AbortSignal>();
    const queryClient = createWebQueryClient();
    const options = sessionPageQueryOptions(
      createSessionClientStub({
        page: (_request, querySignal) => {
          if (!querySignal) {
            return Promise.reject(new Error('Missing Query signal'));
          }
          started.resolve(querySignal);
          return new Promise((_resolve, reject) => {
            querySignal.addEventListener('abort', () => reject(querySignal.reason), { once: true });
          });
        },
      }),
      query,
      { browser: false },
    );
    const pending = queryClient.fetchQuery(options).catch((error: unknown) => error);
    const signal = await started.promise;

    await queryClient.cancelQueries({ exact: true, queryKey: options.queryKey });
    const cancellation = await pending;

    expect(options.enabled).toBe(false);
    expect(signal.aborted).toBe(true);
    expect(isCancelledError(cancellation)).toBe(true);
    expect(queryClient.isFetching()).toBe(0);
    queryClient.clear();
  });

  test('QUERY-RETAINED-DATA: keeps the prior page while a new exact cursor is pending', async () => {
    const secondRequest = { ...query, cursor: 'cursor-2' };
    const secondStarted = Promise.withResolvers<AbortSignal>();
    const queryClient = createWebQueryClient();
    const client = createSessionClientStub({
      page: (request, signal) => {
        if (request.cursor === null) {
          return Promise.resolve(pageResult(request));
        }
        if (!signal) {
          return Promise.reject(new Error('Missing Query signal'));
        }
        secondStarted.resolve(signal);
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      },
    });
    const firstOptions = sessionPageQueryOptions(client, query, { browser: true });
    const secondOptions = sessionPageQueryOptions(client, secondRequest, { browser: true });
    await queryClient.fetchQuery(firstOptions);
    const observer = new QueryObserver(queryClient, firstOptions);
    const unsubscribe = observer.subscribe(() => undefined);

    observer.setOptions(secondOptions);
    const secondSignal = await secondStarted.promise;

    expect(observer.getCurrentResult()).toMatchObject({
      data: pageResult(query),
      isPlaceholderData: true,
      status: 'success',
    });
    await queryClient.cancelQueries({ exact: true, queryKey: secondOptions.queryKey });
    expect(secondSignal.aborted).toBe(true);

    unsubscribe();
    queryClient.clear();
  });

  test('never retains a page across a different immutable fingerprint or revision', async () => {
    const cases = [
      {
        request: { ...query, cursor: 'cursor-fingerprint', pageSize: 50 },
      },
      {
        request: { ...query, cursor: 'cursor-revision', revision: 'revision-2' },
      },
    ];

    for (const testCase of cases) {
      const nextStarted = Promise.withResolvers<AbortSignal>();
      const queryClient = createWebQueryClient();
      const client = createSessionClientStub({
        page: (request, signal) => {
          if (request.cursor === null) {
            return Promise.resolve(pageResult(request));
          }
          if (!signal) {
            return Promise.reject(new Error('Missing Query signal'));
          }
          nextStarted.resolve(signal);
          return new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          });
        },
      });
      const firstOptions = sessionPageQueryOptions(client, query, { browser: true });
      const nextOptions = sessionPageQueryOptions(client, testCase.request, { browser: true });
      await queryClient.fetchQuery(firstOptions);
      const observer = new QueryObserver(queryClient, firstOptions);
      const unsubscribe = observer.subscribe(() => undefined);

      observer.setOptions(nextOptions);
      await nextStarted.promise;

      expect(observer.getCurrentResult().data).toBeUndefined();
      expect(observer.getCurrentResult().isPlaceholderData).toBe(false);
      expect(observer.getCurrentResult().status).toBe('pending');

      await queryClient.cancelQueries({ exact: true, queryKey: nextOptions.queryKey });
      unsubscribe();
      queryClient.clear();
    }
  });

  test('retains successful exact page data when an explicit refresh fails', async () => {
    let shouldFail = false;
    const queryClient = createWebQueryClient();
    const options = sessionPageQueryOptions(
      createSessionClientStub({
        page: () =>
          shouldFail ? Promise.reject(new Error('typed refresh failure')) : Promise.resolve(pageResult(query)),
      }),
      query,
      { browser: false },
    );
    await queryClient.fetchQuery(options);
    shouldFail = true;
    await queryClient.invalidateQueries({ exact: true, queryKey: options.queryKey, refetchType: 'none' });

    await expect(queryClient.fetchQuery(options)).rejects.toThrow('typed refresh failure');

    expect(queryClient.getQueryData<SessionQueryServerResult<SessionPageResult>>(options.queryKey)).toEqual(
      pageResult(query),
    );
    queryClient.clear();
  });
});
