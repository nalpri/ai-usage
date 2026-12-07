import { describe, expect, test } from 'bun:test';
import { projectFocusedSupport } from '@ai-usage/report-core/focused-report-query';
import {
  parseSessionQueryRequest,
  projectSessionCampaignChildren,
  projectSessionPage,
} from '@ai-usage/report-core/session-query';
import type { ReportRevisionBootstrapResult, ReportUnavailableReason } from '@ai-usage/web-contract/report';
import { StandardRPCJsonSerializer, StandardRPCSerializer } from '@orpc/client/standard';
import {
  type FetchStatus,
  InfiniteQueryObserver,
  keepPreviousData,
  QueryObserver,
  type QueryObserverResult,
  type QueryStatus,
} from '@tanstack/svelte-query';
import { demoReportPayload } from '../../foundation/report-data';
import { createHydratedWebQueryClient, createWebQueryClient } from '../../query/client';
import { createWebQueryRuntime } from '../../query/composition';
import { retainedCampaignOptions } from '../../query/options/campaigns';
import { reportBootstrapQueryOptions } from '../../query/options/report';
import { sessionCampaignInfiniteOptions } from '../../query/options/session-window';
import { WORK_PAGE_SIZE, workRequest, workSessionsOptions } from '../../query/options/work';
import {
  workAttentionKey,
  workAttentionQueryOptions,
  workAttentionRequest,
  workAttentionRequestFromSearch,
} from '../../query/options/work-attention';
import {
  type KeyedQueryFailure,
  retainedQueryFailure,
  retainedQueryFailureFor,
} from '../../query/retained-failure.svelte';
import {
  keptWorkSessionsServerFailure,
  observedWorkSessionsRequest,
  prefetchWorkQueries,
  type WorkSessionsLoadFailure,
  type WorkSessionsObservation,
  workSessionsFailure,
  workSessionsReadObservation,
  workSessionsRequestKey,
} from '../../query/work-prefetch';
import { createWebRpcClient } from '../../rpc/client';
import type { SessionClientAdapter } from '../../rpc/session-client';
import { type WorkAttentionClient, WorkAttentionQueryError } from '../../rpc/work-attention-client';
import { ReportBootstrapUnavailableError, reportUnavailableCopy } from '../report/core/report-errors';
import { syntheticWorkAttentionDataset } from './attention/work-attention-synthetic';
import { loadWorkPageData, workAttentionRequestKey, workPrefetchSourcesFor } from './work-load';
import { createSyntheticWorkClient, WORK_DEMO_REVISION } from './work-synthetic';

const revision = 'work-ssr-fixture';
const serializer = new StandardRPCSerializer(new StandardRPCJsonSerializer());
const { rows: _rows, tableRows: _tableRows, ...support } = demoReportPayload;
const bootstrap: Extract<ReportRevisionBootstrapResult, { ok: true }> = {
  bootstrap: projectFocusedSupport(support, { harness: [], machine: [], truncated: false }, { revision }),
  manifest: {
    captureFingerprint: 'c'.repeat(64),
    expiresAt: 2,
    generatedAt: demoReportPayload.generatedAt,
    publishedAt: 1,
    revision,
    rowsBytes: 1,
    supportBytes: 1,
  },
  ok: true,
  requestFingerprint: 'report-manifest:v1:{}',
};
const sample = demoReportPayload.rows[0]!;
const rows = Array.from({ length: 70 }, (_, index) => ({
  ...sample,
  source: { ...sample.source!, sourceSessionId: `root-${index}`, rootSourceSessionId: `root-${index}` },
}));

describe('Work bounded stored metadata and Query hydration', () => {
  test.each(['QueryFailed', 'RevisionExpired'] as const)(
    'SSR retains a typed visible %s failure and successful bootstrap for a later retry',
    async (tag) => {
      const paths: string[] = [];
      const data = await loadWorkPageData(
        {
          url: new URL('http://work.invalid/work'),
          rpc: createWebRpcClient({
            url: 'http://work.invalid/rpc',
            fetch: async (request) => {
              const pathname = new URL(request.url).pathname;
              paths.push(pathname);
              if (pathname === '/rpc/report/revisionBootstrap') {
                return Response.json(serializer.serialize(bootstrap));
              }
              const input = parseSessionQueryRequest(serializer.deserialize(await request.json()));
              const projected = projectSessionPage(rows, input);
              return Response.json(
                serializer.serialize({
                  ok: false,
                  revision,
                  requestFingerprint: projected.requestFingerprint,
                  error: { tag, revision, message: 'Synthetic bounded failure' },
                }),
              );
            },
          }),
        },
        'live',
      );
      expect([...paths].sort()).toEqual(['/rpc/report/revisionBootstrap', '/rpc/session/page', '/rpc/work/attention']);
      expect(data.sessionsFailure?.kind).toBe(tag === 'RevisionExpired' ? 'revision-expired' : 'session-unavailable');
      expect(data.sessionsFailure?.message.length).toBeGreaterThan(0);
      // The failure names the request it was met for: the sessions read of the bootstrap's revision.
      expect(data.sessionsFailure?.request).toBe(workSessionsRequestKey(revision));
      expect(data.queryState.dehydratedState.queries.some((query) => query.queryKey.includes('report-bootstrap'))).toBe(
        true,
      );
      const cache = createHydratedWebQueryClient(data.queryState);
      const forbidden = (): Promise<never> => Promise.reject(new Error('No details during recovery'));
      const client: SessionClientAdapter = {
        campaignChildren: forbidden,
        detail: forbidden,
        lookup: forbidden,
        neighbors: forbidden,
        vcs: forbidden,
        page: (input) => {
          const page = projectSessionPage(rows, input);
          return Promise.resolve({
            ok: true,
            data: page,
            revision: page.revision,
            requestFingerprint: page.requestFingerprint,
          });
        },
      };
      try {
        const recovered = await cache.fetchInfiniteQuery(workSessionsOptions(client, revision));
        expect(recovered.pages[0]?.items).toHaveLength(WORK_PAGE_SIZE);
      } finally {
        cache.clear();
      }
    },
  );
  test('SSR transport failure becomes a visible bootstrap failure rather than fake empty work', async () => {
    const data = await loadWorkPageData(
      {
        url: new URL('http://work.invalid/work'),
        rpc: createWebRpcClient({
          url: 'http://work.invalid/rpc',
          fetch: () => Promise.reject(new Error('synthetic private transport detail')),
        }),
      },
      'live',
    );
    expect(data.sessionsFailure?.kind).toBe('bootstrap-unavailable');
    expect(data.sessionsFailure?.request).toBe(workSessionsRequestKey(null));
    expect(data.queryState.dehydratedState.queries).toEqual([]);
    expect(JSON.stringify(data)).not.toContain('synthetic private transport detail');
  });
  const loadWithRefusedBootstrap = (reason: ReportUnavailableReason) =>
    loadWorkPageData(
      {
        url: new URL('http://work.invalid/work'),
        rpc: createWebRpcClient({
          url: 'http://work.invalid/rpc',
          fetch: (request) => {
            if (new URL(request.url).pathname !== '/rpc/report/revisionBootstrap') {
              return Promise.reject(new Error('Only the report bootstrap is read here'));
            }
            const refused: ReportRevisionBootstrapResult = {
              error: { message: 'synthetic private engine detail', reason, tag: 'RevisionUnavailable' },
              ok: false,
              requestFingerprint: 'report-bootstrap:v1:{}',
            };
            return Promise.resolve(Response.json(serializer.serialize(refused)));
          },
        }),
      },
      'live',
    );
  test.each(['store-busy', 'store-corrupt'] as const)(
    'SSR shows a %s bootstrap refusal as a bootstrap failure in its fixed sentence',
    async (reason) => {
      const data = await loadWithRefusedBootstrap(reason);
      expect(data.sessionsFailure).toEqual({
        kind: 'bootstrap-unavailable',
        message: reportUnavailableCopy(reason),
        request: workSessionsRequestKey(null),
      });
      expect(JSON.stringify(data)).not.toContain('synthetic private engine detail');
    },
  );
  test.each(['no-publication', 'no-store'] as const)(
    'SSR treats a %s bootstrap as no session roots yet, not as a failure',
    async (reason) => {
      const data = await loadWithRefusedBootstrap(reason);
      expect(data.sessionsFailure).toBeNull();
    },
  );
  test('display-row activity can belong to a later child, never claims a root-only timestamp', () => {
    const root = {
      ...sample,
      source: { ...sample.source!, sourceSessionId: 'chronology-root', rootSourceSessionId: 'chronology-root' },
    };
    const child = {
      ...sample,
      name: 'Synthetic later child',
      origin: 'subagent' as const,
      date: '2026-06-11T10:00:00.000Z',
      endDate: '2026-06-11T11:00:00.000Z',
      activeDate: '2026-06-11T11:00:00.000Z',
      source: {
        ...sample.source!,
        sourceSessionId: 'chronology-child',
        parentSourceSessionId: 'chronology-root',
        rootSourceSessionId: 'chronology-root',
      },
    };
    const projected = projectSessionPage([root, child], workRequest(revision));
    expect(projected.items).toHaveLength(1);
    expect(projected.items[0]?.row.source?.sourceSessionId).toBe('chronology-root');
    expect(projected.items[0]?.row.activeDate).toBe(child.activeDate);
    expect(projected.items[0]?.row.activeDate).not.toBe(root.activeDate);
  });
  test('retains readable Query data through pending and failed publication replacement, with children on its own revision', async () => {
    const queryClient = createHydratedWebQueryClient({ dehydratedState: { queries: [], mutations: [] } });
    const reads: string[] = [];
    let rejectReplacement: (error: Error) => void = () => {
      throw new Error('No pending replacement');
    };
    const replacement = new Promise<never>((_resolve, reject) => {
      rejectReplacement = reject;
    });
    const forbidden = (): Promise<never> => Promise.reject(new Error('Unexpected detail acquisition'));
    const client: SessionClientAdapter = {
      detail: forbidden,
      lookup: forbidden,
      neighbors: forbidden,
      vcs: forbidden,
      page: (input) => {
        reads.push(input.revision);
        if (input.revision === 'replacement-revision') {
          return replacement;
        }
        const data = projectSessionPage(rows, input);
        return Promise.resolve({
          ok: true,
          data,
          revision: data.revision,
          requestFingerprint: data.requestFingerprint,
        });
      },
      campaignChildren: (input) => {
        reads.push(`children:${input.query.revision}`);
        const data = projectSessionCampaignChildren(rows, input);
        return Promise.resolve({
          ok: true,
          data,
          revision: data.revision,
          requestFingerprint: data.requestFingerprint,
        });
      },
    };
    const initialOptions = workSessionsOptions(client, revision);
    const initial = await queryClient.fetchInfiniteQuery(initialOptions);
    const retained = new QueryObserver(queryClient, retainedCampaignOptions<typeof initial>(initialOptions.queryKey));
    const stopRetained = retained.subscribe(() => undefined);
    const observer = new InfiniteQueryObserver(queryClient, { ...initialOptions, placeholderData: keepPreviousData });
    const stopCurrent = observer.subscribe(() => undefined);
    try {
      observer.setOptions({
        ...workSessionsOptions(client, 'replacement-revision'),
        placeholderData: keepPreviousData,
      });
      expect(observer.getCurrentResult().data?.pages[0]?.revision).toBe(revision);
      const settled = observer.refetch({ throwOnError: false });
      rejectReplacement(new Error('Stored replacement temporarily unavailable'));
      await settled;
      expect(observer.getCurrentResult().error?.message).toContain('temporarily unavailable');
      const visible = observer.getCurrentResult().data ?? retained.getCurrentResult().data;
      expect(visible?.pages[0]?.revision).toBe(revision);
      await queryClient.fetchInfiniteQuery(
        sessionCampaignInfiniteOptions(
          client,
          workRequest(visible!.pages[0]!.revision),
          initial.pages[0]!.items[0]!.campaignKey,
          'campaign-sessions',
        ),
      );
      expect(reads).toEqual([revision, 'replacement-revision', `children:${revision}`]);
    } finally {
      stopCurrent();
      stopRetained();
      queryClient.clear();
    }
  });
  test('live SSR reads one bootstrap and one bounded page, never native history, children, quota collection or commands', async () => {
    const paths: string[] = [];
    const data = await loadWorkPageData(
      {
        url: new URL('http://work.invalid/work'),
        rpc: createWebRpcClient({
          url: 'http://work.invalid/rpc',
          fetch: async (request) => {
            const pathname = new URL(request.url).pathname;
            paths.push(pathname);
            if (pathname === '/rpc/report/revisionBootstrap') {
              return Response.json(serializer.serialize(bootstrap));
            }
            if (pathname === '/rpc/work/attention') {
              return Response.json(serializer.serialize(JSON.parse(JSON.stringify(syntheticWorkAttentionDataset()))));
            }
            if (pathname !== '/rpc/session/page') {
              throw new Error(`Unexpected acquisition: ${pathname}`);
            }
            const input = parseSessionQueryRequest(serializer.deserialize(await request.json()));
            expect(input.pageSize).toBe(WORK_PAGE_SIZE);
            expect(input.revision).toBe(revision);
            expect(input.cursor).toBeNull();
            const page = projectSessionPage(rows, input);
            return Response.json(
              serializer.serialize({ data: page, ok: true, revision, requestFingerprint: page.requestFingerprint }),
            );
          },
        }),
      },
      'live',
    );
    expect([...paths].sort()).toEqual(['/rpc/report/revisionBootstrap', '/rpc/session/page', '/rpc/work/attention']);
    const queryClient = createHydratedWebQueryClient(data.queryState);
    let reads = 0;
    const forbidden = (): Promise<never> => {
      reads++;
      return Promise.reject(new Error('Unexpected hydration read'));
    };
    const client: SessionClientAdapter = {
      page: forbidden,
      campaignChildren: forbidden,
      lookup: forbidden,
      neighbors: forbidden,
      detail: forbidden,
      vcs: forbidden,
    };
    const options = workSessionsOptions(client, revision);
    const observer = new InfiniteQueryObserver(queryClient, options);
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      const result = await queryClient.fetchInfiniteQuery(options);
      expect(result.pages).toHaveLength(1);
      expect(result.pages[0]?.items).toHaveLength(WORK_PAGE_SIZE);
      expect(result.pages[0]?.nextCursor).not.toBeNull();
      expect(reads).toBe(0);
      expect(observer.getCurrentResult().isFetching).toBe(false);
      expect(options.staleTime).toBe(Number.POSITIVE_INFINITY);
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });
  test('demo SSR is isolated from all real report and control transports', async () => {
    let reads = 0;
    const data = await loadWorkPageData(
      {
        url: new URL('http://work.invalid/work'),
        rpc: createWebRpcClient({
          url: 'http://work.invalid/rpc',
          fetch: () => {
            reads++;
            throw new Error('No live reads in demo');
          },
        }),
      },
      'demo',
    );
    expect(reads).toBe(0);
    expect(data.mode).toBe('demo');
    expect(data.attentionFailure).toBeNull();
    expect(JSON.stringify(data.queryState)).toContain(WORK_DEMO_REVISION);
    expect(JSON.stringify(data.queryState)).not.toContain(revision);
    const attention = data.queryState.dehydratedState.queries.find((query) =>
      query.queryKey.includes('work-attention'),
    );
    expect(attention?.queryKey).toEqual(workAttentionKey(workAttentionRequest()));
    const hydrated = createHydratedWebQueryClient(data.queryState);
    const forbidden: WorkAttentionClient = {
      attention: () => Promise.reject(new Error('Hydrated demo Work must not read again')),
    };
    try {
      const dataset = await hydrated.fetchQuery(
        workAttentionQueryOptions(forbidden, workAttentionRequest(), { browser: false, enabled: true }),
      );
      expect(dataset.roots.length).toBe(syntheticWorkAttentionDataset().roots.length);
      expect(dataset.truncated).toBe(true);
    } finally {
      hydrated.clear();
    }
  });
  test('each runtime mode names where the two Work surfaces read from', () => {
    expect(workPrefetchSourcesFor('live')).toEqual({ attention: null, sessions: null });
    const demo = workPrefetchSourcesFor('demo');
    expect(demo.attention).not.toBeNull();
    expect(demo.sessions?.revision).toBe(WORK_DEMO_REVISION);
    const e2e = workPrefetchSourcesFor('e2e');
    expect(e2e.attention).toBeNull();
    expect(e2e.sessions?.revision).toBe(WORK_DEMO_REVISION);
  });
  test('live SSR keeps a typed attention failure beside readable session roots, without transport detail', async () => {
    const paths: string[] = [];
    const data = await loadWorkPageData(
      {
        url: new URL('http://work.invalid/work'),
        rpc: createWebRpcClient({
          url: 'http://work.invalid/rpc',
          fetch: async (request) => {
            const pathname = new URL(request.url).pathname;
            paths.push(pathname);
            if (pathname === '/rpc/report/revisionBootstrap') {
              return Response.json(serializer.serialize(bootstrap));
            }
            if (pathname !== '/rpc/session/page') {
              throw new Error(`Unexpected acquisition: ${pathname} (private transport detail)`);
            }
            const input = parseSessionQueryRequest(serializer.deserialize(await request.json()));
            const page = projectSessionPage(rows, input);
            return Response.json(
              serializer.serialize({ data: page, ok: true, revision, requestFingerprint: page.requestFingerprint }),
            );
          },
        }),
      },
      'live',
    );
    // The attention transport failed: the client answers a typed unavailability whose wording never
    // carries the transport detail, and nothing is dehydrated for that identity.
    expect([...paths].sort()).toEqual(['/rpc/report/revisionBootstrap', '/rpc/session/page', '/rpc/work/attention']);
    // The failure names the request it was met for: the page shows it only while that request is observed.
    expect(data.attentionFailure).toEqual({
      kind: 'attention-unavailable',
      message: 'Declared outcomes could not be read from the local store.',
      request: workAttentionRequestKey(workAttentionRequestFromSearch(new URLSearchParams())),
    });
    expect(data.attentionFailure?.request).toBe(JSON.stringify(workAttentionRequest()));
    expect(data.sessionsFailure).toBeNull();
    expect(JSON.stringify(data)).not.toContain('private transport detail');
    expect(data.queryState.dehydratedState.queries.some((query) => query.queryKey.includes('work-attention'))).toBe(
      false,
    );
    expect(data.queryState.dehydratedState.queries.some((query) => query.queryKey.includes('report-bootstrap'))).toBe(
      true,
    );
  });
  test('an incompatible store becomes a fixed typed message rather than the server wording', async () => {
    const runtime = createWebQueryRuntime({
      rpc: createWebRpcClient({
        fetch: () => Promise.reject(new Error('no transport')),
        url: 'http://work.invalid/rpc',
      }),
    });
    const incompatible: WorkAttentionClient = {
      attention: () =>
        Promise.reject(
          new WorkAttentionQueryError({ message: 'schema 3 at /home/private/store.sqlite', tag: 'IncompatibleStore' }),
        ),
    };
    try {
      const failures = await prefetchWorkQueries(runtime, {
        attention: incompatible,
        sessions: { client: createSyntheticWorkClient(), revision: WORK_DEMO_REVISION },
      });
      expect(failures.attention?.kind).toBe('attention-unavailable');
      expect(failures.attention?.message).toContain('older than this build');
      expect(JSON.stringify(failures)).not.toContain('/home/private');
      expect(failures.sessions).toBeNull();
    } finally {
      runtime.queryClient.clear();
    }
  });
  test('invalid context never prefetches global attention and valid scope is forwarded', async () => {
    const runtime = createWebQueryRuntime({
      rpc: createWebRpcClient({
        fetch: () => Promise.reject(new Error('no transport')),
        url: 'http://work.invalid/rpc',
      }),
    });
    const seen: unknown[] = [];
    const sources = {
      attention: {
        attention: (input: unknown) => {
          seen.push(input);
          return Promise.resolve(syntheticWorkAttentionDataset());
        },
      },
      sessions: { client: createSyntheticWorkClient(), revision: WORK_DEMO_REVISION },
    };
    try {
      const invalid = await prefetchWorkQueries(
        runtime,
        sources,
        workAttentionRequestFromSearch(new URLSearchParams('context-project=/work/ai-usage')),
      );
      expect(invalid.attention?.kind).toBe('attention-unavailable');
      expect(seen).toHaveLength(0);
      expect(runtime.queryClient.getQueryData(workAttentionKey(workAttentionRequest()))).toBeUndefined();
      await prefetchWorkQueries(
        runtime,
        sources,
        workAttentionRequestFromSearch(new URLSearchParams('context-project=30&context-days=180')),
      );
      expect(seen).toEqual([
        { limit: 100, machineId: null, scope: { kind: 'project-label', projectLabel: '30' }, sinceDays: 180 },
      ]);
    } finally {
      runtime.queryClient.clear();
    }
  });
  test('query scope preserves distinct sessions on the same project and has an explicit page bound', () => {
    const page = projectSessionPage(rows, workRequest(revision));
    expect(page.itemCount).toBe(70);
    expect(page.items).toHaveLength(25);
    expect(new Set(page.items.map((item) => item.row.rowId)).size).toBe(25);
  });
});

describe('whether the Work sessions list is unavailable, and the reason it names', () => {
  const busy = {
    kind: 'bootstrap-unavailable',
    message: reportUnavailableCopy('store-busy'),
    request: workSessionsRequestKey(null),
  } as const;
  const expired = {
    kind: 'revision-expired',
    message: 'The stored session revision expired before it could be read.',
    request: workSessionsRequestKey(revision),
  } as const;
  const pendingRead = { failure: null, isPlaceholderData: false, status: 'pending' } as const;
  const readBootstrap = { failure: null, status: 'success' } as const;
  const notRead: WorkSessionsObservation = {
    bootstrap: { failure: null, status: 'pending' },
    revision: null,
    sessions: pendingRead,
  };

  test('keeps the server refusal until the browser has read the bootstrap', () => {
    expect(workSessionsFailure(busy, notRead)).toEqual({ message: reportUnavailableCopy('store-busy') });
  });

  test('names the newer refusal of the browser read, not the server one', () => {
    expect(
      workSessionsFailure(busy, {
        ...notRead,
        bootstrap: { failure: new ReportBootstrapUnavailableError('store-corrupt'), status: 'error' },
      }),
    ).toEqual({ message: reportUnavailableCopy('store-corrupt') });
  });

  test('names no refusal after a browser read failed without a reason', () => {
    expect(
      workSessionsFailure(busy, { ...notRead, bootstrap: { failure: new Error('offline'), status: 'error' } }),
    ).toEqual({
      message: null,
    });
  });

  test('is available while the sessions load once the browser read the bootstrap the server was refused', () => {
    expect(workSessionsFailure(busy, { ...notRead, bootstrap: readBootstrap, revision })).toBeNull();
  });

  test('keeps a server failure of the sessions read until the sessions load', () => {
    expect(workSessionsFailure(expired, { ...notRead, bootstrap: readBootstrap, revision })).toEqual({
      message: expired.message,
    });
    expect(
      workSessionsFailure(expired, {
        bootstrap: readBootstrap,
        revision,
        sessions: { failure: null, isPlaceholderData: false, status: 'success' },
      }),
    ).toBeNull();
  });

  test('is unavailable without a reason when the browser sessions read fails', () => {
    expect(
      workSessionsFailure(null, {
        bootstrap: readBootstrap,
        revision,
        sessions: { failure: new Error('offline'), isPlaceholderData: false, status: 'error' },
      }),
    ).toEqual({ message: null });
  });

  test('is available when nothing failed', () => {
    expect(workSessionsFailure(null, notRead)).toBeNull();
  });

  test('names each request by its stage and, at the sessions stage, the revision it reads', () => {
    const keys = [workSessionsRequestKey(null), workSessionsRequestKey(revision), workSessionsRequestKey('newer')];
    expect(new Set(keys).size).toBe(3);
    expect(workSessionsRequestKey(revision)).toBe(workSessionsRequestKey(revision));
  });

  test('treats a revision shown from the previous revision as a pending read of the new one', () => {
    const placeholder: WorkSessionsObservation = {
      bootstrap: readBootstrap,
      revision,
      sessions: { failure: null, isPlaceholderData: true, status: 'success' },
    };
    expect(observedWorkSessionsRequest(placeholder)).toEqual({
      request: workSessionsRequestKey(revision),
      status: 'pending',
    });
    expect(workSessionsFailure(expired, placeholder)).toEqual({ message: expired.message });
  });
});

describe('the Work sessions failure shown for the request observed (Rule B)', () => {
  const newer = 'work-ssr-newer';
  const servers = {
    none: null,
    bootstrap: {
      kind: 'bootstrap-unavailable',
      message: reportUnavailableCopy('store-busy'),
      request: workSessionsRequestKey(null),
    },
    'sessions at R': {
      kind: 'session-unavailable',
      message: 'Session observations could not be read from the stored revision.',
      request: workSessionsRequestKey(revision),
    },
  } as const satisfies Record<string, WorkSessionsLoadFailure | null>;
  type Server = keyof typeof servers;
  type Observed = 'bootstrap' | 'sessions at R' | "sessions at R'";
  // "retrying": the read failed and its Retry is pending; the failure is kept (`createRetainedQueryFailure`).
  type Browser = 'answered' | 'failed' | 'pending' | 'retrying';
  const observe = (observed: Observed, browser: Browser): WorkSessionsObservation => {
    if (observed === 'bootstrap') {
      // While the bootstrap is the observed request it has not answered: "answered" is not a cell.
      return {
        bootstrap: {
          failure: browser === 'pending' ? null : new ReportBootstrapUnavailableError('store-corrupt'),
          status: browser === 'failed' ? 'error' : 'pending',
        },
        revision: null,
        sessions: { failure: null, isPlaceholderData: false, status: 'pending' },
      };
    }
    const sessions = {
      answered: { failure: null, isPlaceholderData: false, status: 'success' },
      failed: { failure: new Error('offline'), isPlaceholderData: false, status: 'error' },
      pending: { failure: null, isPlaceholderData: false, status: 'pending' },
      retrying: { failure: new Error('offline'), isPlaceholderData: false, status: 'pending' },
    } as const;
    return {
      bootstrap: { failure: null, status: 'success' },
      revision: observed === 'sessions at R' ? revision : newer,
      sessions: sessions[browser],
    };
  };
  const serverSentence = (server: Server) => ({ message: servers[server]?.message ?? null });
  const browserRefusal = { message: reportUnavailableCopy('store-corrupt') };
  const browserFailure = { message: null };
  const cells: readonly (readonly [Server, Observed, Browser, { readonly message: string | null } | null])[] = [
    ['none', 'bootstrap', 'pending', null],
    ['none', 'bootstrap', 'failed', browserRefusal],
    ['none', 'sessions at R', 'pending', null],
    ['none', 'sessions at R', 'failed', browserFailure],
    ['none', 'sessions at R', 'answered', null],
    ['none', "sessions at R'", 'pending', null],
    ['none', "sessions at R'", 'failed', browserFailure],
    ['none', "sessions at R'", 'answered', null],
    ['bootstrap', 'bootstrap', 'pending', serverSentence('bootstrap')],
    ['bootstrap', 'bootstrap', 'failed', browserRefusal],
    ['bootstrap', 'sessions at R', 'pending', null],
    ['bootstrap', 'sessions at R', 'failed', browserFailure],
    ['bootstrap', 'sessions at R', 'answered', null],
    ['bootstrap', "sessions at R'", 'pending', null],
    ['bootstrap', "sessions at R'", 'failed', browserFailure],
    ['bootstrap', "sessions at R'", 'answered', null],
    ['sessions at R', 'bootstrap', 'pending', null],
    ['sessions at R', 'bootstrap', 'failed', browserRefusal],
    ['sessions at R', 'sessions at R', 'pending', serverSentence('sessions at R')],
    ['sessions at R', 'sessions at R', 'failed', browserFailure],
    ['sessions at R', 'sessions at R', 'answered', null],
    ['sessions at R', "sessions at R'", 'pending', null],
    ['sessions at R', "sessions at R'", 'failed', browserFailure],
    ['sessions at R', "sessions at R'", 'answered', null],
    ['none', 'bootstrap', 'retrying', browserRefusal],
    ['none', 'sessions at R', 'retrying', browserFailure],
    ['none', "sessions at R'", 'retrying', browserFailure],
    ['bootstrap', 'bootstrap', 'retrying', browserRefusal],
    ['bootstrap', 'sessions at R', 'retrying', browserFailure],
    ['bootstrap', "sessions at R'", 'retrying', browserFailure],
    ['sessions at R', 'bootstrap', 'retrying', browserRefusal],
    ['sessions at R', 'sessions at R', 'retrying', browserFailure],
    ['sessions at R', "sessions at R'", 'retrying', browserFailure],
  ];

  test.each(cells)('server failure %s, observed %s, browser %s', (server, observed, browser, expected) => {
    expect(workSessionsFailure(servers[server], observe(observed, browser))).toEqual(expected);
  });

  // The page feeds the kept server failure back through this step: it survives only the cells where the
  // server's sentence is shown, so a request the browser has read, failed or left never shows it again.
  test.each(cells)(
    'keeps the server failure %s, observed %s, browser %s, only while it is shown',
    (server, observed, browser, expected) => {
      const failure = servers[server];
      const shown = failure !== null && expected !== null && expected.message === failure.message;
      expect(keptWorkSessionsServerFailure(failure, observe(observed, browser))).toBe(shown ? failure : null);
    },
  );
});

/** The sessions read the page observes, as real Query observers report it. */
const pageClient = (answers: Map<string, Promise<unknown>[]>): SessionClientAdapter => {
  const forbidden = (): Promise<never> => Promise.reject(new Error('Unexpected acquisition'));
  return {
    campaignChildren: forbidden,
    detail: forbidden,
    lookup: forbidden,
    neighbors: forbidden,
    vcs: forbidden,
    page: async (input) => {
      const answer = answers.get(input.revision)?.shift();
      if (!answer) {
        throw new Error(`No answer queued for ${input.revision}`);
      }
      await answer;
      const page = projectSessionPage(rows, input);
      return { ok: true, data: page, revision: page.revision, requestFingerprint: page.requestFingerprint };
    },
  };
};

const bootstrapClient = (answers: Promise<ReportRevisionBootstrapResult>[]) => ({
  getFocusedReportBreakdown: () => Promise.reject(new Error('unused')),
  getFocusedReportOverview: () => Promise.reject(new Error('unused')),
  getFocusedReportSupport: () => Promise.reject(new Error('unused')),
  getReportRevisionBootstrap: () => answers.shift() ?? Promise.reject(new Error('No answer queued')),
  getReportRevisionManifest: () => Promise.reject(new Error('unused')),
});

/**
 * The page's sessions failure over real observers: the server failure kept through the page's own step
 * (`keptWorkSessionsServerFailure`, fed back, dropped for good), each browser failure kept as
 * `createRetainedQueryFailure` keeps it (the sessions one keyed by the revision it reads, over
 * `workSessionsReadObservation` as the page observes it), the observed
 * request computed from the bootstrap.
 */
const watchSessionsFailure = (
  bootstrapObserver: {
    getCurrentResult: () => QueryObserverResult<typeof bootstrap, Error>;
    subscribe: (listener: (result: QueryObserverResult<typeof bootstrap, Error>) => void) => () => void;
  },
  sessionsObserver: {
    getCurrentResult: () => {
      error: Error | null;
      fetchStatus: FetchStatus;
      isPlaceholderData: boolean;
      status: QueryStatus;
    };
    subscribe: (listener: () => void) => () => void;
  },
  serverFailure: WorkSessionsLoadFailure | null,
) => {
  let retainedBootstrap: Error | null = null;
  let retainedSessions: KeyedQueryFailure | null = null;
  let kept = serverFailure;
  const revisionRead = () => bootstrapObserver.getCurrentResult().data?.manifest.revision ?? null;
  const stop = bootstrapObserver.subscribe((result) => {
    retainedBootstrap = retainedQueryFailure(retainedBootstrap, result);
  });
  const sessionsRead = () => workSessionsReadObservation(sessionsObserver.getCurrentResult());
  const stopSessions = sessionsObserver.subscribe(() => {
    retainedSessions = retainedQueryFailureFor(retainedSessions, revisionRead(), sessionsRead());
  });
  return {
    sentence: () => {
      const read = bootstrapObserver.getCurrentResult();
      const sessions = sessionsObserver.getCurrentResult();
      const observation: WorkSessionsObservation = {
        bootstrap: { failure: retainedQueryFailure(retainedBootstrap, read), status: read.status },
        revision: revisionRead(),
        sessions: {
          failure: retainedQueryFailureFor(retainedSessions, revisionRead(), sessionsRead())?.error ?? null,
          isPlaceholderData: sessions.isPlaceholderData,
          status: sessions.status,
        },
      };
      kept = keptWorkSessionsServerFailure(kept, observation);
      return workSessionsFailure(kept, observation);
    },
    stop: () => {
      stopSessions();
      stop();
    },
  };
};

describe('the Work sessions refusal through a bootstrap Retry', () => {
  const refusal = (reason: ReportUnavailableReason): ReportRevisionBootstrapResult => ({
    error: { message: 'transported message', reason, tag: 'RevisionUnavailable' },
    ok: false,
    requestFingerprint: 'report-bootstrap:v1:{}',
  });

  test('names the latest browser refusal while a Retry is pending, and none once it succeeds', async () => {
    const mounted = Promise.withResolvers<ReportRevisionBootstrapResult>();
    const answers: Promise<ReportRevisionBootstrapResult>[] = [mounted.promise];
    const queryClient = createWebQueryClient();
    const observer = new QueryObserver(
      queryClient,
      reportBootstrapQueryOptions(bootstrapClient(answers), { browser: true }),
    );
    // The page keeps the bootstrap failure as `createRetainedQueryFailure` does: recorded on every
    // change, read as `.current`.
    let retained: Error | null = null;
    const unsubscribe = observer.subscribe((result) => {
      retained = retainedQueryFailure(retained, result);
    });
    const sentence = () => {
      const result = observer.getCurrentResult();
      return workSessionsFailure(
        {
          kind: 'bootstrap-unavailable',
          message: reportUnavailableCopy('store-busy'),
          request: workSessionsRequestKey(null),
        },
        {
          bootstrap: { failure: retainedQueryFailure(retained, result), status: result.status },
          revision: result.data?.manifest.revision ?? null,
          sessions: { failure: null, isPlaceholderData: false, status: 'pending' },
        },
      );
    };
    try {
      // The server's refusal, while the browser's first read of the bootstrap is pending.
      await Bun.sleep(0);
      expect(observer.getCurrentResult().fetchStatus).toBe('fetching');
      expect(sentence()).toEqual({ message: reportUnavailableCopy('store-busy') });

      // The browser read is refused with another reason.
      mounted.resolve(refusal('store-corrupt'));
      await Bun.sleep(0);
      expect(observer.getCurrentResult().fetchStatus).toBe('idle');
      expect(sentence()).toEqual({ message: reportUnavailableCopy('store-corrupt') });

      // Retry pending: the latest browser refusal stays.
      const held = Promise.withResolvers<ReportRevisionBootstrapResult>();
      answers.push(held.promise);
      const retry = observer.refetch();
      await Bun.sleep(0);
      expect(observer.getCurrentResult().fetchStatus).toBe('fetching');
      expect(sentence()).toEqual({ message: reportUnavailableCopy('store-corrupt') });

      // Retry refused: the newer refusal is named.
      held.resolve(refusal('store-newer'));
      await retry;
      expect(sentence()).toEqual({ message: reportUnavailableCopy('store-newer') });

      // Retry succeeded: the list is available while the sessions load.
      answers.push(Promise.resolve(bootstrap));
      await observer.refetch();
      expect(sentence()).toBeNull();
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  const sessionsAt = (client: SessionClientAdapter, at: string) => ({
    ...workSessionsOptions(client, at),
    placeholderData: keepPreviousData,
  });
  const serverSessionsFailure: WorkSessionsLoadFailure = {
    kind: 'session-unavailable',
    message: 'Session observations could not be read from the stored revision.',
    request: workSessionsRequestKey(revision),
  };

  test('drops a server failure at the sessions stage once the browser reads another revision, then names that read', async () => {
    const newer = 'work-ssr-newer';
    const newerBootstrap = { ...bootstrap, manifest: { ...bootstrap.manifest, revision: newer } };
    const queryClient = createWebQueryClient();
    const bootstrapAnswer = Promise.withResolvers<ReportRevisionBootstrapResult>();
    const servedRead = Promise.withResolvers<void>();
    const newerRead = Promise.withResolvers<void>();
    const newerRetry = Promise.withResolvers<void>();
    const pages = new Map<string, Promise<unknown>[]>([
      [revision, [servedRead.promise]],
      [newer, [newerRead.promise, newerRetry.promise]],
    ]);
    const client = pageClient(pages);
    // The server read the bootstrap at R (hydrated) and failed the sessions read of R.
    const bootstrapOptions = reportBootstrapQueryOptions(bootstrapClient([bootstrapAnswer.promise]), { browser: true });
    queryClient.setQueryData(bootstrapOptions.queryKey, bootstrap);
    const bootstrapObserver = new QueryObserver(queryClient, bootstrapOptions);
    const sessionsObserver = new InfiniteQueryObserver(queryClient, sessionsAt(client, revision));
    const watch = watchSessionsFailure(bootstrapObserver, sessionsObserver, serverSessionsFailure);
    try {
      // The browser observes the same request, still pending: the server's sentence.
      await Bun.sleep(0);
      expect(sessionsObserver.getCurrentResult().fetchStatus).toBe('fetching');
      expect(watch.sentence()).toEqual({ message: serverSessionsFailure.message });

      // The browser's bootstrap answers R'; the page reads the sessions of R', pending: being read.
      const refetched = bootstrapObserver.refetch();
      bootstrapAnswer.resolve(newerBootstrap);
      await refetched;
      sessionsObserver.setOptions(sessionsAt(client, newer));
      await Bun.sleep(0);
      expect(sessionsObserver.getCurrentResult().fetchStatus).toBe('fetching');
      expect(watch.sentence()).toBeNull();

      // The sessions read of R' fails: the browser's own failure, not the server's sentence.
      newerRead.reject(new Error('offline'));
      await Bun.sleep(0);
      expect(sessionsObserver.getCurrentResult().status).toBe('error');
      expect(watch.sentence()).toEqual({ message: null });

      // Its Retry is pending: the browser's failure, its region and its focused Retry stay. It answers:
      // nothing is unavailable.
      const retry = sessionsObserver.refetch();
      await Bun.sleep(0);
      expect(sessionsObserver.getCurrentResult().fetchStatus).toBe('fetching');
      expect(watch.sentence()).toEqual({ message: null });
      newerRetry.resolve();
      await retry;
      expect(sessionsObserver.getCurrentResult().status).toBe('success');
      expect(watch.sentence()).toBeNull();
    } finally {
      servedRead.resolve();
      watch.stop();
      queryClient.clear();
    }
  });

  test('never shows the server failure again once the browser failed the same request, even while its Retry is pending', async () => {
    const queryClient = createWebQueryClient();
    const servedRead = Promise.withResolvers<void>();
    const retryRead = Promise.withResolvers<void>();
    const client = pageClient(new Map([[revision, [servedRead.promise, retryRead.promise]]]));
    const bootstrapOptions = reportBootstrapQueryOptions(bootstrapClient([]), { browser: true });
    queryClient.setQueryData(bootstrapOptions.queryKey, bootstrap);
    const bootstrapObserver = new QueryObserver(queryClient, { ...bootstrapOptions, enabled: false });
    const sessionsObserver = new InfiniteQueryObserver(queryClient, sessionsAt(client, revision));
    const watch = watchSessionsFailure(bootstrapObserver, sessionsObserver, serverSessionsFailure);
    try {
      await Bun.sleep(0);
      expect(watch.sentence()).toEqual({ message: serverSessionsFailure.message });

      servedRead.reject(new Error('offline'));
      await Bun.sleep(0);
      expect(watch.sentence()).toEqual({ message: null });

      // The Retry clears the read's error while it asks again: the same request is pending once more.
      // The browser's failure stays through it, and the server's sentence, dropped for good, does not
      // come back.
      const retry = sessionsObserver.refetch();
      await Bun.sleep(0);
      expect(sessionsObserver.getCurrentResult().status).toBe('pending');
      expect(watch.sentence()).toEqual({ message: null });
      retryRead.resolve();
      await retry;
      expect(watch.sentence()).toBeNull();
    } finally {
      watch.stop();
      queryClient.clear();
    }
  });

  test('keeps the failure of a revision through its Retry while the previous revision is shown as a placeholder', async () => {
    const newer = 'work-ssr-newer';
    const newerBootstrap = { ...bootstrap, manifest: { ...bootstrap.manifest, revision: newer } };
    const queryClient = createWebQueryClient();
    const bootstrapAnswer = Promise.withResolvers<ReportRevisionBootstrapResult>();
    const newerReads = [0, 1, 2].map(() => Promise.withResolvers<void>());
    const client = pageClient(
      new Map([
        [revision, [Promise.resolve()]],
        [newer, newerReads.map((read) => read.promise)],
      ]),
    );
    const bootstrapOptions = reportBootstrapQueryOptions(bootstrapClient([bootstrapAnswer.promise]), { browser: true });
    queryClient.setQueryData(bootstrapOptions.queryKey, bootstrap);
    const bootstrapObserver = new QueryObserver(queryClient, bootstrapOptions);
    const sessionsObserver = new InfiniteQueryObserver(queryClient, sessionsAt(client, revision));
    const watch = watchSessionsFailure(bootstrapObserver, sessionsObserver, null);
    try {
      // R is read.
      await Bun.sleep(0);
      expect(sessionsObserver.getCurrentResult().status).toBe('success');
      expect(watch.sentence()).toBeNull();

      // The bootstrap answers R2; its sessions read fails: the failure is kept.
      const refetched = bootstrapObserver.refetch();
      bootstrapAnswer.resolve(newerBootstrap);
      await refetched;
      sessionsObserver.setOptions(sessionsAt(client, newer));
      newerReads[0]?.reject(new Error('offline'));
      await Bun.sleep(0);
      expect(sessionsObserver.getCurrentResult().status).toBe('error');
      expect(watch.sentence()).toEqual({ message: null });

      // Retry of R2 pending: the observer shows R's list as a placeholder and reports success without an
      // error. That list is not an answer of R2, so the failure, its region and its Retry stay.
      const retry = sessionsObserver.refetch();
      await Bun.sleep(0);
      const pending = sessionsObserver.getCurrentResult();
      expect(pending.isPlaceholderData).toBe(true);
      expect(pending.status).toBe('success');
      expect(pending.fetchStatus).toBe('fetching');
      expect(watch.sentence()).toEqual({ message: null });

      // The Retry fails again: still the kept failure.
      newerReads[1]?.reject(new Error('offline'));
      await retry;
      expect(sessionsObserver.getCurrentResult().status).toBe('error');
      expect(watch.sentence()).toEqual({ message: null });

      // A second Retry, pending over the placeholder, then answered: the failure is dropped.
      const answered = sessionsObserver.refetch();
      await Bun.sleep(0);
      expect(sessionsObserver.getCurrentResult().isPlaceholderData).toBe(true);
      expect(watch.sentence()).toEqual({ message: null });
      newerReads[2]?.resolve();
      await answered;
      expect(sessionsObserver.getCurrentResult().isPlaceholderData).toBe(false);
      expect(watch.sentence()).toBeNull();
    } finally {
      watch.stop();
      queryClient.clear();
    }
  });
});
