import { afterAll, describe, expect, it } from 'bun:test';
import { fileURLToPath } from 'node:url';
import type { SyncFleet } from '@ai-usage/web-contract/sync';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import type { Component } from 'svelte';
import { createServer } from 'vite';
import { createWebRpcClient } from '../../rpc/client';
import { MANUAL_TRANSFER_EXPORT_ACTION } from './manual-transfer-contract';
import { deferredSyncPageData, loadSyncPageData } from './sync-load';

interface SvelteServerModule {
  render: (component: Component, options?: { props?: Record<string, unknown> }) => { body: string };
}

const componentFrom = (loaded: unknown, label: string): Component => {
  if (typeof loaded !== 'object' || loaded === null || !('default' in loaded) || typeof loaded.default !== 'function') {
    throw new Error(`${label} did not expose a Svelte component.`);
  }
  return loaded.default as Component;
};

const rendererFrom = (loaded: unknown): SvelteServerModule => {
  if (typeof loaded !== 'object' || loaded === null || !('render' in loaded) || typeof loaded.render !== 'function') {
    throw new Error('svelte/server did not expose render.');
  }
  return loaded as SvelteServerModule;
};

// The fleet counts stored rows, not the report's reportable sessions, so the single fleet
// representation keeps saying so after the duplicate comparison surfaces are removed (U03/U27).
const STORED_SESSIONS_FACT_PATTERN = /<span[^>]*>\s*Stored sessions\s*<\/span>/u;
const BARE_SESSIONS_LABEL_PATTERN = /<(dt|span|th)[^>]*>\s*Sessions\s*<\/\1>/u;
// Panda class names carry `>` (`[&_>_summary]:…`), so a tag's attributes are matched quote-aware.
const STALE_GUIDANCE_PATTERN =
  /<details\b(?:[^>"]|"[^"]*")*\bdata-stale-machine-guidance\b(?:[^>"]|"[^"]*")*>[\s\S]*?<\/details>/gu;
const REGEXP_SPECIAL_CHARACTERS = /[.*+?^${}()|[\]\\]/g;
// SSR may wrap an expression's text in hydration comments, so only whitespace and comments may
// surround the label for the button text to count as exactly that label.
const buttonWithTextPattern = (label: string): RegExp =>
  new RegExp(
    `<button\\b(?:[^>"]|"[^"]*")*>(?:\\s|<!--[^>]*-->)*${label.replace(REGEXP_SPECIAL_CHARACTERS, '\\$&')}(?:\\s|<!--[^>]*-->)*</button>`,
    'u',
  );
const MANUAL_TRANSFER_EXPORT_DISABLED_PATTERN = new RegExp(
  `<button\\b(?:[^>"]|"[^"]*")*\\sdisabled(?:[^>"]|"[^"]*")*>(?:\\s|<!--[^>]*-->)*${MANUAL_TRANSFER_EXPORT_ACTION}`,
  'u',
);
const SYNC_ENGINE_NOTICE_PATTERN =
  /<div[^>]*data-sync-engine-notice[^>]*>\s*<div[^>]*>\s*<p aria-live="polite"[^>]*role="status"[^>]*><\/p>\s*<p[^>]*role="alert"[^>]*><\/p>/u;
const MANUAL_TRANSFER_NOTICE_PATTERN =
  /Export usage as a file or import a file from another machine\.<\/div>\s*<\/div>\s*<div[^>]*data-notice="inline"[^>]*>\s*<div[^>]*>\s*<p aria-live="polite"[^>]*role="status"[^>]*><\/p>\s*<p[^>]*role="alert"[^>]*><\/p>/u;

const fleet: SyncFleet = {
  currentMachine: { id: 'machine-a', label: 'Laptop' },
  machines: [
    {
      hasLocalObservedRows: true,
      hasPortableRows: true,
      id: 'machine-a',
      label: 'Laptop',
      lastSeenAt: '2026-08-03T08:00:00.000Z',
      newestSessionAt: '2026-08-03T07:00:00.000Z',
      sessionCount: 7,
    },
  ],
  omittedMachines: 0,
  skipped: 0,
};

const repositoryDirectory = fileURLToPath(new URL('../../../../../../', import.meta.url));
const environmentFixture = fileURLToPath(new URL('./sync-ssr-environment.fixture.ts', import.meta.url));
const viteServer = await createServer({
  appType: 'custom',
  configFile: false,
  optimizeDeps: { exclude: ['svelte'], noDiscovery: true },
  plugins: [...svelte()],
  resolve: { alias: { '$app/env': environmentFixture }, conditions: ['svelte'], dedupe: ['svelte'] },
  root: repositoryDirectory,
  server: { hmr: false, middlewareMode: true, watch: null, ws: false },
  ssr: { noExternal: true },
});
const closeViteServer = (): Promise<void> => viteServer.close();
afterAll(closeViteServer);
const [rootModule, progressModule, labelEditorModule, serverModule] = await Promise.all([
  viteServer.ssrLoadModule('/apps/web/src/lib/features/sync/sync-root.fixture.svelte'),
  viteServer.ssrLoadModule('/apps/web/src/lib/features/sync/manual-transfer-progress.svelte'),
  viteServer.ssrLoadModule('/apps/web/src/lib/features/sync/machine-label-editor.svelte'),
  viteServer.ssrLoadModule('svelte/server'),
]);
const syncRoot = componentFrom(rootModule, 'Sync root fixture');
const transferProgress = componentFrom(progressModule, 'Manual transfer progress');
const machineLabelEditor = componentFrom(labelEditorModule, 'Machine label editor');
const { render } = rendererFrom(serverModule);

const loadFleetPageData = (onFleetRead: () => void = () => undefined) =>
  loadSyncPageData(
    {
      rpc: createWebRpcClient({
        fetch: () => Promise.reject(new Error('Injected Sync fixture owns this acquisition.')),
        url: 'http://sync.invalid/rpc',
      }),
    },
    {
      createClient: () => ({
        fleet: () => {
          onFleetRead();
          return Promise.resolve(fleet);
        },
      }),
      now: () => Date.parse('2026-08-03T09:00:00.000Z'),
    },
  );

describe('Sync rendered SSR parity', () => {
  it('renders meaningful SyncRoot fleet HTML from the awaited dehydrated query without a second acquisition', async () => {
    let fleetCalls = 0;
    const data = await loadFleetPageData(() => {
      fleetCalls += 1;
    });

    const { body } = render(syncRoot, { props: { data } });
    expect(fleetCalls).toBe(1);
    expect(body).toContain('data-route-shell="sync"');
    expect(body).toContain('<h1');
    expect(body).toContain('Sync');
    expect(body).toContain('Laptop');
    expect(body).toContain('7');
    expect(body).toMatch(STORED_SESSIONS_FACT_PATTERN);
    // One machine has nothing to share the fleet with: the fact is omitted, not printed as 100%.
    expect(body).not.toContain('Fleet share');
    expect(body).not.toContain('Machine contributions');
    expect(body).not.toContain('Machine contribution summaries');
    expect(body).not.toContain('<table');
    expect(body.match(/data-machine-fleet-share/g)).toBeNull();
    expect(body).not.toMatch(BARE_SESSIONS_LABEL_PATTERN);
    expect(body).toContain('Manual transfer');
    // The Cursor export is a second, separately labelled action next to the merge drop zone.
    expect(body).toContain('Drop a merge file here or choose a file');
    expect(body).toContain('Cursor usage export');
    expect(body).toContain('Import a Cursor usage CSV');
    expect(body).toContain('accept=".csv,text/csv"');
    expect(body).not.toContain('Loading machine fleet');
  });

  it('points a stale peer at the export action that writes a merge file, not at a CLI snapshot', async () => {
    const staleFleet: SyncFleet = {
      ...fleet,
      machines: [
        // The current machine is stale too: exporting it and importing the file here would be a
        // self-merge, so only the peer may be told to transfer a merge file.
        {
          hasLocalObservedRows: true,
          hasPortableRows: true,
          id: 'machine-a',
          label: 'Laptop',
          lastSeenAt: '2026-05-01T08:00:00.000Z',
          newestSessionAt: '2026-05-01T07:00:00.000Z',
          sessionCount: 7,
        },
        {
          hasLocalObservedRows: false,
          hasPortableRows: true,
          id: 'machine-b',
          label: 'Peer Desk',
          lastSeenAt: '2026-06-01T08:00:00.000Z',
          newestSessionAt: '2026-06-01T07:00:00.000Z',
          sessionCount: 3,
        },
      ],
    };
    const data = await loadSyncPageData(
      {
        rpc: createWebRpcClient({
          fetch: () => Promise.reject(new Error('Injected Sync fixture owns this acquisition.')),
          url: 'http://sync.invalid/rpc',
        }),
      },
      {
        createClient: () => ({ fleet: () => Promise.resolve(staleFleet) }),
        now: () => Date.parse('2026-08-03T09:00:00.000Z'),
      },
    );

    const { body } = render(syncRoot, { props: { data } });
    const guidance = body.match(STALE_GUIDANCE_PATTERN) ?? [];
    expect(body).toContain('Needs collection');
    expect(guidance).toHaveLength(2);
    const peerGuidance = guidance.find((block) => block.includes('aria-label="Collection guidance for Peer Desk"'));
    const currentGuidance = guidance.find((block) => block.includes('aria-label="Collection guidance for Laptop"'));
    expect(peerGuidance).toContain(MANUAL_TRANSFER_EXPORT_ACTION);
    expect(peerGuidance).not.toContain('snapshot --out');
    // The current machine is collected locally: its own export imported here would be a self-merge.
    expect(currentGuidance).toContain('Run all enabled');
    expect(currentGuidance).not.toContain(MANUAL_TRANSFER_EXPORT_ACTION);
    expect(currentGuidance).not.toContain('snapshot --out');
    // The guidance names an action this page actually offers.
    expect(body).toMatch(buttonWithTextPattern(MANUAL_TRANSFER_EXPORT_ACTION));
  });

  it('keeps the engine-availability notice mounted, empty, while the fleet is not loaded', () => {
    // A live region inserted together with its text is announced unreliably, so the notice's live
    // containers must already be on the page before the fleet arrives and the message can show.
    const { body } = render(syncRoot, { props: { data: deferredSyncPageData(() => 0) } });
    expect(body).not.toContain('Laptop');
    expect(body).toMatch(SYNC_ENGINE_NOTICE_PATTERN);
  });

  it('keeps the manual-transfer notice mounted, empty, before any export or import reports', async () => {
    // Same rule for the transfer result: its live containers sit under the panel header before
    // an export, a preview or an import writes into them.
    const { body } = render(syncRoot, { props: { data: await loadFleetPageData() } });
    expect(body).toMatch(MANUAL_TRANSFER_NOTICE_PATTERN);
  });

  it('says why no file can be imported where the server takes none in, and exports one all the same', async () => {
    const reason = 'This server does not import files yet.';
    const { body } = render(syncRoot, {
      props: { data: { ...(await loadFleetPageData()), importUnavailable: reason } },
    });
    expect(body).toContain(reason);
    expect(body).toMatch(buttonWithTextPattern(MANUAL_TRANSFER_EXPORT_ACTION));
    expect(body).not.toMatch(MANUAL_TRANSFER_EXPORT_DISABLED_PATTERN);
    const current = render(syncRoot, { props: { data: await loadFleetPageData() } }).body;
    expect(current).not.toContain(reason);
  });

  it('renders accessible byte progress and processing elapsed time', () => {
    const uploading = render(transferProgress, {
      props: {
        now: 12_000,
        operation: 'preview',
        progress: { fileName: 'peer.json', fileSize: 100, loaded: 25, phase: 'uploading', total: 100 },
      },
    }).body;
    expect(uploading).not.toContain('<progress');
    expect(uploading).toContain('role="progressbar"');
    expect(uploading).toContain('aria-label="Manual import upload progress"');
    expect(uploading).toContain('aria-valuenow="25"');
    expect(uploading).toContain('style="width: 25%;"');
    expect(uploading).toContain('Uploading 25 B / 100 B');
    expect(uploading).toContain('>25%</span>');

    const processing = render(transferProgress, {
      props: {
        now: 12_000,
        operation: 'confirm',
        progress: { fileName: 'peer.json', fileSize: 100, phase: 'processing', startedAt: 7000 },
      },
    }).body;
    expect(processing).not.toContain('<progress');
    expect(processing).toContain('role="progressbar"');
    expect(processing).toContain('aria-label="Manual import processing"');
    expect(processing).not.toContain('aria-valuenow');
    expect(processing).toContain('Merging into the local database…');
    expect(processing).toContain('>5s</span>');
    expect(processing).toContain('Large files take a moment while each usage row is written and deduplicated.');

    const previewing = render(transferProgress, {
      props: {
        now: 12_000,
        operation: 'preview',
        progress: { fileName: 'peer.json', fileSize: 100, phase: 'processing', startedAt: 7000 },
      },
    }).body;
    expect(previewing).not.toContain('Merging into the local database…');
    expect(previewing).not.toContain('each usage row is written');
    expect(previewing).toContain('Checking the file against your usage…');
    expect(previewing).toContain('Nothing is written until you confirm.');

    // A Cursor import neither merges nor previews; claiming either would misdescribe what it does.
    const importingCursor = render(transferProgress, {
      props: {
        now: 12_000,
        operation: 'cursor',
        progress: { fileName: 'usage-events.csv', fileSize: 100, phase: 'processing', startedAt: 7000 },
      },
    }).body;
    expect(importingCursor).not.toContain('Merging into the local database…');
    expect(importingCursor).not.toContain('Checking the file against your usage…');
    expect(importingCursor).toContain('Copying into local Cursor exports…');
    expect(importingCursor).toContain('Collection reads it afterwards.');
  });

  it('prints upload sizes in the app notation, a whole size without a trailing .0', () => {
    const uploading = render(transferProgress, {
      props: {
        now: 12_000,
        operation: 'preview',
        progress: {
          fileName: 'peer.json',
          fileSize: 2 * 1024 ** 2,
          loaded: 1536,
          phase: 'uploading',
          total: 2 * 1024 ** 2,
        },
      },
    }).body;
    expect(uploading).toContain('peer.json · 2 MB');
    expect(uploading).toContain('Uploading 1.5 KB / 2 MB');
  });

  it('offers the rename affordance only for the machine the engine command can label', () => {
    const rename = (label: string): Promise<string | null> => Promise.resolve(label);
    const editable = render(machineLabelEditor, { props: { editable: true, label: 'Laptop', onRename: rename } }).body;
    expect(editable).toContain('data-machine-label-editor="view"');
    expect(editable).toContain('Laptop');
    expect(editable).toContain('Rename');

    // Peer labels travel with their merge bundles, so a peer row must not offer a local rename.
    const peer = render(machineLabelEditor, {
      props: { editable: false, label: 'Peer MacBook', onRename: rename },
    }).body;
    expect(peer).toContain('data-machine-label-editor="view"');
    expect(peer).toContain('Peer MacBook');
    expect(peer).not.toContain('Rename');
  });
});
