import { afterAll, describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import type { Component } from 'svelte';
import { createServer } from 'vite';
import type { ProviderQuotaHistorySeries, ProviderQuotaHistoryWindow } from '../provider-quota-history-model';

const SVELTE_COMMENT_PATTERN = /<!--[\s\S]*?-->/g;
const LARGEST_GAP_PATTERN = /largest gap ([^·]+?) ·/;

interface SvelteServerModule {
  readonly render: (component: Component, options?: { props?: Record<string, unknown> }) => { body: string };
}

const componentFrom = (loaded: unknown): Component => {
  if (typeof loaded !== 'object' || loaded === null || !('default' in loaded) || typeof loaded.default !== 'function') {
    throw new Error('Quota history series did not expose a Svelte component');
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
  viteServer.ssrLoadModule('/apps/web/src/lib/features/report/actions/quota-history-series.svelte'),
  viteServer.ssrLoadModule('svelte/server'),
]);
const QuotaHistorySeries = componentFrom(componentModule);
const { render } = rendererFrom(serverModule);

const window: ProviderQuotaHistoryWindow = { from: '2026-08-20T00:00:00.000Z', to: '2026-08-21T00:00:00.000Z' };

const series = (largestGapMs: number): ProviderQuotaHistorySeries => ({
  accountScope: null,
  carriedIn: null,
  currentPercent: 40,
  firstObservedAt: '2026-08-20T01:00:00.000Z',
  gapCount: largestGapMs > 0 ? 1 : 0,
  key: 'codex:fixture-machine:5h',
  label: '5h',
  largestGapMs,
  lastObservedAt: '2026-08-20T23:00:00.000Z',
  machineId: 'fixture-machine',
  machineLabel: 'Fixture machine',
  nextResetAt: null,
  points: [],
  providerKey: 'codex',
  providerLabel: 'Codex',
  resetCount: 0,
  segments: [],
  sourceConfidence: 'authoritative',
  sourceKey: 'local-history',
  summary: 'Fixture summary',
});

const largestGap = (largestGapMs: number): string => {
  const html = render(QuotaHistorySeries, { props: { series: series(largestGapMs), window } }).body.replaceAll(
    SVELTE_COMMENT_PATTERN,
    '',
  );
  return html.replaceAll(/\s+/g, ' ').match(LARGEST_GAP_PATTERN)?.[1]?.trim() ?? '';
};

describe('quota history series', () => {
  test('states the largest collection gap in the shared duration notation', () => {
    expect(largestGap(90 * 60_000)).toBe('1h 30m');
    expect(largestGap(3 * 60 * 60_000)).toBe('3h');
    expect(largestGap(45 * 60_000)).toBe('45m');
    expect(largestGap(20_000)).toBe('20s');
  });
});
