import { afterAll, describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { provenanceMarkerClass } from '@ai-usage/design-system/svelte';
import { parseCanonicalInstant } from '@ai-usage/report-core/canonical-instant';
import { readWorkThread } from '@ai-usage/report-core/work-thread-situation';
import type {
  WorkThreadAssembledRow,
  WorkThreadMark,
  WorkThreadRow,
  WorkThreadSourceStatus,
} from '@ai-usage/report-core/work-thread-view';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { type Component, createRawSnippet } from 'svelte';
import { createServer } from 'vite';
import {
  createSyntheticWorkThreadStore,
  WORK_THREADS_FIXTURE_IDS,
} from '../../../../../e2e/fixtures/work-threads-e2e-fixture.server';
import { threadListQuery } from '../work-thread-model';
import { buildSessionCascade } from './work-session-cascade';

const PROJECT_TAG_PATTERN = /class="wt-project-tag[^"]*" title="acmecorp\/Meridian">Meridian</;
const SOURCE_CAPTION_PATTERN = /GitHub · [A-Z][a-z]{2} \d/;
// Lane glyphs are hidden from assistive technology (the day button names them); legend glyphs are not.
const DAY_MILESTONE_PATTERN = /aria-hidden="true" class="wt-mark wt-milestone" data-milestone="([^"]+)"/g;
const DAY_EVENT_DOT_PATTERN = /class="wt-mark wt-event-mark"/;

const SUMMARY_CONTENT = /<summary[^>]*>(.*?)<\/summary>/;
const FAILING_CHECKS_HEADING = /<h2(?:\s[^>]*)?>Fix checks on #1487<\/h2>/;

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

const component = async (name: string): Promise<Component> => {
  const module: unknown = await server.ssrLoadModule(`/apps/web/src/lib/features/work/${name}.svelte`);
  if (!(typeof module === 'object' && module !== null && 'default' in module && typeof module.default === 'function')) {
    throw new Error(`Missing ${name} component`);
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
const [List, Detail, Episode, Markers, Sources, Cascade] = await Promise.all(
  [
    'threads/work-thread-list',
    'threads/work-thread-detail',
    'threads/work-thread-episode',
    'threads/work-thread-markers',
    'work-thread-sources',
    'threads/work-session-cascade',
  ].map(component),
);
if (!(List && Detail && Episode && Markers && Sources && Cascade)) {
  throw new Error('Incomplete components');
}
// The Work forms send commands as Query mutations: every view renders with a QueryClient in context.
const WithQueryClient = await component('threads/work-query-client.fixture');
const html = (view: Component, props: Record<string, unknown>) =>
  render(WithQueryClient, { props: { props, view } })
    .body.replaceAll(/<!--[^>]*-->/g, '')
    .replaceAll(/\s+/g, ' ');
const noop = (): void => undefined;
const forbiddenCommand = (): Promise<never> => Promise.reject(new Error('SSR must never mutate tasks'));
const store = createSyntheticWorkThreadStore();
const query = threadListQuery(new URLSearchParams());
const list = await store.readList(query);
const detail = async (id: string) => {
  const data = await store.readDetail(id);
  if (!data) {
    throw new Error(`Missing task ${id}`);
  }
  return data;
};
const payments = await detail(WORK_THREADS_FIXTURE_IDS.payments);
/**
 * A row as production serves it on a page with these sources and this time: a test that changes a
 * row, or the sources of its page, reads it again.
 */
const served = (
  row: WorkThreadAssembledRow,
  sources: readonly WorkThreadSourceStatus[] = list.sources,
  now: string = list.generatedAt,
): WorkThreadRow => ({ ...row, reading: readWorkThread(row, sources, now) });
const analysis = await detail(WORK_THREADS_FIXTURE_IDS.analysis);
// The journal is the layout these tests were written for; the cascade has its own block below.
const baseDetailProps = {
  timeZone: 'Europe/Paris',
  backHref: '/work?project=Example+shop',
  historyLayout: 'journal',
  onHistoryLayout: noop,
  onBack: noop,
  onCommand: forbiddenCommand,
  onPickerOpen: noop,
  onMoreSessions: noop,
};

describe('work thread SSR presentation', () => {
  test('availability is collapsed below the filters and keeps diagnostics out of its summary', () => {
    const sources: WorkThreadSourceStatus[] = [
      { source: 'github', state: 'failed', message: 'Private diagnostic detail', lastRunAt: list.generatedAt },
      {
        source: 'sessions',
        state: 'truncated',
        message: 'Partial linked-session evidence',
        lastRunAt: list.generatedAt,
      },
    ];
    const body = html(List, {
      dataset: { ...list, sources },
      rows: list.rows.map((row) => served(row, sources)),
      query,
      timeZone: 'UTC',
      href: () => '/work',
      onOpen: noop,
      onFilter: noop,
      onMore: noop,
    });
    expect(body).toContain('aria-label="Source availability"');
    expect(body.indexOf('Source availability')).toBeGreaterThan(body.indexOf('work-task-search'));
    const summary = body.match(SUMMARY_CONTENT)?.[1];
    expect(summary).toContain('GitHub');
    expect(summary).not.toContain('truncated');
    expect(summary).not.toContain('Private diagnostic detail');
    expect(body).not.toContain('<details open');
    expect(body).toContain('Private diagnostic detail');
    const healthy = [{ source: 'github', state: 'ok', lastRunAt: list.generatedAt, message: null }];
    expect(html(Sources, { sources: healthy, now: list.generatedAt, timeZone: 'UTC' })).toBe('');
    const partial = html(Sources, { sources: [sources[1]], now: list.generatedAt, timeZone: 'UTC' });
    expect(partial.match(SUMMARY_CONTENT)?.[1]?.trim()).toBe('<span>Source details</span>');
  });
  test('the task source line keeps relevant unread evidence while the list retains global source failures', async () => {
    const sources: readonly WorkThreadSourceStatus[] = [
      { source: 'github', state: 'unauthenticated', message: 'Relevant GitHub diagnostic', lastRunAt: null },
      { source: 'jira', state: 'disabled', message: 'Unrelated Jira diagnostic', lastRunAt: null },
      { source: 'checkouts', state: 'failed', message: 'Unrelated checkout diagnostic', lastRunAt: null },
      { source: 'sessions', state: 'truncated', message: 'Partial session diagnostic', lastRunAt: null },
    ];
    const prOnly = await detail(WORK_THREADS_FIXTURE_IDS.review);
    const row = served(
      { ...prOnly.row, markers: { local: [], jiraIssues: [], pullRequests: [] } },
      sources,
      prOnly.generatedAt,
    );
    const prBody = html(Detail, { ...baseDetailProps, data: { ...prOnly, row, sources } });
    expect(prBody.match(SUMMARY_CONTENT)?.[1]).toContain('GitHub sign-in required');
    expect(prBody).toContain('Relevant GitHub diagnostic');
    expect(prBody).toContain('No successful PR observation available.');
    expect(prBody).not.toContain('Unrelated Jira diagnostic');
    expect(prBody).not.toContain('Unrelated checkout diagnostic');
    expect(prBody).not.toContain('Partial session diagnostic');
    const analysisBody = html(Detail, {
      ...baseDetailProps,
      data: { ...analysis, row: served(analysis.row, sources, analysis.generatedAt), sources },
    });
    expect(analysisBody.match(SUMMARY_CONTENT)?.[1]).toContain('Source details');
    expect(analysisBody).toContain('Partial session diagnostic');
    expect(analysisBody).not.toContain('Relevant GitHub diagnostic');
    expect(analysisBody).not.toContain('Unrelated Jira diagnostic');
    expect(analysisBody).not.toContain('Unrelated checkout diagnostic');
    const listBody = html(List, {
      dataset: { ...list, sources },
      rows: list.rows.map((listed) => served(listed, sources)),
      query,
      timeZone: 'UTC',
      href: () => '/work',
      onOpen: noop,
      onFilter: noop,
      onMore: noop,
    });
    expect(listBody.match(SUMMARY_CONTENT)?.[1]).toContain('Jira disabled');
    expect(listBody).toContain('Unrelated Jira diagnostic');
    expect(listBody).toContain('Unrelated checkout diagnostic');
  });
  test('task heading density adapts to long titles while retaining the complete task identity', async () => {
    const long = await detail(WORK_THREADS_FIXTURE_IDS.longTitle);
    expect(long.row.thread.title.length).toBeGreaterThan(90);
    const body = html(Detail, { ...baseDetailProps, data: long });
    expect(body).toContain('data-title-length="long"');
    expect(body).toContain(long.row.thread.title);
    expect(html(Detail, { ...baseDetailProps, data: analysis })).toContain('data-title-length="normal"');
  });
  test('week cells retain session chips and draw the day milestone with a fully named task link', () => {
    const title =
      'Improve the synthetic report with a sufficiently long task title that needs to wrap while remaining completely accessible';
    const source = { key: 'github.com/acme/app#67', label: 'PR #67' };
    const marks: WorkThreadMark[] = [
      {
        at: list.generatedAt,
        fact: null,
        harness: 'claude',
        kind: 'session',
        label: 'Compare approaches',
        source: null,
      },
      {
        at: list.generatedAt,
        fact: null,
        harness: 'codex',
        kind: 'session',
        label: 'Review the approach',
        source: null,
      },
      {
        at: list.generatedAt,
        fact: 'pull-request-opened',
        harness: null,
        kind: 'event',
        label: 'PR #67 opened',
        source,
      },
      {
        at: list.generatedAt,
        fact: 'pull-request-merged',
        harness: null,
        kind: 'event',
        label: 'PR #67 merged',
        source,
      },
      { at: list.generatedAt, fact: null, harness: null, kind: 'event', label: 'Waiting', source: null },
    ];
    const body = html(List, {
      dataset: list,
      rows: [served({ ...payments.row, thread: { ...payments.row.thread, title }, marks })],
      query,
      timeZone: 'UTC',
      href: () => '/work',
      onOpen: noop,
      onFilter: noop,
      onMore: noop,
    });
    expect(body).toContain(`aria-label="${title}"`);
    expect(body).toContain(`title="${title}"`);
    expect(body).toContain('2 sessions, PR #67 opened, PR #67 merged, 1 follow-up change. Show activity.');
    expect(body).toContain('wt-day-button');
    // One glyph per pull request and day: the merge outranks the opening, on the PR's own track.
    expect([...body.matchAll(DAY_MILESTONE_PATTERN)].map((match) => match[1])).toEqual(['pull-request-merged']);
    expect(body).toContain('>PR #67</span>');
    // The follow-up change rides on the session chip instead of taking a row of its own.
    expect(body).not.toMatch(DAY_EVENT_DOT_PATTERN);
    expect(body).toContain('class="wt-event-badge"');
    expect(body).toContain('>2');
  });
  test('a row leads with its short project and reaches back past the week, without source captions', () => {
    const old = new Date(Date.parse(list.generatedAt) - 40 * 86_400_000).toISOString();
    const row = served({
      ...payments.row,
      thread: { ...payments.row.thread, projectLabel: 'acmecorp/Meridian' },
      firstActivityAt: parseCanonicalInstant(old),
      marks: [
        {
          at: parseCanonicalInstant(old),
          fact: null,
          harness: 'codex',
          kind: 'session' as const,
          label: 'Old exploration',
          source: null,
        },
      ],
    });
    const body = html(List, {
      dataset: list,
      rows: [row],
      query,
      timeZone: 'UTC',
      href: () => '/work',
      onOpen: noop,
      onFilter: noop,
      onMore: noop,
    });
    expect(body).toMatch(PROJECT_TAG_PATTERN);
    expect(body).not.toContain('Updated');
    expect(body).not.toMatch(SOURCE_CAPTION_PATTERN);
    expect(body).toContain(': 1 session. Show activity.');
    expect(body).toContain('aria-label="Tasks and their activity timeline, scrolls back in time"');
    expect(body).toContain('>Today</span>');
  });
  test('discovered PR history uses source dates and hides automatic linking noise', async () => {
    const merged = await detail(WORK_THREADS_FIXTURE_IDS.mergedPr);
    const body = html(Detail, { ...baseDetailProps, timeZone: 'UTC', data: merged });
    expect(body).toContain('Since Oct 20');
    expect(body).toContain('PR #1502 opened');
    expect(body).toContain('PR #1502 merged');
    expect(body.indexOf('PR #1502 merged')).toBeLessThan(body.indexOf('PR #1502 opened'));
    expect(body).toContain('wt-fact-event');
    expect(body).not.toContain('Task created');
    expect(body).not.toContain('Source linked');
  });
  test('GitHub explicitly distinguishes no review decision from an unavailable observation', () => {
    const marker = payments.row.markers.pullRequests[0];
    if (!marker?.latest) {
      throw new Error('Expected PR marker');
    }
    const markers = {
      ...payments.row.markers,
      pullRequests: [{ ...marker, latest: { ...marker.latest, reviewDecision: null, unresolvedReviewThreads: 2 } }],
    };
    const body = html(Markers, { markers, timeZone: 'UTC', now: payments.generatedAt });
    expect(body).toContain('No review decision');
    expect(body).toContain('2 review threads open');
    expect(body).not.toContain('Review unknown');
  });
  test.each([
    ['CLEAN', 'Mergeable'],
    ['BLOCKED', 'Blocked by branch rules'],
    ['BEHIND', 'Behind develop'],
    ['DIRTY', 'Conflicts'],
    ['UNKNOWN', 'Merge state unknown'],
    [null, 'Merge state unknown'],
    ['UNSTABLE', 'Merge state UNSTABLE'],
  ])('GitHub summary exposes its merge state: %s', (mergeStateStatus, expected) => {
    const marker = payments.row.markers.pullRequests[0];
    if (!marker?.latest) {
      throw new Error('Expected PR marker');
    }
    const markers = {
      local: [],
      jiraIssues: [],
      pullRequests: [{ ...marker, mergeStateStatus, latest: { ...marker.latest, baseRef: 'develop' } }],
    };
    const body = html(Markers, { markers, timeZone: 'UTC', now: payments.generatedAt });
    expect(body.match(SUMMARY_CONTENT)?.[1]).toContain(expected ?? 'Missing expected caption');
  });
  test('a failed PR read retains the displayed successful merge state and base', () => {
    const marker = payments.row.markers.pullRequests[0];
    if (!marker?.latest) {
      throw new Error('Expected PR marker');
    }
    const markers = {
      local: [],
      jiraIssues: [],
      pullRequests: [
        {
          ...marker,
          mergeStateStatus: 'BEHIND',
          latest: { ...marker.latest, outcome: 'network', baseRef: null },
          latestSuccessful: { ...marker.latest, baseRef: 'release' },
        },
      ],
    };
    const body = html(Markers, { markers, timeZone: 'UTC', now: payments.generatedAt });
    expect(body.match(SUMMARY_CONTENT)?.[1]).toContain('Behind release');
    expect(body).toContain('Latest read: network');
    const missingBase = { ...markers, pullRequests: [{ ...markers.pullRequests[0], latestSuccessful: null }] };
    expect(html(Markers, { markers: missingBase, timeZone: 'UTC', now: payments.generatedAt })).toContain(
      'Behind unknown base',
    );
  });
  test.each([null, 'Review threads unavailable: more than 100 threads; count is incomplete'])(
    'open PRs disclose unread review threads and the observation note: %s',
    (outcomeMessage) => {
      const marker = payments.row.markers.pullRequests[0];
      if (!marker?.latest) {
        throw new Error('Expected PR marker');
      }
      const markers = {
        local: [],
        jiraIssues: [],
        pullRequests: [
          { ...marker, latest: { ...marker.latest, state: 'OPEN', unresolvedReviewThreads: null, outcomeMessage } },
        ],
      };
      const body = html(Markers, { markers, timeZone: 'UTC', now: payments.generatedAt });
      expect(body.match(SUMMARY_CONTENT)?.[1]).toContain('Review threads: not read');
      expect(body).not.toContain('0 review threads open');
      if (outcomeMessage) {
        expect(body).toContain(outcomeMessage);
      }
    },
  );
  test('a known zero review-thread count stays distinct from unread threads', () => {
    const marker = payments.row.markers.pullRequests[0];
    if (!marker?.latest) {
      throw new Error('Expected PR marker');
    }
    const markers = {
      ...payments.row.markers,
      pullRequests: [{ ...marker, latest: { ...marker.latest, state: 'OPEN', unresolvedReviewThreads: 0 } }],
    };
    const body = html(Markers, { markers, timeZone: 'UTC', now: payments.generatedAt });
    expect(body).toContain('0 review threads open');
    expect(body).not.toContain('Review threads: not read');
  });
  test.each(['MERGED', 'CLOSED'] as const)('a %s PR does not claim its threads were unread', (state) => {
    const marker = payments.row.markers.pullRequests[0];
    if (!marker?.latest) {
      throw new Error('Expected PR marker');
    }
    const markers = {
      ...payments.row.markers,
      pullRequests: [{ ...marker, latest: { ...marker.latest, state, unresolvedReviewThreads: null } }],
    };
    expect(html(Markers, { markers, timeZone: 'UTC', now: payments.generatedAt })).not.toContain(
      'Review threads: not read',
    );
  });
  test('unread thread notes belong to the displayed last successful observation', () => {
    const marker = payments.row.markers.pullRequests[0];
    if (!marker?.latest) {
      throw new Error('Expected PR marker');
    }
    const markers = {
      local: [],
      jiraIssues: [],
      pullRequests: [
        {
          ...marker,
          latest: { ...marker.latest, outcome: 'network', outcomeMessage: 'Current GitHub request failed' },
          latestSuccessful: {
            ...marker.latest,
            state: 'OPEN',
            unresolvedReviewThreads: null,
            outcomeMessage: 'Review threads unavailable: <GraphQL error>',
          },
        },
      ],
    };
    const body = html(Markers, { markers, timeZone: 'UTC', now: payments.generatedAt });
    expect(body).toContain('Review threads: not read');
    expect(body).toContain('Current GitHub request failed');
    expect(body).toContain('Review threads unavailable: &lt;GraphQL error>');
    expect(body).not.toContain('<GraphQL error>');
  });
  test('episode rows use recorded duration and disclose the longer first-to-last span separately', () => {
    const episode = payments.episodes[0];
    if (!episode) {
      throw new Error('Expected episode');
    }
    const props = {
      episode: { ...episode, activeMs: 840_000, spanMs: 259_200_000 },
      taskTitle: 'Task',
      timeZone: 'UTC',
      showDelegations: false,
      onCopy: noop,
      onDetach: noop,
      linkedKeys: [],
      initiallyOpen: true,
    };
    const body = html(Episode, props);
    expect(body).toContain('14m recorded for this episode');
    expect(body).toContain('over 3 days');
    expect(body).toContain('first to last activity');
    expect(html(Episode, { ...props, episode: { ...episode, activeMs: null, spanMs: 259_200_000 } })).toContain(
      'Duration not recorded',
    );
  });
  test('overnight episode ranges name the next day in the row and expanded panel', () => {
    const episode = payments.episodes[0];
    if (!episode) {
      throw new Error('Expected episode');
    }
    const props = {
      episode: { ...episode, startedAt: '2026-10-24T22:06:00.000Z', endedAt: '2026-10-25T02:19:00.000Z' },
      taskTitle: 'Task',
      timeZone: 'UTC',
      showDelegations: false,
      onCopy: noop,
      onDetach: noop,
      linkedKeys: [],
    };
    expect(html(Episode, props)).toContain('22:06–02:19 +1d');
    const expanded = html(Episode, { ...props, initiallyOpen: true });
    expect(expanded.split('22:06–02:19 +1d')).toHaveLength(3);
    expect(expanded).toContain('Activity range');
  });
  test('renders one linked row per task, proper tabs and a zero-session PR', () => {
    const body = html(List, {
      dataset: list,
      rows: list.rows,
      query,
      timeZone: 'Europe/Paris',
      href: (id: string) => `/work?task=${id}`,
      onOpen: noop,
      onFilter: noop,
      onMore: noop,
    });
    expect(body.split('data-work-thread=').length - 1).toBe(list.rows.length);
    expect(body).toContain('role="tablist"');
    expect(body).toContain('aria-selected="true"');
    expect(body).toContain('0 sessions');
    expect(body).toContain('Placed by day');
    expect(body).not.toContain('All observed session roots');
  });
  test('analysis is a task with an end action and without artifact requirements', () => {
    const body = html(Detail, { ...baseDetailProps, data: analysis });
    expect(body).toContain('Analysis only · no branch, PR or ticket needed');
    expect(body).toContain('End follow-up');
    expect(body).toContain('The thread of this task');
    expect(body).toContain('Resume note, if needed');
    expect(body).not.toContain('Human review decision');
  });
  test('list and task footer keep delegated counts separate and omit a zero delegated count', () => {
    const row = served(
      { ...payments.row, sessionCount: 1, delegatedSessionCount: 20 },
      payments.sources,
      payments.generatedAt,
    );
    const listBody = html(List, {
      dataset: list,
      rows: [row],
      query,
      timeZone: 'UTC',
      href: () => '/work',
      onOpen: noop,
      onFilter: noop,
      onMore: noop,
    });
    expect(listBody).toContain('1 linked session · 20 delegated');
    expect(listBody.split('data-work-thread=').length - 1).toBe(1);
    // The task's volume follows the counts: it describes the five sessions the synthetic task served.
    expect(html(Detail, { ...baseDetailProps, data: { ...payments, row } })).toContain(
      '1 linked session · 20 delegated · $1.68 API value · 1 of 5 sessions without token counters · one task',
    );
    expect(
      html(Detail, {
        ...baseDetailProps,
        data: {
          ...payments,
          row: served({ ...row, delegatedSessionCount: 0 }, payments.sources, payments.generatedAt),
        },
      }),
    ).toContain('1 linked session · $1.68 API value');
  });
  test('truncated sessions stay visible while failing PR checks remain the task and list headline', () => {
    const marker = payments.row.markers.pullRequests[0];
    if (!marker?.latest) {
      throw new Error('Expected a PR observation');
    }
    const sources: readonly WorkThreadSourceStatus[] = [
      {
        source: 'sessions',
        state: 'truncated',
        lastRunAt: payments.generatedAt,
        message: 'Session read limit reached',
      },
    ];
    const row = served(
      {
        ...payments.row,
        markers: {
          ...payments.row.markers,
          pullRequests: [
            {
              ...marker,
              latest: {
                ...marker.latest,
                checksRollup: 'failure',
                reviewDecision: null,
                unresolvedReviewThreads: null,
              },
            },
          ],
        },
      },
      sources,
      payments.generatedAt,
    );
    expect(html(Detail, { ...baseDetailProps, data: { ...payments, row, sources } })).toMatch(FAILING_CHECKS_HEADING);
    expect(
      html(List, {
        dataset: { ...list, sources },
        rows: [row],
        query,
        timeZone: 'UTC',
        href: () => '/work',
        onOpen: noop,
        onFilter: noop,
        onMore: noop,
      }),
    ).toContain('<strong>Fix checks on #1487</strong>');
    const banner = html(Sources, { sources, now: payments.generatedAt, timeZone: 'UTC' });
    expect(banner).toContain('Sessions: evidence incomplete');
    expect(banner).toContain('does not establish that nothing is left');
  });
  test('link changes remain out of the default chronology and keep their control available', () => {
    const episode = payments.episodes[0];
    const event = payments.events[0];
    if (!(episode && event)) {
      throw new Error('Expected episode and event');
    }
    const nested = {
      ...episode,
      linkKey: 'session:fixture-machine/codex/nested-label',
      harness: 'codex',
      title: '<Check> retry & result',
      children: [],
    };
    const keys = [
      nested.linkKey,
      'session:fixture-machine/claude/missing',
      'github.example/team/repo#68',
      'jira:example/XYZ-2085',
      'branch:github.example/team/repo@fix/payment/retry',
    ];
    const data = {
      ...payments,
      episodes: [{ ...episode, children: [{ ...episode, children: [nested] }] }],
      events: keys.map((linkKey, index) => ({
        ...event,
        eventId: `${event.eventId}-${index}`,
        kind: 'link-detached',
        linkKey,
        reason: null,
      })),
    };
    const body = html(Detail, { ...baseDetailProps, data });
    expect(body).toContain('Link changes');
    expect(body).not.toContain('<Check>');
    expect(body).not.toContain('Source detached');
    for (const key of keys) {
      expect(body).not.toContain(key);
    }
  });
  test('episode context labels span, verified resume copy, and unknown origin honestly', () => {
    const episode = payments.episodes[0];
    if (!episode) {
      throw new Error('Missing episode');
    }
    const body = html(Episode, {
      episode: {
        ...episode,
        origin: null,
        resume: { kind: 'cli-resume', command: 'codex resume observed-session', cwd: '/synthetic' },
      },
      taskTitle: 'Task',
      timeZone: 'UTC',
      showDelegations: false,
      onCopy: noop,
      onDetach: noop,
      linkedKeys: [episode.linkKey],
      initiallyOpen: true,
    });
    expect(body).toContain('Origin not declared');
    expect(body).toContain('Recorded for this episode:');
    expect(body).toContain('nothing is executed here');
    expect(body).toContain('Initial request');
    expect(body).toContain('Detach session');
  });
  test('unsupported resume gives the source reason instead of a guessed command', () => {
    const episode = payments.episodes[0];
    if (!episode) {
      throw new Error('Missing episode');
    }
    const body = html(Episode, {
      episode: { ...episode, resume: { kind: 'none', reason: 'Harness resume is not verified' } },
      taskTitle: 'Task',
      timeZone: 'UTC',
      showDelegations: false,
      onCopy: noop,
      onDetach: noop,
      linkedKeys: [],
      initiallyOpen: true,
    });
    expect(body).toContain('Harness resume is not verified');
    expect(body).not.toContain('>Resume this session</button>');
    expect(body).toContain('Copy context');
  });
  test('delegations remain collapsed until explicitly requested', () => {
    const episode = payments.episodes.find((item) => item.children.length > 0);
    if (!episode) {
      throw new Error('Missing delegated fixture');
    }
    const props = { episode, taskTitle: 'Task', timeZone: 'UTC', onCopy: noop, onDetach: noop, linkedKeys: [] };
    const collapsed = html(Episode, { ...props, showDelegations: false });
    const expanded = html(Episode, { ...props, showDelegations: true });
    expect(collapsed.split('data-session-key=').length - 1).toBe(1);
    expect(expanded.split('data-session-key=').length - 1).toBeGreaterThan(1);
    expect(collapsed).toContain('delegated session');
    expect(collapsed).toContain('+ 1 delegated session');
    expect(expanded).toContain('− 1 delegated session');
  });
  test('expanding all delegations keeps each parent bounded to five children', () => {
    const episode = payments.episodes[0];
    if (!episode) {
      throw new Error('Expected episode');
    }
    const children = Array.from({ length: 17 }, (_, index) => ({
      ...episode,
      linkKey: `${episode.linkKey}-${index}`,
      title: `Delegated child ${index + 1}`,
      children: [],
    }));
    const props = {
      episode: { ...episode, children },
      taskTitle: 'Task',
      timeZone: 'UTC',
      showDelegations: true,
      onCopy: noop,
      onDetach: noop,
      linkedKeys: [],
    };
    const body = html(Episode, props);
    expect(body.split('data-session-key=').length - 1).toBe(6);
    expect(body).toContain('Delegated child 5');
    expect(body).not.toContain('Delegated child 6');
    expect(body).toContain('Show 12 more delegated sessions');
    expect(html(Episode, { ...props, episode: { ...episode, children: children.slice(0, 5) } })).not.toContain(
      'more delegated sessions',
    );
    expect(html(Detail, { ...baseDetailProps, data: payments })).toContain('Expand all delegations');
  });
  test('source read failures are visible even when some tasks are served', () => {
    const body = html(Sources, {
      sources: [{ source: 'github', state: 'unauthenticated', message: 'Authentication unavailable', lastRunAt: null }],
      now: list.generatedAt,
      timeZone: 'UTC',
    });
    expect(body).toContain('GitHub: sign-in required');
    expect(body).toContain('does not establish that nothing is left');
  });
  test('marker decisions describe GitHub evidence without asserting human approval', () => {
    const body = html(Markers, { markers: payments.row.markers, timeZone: 'UTC', now: payments.generatedAt });
    expect(body).toContain('GitHub review decision');
    expect(body).toContain('An agent review is not a human approval');
    expect(body).not.toContain('Human review decision');
  });
  test('an ended follow-up states precisely what the command changed', async () => {
    const ended = await detail(WORK_THREADS_FIXTURE_IDS.done);
    const body = html(Detail, { ...baseDetailProps, data: ended });
    expect(body).toContain('You ended this follow-up on');
    expect(body).toContain('No GitHub, Jira or session state was changed by ending it');
    expect(body).toContain('Reopen');
  });
  test('a waiting task offers Resume following while retaining End follow-up', async () => {
    const waiting = await detail(WORK_THREADS_FIXTURE_IDS.badges);
    const body = html(Detail, { ...baseDetailProps, data: waiting });
    expect(body).toContain('Resume following');
    expect(body).toContain('End follow-up');
  });
  test('the confirmation notice is mounted before any action, with empty live containers and no controls', () => {
    const body = html(Detail, { ...baseDetailProps, data: payments });
    const start = body.indexOf('data-work-toast');
    expect(start).toBeGreaterThan(-1);
    const notice = body.slice(body.lastIndexOf('<div', start));
    const liveContents = (role: 'alert' | 'status'): string[] =>
      [...notice.matchAll(new RegExp(`<p [^>]*role="${role}"[^>]*>(.*?)</p>`, 'g'))].map(
        ([, inner]) => inner?.trim() ?? '',
      );
    expect(liveContents('status')).toEqual(['']);
    expect(liveContents('alert')).toEqual(['']);
    expect(notice).not.toContain('<button');
  });
  test('unreadable history entries are stated once in the page flow, above the history', () => {
    const one = html(Detail, { ...baseDetailProps, data: { ...payments, skippedEvents: 1 } });
    expect(one).toContain('<p>1 history entry could not be read and is not shown.</p>');
    expect(one.indexOf('history entry could not be read')).toBeGreaterThan(
      one.indexOf('id="work-thread-history-title"'),
    );
    expect(one.indexOf('history entry could not be read')).toBeLessThan(one.indexOf('class="wt-journal"'));
    const two = html(Detail, { ...baseDetailProps, data: { ...payments, skippedEvents: 2 } });
    expect(two).toContain('2 history entries could not be read and are not shown.');
    expect(html(Detail, { ...baseDetailProps, data: payments })).not.toContain('could not be read and');
  });
});

const TREE_ITEM_PATTERN = /role="treeitem"/g;
const TICK_LABEL_PATTERN = /class="wc-tick"[^>]*>([^<]+)</g;
const TAB_STOP_PATTERN = /role="treeitem" tabindex="0"/g;
const SIDE_HEADING_PATTERN = /<h2 class="wt-task-title-heading"[^>]*>\s*Prevent duplicate payments\s*<\/h2>/;
const PAGE_HEADING_PATTERN = /<h1 class="wt-task-title-heading"[^>]*>\s*Prevent duplicate payments\s*<\/h1>/;

describe('session cascade SSR presentation', () => {
  const cascadeProps = { ...baseDetailProps, historyLayout: 'cascade' };
  const eventSnippet = createRawSnippet(() => ({ render: () => '<span>event</span>' }));
  const cascade = (data: typeof payments, expandAll: boolean): string =>
    html(Cascade, {
      blocks: buildSessionCascade({
        episodes: data.episodes,
        events: [],
        newestFirst: true,
        nowMs: Date.parse(data.generatedAt),
        timeZone: 'Europe/Paris',
      }),
      historyEntry: eventSnippet,
      expandAll,
      linkedKeys: [],
      onCopy: noop,
      onDetach: noop,
      taskTitle: data.row.thread.title,
      timeZone: 'Europe/Paris',
    });

  test('the cascade is the default layout and keeps the journal one press away', () => {
    const body = html(Detail, { ...baseDetailProps, historyLayout: undefined, data: payments });
    expect(body).toContain('data-history-layout="cascade"');
    expect(body).toContain('<button aria-pressed="true" type="button">Cascade</button>');
    expect(body).toContain('<button aria-pressed="false" type="button">Journal</button>');
    expect(body).toContain('Expand all groups');
    expect(body).not.toContain('wt-session-button');
    expect(html(Detail, { ...baseDetailProps, data: payments })).toContain('data-history-layout="journal"');
  });
  test('each stretch is a tree with one tab stop and rows named with their times, span and mark', () => {
    const body = html(Detail, { ...cascadeProps, data: payments });
    const trees = body.split('role="tree"').length - 1;
    expect(trees).toBeGreaterThan(0);
    expect(body.match(TAB_STOP_PATTERN)?.length).toBe(trees);
    expect(body).toContain(
      'Respond to the review, Codex session payment-, started by you, no parent read, 11:20–11:44, span 24m, No open request read',
    );
    // Bars are decoration: every lane is hidden from assistive technology.
    expect(body.split('class="wc-lane"').length).toBe(body.split('aria-hidden="true" class="wc-lane"').length);
  });
  test('declared children stay folded under their parent with a count, a summed span and both marks', () => {
    const parent = payments.episodes.find((item) => item.children.length > 0);
    if (!parent) {
      throw new Error('Missing delegated fixture');
    }
    const folded = cascade(payments, false);
    expect(folded.match(TREE_ITEM_PATTERN)?.length).toBe(payments.episodes.length);
    expect(folded).toContain('aria-expanded="false"');
    expect(folded).toContain('+1 child session · spans sum to');
    expect(folded).toContain(
      'class="wc-mark wc-mark-below" data-mark="quiet" title="Among its sessions: no open request read"',
    );
    expect(folded).toContain('1 child session, spans sum to');
    const open = cascade(payments, true);
    expect(open.match(TREE_ITEM_PATTERN)?.length).toBe(payments.episodes.length + parent.children.length);
    expect(open).toContain('aria-expanded="true"');
    expect(open).toContain('role="group"');
    expect(open).toContain('aria-level="2"');
    expect(open).toContain(`launched by ${parent.title}`);
  });
  test('parentless sessions started together fold into a group that declares no lineage', () => {
    const [first] = payments.episodes;
    if (!first) {
      throw new Error('Expected episode');
    }
    const burst = Array.from({ length: 4 }, (_, index) => ({
      ...first,
      children: [],
      firstPrompt: null,
      harness: 'claude',
      launchedBy: null,
      linkKey: `${first.linkKey}-burst-${index}`,
      sourceSessionId: `0${index}aa11bb-burst`,
      title: `claude 0${index}aa11bb`,
    }));
    const body = cascade({ ...payments, episodes: burst }, false);
    expect(body.match(TREE_ITEM_PATTERN)?.length).toBe(1);
    expect(body).toContain('data-node-kind="burst"');
    expect(body).toContain('4 started together');
    expect(body).toContain('4 sessions started together at');
    expect(body).toContain('no parent read');
    expect(body).not.toContain('launched by');
    const open = cascade({ ...payments, episodes: burst }, true);
    expect(open.match(TREE_ITEM_PATTERN)?.length).toBe(5);
    // A label that only restates the harness and the id is not shown as a title.
    expect(open).toContain('No title read, Claude Code session 00aa11bb');
    expect(open).toContain('<code class="wc-id wc-id-alone">00aa11bb</code>');
  });
  test('pull request facts cut the cascade and stay listed as text under their stretch', async () => {
    const merged = await detail(WORK_THREADS_FIXTURE_IDS.mergedPr);
    const body = html(Detail, { ...cascadeProps, data: merged });
    expect(body).toContain('PR #1502 merged');
    expect(body).toContain('PR #1502 opened');
    expect(body.split('class="wt-event wt-fact-event"').length - 1).toBe(2);
    // The payments task was created and its pull request opened during its first stretch.
    const cutting = html(Detail, { ...cascadeProps, data: payments });
    expect(cutting.split('class="wc-cut"').length - 1).toBe(2);
    expect(cutting.split('class="wc-flag"').length - 1).toBe(2);
    expect(cutting).toContain('title="Oct 19 10:00 · PR #1487 opened"');
    expect(cutting).toContain('>Oct 19 11:00</time>');
  });
  test('day ticks keep the right date after a daylight-saving change', () => {
    const [first] = payments.episodes;
    if (!first) {
      throw new Error('Expected episode');
    }
    // Europe/Paris leaves summer time on 2026-10-25: later ticks sit at 23:00 of the previous day.
    const long = {
      ...first,
      children: [],
      endedAt: parseCanonicalInstant('2026-11-05T09:00:00.000Z'),
      startedAt: parseCanonicalInstant('2026-10-22T08:00:00.000Z'),
    };
    const body = cascade({ ...payments, episodes: [long] }, false);
    const labels = [...body.matchAll(TICK_LABEL_PATTERN)].map((match) => match[1]?.trim());
    expect(labels).toEqual(['Oct 22', 'Oct 24', 'Oct 26', 'Oct 28', 'Oct 30', 'Nov 1', 'Nov 3', 'Nov 5']);
  });
  test('beside the list the task titles its pane one level down and offers its full page', () => {
    const body = html(Detail, {
      ...cascadeProps,
      data: payments,
      presentation: 'side',
      fullHref: '/work?task=full',
    });
    expect(body).toMatch(SIDE_HEADING_PATTERN);
    expect(body).not.toContain('<h1');
    expect(body).toContain('<a class="wt-button" href="/work?task=full">Open full page</a>');
    expect(body).toContain('aria-label="Close task detail"');
    expect(body).not.toContain('← Work');
    expect(body).not.toContain('One task at a time');
    const page = html(Detail, { ...cascadeProps, data: payments });
    expect(page).toMatch(PAGE_HEADING_PATTERN);
    // As a full page the task leads back to its destination by the rail's name.
    expect(page).toContain('>← Work</a>');
  });
  test('the list marks the task shown beside it and no other', () => {
    const props = {
      dataset: list,
      rows: list.rows,
      query,
      timeZone: 'UTC',
      href: () => '/work',
      onOpen: noop,
      onFilter: noop,
      onMore: noop,
    };
    expect(html(List, props)).not.toContain('aria-current');
    const selected = html(List, { ...props, selectedId: WORK_THREADS_FIXTURE_IDS.payments });
    expect(selected.split('aria-current="true"').length - 1).toBe(1);
    expect(selected).toContain(
      `aria-current="true" class="wt-task-row" data-work-thread="${WORK_THREADS_FIXTURE_IDS.payments}"`,
    );
  });
});

// A link that leaves the app keeps `↗` for sight and tells a screen reader it opens a new tab instead.
const NEW_TAB_LINK_PATTERN = /<a [^>]*target="_blank"[^>]*>(.*?)<\/a>/g;
// The space before the arrow separates the visible label from the announced suffix.
const NEW_TAB_SUFFIX = ' <span aria-hidden="true">↗</span><span class="wt-sr">(opens in a new tab)</span>';
const MARKUP_PATTERN = /<[^>]+>/g;

describe('work thread link glyphs', () => {
  test('every link that leaves the app hides its arrow and announces the new tab', async () => {
    const listBody = html(List, {
      dataset: list,
      rows: list.rows,
      query,
      timeZone: 'UTC',
      href: () => '/work',
      onOpen: noop,
      onFilter: noop,
      onMore: noop,
    });
    const detailBodies = await Promise.all(
      Object.values(WORK_THREADS_FIXTURE_IDS).map(async (id) =>
        html(Detail, { ...baseDetailProps, data: await detail(id) }),
      ),
    );
    const labels = new Set<string>();
    for (const body of [listBody, ...detailBodies]) {
      const links = [...body.matchAll(NEW_TAB_LINK_PATTERN)].map((match) => match[1]?.trim() ?? '');
      for (const link of links) {
        expect({ link, announced: link.endsWith(NEW_TAB_SUFFIX) }).toEqual({ link, announced: true });
        labels.add(link.slice(0, -NEW_TAB_SUFFIX.length).replaceAll(MARKUP_PATTERN, '').trim());
      }
      // The arrow appears once per new-tab link and nowhere else.
      expect(body.split('↗').length - 1).toBe(links.length);
    }
    // One link per site that leaves the app: combination preview, Jira intake, the row's PR and
    // ticket artifacts, the GitHub marker and the task's primary action.
    expect([...labels]).toEqual(
      expect.arrayContaining([
        'SHOP-3100',
        'SHOP-3001',
        'PR #1487',
        'SHOP-2085',
        'Open PR #1487 on GitHub',
        'Open PR on GitHub',
      ]),
    );
  });
});

// The task's volume sits on the list row's meta line and on the task's summary line, after its session counts.
const META_LINE_PATTERN = /<p class="wt-meta">(.*?)<\/p>/;
const SUMMARY_LINE_PATTERN = /<div class="wt-minor-ops"> ?<span>(.*?) · one task ?<\/span>/;
const MARKUP = /<[^>]+>/g;
const TAG_SPACE = / ?<[^>]+> ?/g;

describe('work task volume SSR presentation', () => {
  const rowWith = (patch: Partial<WorkThreadRow['volume']>, base: WorkThreadAssembledRow = payments.row) =>
    served({ ...base, volume: { ...base.volume, ...patch } }, payments.sources, payments.generatedAt);
  /** The list row's meta line and the task summary line, each as its markup. */
  const lines = (row: WorkThreadRow, data = payments) => {
    const listBody = html(List, {
      dataset: list,
      rows: [row],
      query,
      timeZone: 'UTC',
      href: () => '/work',
      onOpen: noop,
      onFilter: noop,
      onMore: noop,
    });
    const detailBody = html(Detail, { ...baseDetailProps, data: { ...data, row } });
    const meta = listBody.match(META_LINE_PATTERN)?.[1];
    const summary = detailBody.match(SUMMARY_LINE_PATTERN)?.[1];
    if (meta === undefined || summary === undefined) {
      throw new Error('Missing the meta or the summary line');
    }
    return [meta, summary];
  };
  /** The words of a line as a reader hears them, the marker's glyph left out. */
  const words = (line: string): string =>
    line
      .replaceAll(/<span aria-hidden="true">[^<]*<\/span>/g, '')
      .replaceAll(TAG_SPACE, ' ')
      .replaceAll(MARKUP, '')
      .replaceAll(/\s+/g, ' ')
      .trim();
  const marker = (name: string) => new RegExp(`<button[^>]*aria-label="${name}"`);

  test('a task whose only gap is sessions without token counters shows its figure and names them, with no lower bound', () => {
    // The synthetic payments task: four measured sessions and one without token counters (no readable volume).
    expect(payments.row.volume).toMatchObject({ incomplete: false, partialSessions: 0, unmeasuredSessions: 1 });
    for (const line of lines(served(payments.row, payments.sources, payments.generatedAt))) {
      expect(words(line)).toContain('$1.68 API value · 1 of 5 sessions without token counters');
      expect(line).not.toContain('≥');
      expect(line).not.toContain(provenanceMarkerClass);
    }
  });

  test('a bounded read is a lower bound beside the mention, with a marker that names the gap', () => {
    for (const line of lines(rowWith({ coverage: 'partial', incomplete: true }))) {
      expect(words(line)).toContain('≥ $1.68 API value · 1 of 5 sessions without token counters');
      expect(line).toMatch(marker('Sessions not read'));
    }
  });

  test('a session whose counters are partial is a lower bound with its marker', () => {
    for (const line of lines(rowWith({ coverage: 'partial', partialSessions: 1, unmeasuredSessions: 0 }))) {
      expect(words(line)).toContain('≥ $1.68 API value');
      expect(words(line)).not.toContain('without token counters');
      expect(line).toMatch(marker('Partial session counters'));
    }
  });

  test('a complete task shows its figure alone, with no marker', async () => {
    const complete = await detail(WORK_THREADS_FIXTURE_IDS.analysis);
    expect(complete.row.volume.coverage).toBe('complete');
    for (const line of lines(served(complete.row, complete.sources, complete.generatedAt), complete)) {
      expect(words(line)).toBe('1 linked session · $0.42 API value');
      expect(line).not.toContain(provenanceMarkerClass);
    }
  });

  test('a task none of whose sessions has token counters reads "—" with the mention, never a zero', () => {
    const none = rowWith({
      apiValue: { knownCost: 0, state: 'zero', unpricedFreshTokens: 0 },
      measuredSessions: 0,
      unmeasuredSessions: 2,
    });
    for (const line of lines(none)) {
      expect(words(line)).toContain('— API value · 2 of 2 sessions without token counters');
      expect(line).not.toContain('$0.00');
    }
  });

  test('a task none of whose sessions could be read says "Usage not measured", without "API value"', () => {
    const unread = rowWith({
      apiValue: { knownCost: 0, state: 'zero', unpricedFreshTokens: 0 },
      coverage: 'partial',
      incomplete: true,
      measuredSessions: 0,
      unmeasuredSessions: 0,
    });
    for (const line of lines(unread)) {
      expect(words(line)).toContain('· Usage not measured');
      expect(line).not.toContain('API value');
      expect(line).toMatch(marker('Sessions not read'));
    }
  });

  test('a task with no session states no value', async () => {
    const review = await detail(WORK_THREADS_FIXTURE_IDS.review);
    for (const line of lines(served(review.row, review.sources, review.generatedAt), review)) {
      expect(words(line)).toBe('0 linked sessions');
    }
  });
});
