import { afterAll, describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import type { Component } from 'svelte';
import { createServer } from 'vite';

interface SvelteServerModule {
  render: (component: Component, options?: { props?: Record<string, unknown> }) => { body: string };
}

const componentFrom = (loaded: unknown): Component => {
  if (typeof loaded !== 'object' || loaded === null || !('default' in loaded) || typeof loaded.default !== 'function') {
    throw new Error('The unavailable region did not expose a Svelte component.');
  }
  return loaded.default as Component;
};

const rendererFrom = (loaded: unknown): SvelteServerModule => {
  if (typeof loaded !== 'object' || loaded === null || !('render' in loaded) || typeof loaded.render !== 'function') {
    throw new Error('svelte/server did not expose render.');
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
afterAll(() => viteServer.close());

const [regionModule, svelteServerModule] = await Promise.all([
  viteServer.ssrLoadModule('/apps/web/src/lib/features/shell/unavailable-region.svelte'),
  viteServer.ssrLoadModule('svelte/server'),
]);
const UnavailableRegion = componentFrom(regionModule);
const { render } = rendererFrom(svelteServerModule);
const html = (props: Record<string, unknown>): string =>
  render(UnavailableRegion, { props: { label: 'Provider quota', onRetry: () => Promise.resolve(), ...props } }).body;

// The region is given no failure kind, so neither its status nor the compact Retry's tooltip says the failure
// is temporary.
describe('the unavailable region', () => {
  test('states that the region is unavailable', () => {
    const body = html({});
    expect(body).toContain('Provider quota is unavailable.');
    expect(body).not.toContain('temporarily');
  });

  test('gives the compact Retry the same sentence as its tooltip', () => {
    const body = html({ compact: true });
    expect(body).toContain('title="Provider quota is unavailable. Retry."');
    expect(body).not.toContain('temporarily');
  });
});
