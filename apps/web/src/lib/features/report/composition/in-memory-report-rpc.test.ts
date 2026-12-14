import { describe, expect, test } from 'bun:test';
import { projectFocusedBreakdown, projectFocusedOverview } from '@ai-usage/report-core/focused-report-query';
import { defaultReportActivitySelection } from '@ai-usage/report-core/report-activity-range';
import {
  enrichSessionPresentationRow,
  parseSessionQueryRequest,
  projectSessionCampaignChildren,
  projectSessionNeighbors,
  projectSessionPage,
} from '@ai-usage/report-core/session-query';
import { demoReportPayload } from '../../../foundation/report-data';
import { createHydratedWebQueryClient, createWebQueryClient, dehydrateWebQueryClient } from '../../../query/client';
import { refreshReportDestination, reportDestinationKey } from '../../../query/options/report-destination';
import { createReportClient } from '../../../rpc/report-client';
import { createSessionClientAdapter } from '../../../rpc/session-client';
import { readSelection } from '../breakdown/selection';
import { createInMemoryReportRpc, type InMemoryReadLeg, type InMemoryReportRpcOptions } from './in-memory-report-rpc';
import {
  FocusedReportRevisionExpiredError,
  INITIAL_REPORT_TIMELINE,
  overviewRequestFor,
  requireFocusedOverview,
} from './report-destination';

const { rows, tableRows: _tableRows, ...support } = demoReportPayload;
const revision = 'synthetic-a';
const page = parseSessionQueryRequest({
  cursor: null,
  filters: { fields: {}, harness: [], machine: [], origin: [], query: '' },
  pageSize: 100,
  range: { from: null, to: null },
  revision,
  sort: [{ desc: true, id: 'date' }],
});
const { cursor: _cursor, revision: _revision, ...sessions } = page;
const query = { filters: page.filters, range: page.range };
const overview = { includeAdvanced: true, kind: 'overview', query, timeline: INITIAL_REPORT_TIMELINE } as const;
const providers = rows.map(enrichSessionPresentationRow);

const clients = (options: Partial<InMemoryReportRpcOptions> = {}) => {
  const rpc = createInMemoryReportRpc({
    filterOptions: { harness: ['Codex'], machine: [], truncated: false },
    providerRows: providers,
    revision: () => revision,
    rows,
    support,
    ...options,
  });
  return { reportClient: createReportClient(rpc), rpc, sessionClient: createSessionClientAdapter(rpc.session) };
};

describe('in-memory report contract', () => {
  test('matches the expanding search in a hydrated window, preserves activity scope and isolates linked suggestions', async () => {
    const text = 'İ'.repeat(300);
    const matching = rows.slice(0, 1).map((row) => ({ ...row, name: text, sessionLabel: text }));
    const legs: InMemoryReadLeg[] = [];
    const services = clients({
      rows: [...matching, ...rows],
      beforeAnswer: (leg) => {
        legs.push(leg);
        if (leg === 'breakdown') {
          return Promise.reject(new Error('Main analysis failed'));
        }
        return Promise.resolve();
      },
    });
    const queryClient = createWebQueryClient();
    const filters = { ...page.filters, query: text };
    const scope = { ...query, filters };
    try {
      const result = await refreshReportDestination(
        { ...services, queryClient },
        { kind: 'sessions', query: scope, sessions: { ...sessions, filters }, timeline: INITIAL_REPORT_TIMELINE },
      );
      expect(result.sessions?.topLevel.pages[0]?.sessionCount).toBe(1);
      expect(result.overview.summary.sessionCount).toBe(1);
      const hydrated = createHydratedWebQueryClient(dehydrateWebQueryClient(queryClient));
      try {
        expect(hydrated.getQueryData(reportDestinationKey())).toMatchObject({
          sessions: { query: { filters: { query: text } } },
        });
      } finally {
        hydrated.clear();
      }
      const activity = await services.reportClient.getReportActivityRange({
        ...defaultReportActivitySelection,
        range: 'all',
        revision,
        query: text,
      });
      expect(activity.ok && activity.range.cells.reduce((n, cell) => n + cell[2], 0)).toBe(1);
      const search = { ...scope, revision };
      const read = readSelection(services.reportClient);
      const suggestions = await read(
        { query: search, partition: ['model'], partitionText: 'no-match' },
        new AbortController().signal,
      );
      expect(suggestions.partitions).toEqual([]);
      expect(legs).not.toContain('breakdown');
      await expect(services.reportClient.getFocusedReportBreakdown({ query: search })).rejects.toThrow(
        'Main analysis failed',
      );
    } finally {
      queryClient.clear();
    }
  });

  test('loads all three destinations through the composite Query at one revision', async () => {
    const dependencies = { ...clients(), queryClient: createWebQueryClient() };
    try {
      const report = await refreshReportDestination(dependencies, overview);
      expect(report.descriptor.revision).toBe(revision);
      expect(report.descriptor.bootstrap.dateDomain).not.toBeNull();
      expect(report.descriptor.bootstrap.providerRows).toEqual(providers);
      expect(report.overview).toEqual(projectFocusedOverview(rows, support, overviewRequestFor(overview, revision)));
      const breakdown = await refreshReportDestination(dependencies, { ...overview, kind: 'breakdown' });
      expect(breakdown.breakdown).toEqual(projectFocusedBreakdown(rows, support, { query: { ...query, revision } }));
      const result = await refreshReportDestination(dependencies, { ...overview, kind: 'sessions', sessions });
      expect(result.sessions?.topLevel.pages).toEqual([projectSessionPage(rows, page, support.timeZone)]);
    } finally {
      dependencies.queryClient.clear();
    }
  });

  test('keeps named revisions readable and expires unknown exact reads with their fingerprints', async () => {
    let current = revision;
    const { reportClient, sessionClient } = clients({ revision: () => current });
    await reportClient.getReportRevisionBootstrap();
    current = 'synthetic-b';
    const next = overviewRequestFor(overview, current);
    const expired = await reportClient.getFocusedReportOverview(next);
    expect(() => requireFocusedOverview(expired, next)).toThrow(FocusedReportRevisionExpiredError);
    expect(await sessionClient.page({ ...page, revision: current })).toMatchObject({
      error: { revision: current, tag: 'RevisionExpired' },
      ok: false,
    });
    expect(await reportClient.getReportRevisionManifest()).toMatchObject({ manifest: { revision: current } });
    expect((await reportClient.getFocusedReportOverview(next)).ok).toBe(true);
    expect((await reportClient.getFocusedReportSupport({ revision })).ok).toBe(true);
    expect((await sessionClient.page(page)).ok).toBe(true);
  });

  test('holds destination legs but leaves bootstrap, lookup and neighbors outside the gate', async () => {
    const release = Promise.withResolvers<void>();
    const legs: InMemoryReadLeg[] = [];
    const { reportClient, sessionClient } = clients({
      beforeAnswer(leg) {
        legs.push(leg);
        return release.promise;
      },
    });
    await reportClient.getReportRevisionBootstrap();
    const first = providers[0];
    const campaign = projectSessionPage(rows, page).items[0];
    if (!(first && campaign)) {
      throw new Error('Expected synthetic session and campaign.');
    }
    const children = { campaignKey: campaign.campaignKey, query: page };
    const answered: string[] = [];
    const reads = [
      reportClient
        .getFocusedReportOverview(overviewRequestFor(overview, revision))
        .then((reply) => answered.push(reply.revision)),
      sessionClient.page(page).then((reply) => answered.push(reply.revision)),
      sessionClient.campaignChildren(children).then((reply) => {
        expect(reply).toMatchObject({ data: projectSessionCampaignChildren(rows, children, support.timeZone) });
        answered.push(reply.revision);
      }),
    ];
    try {
      expect((await reportClient.getReportRevisionBootstrap()).ok).toBe(true);
      expect(await sessionClient.lookup({ revision, rowId: first.rowId })).toMatchObject({
        data: { found: true, row: first },
      });
      const neighbors = { query: page, rowId: first.rowId };
      expect(await sessionClient.neighbors(neighbors)).toMatchObject({
        data: projectSessionNeighbors(rows, neighbors, support.timeZone),
      });
      expect(legs).toEqual(['overview', 'session-page', 'campaign-children']);
      expect(answered).toEqual([]);
    } finally {
      release.resolve();
      await Promise.all(reads);
    }
    expect(answered).toEqual([revision, revision, revision]);
  });

  test('a one-shot refusal leaves the next refresh available', async () => {
    let attempts = 0;
    const dependencies = {
      ...clients({
        beforeAnswer: () => {
          attempts++;
          if (attempts === 1) {
            return Promise.reject(new Error('Held response failed.'));
          }
          return Promise.resolve();
        },
      }),
      queryClient: createWebQueryClient(),
    };
    try {
      await expect(refreshReportDestination(dependencies, overview)).rejects.toThrow('Held response failed.');
      expect((await refreshReportDestination(dependencies, overview)).descriptor.revision).toBe(revision);
      expect(attempts).toBe(2);
    } finally {
      dependencies.queryClient.clear();
    }
  });

  test('cancels a held read without waiting on the gate and refuses an already cancelled mutation', async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const { reportClient } = clients({
      beforeAnswer: () => {
        started.resolve();
        return release.promise;
      },
    });
    await reportClient.getReportRevisionBootstrap();
    const controller = new AbortController();
    const signal = controller.signal;
    const held = reportClient.getFocusedReportBreakdown({ query: { ...query, revision } }, { signal });
    await started.promise;
    controller.abort(new Error('Request cancelled.'));
    try {
      await expect(held).rejects.toThrow('Request cancelled.');
    } finally {
      release.resolve();
    }
    await expect(
      reportClient.setCampaignLabelOverride({ campaignKey: 'example', label: 'Aborted' }, { signal }),
    ).rejects.toThrow('Request cancelled.');
    expect(await reportClient.getCampaignLabelOverrides()).toEqual({ campaignLabelOverrides: [] });
  });

  test('uses the same selected rows and revision for linked filter partitions and hourly activity', async () => {
    const subset = rows.slice(0, 2);
    const { reportClient } = clients({ rows: subset });
    await reportClient.getReportRevisionBootstrap();
    const fields = { model: ['gpt-5.3-codex', 'claude-sonnet-4.5'] };
    const request = {
      partition: ['model'] as const,
      partitionText: 'sonnet',
      query: { ...query, filters: { ...query.filters, fields }, revision },
    };
    const selected = await readSelection(reportClient)(request, new AbortController().signal);
    expect(selected).toEqual(projectFocusedBreakdown(subset, support, request));
    expect(selected.partitions).toHaveLength(1);
    const selection = { ...defaultReportActivitySelection, range: 'all', revision };
    const activity = await reportClient.getReportActivityRange(selection);
    expect(activity.ok && activity.range.cells.reduce((n, cell) => n + cell[2], 0)).toBe(2);
    const filtered = await reportClient.getReportActivityRange({ ...selection, fields: { model: 'gpt-5.3-codex' } });
    expect(filtered.ok && filtered.range.cells.reduce((n, cell) => n + cell[2], 0)).toBe(1);
    expect((await reportClient.getReportActivityRange({ ...selection, revision: 'unknown' })).ok).toBe(false);
  });

  test('renames and resets campaign labels for one client only', async () => {
    const { reportClient } = clients();
    const rename = { campaignKey: 'example', label: 'Example' };
    await reportClient.setCampaignLabelOverride(rename);
    expect(await reportClient.getCampaignLabelOverrides()).toEqual({ campaignLabelOverrides: [rename] });
    expect(await clients().reportClient.getCampaignLabelOverrides()).toEqual({ campaignLabelOverrides: [] });
    await reportClient.setCampaignLabelOverride({ ...rename, label: null });
    expect(await reportClient.getCampaignLabelOverrides()).toEqual({ campaignLabelOverrides: [] });
  });

  test('rejects effects outside synthetic data and forwards quota only when given a reader', async () => {
    const { rpc, reportClient, sessionClient } = clients();
    await reportClient.getReportRevisionBootstrap();
    const identity = { revision, rowId: 'example' };
    expect(await sessionClient.detail(identity)).toMatchObject({ reason: 'unsupported', status: 'unavailable' });
    await expect(sessionClient.vcs(identity)).rejects.toMatchObject({ code: 'Unavailable' });
    await expect(
      reportClient.saveProjectGroups({ command: 'replace-project-groups-by-reference', projectGroups: [], revision }),
    ).rejects.toMatchObject({ code: 'ForbiddenDemo' });
    expect(await reportClient.getReportPerfEnabled()).toBe(false);
    await expect(rpc.skills.knownProjectPaths({})).rejects.toMatchObject({ code: 'ForbiddenDemo' });
    const request = { from: '2026-06-01T00:00:00.000Z', maximumPoints: 100, to: support.generatedAt };
    await expect(reportClient.getProviderQuotaHistory(request)).rejects.toMatchObject({ code: 'ForbiddenDemo' });
    const answer = {
      coverage: [],
      generatedAt: support.generatedAt,
      latest: [],
      points: [],
      skipped: 0,
      truncated: false,
    };
    const controller = new AbortController();
    const forwarded = clients({
      quotaHistory: (input, options) => {
        expect(input).toEqual(request);
        expect(options?.signal).toBe(controller.signal);
        return Promise.resolve(answer);
      },
    });
    expect(await forwarded.reportClient.getProviderQuotaHistory(request, { signal: controller.signal })).toEqual(
      answer,
    );
  });
});
