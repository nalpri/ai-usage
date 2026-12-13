import { afterAll, describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import type { Component } from 'svelte';
import { createServer } from 'vite';
import { buildProviderQuotaRail, type ProviderQuotaRailEntry } from './provider-quota-rail';

interface SvelteServerModule {
  render: (component: Component, options?: { props?: Record<string, unknown> }) => { body: string };
}

const componentFrom = (loaded: unknown): Component => {
  if (typeof loaded !== 'object' || loaded === null || !('default' in loaded) || typeof loaded.default !== 'function') {
    throw new Error('Provider quota rail did not expose a Svelte component.');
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

const [railModule, svelteServerModule] = await Promise.all([
  viteServer.ssrLoadModule('/apps/web/src/lib/features/shell/provider-quota-rail.svelte'),
  viteServer.ssrLoadModule('svelte/server'),
]);
const ProviderQuotaRail = componentFrom(railModule);
const { render } = rendererFrom(svelteServerModule);

const NOW = '2026-08-07T12:00:00.000Z';

const measuredEntries = (): ProviderQuotaRailEntry[] =>
  buildProviderQuotaRail(
    {
      generatedAt: NOW,
      providers: [
        {
          generatedAt: NOW,
          key: 'codex',
          label: 'Codex',
          plan: 'Plus',
          source: 'live-api',
          state: 'ok',
          windows: [
            {
              blocked: false,
              group: '5h',
              id: '5h',
              label: '5h',
              limitSeconds: 18_000,
              remainingPercent: 29,
              resetsAt: '2026-08-07T16:40:00.000Z',
              scope: 'global',
              usedPercent: 71,
            },
          ],
        },
      ],
      schemaVersion: 1,
    },
    NOW,
  );

const CLASS_ATTRIBUTE_PATTERN = /class="([^"]*)"/;
const COMPACT_VALUE_MARKER = 'data-provider-quota-compact-value';
const SVELTE_COMMENT_PATTERN = /<!--[\s\S]*?-->/g;

interface RenderedSlot {
  readonly classes: string;
  readonly text: string;
}

/**
 * Each compact-value element with its own classes and its own text. Scoping to the element matters:
 * the link label repeats the same percentage, so a
 * whole-document `toContain('71%')` would pass even if every compact span rendered empty.
 */
const compactValueSlots = (html: string): RenderedSlot[] => {
  const slots: RenderedSlot[] = [];
  let searchFrom = 0;
  for (;;) {
    const markerIndex = html.indexOf(COMPACT_VALUE_MARKER, searchFrom);
    if (markerIndex < 0) {
      return slots;
    }
    const tagStart = html.lastIndexOf('<', markerIndex);
    const tagEnd = html.indexOf('>', markerIndex);
    const closeIndex = html.indexOf('</span>', tagEnd);
    slots.push({
      classes: CLASS_ATTRIBUTE_PATTERN.exec(html.slice(tagStart, tagEnd))?.[1] ?? '',
      text: html
        .slice(tagEnd + 1, closeIndex)
        .replaceAll(SVELTE_COMMENT_PATTERN, '')
        .trim(),
    });
    searchFrom = closeIndex + 1;
  }
};

const renderRail = (entries: ProviderQuotaRailEntry[], activeProvider: string | null = null): string =>
  render(ProviderQuotaRail, { props: { activeProvider, entries } }).body;

describe('rendered provider quota rail', () => {
  test('renders one slot per provider with the measured percentage in the first paint', () => {
    const html = renderRail(measuredEntries());

    expect(html).toContain('data-provider-quota-rail');
    for (const key of ['claude', 'codex', 'opencode', 'cursor']) {
      expect(html).toContain(`data-provider-quota="${key}"`);
      expect(html).toContain(`href="/quotas?provider=${key}"`);
    }
    expect(html).not.toContain('aria-current="page"');
  });

  test('names each destination and states which direction the percentage runs, even when the value is hidden', () => {
    const html = renderRail(measuredEntries());

    expect(html).toContain('aria-label="Codex quotas, 71% used"');
    expect(html).toContain('aria-label="Cursor quotas, No quota source"');
    expect(html).not.toContain('aria-expanded');
  });

  test('marks only the selected provider link as current even when there is no reading for it', () => {
    const html = renderRail(measuredEntries(), 'cursor');
    const selectedLinks = html.split('</a>').filter((link) => link.includes('aria-current="page"'));
    expect(selectedLinks).toHaveLength(1);
    expect(selectedLinks[0]).toContain('href="/quotas?provider=cursor"');
  });

  test('states the unmeasured providers instead of dropping them', () => {
    const html = renderRail(measuredEntries());

    expect(html).toContain('No quota source');
    expect(html).toContain('Claude');
    expect(html).toContain('Cursor');
  });

  test('gives up its rail slot entirely when no provider reports anything', () => {
    expect(renderRail(buildProviderQuotaRail(null, NOW))).not.toContain('data-provider-quota-rail');
  });

  test('carries a compact percentage per entry for the band where provider names do not fit', () => {
    const entries = measuredEntries();
    const slots = compactValueSlots(renderRail(entries));

    // One per provider slot, not one for the whole rail: every ring needs its own number, and the
    // text is read from inside each span so an empty one cannot borrow the labelled value's "71%".
    expect(slots).toHaveLength(entries.length);
    for (const slot of slots) {
      expect(slot.text.length).toBeGreaterThan(0);
    }
    expect(slots.map(({ text }) => text)).toContain('71%');
  });

  test('draws only the compact percentage beside each ring, at every width the dock renders', () => {
    const html = renderRail(measuredEntries());
    const [compact] = compactValueSlots(html);

    // The dock is the rail's only home and it is 56px wide at every desktop width, so no breakpoint
    // may hide the compact value, and no labelled row repeats the percentage beside it: the measured
    // value appears once in the ring and once in the accessible name.
    // Shown unconditionally here: only the dock's compact tier around it draws it away, never a width
    // breakpoint or a height threshold of the rail's own. The e2e short-viewport suite pins where
    // each tier starts.
    const classes = compact?.classes.split(' ') ?? [];
    expect(classes).toContain('d_block');
    expect(classes.some((atom) => atom.includes(':'))).toBe(false);
    expect(html.split('71%').length - 1).toBe(2);
  });

  test('gives the compact value the same em dash and absent tone the labelled value uses', () => {
    const entries = measuredEntries();
    const index = entries.findIndex((entry) => entry.usedPercent !== null);
    const live = entries[index];
    if (!live) {
      throw new Error('Expected a measured rail entry.');
    }
    const withEntry = (entry: ProviderQuotaRailEntry) =>
      entries.map((candidate, at) => (at === index ? entry : candidate));
    const measured = compactValueSlots(renderRail(withEntry({ ...live, stale: false })))[index];
    const stale = compactValueSlots(renderRail(withEntry({ ...live, stale: true, usedPercent: null })))[index];

    expect(stale?.text).toBe('—');
    // The tone must be on the compact element itself, not merely somewhere in the document: a reading
    // without a percentage must not sit at a live one's weight. Staleness alone has never changed the
    // rendered tone (the live colour always won), so the absent tone is what distinguishes it.
    const staleOnlyClasses = (stale?.classes ?? '')
      .split(' ')
      .filter((token) => !(measured?.classes ?? '').split(' ').includes(token));
    expect(staleOnlyClasses.length).toBeGreaterThan(0);
  });
});
