import { describe, expect, test } from 'bun:test';
import {
  type FocusedBreakdownRequest,
  type FocusedOverviewRequest,
  type FocusedReportSupport,
  focusedBreakdownFingerprint,
  focusedOverviewFingerprint,
  focusedRevisionFingerprint,
  projectFocusedOverview,
} from '@ai-usage/report-core/focused-report-query';
import { buildReportActivityRange } from '@ai-usage/report-core/report-activity-range';
import { MAX_SERVED_BOOTSTRAP_BYTES } from '@ai-usage/report-core/report-budgets';
import type { SerializedRow } from '@ai-usage/report-core/report-data';
import {
  parseFocusedBreakdownServerResult,
  parseFocusedOverviewServerResult,
  parseFocusedSupportServerResult,
  reportContract,
  reportUnavailableReasons,
} from './report';
import { standardValidate } from './test-fixtures/standard-schema';

const query: FocusedOverviewRequest['query'] = {
  filters: { fields: {}, harness: [], machine: [], origin: [], query: '' },
  range: { from: null, to: null },
  revision: 'revision-a',
};

const overviewRequest: FocusedOverviewRequest = {
  includeAdvanced: false,
  query,
  timeline: { dimension: 'provider', granularity: 'day' },
};

const breakdownRequest: FocusedBreakdownRequest = { query };

describe('report contract', () => {
  test('the handler receives the validated spelling even for an expanding search', () => {
    const text = 'İ'.repeat(300);
    const scope = () => {
      let read = false;
      return {
        ...query,
        filters: {
          ...query.filters,
          get query() {
            if (read) {
              return 'x'.repeat(513);
            }
            read = true;
            return text;
          },
        },
      };
    };
    expect(
      standardValidate(reportContract.report.focusedOverview['~orpc'].inputSchema!, {
        ...overviewRequest,
        query: scope(),
      }),
    ).toMatchObject({ ok: true, value: { query: { filters: { query: text } } } });
    expect(
      standardValidate(reportContract.report.focusedBreakdown['~orpc'].inputSchema!, {
        ...breakdownRequest,
        query: scope(),
      }),
    ).toMatchObject({ ok: true, value: { query: { filters: { query: text } } } });
  });

  test('declares the eleven frozen operations with their exact methods', () => {
    expect({
      campaignLabelOverrides: reportContract.campaign.labelOverrides['~orpc'].route.method,
      campaignSetLabelOverride: reportContract.campaign.setLabelOverride['~orpc'].route.method,
      projectGroupSave: reportContract.projectGroup.save['~orpc'].route.method,
      quotaHistory: reportContract.quota.history['~orpc'].route.method,
      reportActivityRange: reportContract.report.activityRange['~orpc'].route.method,
      reportFocusedBreakdown: reportContract.report.focusedBreakdown['~orpc'].route.method,
      reportFocusedOverview: reportContract.report.focusedOverview['~orpc'].route.method,
      reportFocusedSupport: reportContract.report.focusedSupport['~orpc'].route.method,
      reportRevisionBootstrap: reportContract.report.revisionBootstrap['~orpc'].route.method,
      reportRevisionManifest: reportContract.report.revisionManifest['~orpc'].route.method,
      runtimeReportPerfEnabled: reportContract.runtime.reportPerfEnabled['~orpc'].route.method,
    }).toEqual({
      campaignLabelOverrides: 'GET',
      campaignSetLabelOverride: 'POST',
      projectGroupSave: 'POST',
      quotaHistory: 'POST',
      reportActivityRange: 'GET',
      reportFocusedBreakdown: 'POST',
      reportFocusedOverview: 'POST',
      reportFocusedSupport: 'POST',
      reportRevisionBootstrap: 'GET',
      reportRevisionManifest: 'GET',
      runtimeReportPerfEnabled: 'GET',
    });
  });

  test('keeps operation-specific public error families closed', () => {
    expect(Object.keys(reportContract.report.focusedSupport['~orpc'].errorMap).sort()).toEqual([
      'ForbiddenDemo',
      'IncompatibleStore',
      'InvalidInput',
      'RevisionExpired',
    ]);
    expect(Object.keys(reportContract.campaign.setLabelOverride['~orpc'].errorMap).sort()).toEqual([
      'Conflict',
      'Forbidden',
      'ForbiddenDemo',
      'InvalidInput',
    ]);
    expect(Object.keys(reportContract.projectGroup.save['~orpc'].errorMap).sort()).toEqual([
      'Conflict',
      'EngineUnavailable',
      'Forbidden',
      'ForbiddenDemo',
      'InvalidInput',
    ]);
    const reportReadErrors = ['ForbiddenDemo', 'IncompatibleStore', 'Unavailable'];
    const focusedErrors = ['ForbiddenDemo', 'IncompatibleStore', 'InvalidInput', 'RevisionExpired'];
    expect(Object.keys(reportContract.report.revisionManifest['~orpc'].errorMap).sort()).toEqual(reportReadErrors);
    expect(Object.keys(reportContract.report.revisionBootstrap['~orpc'].errorMap).sort()).toEqual(reportReadErrors);
    expect(Object.keys(reportContract.report.activityRange['~orpc'].errorMap).sort()).toEqual(reportReadErrors);
    expect(Object.keys(reportContract.report.focusedOverview['~orpc'].errorMap).sort()).toEqual(focusedErrors);
    expect(Object.keys(reportContract.report.focusedBreakdown['~orpc'].errorMap).sort()).toEqual(focusedErrors);
    expect(Object.keys(reportContract.campaign.labelOverrides['~orpc'].errorMap).sort()).toEqual([
      'ForbiddenDemo',
      'Unavailable',
    ]);
    expect(Object.keys(reportContract.quota.history['~orpc'].errorMap).sort()).toEqual([
      'ForbiddenDemo',
      'InvalidInput',
      'Unavailable',
    ]);
    expect(Object.keys(reportContract.runtime.reportPerfEnabled['~orpc'].errorMap)).toEqual(['ForbiddenDemo']);
  });

  test('normalizes campaign and quota inputs while rejecting unknown keys', () => {
    const campaignSchema = reportContract.campaign.setLabelOverride['~orpc'].inputSchema!;
    const campaign = standardValidate(campaignSchema, { campaignKey: 'campaign-a', label: '  Alpha  ' });
    expect(campaign.ok).toBe(true);
    if (campaign.ok) {
      expect(campaign.value).toEqual({ campaignKey: 'campaign-a', label: 'Alpha' });
    }
    expect(
      standardValidate(campaignSchema, { campaignKey: 'campaign-a', label: 'Alpha', privatePath: '/tmp/x' }).ok,
    ).toBe(false);

    const quotaSchema = reportContract.quota.history['~orpc'].inputSchema!;
    const quota = standardValidate(quotaSchema, {
      from: '2026-08-01T00:00:00.000Z',
      to: '2026-08-02T00:00:00.000Z',
    });
    expect(quota.ok).toBe(true);
    if (quota.ok) {
      expect(quota.value.maximumPoints).toBe(1000);
    }
    expect(
      standardValidate(quotaSchema, {
        from: '2026-08-01T00:00:00.000Z',
        privatePath: '/tmp/x',
        to: '2026-08-02T00:00:00.000Z',
      }).ok,
    ).toBe(false);
  });

  test('accepts only project source references, never file paths', () => {
    const schema = reportContract.projectGroup.save['~orpc'].inputSchema!;
    const source = `project-source:${'a'.repeat(64)}`;
    const input = {
      command: 'replace-project-groups-by-reference',
      projectGroups: [{ id: 'group-a', name: 'Group A', sources: [source] }],
      revision: 'publication-a',
    };
    expect(standardValidate(schema, input).ok).toBe(true);
    expect(
      standardValidate(schema, {
        ...input,
        projectGroups: [{ id: 'group-a', name: 'Group A', sources: ['/private/history.jsonl'] }],
      }).ok,
    ).toBe(false);
    expect(
      standardValidate(schema, {
        ...input,
        projectGroups: [{ id: 'group-a', name: 'Group A', sources: [source, source] }],
      }).ok,
    ).toBe(false);
  });

  test('binds focused results to the exact revision and request fingerprint', () => {
    const supportRequest = { revision: query.revision };
    const supportFailure = {
      error: { message: 'Revision expired.', revision: query.revision, tag: 'RevisionExpired' },
      ok: false,
      requestFingerprint: focusedRevisionFingerprint('support', supportRequest),
      revision: query.revision,
    } as const;
    expect(parseFocusedSupportServerResult(supportFailure, supportRequest)).toEqual(supportFailure);
    const longProtocolMessage = 'x'.repeat(513);
    expect(
      parseFocusedSupportServerResult(
        { ...supportFailure, error: { ...supportFailure.error, message: longProtocolMessage } },
        supportRequest,
      ),
    ).toEqual({ ...supportFailure, error: { ...supportFailure.error, message: longProtocolMessage } });
    expect(() =>
      parseFocusedSupportServerResult({ ...supportFailure, requestFingerprint: 'wrong' }, supportRequest),
    ).toThrow('identity');

    const overviewFailure = {
      error: { message: 'Query failed.', revision: query.revision, tag: 'QueryFailed' },
      ok: false,
      requestFingerprint: focusedOverviewFingerprint(overviewRequest),
      revision: query.revision,
    } as const;
    expect(parseFocusedOverviewServerResult(overviewFailure, overviewRequest)).toEqual(overviewFailure);
    expect(() =>
      parseFocusedOverviewServerResult({ ...overviewFailure, revision: 'revision-b' }, overviewRequest),
    ).toThrow();

    const breakdownFailure = {
      error: { message: 'Query failed.', revision: query.revision, tag: 'QueryFailed' },
      ok: false,
      requestFingerprint: focusedBreakdownFingerprint(breakdownRequest),
      revision: query.revision,
    } as const;
    expect(parseFocusedBreakdownServerResult(breakdownFailure, breakdownRequest)).toEqual(breakdownFailure);
    expect(() => parseFocusedBreakdownServerResult({ ...breakdownFailure, extra: true }, breakdownRequest)).toThrow(
      'focused report result',
    );
  });

  test('rejects non-JSON and accessor output values without reading accessors', () => {
    const outputSchema = reportContract.campaign.labelOverrides['~orpc'].outputSchema!;
    let reads = 0;
    const accessor = Object.defineProperty({}, 'campaignKey', {
      enumerable: true,
      get: () => {
        reads += 1;
        return 'secret';
      },
    });

    expect(standardValidate(outputSchema, { campaignLabelOverrides: [accessor] }).ok).toBe(false);
    expect(standardValidate(outputSchema, { campaignLabelOverrides: Number.POSITIVE_INFINITY }).ok).toBe(false);
    expect(standardValidate(outputSchema, { campaignLabelOverrides: [new Blob(['private'])] }).ok).toBe(false);
    expect(reads).toBe(0);
  });

  test('keeps no-input procedures closed and validates revision manifests', () => {
    expect(standardValidate(reportContract.report.revisionManifest['~orpc'].inputSchema!, {}).ok).toBe(true);
    expect(standardValidate(reportContract.report.revisionManifest['~orpc'].inputSchema!, { ignored: true }).ok).toBe(
      false,
    );
    expect(
      standardValidate(reportContract.report.revisionManifest['~orpc'].outputSchema!, {
        manifest: {
          captureFingerprint: 'capture-a',
          expiresAt: 2,
          generatedAt: '2026-08-01T00:00:00.000Z',
          publishedAt: 1,
          revision: 'revision-a',
          rowsBytes: 10,
          supportBytes: 20,
        },
        ok: true,
        requestFingerprint: 'report-manifest:v1:{}',
      }).ok,
    ).toBe(true);
  });

  test('a revision unavailable answer carries one closed reason token', () => {
    const bootstrapOutput = reportContract.report.revisionBootstrap['~orpc'].outputSchema!;
    const manifestOutput = reportContract.report.revisionManifest['~orpc'].outputSchema!;
    const unavailable = (reason: unknown) => ({
      error: { message: 'Report data is unavailable.', reason, tag: 'RevisionUnavailable' },
      ok: false,
      requestFingerprint: 'report-manifest:v1:{}',
    });
    for (const reason of reportUnavailableReasons) {
      const bootstrap = standardValidate(bootstrapOutput, unavailable(reason));
      expect<unknown>(bootstrap).toEqual({ ok: true, value: unavailable(reason) });
      expect(standardValidate(manifestOutput, unavailable(reason)).ok).toBe(true);
    }
    expect(standardValidate(bootstrapOutput, unavailable('store-missing')).ok).toBe(false);
    expect(standardValidate(manifestOutput, unavailable('unknown')).ok).toBe(false);
    const { reason: _reason, ...withoutReason } = unavailable('read-failed').error;
    expect(standardValidate(bootstrapOutput, { ...unavailable('read-failed'), error: withoutReason }).ok).toBe(false);
  });

  test('keeps the activity range input one selection and its output a sparse range or a closed unavailable answer', () => {
    const procedure = reportContract.report.activityRange['~orpc'];
    const selection = { harness: [], machine: [], origin: [], range: '30d' };
    expect(procedure.route.method).toBe('GET');
    expect(standardValidate(procedure.inputSchema!, selection).ok).toBe(true);
    expect(
      standardValidate(procedure.inputSchema!, { ...selection, harness: ['Codex'], range: '..2026-07-31' }).ok,
    ).toBe(true);
    expect(standardValidate(procedure.inputSchema!, {}).ok).toBe(false);
    expect(standardValidate(procedure.inputSchema!, { ...selection, days: 90 }).ok).toBe(false);
    expect(standardValidate(procedure.inputSchema!, { ...selection, range: '14d' }).ok).toBe(false);

    const range = buildReportActivityRange({
      generatedAt: '2026-08-01T10:00:00.000Z',
      hours: [{ day: '2026-07-31', hour: 21, latest: Date.parse('2026-07-31T21:30:00.000Z'), sessions: 4 }],
      period: { from: '2026-07-02', to: null, today: '2026-08-01' },
      revision: 'revision-a',
    });
    const available = { ok: true, range: JSON.parse(JSON.stringify(range)) as unknown };
    expect<unknown>(standardValidate(procedure.outputSchema!, available)).toEqual({
      ok: true,
      value: { ok: true, range },
    });
    const unavailable = {
      error: { message: 'Report data is unavailable.', reason: 'no-publication', tag: 'RevisionUnavailable' },
      ok: false,
    };
    expect<unknown>(standardValidate(procedure.outputSchema!, unavailable)).toEqual({ ok: true, value: unavailable });

    const refused = [
      { ...available, extra: true },
      { ok: true, range: { ...range, cells: [[31, 0, 1]] } },
      { ok: true, range: { ...range, cells: [[29, 21, -1]] } },
      { ok: true, range: { ...range, revision: '../private' } },
      { ok: true },
      { ...unavailable, error: { ...unavailable.error, reason: 'store-missing' } },
      { ...unavailable, requestFingerprint: 'report-manifest:v1:{}' },
      { error: unavailable.error, ok: 'maybe' },
    ];
    for (const value of refused) {
      expect(standardValidate(procedure.outputSchema!, value).ok).toBe(false);
    }
  });

  test('the perf flag output is a boolean and nothing else', () => {
    const outputSchema = reportContract.runtime.reportPerfEnabled['~orpc'].outputSchema!;
    expect(standardValidate(outputSchema, true)).toEqual({ ok: true, value: true });
    expect(standardValidate(outputSchema, false)).toEqual({ ok: true, value: false });
    expect(standardValidate(outputSchema, 'true').ok).toBe(false);
    expect(standardValidate(reportContract.projectGroup.save['~orpc'].outputSchema!, { accepted: true }).ok).toBe(true);
    expect(standardValidate(reportContract.projectGroup.save['~orpc'].outputSchema!, { accepted: false }).ok).toBe(
      false,
    );
  });

  test('the campaign label result is bounded at the served bootstrap budget', () => {
    const outputSchema = reportContract.campaign.labelOverrides['~orpc'].outputSchema!;
    const resultOfBytes = (bytes: number) => {
      const campaignLabelOverrides: { campaignKey: string; label: string }[] = [];
      for (let index = 0; ; index += 1) {
        campaignLabelOverrides.push({ campaignKey: `${index}:`, label: 'x' });
        const remaining = bytes - new TextEncoder().encode(JSON.stringify({ campaignLabelOverrides })).byteLength;
        if (remaining <= 60_000) {
          campaignLabelOverrides[index] = { campaignKey: `${index}:${'k'.repeat(remaining)}`, label: 'x' };
          return { campaignLabelOverrides };
        }
        campaignLabelOverrides[index] = { campaignKey: `${index}:${'k'.repeat(60_000)}`, label: 'x' };
      }
    };
    const atLimit = resultOfBytes(MAX_SERVED_BOOTSTRAP_BYTES);
    const overLimit = resultOfBytes(MAX_SERVED_BOOTSTRAP_BYTES + 1);
    expect(new TextEncoder().encode(JSON.stringify(atLimit)).byteLength).toBe(MAX_SERVED_BOOTSTRAP_BYTES);
    expect(new TextEncoder().encode(JSON.stringify(overLimit)).byteLength).toBe(MAX_SERVED_BOOTSTRAP_BYTES + 1);
    expect(standardValidate(outputSchema, atLimit)).toEqual({ ok: true, value: atLimit });
    expect(standardValidate(outputSchema, overLimit).ok).toBe(false);
  });

  test('the campaign procedures answer every refusal as one issue at the root', () => {
    // The public answer the hand-parser bridges gave (plan 148 C5): a refused mutation or result is one
    // issue at the root whichever check fails; an accepted one is the parser's value.
    const inputSchema = reportContract.campaign.setLabelOverride['~orpc'].inputSchema!;
    const outputSchema = reportContract.campaign.labelOverrides['~orpc'].outputSchema!;
    const refusedInputs: unknown[] = [
      'campaign',
      null,
      [],
      {},
      { campaignKey: 'campaign-a' },
      { campaignKey: 'campaign-a', label: 'Alpha', zzExtra: 1 },
      { campaignKey: '', label: 'Alpha' },
      { campaignKey: 'k'.repeat(64 * 1024 + 1), label: 'Alpha' },
      { campaignKey: 'campaign-a', label: '   ' },
      { campaignKey: 'campaign-a', label: 'x'.repeat(257) },
      { campaignKey: 'campaign-a', label: 1 },
      { campaignKey: 1, label: 1 },
    ];
    for (const input of refusedInputs) {
      expect(standardValidate(inputSchema, input)).toEqual({ ok: false, paths: [''] });
    }
    expect(standardValidate(inputSchema, { campaignKey: 'campaign-a', label: null })).toEqual({
      ok: true,
      value: { campaignKey: 'campaign-a', label: null },
    });

    const refusedOutputs: unknown[] = [
      null,
      { campaignLabelOverrides: [], zzExtra: 1 },
      {},
      { campaignLabelOverrides: {} },
      { campaignLabelOverrides: [{ campaignKey: 'campaign-a', label: ' Alpha' }] },
      {
        campaignLabelOverrides: [
          { campaignKey: 'campaign-a', label: 'Alpha' },
          { campaignKey: 'campaign-a', label: 'Beta' },
        ],
      },
      { campaignLabelOverrides: [{ campaignKey: 'campaign-a', label: 'Alpha', zzExtra: 1 }] },
    ];
    for (const output of refusedOutputs) {
      expect(standardValidate(outputSchema, output).ok).toBe(false);
    }
    expect(
      standardValidate(outputSchema, {
        campaignLabelOverrides: [
          { label: 'Alpha', campaignKey: 'campaign-a' },
          { campaignKey: 'campaign-b', label: 'Alpha' },
        ],
      }),
    ).toEqual({
      ok: true,
      value: {
        campaignLabelOverrides: [
          { campaignKey: 'campaign-a', label: 'Alpha' },
          { campaignKey: 'campaign-b', label: 'Alpha' },
        ],
      },
    });
  });
});

describe('focused Overview answer carried to the browser', () => {
  const session = (name: string, day: number, measured: boolean, parent: string | null = null): SerializedRow => ({
    activeDate: `2026-07-0${day}T10:00:00.000Z`,
    calls: 1,
    costActual: null,
    costApprox: measured ? day : 0,
    costKnown: measured,
    costQuota: 0,
    date: `2026-07-0${day}T09:00:00.000Z`,
    durationMs: day * 60_000,
    endDate: `2026-07-0${day}T10:00:00.000Z`,
    freshTokens: measured ? day * 3 : 0,
    harness: 'Claude Code',
    lineDelta: 0,
    linesAdded: 0,
    linesDeleted: 0,
    model: measured ? 'claude-opus-4-6' : 'usage unavailable',
    name,
    project: 'example-project',
    provider: 'Anthropic',
    sessionLabel: name,
    source: {
      harnessKey: 'claude',
      machineId: 'machine-a',
      machineLabel: 'Machine A',
      ...(parent === null ? {} : { parentSourceSessionId: parent }),
      rootSourceSessionId: parent ?? name,
      sourceSessionId: name,
    },
    tokCr: measured ? day : 0,
    tokCw: measured ? day : 0,
    tokIn: measured ? day : 0,
    tokOut: measured ? day : 0,
    tokenTotal: measured ? day * 4 : 0,
    tools: 0,
    turns: 1,
    ...(measured ? {} : { usageUnavailable: true }),
  });
  const rows = [
    session('earlier-measured', 1, true),
    session('earlier-without-counters', 2, false),
    session('measured', 3, true),
    session('without-counters', 4, false),
    session('child-without-counters', 4, false, 'measured'),
  ];
  const support: FocusedReportSupport = {
    analytics: {
      averageDurationMs: null,
      byHarness: [],
      byModel: [],
      byProvider: [],
      costPer100Lines: null,
      durationMs: 0,
      durationRows: 0,
      lineCount: 0,
      linesA: 0,
      linesD: 0,
      meanCost: 0,
      medianCost: 0,
      pricedCount: 0,
      recentSessions: 0,
      sessionCount: rows.length,
      tools: 0,
      totalCost: 0,
      turns: 0,
      unpricedCount: 0,
    },
    filters: { limit: null, minTokens: 0, project: null, since: null, sort: 'date' },
    generatedAt: '2026-07-13T12:00:00.000Z',
    omittedRows: 0,
    projectGroupConfigs: [],
    projectGroups: [],
    timeZone: 'UTC',
    warnings: [],
  };
  const request: FocusedOverviewRequest = {
    includeAdvanced: true,
    query: { ...query, range: { from: '2026-07-03T00:00:00.000Z', to: '2026-07-04T23:59:59.999Z' } },
    timeline: { dimension: 'model', granularity: 'day' },
  };

  test('keeps the sessions without token counters of the headline, the comparison and the session items', () => {
    const answer = projectFocusedOverview(rows, support, request);
    const served = {
      data: answer,
      ok: true,
      requestFingerprint: focusedOverviewFingerprint(request),
      revision: query.revision,
    };
    // The server's output schema, then the wire, then the parse the browser's report client runs.
    const output = standardValidate(reportContract.report.focusedOverview['~orpc'].outputSchema!, served);
    if (!output.ok) {
      throw new Error(`The output schema refused the answer at ${output.paths.join(', ')}`);
    }
    const received = parseFocusedOverviewServerResult(JSON.parse(JSON.stringify(output.value)), request);
    if (!received.ok) {
      throw new Error('The answer must reach the browser as a success');
    }
    const { summary, view } = received.data;
    expect(summary).toMatchObject({ sessionCount: 3, unmeasuredSessions: 2 });
    expect(view.previousSummary).toMatchObject({ sessionCount: 2, unmeasuredSessions: 1 });
    expect(
      Object.fromEntries(view.topSessions.map((item) => [item.label, [item.sessionCount, item.unmeasuredSessions]])),
    ).toEqual({ measured: [2, 1] });
    expect(view.records?.longest).toMatchObject({ label: 'without-counters', sessionCount: 1, unmeasuredSessions: 1 });
    expect(view.records?.topCost).toMatchObject({ label: 'measured', sessionCount: 2, unmeasuredSessions: 1 });
  });

  test('refuses an answer whose count exceeds the session count before the browser reads it', () => {
    const answer = projectFocusedOverview(rows, support, request);
    const served = {
      data: { ...answer, summary: { ...answer.summary, unmeasuredSessions: answer.summary.sessionCount + 1 } },
      ok: true,
      requestFingerprint: focusedOverviewFingerprint(request),
      revision: query.revision,
    };
    expect(() => parseFocusedOverviewServerResult(served, request)).toThrow(
      'overview summary.unmeasuredSessions exceeds its sessionCount',
    );
  });
});
