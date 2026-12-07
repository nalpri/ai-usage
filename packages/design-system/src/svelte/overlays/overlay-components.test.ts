import { afterAll, describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import type { Component } from 'svelte';
import { createServer } from 'vite';

/**
 * What a server render of the real overlays can show is pinned here: the closed overlays leave
 * nothing but caller-owned, named triggers in the document. The props Tooltip and Popover hand to
 * Ark (open delay, lazy mount, unmount on exit, portal) are pinned in overlay-primitive-props.test.ts;
 * the Drawer's open, focus and dismissal behaviour runs in the app's Session drawer Playwright tests.
 */
const repositoryDirectory = fileURLToPath(new URL('../../../../../', import.meta.url));
const viteServer = await createServer({
  appType: 'custom',
  configFile: false,
  optimizeDeps: { exclude: ['svelte'], noDiscovery: true },
  plugins: [svelte()],
  resolve: { conditions: ['svelte'], dedupe: ['svelte'] },
  root: repositoryDirectory,
  server: { hmr: false, middlewareMode: true, ws: false },
  ssr: { noExternal: true },
});
afterAll(() => viteServer.close());

const [fixtureModule, rendererModule] = await Promise.all([
  viteServer.ssrLoadModule('/packages/design-system/src/svelte/overlays/overlay-fixture.svelte'),
  viteServer.ssrLoadModule('svelte/server'),
]);
const fixture = Reflect.get(fixtureModule, 'default') as Component;
const render = Reflect.get(rendererModule, 'render') as (component: Component) => { body: string };
const html = render(fixture).body.replaceAll(/<!--[^>]*-->/g, '');
const TOOLTIP_TARGET_PATTERN =
  /<button data-scope="tooltip" data-part="trigger"[^>]*type="button">Tooltip target<\/button>/;

const elementsWithScope = (scope: string): string[] =>
  [...html.matchAll(new RegExp(`<[a-z]+ [^>]*data-scope="${scope}"[^>]*>`, 'g'))].map(([element]) => element);

describe('Svelte overlay components during SSR', () => {
  test('a closed Drawer renders nothing: its content mounts only in the client portal', () => {
    expect(elementsWithScope('drawer')).toEqual([]);
    expect(html).not.toContain('Drawer fixture');
    expect(html).not.toContain('Persistent drawer fixture');
    expect(html).toContain('data-drawer-open="false"');
  });

  test('Popover renders only its named button trigger until it opens', () => {
    // The provenance marker below is the fixture's second popover trigger.
    const [trigger, ...others] = elementsWithScope('popover').filter((element) => !element.includes('Partial data'));

    expect(others).toEqual([]);
    expect(trigger).toContain('data-part="trigger"');
    expect(trigger).toContain('type="button"');
    expect(trigger).toContain('aria-label="Open fixture popover"');
    expect(trigger).toContain('aria-haspopup="dialog"');
    expect(trigger).toContain('aria-expanded="false"');
    expect(html).not.toContain('Popover fixture content');
  });

  test('Tooltip spreads its trigger props on the caller-owned element and renders no content until shown', () => {
    expect(elementsWithScope('tooltip')).toHaveLength(1);
    expect(html).toMatch(TOOLTIP_TARGET_PATTERN);
    expect(html).not.toContain('Tooltip fixture content');
    expect(html).not.toContain('data-part="content"');
  });

  test('a provenance cell names its fact on a popover trigger and leaves the description to its content', () => {
    expect(html).toContain('<span>42 minutes</span>');
    const marker = elementsWithScope('popover').find((element) => element.includes('aria-label="Partial data"'));
    expect(marker).toContain('data-part="trigger"');
    expect(marker).toContain('aria-haspopup="dialog"');
    expect(html).not.toContain('The provider omitted part of this interval.');
  });
});
