import { afterAll, describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import type { WorkJournalEntryWire, WorkJournalOutput } from '@ai-usage/web-contract/work';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import type { Component } from 'svelte';
import { createServer } from 'vite';
import { workJournalKey } from '../../../query/options/work-journal';
import type { WorkJournalPageData } from './work-journal-load';

const server = await createServer({
  appType: 'custom',
  configFile: false,
  optimizeDeps: { exclude: ['svelte'], noDiscovery: true },
  plugins: [svelte()],
  resolve: {
    alias: { '$app/env': fileURLToPath(new URL('../../sync/sync-ssr-environment.fixture.ts', import.meta.url)) },
    conditions: ['svelte'],
    dedupe: ['svelte'],
  },
  root: fileURLToPath(new URL('../../../../../../../', import.meta.url)),
  server: { hmr: false, middlewareMode: true, watch: null, ws: false },
  ssr: { noExternal: true },
});
afterAll(() => server.close());

const componentAt = async (file: string): Promise<Component> => {
  const module: unknown = await server.ssrLoadModule(file);
  if (!(typeof module === 'object' && module !== null && 'default' in module && typeof module.default === 'function')) {
    throw new Error(`Missing component ${file}`);
  }
  return module.default as Component;
};
const renderer: unknown = await server.ssrLoadModule('svelte/server');
if (
  !(typeof renderer === 'object' && renderer !== null && 'render' in renderer && typeof renderer.render === 'function')
) {
  throw new Error('Svelte server renderer unavailable');
}
const render = renderer.render as (
  component: Component,
  options: { props: Record<string, unknown> },
) => { body: string };
const [Page, WithQueryClient] = await Promise.all([
  componentAt('/apps/web/src/lib/features/work/journal/work-journal-page.svelte'),
  componentAt('/apps/web/src/lib/features/work/threads/work-query-client.fixture.svelte'),
]);

const GENERATED_AT = '2026-12-11T12:00:00.000Z';
const NOTHING_NOW = 'Nothing was written in the last three minutes.';
const HEADING_PATTERN = /<h1[^>]*>Journal<\/h1>/;
const BACK_LINK_PATTERN = /<a[^>]*href="\/work"[^>]*>.*Work<\/a>/;
const NOW_HEADING_PATTERN = /<h2[^>]*id="journal-now-heading"[^>]*>\s*<span[^>]*>Now<\/span>\s*<span[^>]*>1<\/span>/;
const RUNNING_PATTERN = /\brunning\b/i;
const OPEN_PULL_REQUEST_PATTERN =
  /<a[^>]*href="https:\/\/github.com\/o\/r\/pull\/42"[^>]*>#42<span[^>]*> \(pull request, opens in a new tab\)<\/span><\/a>\s*open/;
const MERGED_PULL_REQUEST_PATTERN =
  /<a[^>]*href="https:\/\/github.com\/o\/r\/pull\/40"[^>]*>#40<span[^>]*>.*?<\/a>\s*merged/;
const TODAY_PATTERN = /<h2[^>]*id="journal-day-2026-12-11"[^>]*>\s*<span[^>]*>Today<\/span>\s*<span[^>]*>1<\/span>/;
const YESTERDAY_PATTERN =
  /<h2[^>]*id="journal-day-2026-12-10"[^>]*>\s*<span[^>]*>Yesterday<\/span>\s*<span[^>]*>1<\/span>/;
const ENTRY_TIME_PATTERN = /<time[^>]*datetime="2026-12-11T09:05:00.000Z"[^>]*>09:05<\/time>/;
const NAMED_SPINE_PATTERN = /<span aria-hidden="true"[^>]*data-project-slot="[0-7]"[^>]*><\/span>/;
const PROJECT_FILTER_PATTERN =
  /<button[^>]*aria-pressed="false"[^>]*data-journal-project="nixos"[^>]*>.*?nixos\s*<span[^>]*>1<\/span>/;
const YOUR_MOVE_FILTER_PATTERN =
  /<button[^>]*aria-pressed="false"[^>]*data-journal-your-move-filter[^>]*>\s*Your move\s*<span[^>]*>1<\/span>/;
const FAILED_SOURCE_PATTERN =
  /<p[^>]*data-journal-source-failed="claude-terminal"[^>]*>Claude terminal: could not be read\. Listing Claude transcripts failed \(EACCES\)\.<\/p>/;
const READ_AT_PATTERN = /Read at <time[^>]*datetime="2026-12-11T12:00:00.000Z"[^>]*>12:00<\/time>/;
const COPY_RESUME_PATTERN = /<button[^>]*type="button"[^>]*>Copy resume command<\/button>/;

const entry = (overrides: Partial<WorkJournalEntryWire>): WorkJournalEntryWire => ({
  harness: 'claude',
  id: 'claude-desktop:one',
  lastWriteAt: GENERATED_AT,
  lastWriteSource: 'transcript',
  project: 'ai-usage',
  pullRequests: { merged: [], open: [], other: 0 },
  resume: null,
  status: null,
  subAgents: [],
  surface: 'desktop',
  title: 'Untitled',
  writtenNow: false,
  ...overrides,
});

const journal = (overrides: Partial<WorkJournalOutput> = {}): WorkJournalOutput => ({
  entries: [
    entry({
      id: 'claude-desktop:live',
      lastWriteAt: '2026-12-11T11:59:20.000Z',
      pullRequests: {
        merged: [
          { number: 40, url: 'https://github.com/o/r/pull/40' },
          { number: 41, url: null },
        ],
        open: [{ number: 42, url: 'https://github.com/o/r/pull/42' }],
        other: 0,
      },
      resume: {
        cliSessionId: 'cli-live',
        command: "cd '/home/operator/src/ai-usage' && claude --resume cli-live",
        directory: '/home/operator/src/ai-usage',
      },
      status: { kind: 'your-move', text: 'Approve the merge' },
      subAgents: [{ agentType: 'implementer', description: 'Write the reader', writtenAt: '2026-12-11T11:59:50.000Z' }],
      title: 'Port the journal',
      writtenNow: true,
    }),
    entry({
      id: 'claude-terminal:today',
      lastWriteAt: '2026-12-11T09:05:00.000Z',
      project: 'nixos',
      status: { kind: 'detail', text: 'Flake rebuilt.' },
      surface: 'terminal',
      title: 'Rebuild the flake',
    }),
    entry({
      id: 'claude-desktop:yesterday',
      lastWriteAt: '2026-12-10T18:30:00.000Z',
      project: null,
      title: 'Old review',
    }),
  ],
  generatedAt: GENERATED_AT,
  nowWindowSeconds: 180,
  omittedEntries: 0,
  sources: [
    {
      filesRead: 9,
      key: 'claude-desktop',
      label: 'Claude Desktop',
      outcome: 'read',
      sessions: 2,
      skipped: [{ count: 1, reason: 'invalid-json' }],
      windowDays: 14,
    },
    {
      key: 'claude-terminal',
      label: 'Claude terminal',
      message: 'Listing Claude transcripts failed (EACCES).',
      outcome: 'failed',
    },
    { key: 'codex', label: 'Codex', message: 'Not read in this version of the Journal.', outcome: 'not-read' },
  ],
  windowDays: 14,
  workers: [entry({ id: 'claude-terminal:worker', title: 'You are a worker', surface: 'terminal' })],
  ...overrides,
});

const emptyPageData = (failure: string | null = null): WorkJournalPageData => ({
  failure,
  queryState: { dehydratedState: { mutations: [], queries: [] } },
});

const html = (data: WorkJournalPageData, seeded: WorkJournalOutput | null): string =>
  render(WithQueryClient, {
    props: {
      props: { data },
      seed: seeded === null ? undefined : { data: seeded, key: workJournalKey() },
      view: Page,
    },
  })
    .body.replaceAll(/<!--[^>]*-->/g, '')
    .replaceAll(/\s+/g, ' ');

describe('Work Journal page (server render)', () => {
  const page = html(emptyPageData(), journal());

  test('heads the page and links back to Work', () => {
    expect(page).toMatch(HEADING_PATTERN);
    expect(page).toMatch(BACK_LINK_PATTERN);
  });

  test('Now holds the session written inside the window, with a calm age, its status and its sub-agents', () => {
    expect(page).toMatch(NOW_HEADING_PATTERN);
    expect(page).toContain('Port the journal');
    expect(page).toContain('>just now<');
    expect(page).not.toMatch(RUNNING_PATTERN);
    expect(page).toContain('<strong>Your move:</strong> Approve the merge');
    expect(page).toContain('1 sub-agent wrote in the last 3 min: Write the reader');
    expect(page).toContain('1 open, 2 merged');
  });

  test('a row opens on its pull requests, its sub-agents and the command that resumes it', () => {
    expect(page).toMatch(OPEN_PULL_REQUEST_PATTERN);
    expect(page).toMatch(MERGED_PULL_REQUEST_PATTERN);
    expect(page).toContain('#41 merged');
    expect(page).toContain('Write the reader (implementer)');
    expect(page).toContain("cd '/home/operator/src/ai-usage' &amp;&amp; claude --resume cli-live");
    expect(page).toMatch(COPY_RESUME_PATTERN);
    expect(page).toContain('Copy directory');
  });

  test('a session whose CLI session is unknown says there is no command to resume it', () => {
    expect(page).toContain('No CLI session is known for this session, so there is no command to resume it.');
  });

  test('the rest is grouped by day with 24-hour times as text', () => {
    expect(page).toMatch(TODAY_PATTERN);
    expect(page).toMatch(YESTERDAY_PATTERN);
    expect(page).toMatch(ENTRY_TIME_PATTERN);
    expect(page).toContain('Flake rebuilt.');
  });

  test('a project is a coloured mark with its name written beside it; a session without one says so', () => {
    expect(page).toMatch(NAMED_SPINE_PATTERN);
    expect(page).toContain('>nixos<');
    expect(page).toContain('No project');
    expect(page).toContain('data-project-slot="none"');
  });

  test('the toolbar offers a search, one filter per project and the sessions waiting on the operator', () => {
    expect(page).toContain('aria-label="Search sessions"');
    expect(page).toMatch(PROJECT_FILTER_PATTERN);
    expect(page).toMatch(YOUR_MOVE_FILTER_PATTERN);
    expect(page).toContain('3 sessions in the last 14 days.');
    expect(page).toMatch(READ_AT_PATTERN);
  });

  test('each source states its own provenance; a failed source is also said above the list', () => {
    expect(page).toContain('Claude Desktop: 9 session files read, 2 in the last 14 days (1 not valid JSON)');
    expect(page).toContain('Codex: not read. Not read in this version of the Journal.');
    expect(page).toMatch(FAILED_SOURCE_PATTERN);
    expect(page.indexOf('data-journal-source-failed')).toBeLessThan(page.indexOf('journal-now-heading'));
  });

  test('workers launched by other sessions are folded at the bottom with their count', () => {
    expect(page).toContain('<summary>Workers launched by other sessions (1)</summary>');
    expect(page.indexOf('Workers launched')).toBeGreaterThan(page.indexOf('Yesterday'));
  });

  test('an empty Journal says nothing was written', () => {
    expect(html(emptyPageData(), journal({ entries: [], workers: [] }))).toContain(NOTHING_NOW);
  });

  test('a failed document read shows its message and a Retry instead of an empty Journal', () => {
    const failed = html(emptyPageData('The Work Journal could not be read.'), null);
    expect(failed).toContain('The Work Journal could not be read. This does not establish that nothing was written.');
    expect(failed).not.toContain(NOTHING_NOW);
  });

  test('sessions beyond the bound are counted without calling them older', () => {
    const bounded = html(emptyPageData(), journal({ omittedEntries: 4 }));
    expect(bounded).toContain('4 more sessions are beyond the Journal’s bound.');
    expect(bounded).not.toContain('older sessions');
  });

  test('two open pull requests with one number in different repositories both render', () => {
    const twin = html(
      emptyPageData(),
      journal({
        entries: [
          entry({
            id: 'claude-desktop:twin',
            pullRequests: {
              merged: [],
              open: [
                { number: 7, url: 'https://github.com/o/first/pull/7' },
                { number: 7, url: 'https://github.com/o/second/pull/7' },
                { number: 8, url: null },
                { number: 8, url: null },
              ],
              other: 0,
            },
            title: 'Twin pull requests',
            writtenNow: true,
          }),
        ],
      }),
    );
    expect(twin).toContain('href="https://github.com/o/first/pull/7"');
    expect(twin).toContain('href="https://github.com/o/second/pull/7"');
    expect(twin.split('#8 open').length - 1).toBe(2);
  });
});
