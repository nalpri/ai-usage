import { afterAll, describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import type { Component } from 'svelte';
import { createServer } from 'vite';
import { reportEmptyStateFor } from '../../report/report-empty-state';

const CAMPAIGN_ANNOTATION_PATTERN = /data-session-campaign-annotation[^>]*>\s*Campaign · 2 sessions<\/span>/;
const EXTRA_CAMPAIGN_SEPARATOR_PATTERN = /data-session-campaign-annotation[^>]*>\s*· Campaign/;
const FILTERED_CAMPAIGN_ANNOTATION_PATTERN =
  /data-session-campaign-annotation[^>]*>\s*Campaign · 1 of 3 sessions<\/span>/;
const INHERITED_TITLE_PATTERN =
  /data-session-inherited-title[^>]*title="Title inherited from the campaign root session"[^>]*>Synthetic session 1<\/span><span class="[^"]*"> · <\/span>/;

interface SvelteServerModule {
  render: (component: Component, options?: { props?: Record<string, unknown> }) => { body: string };
}

const componentFrom = (loaded: unknown): Component => {
  if (typeof loaded !== 'object' || loaded === null || !('default' in loaded) || typeof loaded.default !== 'function') {
    throw new Error('The session table fixture did not expose a Svelte component');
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
  plugins: [...svelte()],
  resolve: { conditions: ['svelte'], dedupe: ['svelte'] },
  root: repositoryDirectory,
  server: { hmr: false, middlewareMode: true, watch: null, ws: false },
  ssr: { noExternal: true },
});
const closeViteServer = (): Promise<void> => viteServer.close();
afterAll(closeViteServer);
const [fixtureModule, serverModule] = await Promise.all([
  viteServer.ssrLoadModule('/apps/web/src/lib/features/sessions/table/session-table.fixture.svelte'),
  viteServer.ssrLoadModule('svelte/server'),
]);
const fixture = componentFrom(fixtureModule);
const { render } = rendererFrom(serverModule);

const campaignRowMarkup = (body: string): string => {
  const markerIndex = body.indexOf('Expand campaign Synthetic session 1');
  const rowStart = body.lastIndexOf('<tr', markerIndex);
  const rowEnd = body.indexOf('</tr>', markerIndex);
  if (markerIndex < 0 || rowStart < 0 || rowEnd < 0) {
    throw new Error('Synthetic campaign row markup is unavailable');
  }
  return body.slice(rowStart, rowEnd + '</tr>'.length);
};

describe('session table Svelte rendering', () => {
  test('says why it is empty: no local usage opens Sources, a filtered-zero view clears filters', () => {
    const noLocalData = render(fixture, {
      props: { emptyRows: true, emptyState: reportEmptyStateFor({ matchingSessionCount: 0, totalSessionCount: 0 }) },
    }).body;
    expect(noLocalData).toContain('data-session-empty-kind="no-local-data"');
    expect(noLocalData).toContain('No local usage yet');
    expect(noLocalData).toContain('href="/sources"');
    expect(noLocalData).not.toContain('Clear filters');

    const filteredZero = render(fixture, {
      props: { emptyRows: true, emptyState: reportEmptyStateFor({ matchingSessionCount: 0, totalSessionCount: 3 }) },
    }).body;
    expect(filteredZero).toContain('data-session-empty-kind="filtered-zero"');
    expect(filteredZero).toContain('No sessions match these filters');
    expect(filteredZero).toContain('Clear filters');
    expect(filteredZero).not.toContain('No local usage yet');

    const period = 'May 20 → Jun 05, 2026 · 17 days';
    const filteredInPeriod = render(fixture, {
      props: {
        emptyRows: true,
        emptyState: reportEmptyStateFor({ matchingSessionCount: 0, periodSummary: period, totalSessionCount: 3 }),
      },
    }).body;
    expect(filteredInPeriod).toContain(`No sessions match these filters · ${period}`);
  });

  test('server-renders meaningful table semantics, sorting, columns, and a bounded desktop window', () => {
    const { body } = render(fixture);

    expect(body).toContain('data-session-table-owner');
    expect(body).toContain('data-session-region-start');
    expect(body).toContain('data-index="0"');
    expect(body).toContain('data-session-surface="desktop"');
    expect(body).not.toContain('data-session-surface="mobile"');
    expect(body).toContain('<table');
    expect(body).toContain('aria-rowcount="5000"');
    expect(body).toContain('aria-sort="descending"');
    expect(body).toContain('Session column presets');
    expect(body).toContain('Synthetic session 1');
    expect(body).toContain('Expand campaign Synthetic session 1');
    expect(body).toContain('Expand campaign Synthetic session 4');
    expect(body).not.toContain('Expand campaign Synthetic session 3');
    expect(body).toContain('data-session-row-id');
    expect(body).toContain('<mark');
    expect(body).toMatch(CAMPAIGN_ANNOTATION_PATTERN);
    expect(body).toMatch(FILTERED_CAMPAIGN_ANNOTATION_PATTERN);
    expect(body.match(/data-session-campaign-annotation/g)?.length ?? 0).toBe(2);
    expect(body).not.toMatch(EXTRA_CAMPAIGN_SEPARATOR_PATTERN);
    expect(body).toContain('+ 1 automated review · 1.2k fresh');
    // Provenance markers are popovers: a tap, a click or Enter opens their explanation.
    expect(body).toContain('data-scope="popover"');
    expect(body).toContain('data-part="trigger"');
    expect(body).toContain('aria-label="Derived title');
    expect(body).toContain('aria-pressed="false"');
    expect(body).toContain('title="Filter by synthetic-project"');
    expect(body).toContain('title="Filter by gpt-5.4"');
    expect(body).toContain('title="Recorded time of the root session on campaign rows');
    expect(body.match(/data-session-row-id/g)?.length ?? 0).toBeLessThan(40);
  });

  test('server-renders the exact fixed mobile geometry and a bounded window from 5,000 actual rows', () => {
    const { body } = render(fixture, { props: { mode: 'mobile' } });

    expect(body).toContain('data-session-surface="mobile"');
    expect(body).not.toContain('data-session-surface="desktop"');
    expect(body).toContain('aria-setsize="5000"');
    expect(body).toContain('data-session-list-gap="0"');
    expect(body).toContain('data-session-list-padding="0"');
    // The reserved mobile geometry shared with the design system (sessionSummaryRowHeight /
    // sessionSummaryCardHeight); the browser suite pins the measured pixel values.
    expect(body).toContain('data-session-row-height="228"');
    expect(body).toContain('data-session-card-height="220"');
    expect(body).toContain('[&amp;_>_button]:min-h_44px');
    expect(body).toContain('[&amp;_>_button]:min-w_44px');
    expect(body).toContain('data-session-row-id');
    expect(body).toContain('data-depth="0"');
    expect(body).toContain('data-session-paging-sentinel="mobile"');
    expect(body).toContain('tabindex="0"');
    expect(body).toContain('aria-label="Inspect session: Synthetic session 1"');
    expect(body).toContain('title="Filter by project synthetic-project"');
    expect(body).toContain('title="Filter by model gpt-5.4"');
    expect(body).toContain('title="Expand campaign"');
    expect(body.match(/title="Expand campaign"/g)?.length ?? 0).toBe(2);
    expect(body).not.toContain('root-session time');
    expect(body).toContain(
      'Campaign time uses the root session only. Sum of recorded Codex task-open spans. This includes time waiting for tools and subagents; it is not model runtime.',
    );
    expect(body.match(/data-session-row-id/g)?.length ?? 0).toBeLessThan(24);
  });

  test('inherits the campaign root title on generic children in both surfaces, and nowhere else', () => {
    const desktop = render(fixture, { props: { childTitleSource: 'agent-role', expanded: true } }).body;
    expect(desktop).toMatch(INHERITED_TITLE_PATTERN);
    // Only the one generic child inherits; the 5,000 top-level rows never do.
    expect(desktop.match(/data-session-inherited-title/g)?.length ?? 0).toBe(1);
    expect(desktop).toContain('data-depth="1"');

    const mobile = render(fixture, { props: { childTitleSource: 'agent-role', expanded: true, mode: 'mobile' } }).body;
    expect(mobile).toContain('data-session-surface="mobile"');
    expect(mobile).toMatch(INHERITED_TITLE_PATTERN);
    expect(mobile.match(/data-session-inherited-title/g)?.length ?? 0).toBe(1);
    // The card button's explicit accessible name overrides its text, so the
    // inheritance has to be spoken there too.
    expect(mobile).toContain(
      'aria-label="Inspect session: Synthetic session 2, title inherited from the campaign root session Synthetic session 1"',
    );

    const declared = render(fixture, { props: { childTitleSource: 'ai', expanded: true } }).body;
    expect(declared).not.toContain('data-session-inherited-title');
    const collapsed = render(fixture, { props: { childTitleSource: 'agent-role' } }).body;
    expect(collapsed).not.toContain('data-session-inherited-title');
  });

  test('renders unavailable mobile hints and expanded aria set size from the full row model', () => {
    const unavailable = render(fixture, { props: { mode: 'mobile', unavailable: true } }).body;
    expect(unavailable).toContain('title="Session found in prompt history; detailed local token counters are missing"');
    const expanded = render(fixture, { props: { expanded: true, mode: 'mobile' } }).body;
    expect(expanded).toContain('aria-setsize="5001"');
    expect(expanded).toContain('data-depth="1"');
    expect(expanded).toContain('title="Collapse campaign"');
  });

  test('collapses identical metric provenance into one marker per row in the Tokens preset', () => {
    const tokensBody = render(fixture, { props: { preset: 'tokens' } }).body;
    expect(
      tokensBody.match(
        // One marker names both facts; the shared one, with the columns it applies to, is its popover content.
        /aria-label="Derived title, Partial session"/g,
      )?.length ?? 0,
    ).toBe(1);
    expect(tokensBody.match(/data-provenance-shared="partial-session"/g)?.length ?? 0).toBe(4);
    expect(campaignRowMarkup(tokensBody).match(/data-part="trigger"/g)?.length ?? 0).toBe(1);

    const workBody = render(fixture, { props: { preset: 'work' } }).body;
    expect(campaignRowMarkup(workBody)).not.toContain('data-provenance-shared');
    expect(campaignRowMarkup(workBody).match(/data-part="trigger"/g)?.length ?? 0).toBe(2);
  });
});
