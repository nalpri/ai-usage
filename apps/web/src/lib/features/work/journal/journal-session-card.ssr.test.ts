import { afterAll, describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import type { WorkJournalSessionOutput } from '@ai-usage/web-contract/work';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import type { Component } from 'svelte';
import { createServer } from 'vite';

const server = await createServer({
  appType: 'custom',
  configFile: false,
  optimizeDeps: { exclude: ['svelte'], noDiscovery: true },
  plugins: [svelte()],
  resolve: { conditions: ['svelte'], dedupe: ['svelte'] },
  root: fileURLToPath(new URL('../../../../../../../', import.meta.url)),
  server: { hmr: false, middlewareMode: true, watch: null, ws: false },
  ssr: { noExternal: true },
});
afterAll(() => server.close());

const loaded: unknown = await server.ssrLoadModule(
  '/apps/web/src/lib/features/work/journal/journal-session-card.svelte',
);
if (!(typeof loaded === 'object' && loaded !== null && 'default' in loaded && typeof loaded.default === 'function')) {
  throw new Error('Missing the session card component');
}
const Card = loaded.default as Component;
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

const AT = '2026-12-11T12:00:00.000Z';
const volume = {
  apiValue: { knownCost: 12.5, state: 'measured', unpricedFreshTokens: 0 },
  calls: 42,
  tokens: { cacheRead: 2_400_000, cacheWrite: 180_000, input: 900, output: 31_000 },
} as const;

const card = (overrides: Partial<WorkJournalSessionOutput> = {}): WorkJournalSessionOutput => ({
  branches: [
    {
      directory: '/home/operator/src/ai-usage',
      firstSeenAt: '2026-12-09T08:00:00.000Z',
      lastSeenAt: '2026-12-11T11:00:00.000Z',
      name: 'port-the-journal',
      peerCount: 3,
      peers: [
        { harness: 'Codex', rowId: 'row-2', startedAt: '2026-12-10T09:30:00.000Z', title: 'Review the journal' },
        { harness: 'Claude Code', rowId: null, startedAt: null, title: null },
      ],
      pullRequests: [
        {
          checks: 'failure',
          draft: true,
          number: 12,
          observedAt: AT,
          repository: 'o/r',
          reviewDecision: null,
          state: 'open',
          tie: 'session',
          title: 'Port the journal',
          unresolvedReviewThreads: 2,
          url: 'https://github.com/o/r/pull/12',
        },
      ],
      shared: false,
    },
    {
      directory: null,
      firstSeenAt: '2026-12-08T08:00:00.000Z',
      lastSeenAt: '2026-12-08T09:00:00.000Z',
      name: 'main',
      peerCount: 0,
      peers: [],
      pullRequests: [],
      shared: true,
    },
  ],
  branchesPartial: false,
  desktopRefused: 0,
  cliSessionId: 'abc-123',
  launched: [
    { cliSessionId: null, createdAt: '2026-12-10T10:00:00.000Z', lastActivityAt: null, title: 'Write the ADR' },
  ],
  launchedCount: 4,
  launchedFrom: { cliSessionId: null, createdAt: null, lastActivityAt: null, title: 'The campaign' },
  omittedBranches: 2,
  pullRequests: [
    {
      checks: null,
      draft: null,
      number: 7,
      observedAt: null,
      repository: 'o/r',
      reviewDecision: null,
      state: null,
      tie: 'session',
      title: null,
      unresolvedReviewThreads: null,
      url: null,
    },
  ],
  report: {
    endedAt: '2026-12-11T10:30:00.000Z',
    own: volume,
    rowId: 'row-1',
    startedAt: '2026-12-11T08:00:00.000Z',
    subAgents: {
      count: 3,
      measured: 3,
      volume: { ...volume, apiValue: { knownCost: 4.25, state: 'measured', unpricedFreshTokens: 0 } },
    },
    turns: 6,
  },
  reportGeneratedAt: AT,
  repository: 'o/r',
  ...overrides,
});

const html = (props: Record<string, unknown>): string =>
  render(Card, { props: { failure: null, onRetry: () => undefined, retrying: false, timeZone: 'UTC', ...props } })
    .body.replaceAll(/<!--[^>]*-->/g, '')
    .replaceAll(/\s+/g, ' ');

const SESSION_LINK = /<a[^>]*href="\/sessions\/row-1"[^>]*>Open this session in the report<\/a>/;
const PEER_LINK =
  /<a[^>]*href="\/sessions\/row-2"[^>]*>Review the journal<\/a>\s*<span[^>]*>Codex, 10 Dec, 09:30<\/span>/;
const PULL_REQUEST =
  /<a[^>]*href="https:\/\/github.com\/o\/r\/pull\/12"[^>]*>#12<span[^>]*>.*?<\/span><\/a>\s*<span[^>]*>draft, checks failing, 2 unresolved threads<\/span>\s*<span[^>]*>Port the journal<\/span>/;
const RETRY = /<button[^>]*type="button"[^>]*>\s*Retry\s*<\/button>/;

describe('Work Journal session card (server render)', () => {
  const whole = html({ card: card() });

  test('the volume is one figure at API prices, its tokens, calls, turns and span, with the session’s page', () => {
    expect(whole).toContain('>31,000<');
    expect(whole).toContain('output tokens');
    expect(whole).toContain('900 input, 2.4M cache read, 180k cache written');
    expect(whole).toContain('$12.50 at API prices, a measure of volume and not a bill');
    expect(whole).toContain('42 calls, 6 turns, over 2h 30m');
    expect(whole).toMatch(SESSION_LINK);
    expect(whole).toContain('3 sub-agents, 31,000 output tokens more, $4.25 at API prices');
  });

  test('each branch says when it was seen, where, its pull requests in words and the other sessions on it', () => {
    expect(whole).toContain('4 branches recorded in o/r');
    expect(whole).toContain('>port-the-journal<');
    expect(whole).toContain('>9 – 11 Dec<');
    expect(whole).toContain('/home/operator/src/ai-usage');
    expect(whole).toMatch(PULL_REQUEST);
    expect(whole).toContain('3 other sessions, the 2 most recent:');
    expect(whole).toMatch(PEER_LINK);
    expect(whole).toContain('Untitled session');
    expect(whole).toContain('shared branch');
    expect(whole).toContain('2 older branches not listed.');
  });

  test('a pull request that was never observed says so, without a link', () => {
    expect(whole).toContain('#7 <span');
    expect(whole).toContain('not observed on GitHub');
  });

  test('lineage: where it was launched from and what it launched, with a cut list said', () => {
    expect(whole).toContain('The campaign');
    expect(whole).toContain('4 sessions launched from this one, 1 listed:');
    expect(whole).not.toContain('could not be read by this version');
    expect(whole).toContain('Write the ADR');
    expect(whole).toContain('From the report generated');
  });

  test('a session the report has no row for keeps its branches and says its volume is not collected', () => {
    const uncollected = html({ card: card({ report: null }) });
    expect(uncollected).toContain('Not in the report yet: the engine has not collected this session’s usage.');
    expect(uncollected).toContain('>port-the-journal<');
    expect(uncollected).not.toMatch(SESSION_LINK);
  });

  test('a session the store knows nothing about says so instead of an empty card', () => {
    const absent = html({
      card: card({
        branches: [],
        launched: [],
        launchedCount: 0,
        launchedFrom: null,
        omittedBranches: 0,
        pullRequests: [],
        report: null,
        repository: null,
      }),
    });
    expect(absent).toContain('The report holds nothing about this session yet.');
    expect(absent).not.toContain('<dl');
  });

  test('a volume that covers only part of the sub-agents says how many', () => {
    const report = card().report;
    if (report === null) {
      throw new Error('The fixture card has a report.');
    }
    const cut = html({
      card: card({ report: { ...report, subAgents: { ...report.subAgents, count: 5200, measured: 4000 } } }),
    });
    expect(cut).toContain('5,200 sub-agents');
    expect(cut).toContain('Counted over the first 4,000 sub-agents only.');
    expect(whole).not.toContain('Counted over the first');
  });

  test('Desktop records this version refused are counted, with what may be missing', () => {
    expect(html({ card: card({ desktopRefused: 2 }) })).toContain(
      '2 Claude Desktop records of this session could not be read by this version',
    );
  });

  test('an incomplete branch record is said', () => {
    expect(html({ card: card({ branchesPartial: true }) })).toContain('the record is incomplete');
  });

  test('a pending read is announced; a failed one shows its message, its caveat and a Retry', () => {
    expect(html({ card: undefined })).toContain('Reading the report…');
    const failed = html({ card: undefined, failure: 'The session could not be read from the usage store.' });
    expect(failed).toContain(
      'The session could not be read from the usage store. This does not establish that the report holds nothing about the session.',
    );
    expect(failed).toMatch(RETRY);
    expect(failed).not.toContain('Reading the report…');
  });
});
