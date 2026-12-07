import { afterAll, describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import type { CampaignMap } from '@ai-usage/report-core/campaign-map';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { type Component, createRawSnippet } from 'svelte';
import { createServer } from 'vite';

const SVELTE_COMMENT_PATTERN = /<!--[\s\S]*?-->/g;
const SPAN_METRIC_PATTERN = /<span class="[^"]*">((?:Wall-clock|Recorded) span)<\/span>([^<]*)<\/div>/;

interface SvelteServerModule {
  readonly render: (component: Component, options?: { props?: Record<string, unknown> }) => { body: string };
}

const componentFrom = (loaded: unknown): Component => {
  if (typeof loaded !== 'object' || loaded === null || !('default' in loaded) || typeof loaded.default !== 'function') {
    throw new Error('Campaign agent map did not expose a Svelte component');
  }
  return loaded.default as Component;
};

const rendererFrom = (loaded: unknown): SvelteServerModule => {
  if (typeof loaded !== 'object' || loaded === null || !('render' in loaded) || typeof loaded.render !== 'function') {
    throw new Error('svelte/server did not expose render');
  }
  return loaded as SvelteServerModule;
};

const repositoryDirectory = fileURLToPath(new URL('../../../../../../', import.meta.url));
const viteServer = await createServer({
  appType: 'custom',
  configFile: false,
  optimizeDeps: { exclude: ['svelte'], noDiscovery: true },
  plugins: [svelte()],
  resolve: { conditions: ['svelte'], dedupe: ['svelte'] },
  root: repositoryDirectory,
  server: { hmr: false, middlewareMode: true, watch: null, ws: false },
  ssr: { noExternal: true },
});
afterAll(async () => await viteServer.close());

const [componentModule, serverModule] = await Promise.all([
  viteServer.ssrLoadModule('/apps/web/src/lib/features/campaigns/campaign-agent-map.svelte'),
  viteServer.ssrLoadModule('svelte/server'),
]);
const CampaignAgentMap = componentFrom(componentModule);
const { render } = rendererFrom(serverModule);

const campaignMap = (timing: Pick<CampaignMap, 'observedSpanMs' | 'timingComplete' | 'wallClockDurationMs'>) =>
  ({
    campaignKey: 'fixture-machine:codex:root',
    endedAt: null,
    endMs: null,
    harnesses: ['Codex'],
    loadedCount: 0,
    maxConcurrency: null,
    models: [],
    nodes: [],
    observedFromMs: null,
    observedMaxConcurrency: 0,
    observedToMs: null,
    omittedCount: 0,
    rootRowId: 'root',
    startedAt: null,
    startMs: null,
    title: 'Fixture campaign',
    tokenTotal: 0,
    totalCount: 0,
    usageComplete: true,
    ...timing,
  }) satisfies CampaignMap;

const spanMetric = (map: CampaignMap): readonly [string, string] => {
  const html = render(CampaignAgentMap, {
    props: {
      footer: createRawSnippet(() => ({ render: () => '<span>footer</span>' })),
      map,
      onNearEnd: () => false,
      onOpen: () => undefined,
    },
  }).body.replaceAll(SVELTE_COMMENT_PATTERN, '');
  const match = html.match(SPAN_METRIC_PATTERN);
  return [match?.[1] ?? '', match?.[2]?.trim() ?? ''];
};

describe('campaign agent map', () => {
  test('states the campaign span in the shared duration notation', () => {
    const complete = (wallClockDurationMs: number) =>
      spanMetric(campaignMap({ observedSpanMs: null, timingComplete: true, wallClockDurationMs }));

    expect(complete(5_430_000)).toEqual(['Wall-clock span', '1h 31m']);
    expect(complete(119_700)).toEqual(['Wall-clock span', '2m']);
    expect(complete(45_000)).toEqual(['Wall-clock span', '45s']);
    expect(
      spanMetric(campaignMap({ observedSpanMs: 7_200_000, timingComplete: false, wallClockDurationMs: null })),
    ).toEqual(['Recorded span', '2h']);
  });

  test('says the span was not recorded rather than inventing one', () => {
    expect(spanMetric(campaignMap({ observedSpanMs: null, timingComplete: false, wallClockDurationMs: null }))).toEqual(
      ['Recorded span', 'Not recorded'],
    );
  });
});
