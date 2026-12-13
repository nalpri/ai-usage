import { afterAll, describe, expect, it, spyOn } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { projectFocusedSupport } from '@ai-usage/report-core/focused-report-query';
import type { ReportRevisionBootstrapResult } from '@ai-usage/web-contract/report';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { dehydrate } from '@tanstack/svelte-query';
import type { Component } from 'svelte';
import { createServer } from 'vite';
import { demoReportPayload } from '../../../foundation/report-data';
import { createWebQueryClient, type WebQueryHydrationState } from '../../../query/client';
import type { ReportQueryClient } from '../../../query/options/report';
import { reportBootstrapKey } from '../../../query/options/report';
import { createWebRpcClient } from '../../../rpc/client';
import { syntheticReportRpcOptions } from '../composition/focused-report-e2e-fixture';
import { createInMemoryReportRpc } from '../composition/in-memory-report-rpc';
import { acquireLiveReportQueryState } from './report-bootstrap';
import { ReportBootstrapUnavailableError, reportUnavailableCopy } from './report-errors';

const CLASS_ATTRIBUTE_PATTERN = /class="([^"]*)"/g;
const REPORT_FRESHNESS_PATTERN = /Data as of Jun 11, \d{2}:\d{2}/;
const REFRESH_ERROR_PATTERN = /data-report-refresh-error/g;
const EMPTY_UPDATE_ANNOUNCEMENT_PATTERN =
  /<span aria-live="polite"[^>]*data-report-update-announcement=""[^>]*><\/span>/;

const liveAcquisitionOptions = () => ({
  detail: null,
  pageUrl: new URL('http://report.invalid/'),
  rpc: createWebRpcClient({
    fetch: () => Promise.reject(new Error('The injected report client owns this test acquisition')),
    url: 'http://report.invalid/rpc',
  }),
});

interface SvelteServerModule {
  render: (component: Component, options?: { props?: Record<string, unknown> }) => { body: string };
}

const componentFrom = (loaded: unknown, label: string): Component => {
  if (typeof loaded !== 'object' || loaded === null || !('default' in loaded) || typeof loaded.default !== 'function') {
    throw new Error(`${label} did not expose a Svelte component`);
  }
  return loaded.default as Component;
};

const rendererFrom = (loaded: unknown): SvelteServerModule => {
  if (typeof loaded !== 'object' || loaded === null || !('render' in loaded) || typeof loaded.render !== 'function') {
    throw new Error('svelte/server did not expose render');
  }
  return loaded as SvelteServerModule;
};

const repositoryDirectory = fileURLToPath(new URL('../../../../../../../', import.meta.url));
const environmentFixture = fileURLToPath(new URL('./report-ssr-environment.fixture.ts', import.meta.url));
const navigationFixture = fileURLToPath(new URL('./report-ssr-navigation.fixture.ts', import.meta.url));
const stateFixture = fileURLToPath(new URL('./report-ssr-state.fixture.ts', import.meta.url));
const viteServer = await createServer({
  appType: 'custom',
  configFile: false,
  optimizeDeps: { exclude: ['svelte'], noDiscovery: true },
  plugins: [...svelte()],
  resolve: {
    alias: {
      '$app/env': environmentFixture,
      '$app/navigation': navigationFixture,
      '$app/state': stateFixture,
    },
    conditions: ['svelte'],
    dedupe: ['svelte'],
  },
  root: repositoryDirectory,
  server: { hmr: false, middlewareMode: true, watch: null, ws: false },
  ssr: { noExternal: true },
});
const closeViteServer = (): Promise<void> => viteServer.close();
afterAll(closeViteServer);
const [overviewModule, rootModule, workspaceModule, regionModule, throwingModule, serverModule] = await Promise.all([
  viteServer.ssrLoadModule('/apps/web/src/lib/features/report/core/report-bootstrap-overview.svelte'),
  viteServer.ssrLoadModule('/apps/web/src/lib/features/report/core/report-root.fixture.svelte'),
  viteServer.ssrLoadModule('/apps/web/src/lib/features/report/core/report-workspace.svelte'),
  viteServer.ssrLoadModule('/apps/web/src/lib/features/report/core/report-region.svelte'),
  viteServer.ssrLoadModule('/apps/web/src/lib/features/report/core/report-region-throwing.fixture.svelte'),
  viteServer.ssrLoadModule('svelte/server'),
]);
const overview = componentFrom(overviewModule, 'Report bootstrap overview');
const reportRoot = componentFrom(rootModule, 'Hydrated report root fixture');
const reportWorkspace = componentFrom(workspaceModule, 'Report workspace');
const reportRegion = componentFrom(regionModule, 'Report region');
const throwingRegion = componentFrom(throwingModule, 'Throwing report region');
const { render } = rendererFrom(serverModule);

it('documents how a throwing child in ReportRegion is rendered by Svelte SSR', () => {
  const logged = spyOn(console, 'error').mockImplementation(() => undefined);
  // This fixture deliberately throws; production onerror still reports the defect.
  try {
    // Svelte 5.57 boundaries catch client render/effect failures, not synchronous SSR failures.
    // A failed SSR render must remain an error document, never an apparently complete report.
    expect(() => render(throwingRegion).body).toThrow('Expected region render failure');
  } finally {
    logged.mockRestore();
  }
});

it('keeps a failed request stale but no longer busy after fetching stops', () => {
  const { body } = render(reportRegion, {
    props: {
      kind: 'overview',
      pending: false,
      stale: true,
      onRetry: () => Promise.resolve(),
      children: () => undefined,
    },
  });
  expect(body).toContain('data-report-stale="true"');
  expect(body).toContain('aria-busy="false"');
});

const compatiblePublication = (): Extract<ReportRevisionBootstrapResult, { readonly ok: true }> => {
  const { rows: _rows, tableRows: _tableRows, ...reportSupport } = demoReportPayload;
  return {
    bootstrap: projectFocusedSupport(
      reportSupport,
      { harness: ['claude-code'], machine: [{ label: 'Laptop', value: 'machine-a' }], truncated: false },
      { revision: 'compatible-last-revision' },
      { dateDomain: { first: '2026-07-01', last: '2026-08-01' } },
    ),
    manifest: {
      captureFingerprint: 'c'.repeat(64),
      expiresAt: 2,
      generatedAt: '2026-08-01T10:00:00',
      publishedAt: 1,
      revision: 'compatible-last-revision',
      rowsBytes: 1,
      supportBytes: 1,
    },
    ok: true,
    requestFingerprint: 'report-manifest:v1:{}',
  };
};

const reportClientFixture = (result: ReportRevisionBootstrapResult, onBootstrap: () => void): ReportQueryClient => {
  const unavailable = () => Promise.reject(new Error('Unexpected report query'));
  return {
    getFocusedReportBreakdown: unavailable,
    getFocusedReportOverview: unavailable,
    getFocusedReportSupport: unavailable,
    getReportRevisionBootstrap: () => {
      onBootstrap();
      return Promise.resolve(result);
    },
    getReportRevisionManifest: unavailable,
  };
};

// A Query error is never dehydrated by the route (only successful queries are). The browser reaches
// these states after a failed refetch; the test seeds the same observer state through hydration.
const bootstrapQueryStateWith = (state: {
  readonly data?: ReportRevisionBootstrapResult;
  readonly error: Error;
}): WebQueryHydrationState => {
  const queryClient = createWebQueryClient();
  const query = queryClient.getQueryCache().build(queryClient, { queryKey: reportBootstrapKey() });
  query.setState({
    ...query.state,
    data: state.data,
    dataUpdatedAt: state.data === undefined ? 0 : Date.now(),
    error: state.error,
    errorUpdatedAt: Date.now(),
    fetchStatus: 'idle',
    status: 'error',
  });
  const dehydratedState = dehydrate(queryClient, { shouldDehydrateQuery: () => true });
  queryClient.clear();
  return { dehydratedState };
};

describe('report Svelte SSR components', () => {
  it('renders meaningful successful and compatible-last publication HTML during SSR', () => {
    const { body } = render(overview, {
      props: {
        items: [
          { label: 'Coverage', value: '2026-07-01 – 2026-08-01' },
          { label: 'Machines', value: '2' },
        ],
        publicationLabel: 'Compatible stored publication',
        revision: 'compatible-last-revision',
      },
    });

    expect(body).toContain('data-report-bootstrap-overview');
    expect(body).toContain('data-report-revision="compatible-last-revision"');
    expect(body).toContain('Overview');
    expect(body).toContain('Compatible stored publication');
    expect(body).toContain('2026-07-01 – 2026-08-01');
    expect(body).toContain('Machines');
  });

  it('renders the live report shell server-side from the awaited alias without a second bootstrap', async () => {
    let bootstrapCount = 0;
    const data = {
      mode: 'live',
      queryState: await acquireLiveReportQueryState(liveAcquisitionOptions(), {
        createClient: () =>
          reportClientFixture(compatiblePublication(), () => {
            bootstrapCount += 1;
          }),
      }),
    } as const;

    expect(data.queryState.dehydratedState.queries[0]?.queryKey).toEqual(reportBootstrapKey());
    const { body } = render(reportRoot, { props: { data } });
    expect(bootstrapCount).toBe(1);
    expect(body).not.toContain('Demo data');
    expect(body).toContain('Freshness unavailable');
    expect(body).toContain('<main');
    expect(body).toContain('data-route-shell="report"');
    // The live destination — not the bootstrap placeholder — is what the server now emits.
    expect(body).toContain('data-dashboard-filter-stack');
    expect(body).not.toContain('data-report-bootstrap-overview');
    expect(body).not.toContain('data-report-freshness-state');
    expect(body.match(/data-report-freshness[\s=>]/g)).toHaveLength(1);
    expect(body).toContain('data-freshness-revision="compatible-last-revision"');
    // The update announcement is mounted from the first render and says nothing until the revision moves.
    expect(body.replaceAll(/<!--[^>]*-->/g, '')).toMatch(EMPTY_UPDATE_ANNOUNCEMENT_PATTERN);
  });

  it('renders filters, period, active summary, then the Overview in decision order', async () => {
    const data = {
      mode: 'demo',
      queryState: await acquireLiveReportQueryState({
        ...liveAcquisitionOptions(),
        rpc: createInMemoryReportRpc(syntheticReportRpcOptions('demo', () => undefined)),
      }),
    } as const;

    const { body } = render(reportRoot, { props: { data } });
    expect(body).toContain('Demo data');
    expect(body).toContain('Synthetic data');
    expect(body).not.toContain('provider-status-title');
    const orderedSurfaces = [
      'data-dashboard-filter-stack',
      'data-report-period-control',
      'data-active-filters',
      'data-report-overview',
    ];
    const positions = orderedSurfaces.map((surface) => body.indexOf(surface));

    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((left, right) => left - right));
    expect(body).toContain('data-report-freshness');
    expect(body.replaceAll(/<[^>]*>/g, '')).toMatch(REPORT_FRESHNESS_PATTERN);
  });

  it('marks retained output as stale while a refresh is in flight', () => {
    // A range change rescales the Activity chart locally while every figure inside the workspace
    // still describes the previous request. Both must not read as equally definitive.
    const refreshing = render(reportRegion, {
      props: { kind: 'overview', pending: true, onRetry: () => Promise.resolve(), children: () => undefined },
    });
    expect(refreshing.body).toContain('data-report-stale="true"');
    expect(refreshing.body).toContain('aria-busy="true"');

    const settled = render(reportWorkspace, { props: { hasOutput: true, pending: false } });
    expect(settled.body).toContain('data-report-complete-output');
    expect(settled.body).not.toContain('data-report-stale');
    expect(settled.body).not.toContain('aria-busy');
    const workspace = render(reportWorkspace, { props: { hasOutput: true, pending: true } });
    expect(workspace.body).not.toContain('data-report-stale');
    expect(workspace.body).not.toContain('aria-busy');
  });

  it('keeps refresh failure recoverable without replacing retained output', () => {
    const failedRefresh = render(reportWorkspace, {
      props: {
        hasOutput: true,
        onRetry: () => Promise.resolve(),
        pending: false,
        refreshError: 'The report refresh failed.',
      },
    });

    expect(failedRefresh.body).toContain('data-report-complete-output');
    expect(failedRefresh.body).toContain('data-report-refresh-error');
    expect(failedRefresh.body).toContain('The report refresh failed.');
    expect(failedRefresh.body).toContain('>Retry</button>');
  });

  it('shows the pending surface rather than an unavailable panel while the first commit is missing', async () => {
    const data = {
      mode: 'live',
      queryState: await acquireLiveReportQueryState(liveAcquisitionOptions(), {
        createClient: () => reportClientFixture(compatiblePublication(), () => undefined),
      }),
    } as const;

    const { body } = render(reportRoot, { props: { data } });
    expect(body).toContain('data-report-pending');
    expect(body).not.toContain('data-report-unavailable');
  });

  it('renders the unavailable ReportRoot with its reason, a Retry and normalized empty warnings', () => {
    const queryState = bootstrapQueryStateWith({ error: new ReportBootstrapUnavailableError('no-store') });
    const { body } = render(reportRoot, { props: { data: { mode: 'live', queryState } } });
    expect(body).toContain('Report payload unavailable');
    expect(body).toContain('data-report-unavailable');
    expect(body).toContain('data-report-refresh-error');
    expect(body).toContain(reportUnavailableCopy('no-store'));
    expect(body).toContain('>Retry</button>');
    expect(body).not.toContain('Report warnings');
  });

  it('keeps the live report mounted beside a failed bootstrap refresh, with the reason and a Retry', () => {
    const queryState = bootstrapQueryStateWith({
      data: compatiblePublication(),
      error: new ReportBootstrapUnavailableError('store-busy'),
    });
    const { body } = render(reportRoot, { props: { data: { mode: 'live', queryState } } });
    expect(body).toContain('data-dashboard-filter-stack');
    expect(body).not.toContain('data-report-unavailable');
    expect(body).toContain('data-report-refresh-error');
    expect(body).toContain('The usage store is busy. Retry in a moment.');
    expect(body).toContain('>Retry</button>');
    // The one refusal region speaks for the surface: no status inside it says the report is updating.
    expect(body.match(REFRESH_ERROR_PATTERN)).toHaveLength(1);
    expect(body).not.toContain('data-report-refresh-pending');
  });
});

describe('report alert tones', () => {
  // Warnings and failures speak in the warning and danger roles, never in the interaction accent.
  it('renders the refresh failure in the danger role and project warnings in the warning role', async () => {
    const [statusModule, warningsModule] = await Promise.all([
      viteServer.ssrLoadModule('/apps/web/src/lib/features/report/core/report-status.svelte'),
      viteServer.ssrLoadModule('/apps/web/src/lib/features/report/core/report-warnings.svelte'),
    ]);
    const status = render(componentFrom(statusModule, 'Report status'), {
      props: { pending: false, refreshError: 'The report refresh failed.' },
    }).body;
    const warnings = render(componentFrom(warningsModule, 'Report warnings'), {
      props: {
        warnings: [
          {
            groupId: 'g1',
            groupName: 'coding-challenge',
            message: 'Project group "coding-challenge" has unmatched selectors.',
            reason: 'partial-group',
            selectors: [{ project: 'loose' }],
          },
        ],
      },
    }).body;
    const classOf = (html: string, marker: string): string[] =>
      html.match(new RegExp(`<section[^>]*class="([^"]*)"[^>]*${marker}`))?.[1]?.split(' ') ?? [];

    expect(classOf(status, 'data-report-refresh-error')).toEqual(
      expect.arrayContaining(['bd-c_status.danger', 'bg_status.dangerSoft']),
    );
    const warningClasses = classOf(warnings, 'data-report-warnings');
    expect(warningClasses).toContain('bd-s_2px_solid_token(colors.status.warn)');
    expect(warnings).toContain('c_status.warn');
    expect(
      [...status.matchAll(CLASS_ATTRIBUTE_PATTERN), ...warnings.matchAll(CLASS_ATTRIBUTE_PATTERN)]
        .flatMap(([, value]) => (value ?? '').split(' '))
        .filter((name) => name.includes('accentTint')),
    ).toEqual([]);
  });
});
