import { describe, expect, test } from 'bun:test';
import {
  type FocusedBreakdownRequest,
  type FocusedOverviewRequest,
  focusedBreakdownFingerprint,
  focusedOverviewFingerprint,
  focusedRevisionFingerprint,
} from '@ai-usage/report-core/focused-report-query';
import { buildReportActivityRange } from '@ai-usage/report-core/report-activity-range';
import { parseWebUsageEngineCommand } from '@ai-usage/usage-engine-control';
import type { UsageEngineControlClient } from '@ai-usage/usage-engine-control/client';
import type { SaveProjectGroupsInput } from '@ai-usage/web-contract/report';
import { call } from '@orpc/server';
import { saveProjectGroupsForServer } from '../../../server/report-payload.server';
import { UsageEngineCommandCompletionError } from '../../../server/usage-engine-command.server';
import { createReportRpcRouter, ReportRpcServiceError, type ReportRpcServices } from './report';

const revision = 'revision-a';
const query = {
  filters: { fields: {}, harness: [], machine: [], origin: [], query: '' },
  range: { from: null, to: null },
  revision,
};
const overviewInput: FocusedOverviewRequest = {
  includeAdvanced: false,
  query,
  timeline: { dimension: 'provider', granularity: 'day' },
};
const breakdownInput: FocusedBreakdownRequest = { query };
const quotaInput = {
  from: '2026-08-01T00:00:00.000Z',
  maximumPoints: 1000,
  to: '2026-08-02T00:00:00.000Z',
} as const;

const reportManifest = {
  manifest: {
    captureFingerprint: 'capture-a',
    expiresAt: 2,
    generatedAt: '2026-08-01T00:00:00.000Z',
    publishedAt: 1,
    revision,
    rowsBytes: 10,
    supportBytes: 20,
  },
  ok: true,
  requestFingerprint: 'report-manifest:v1:{}',
} as const;

const bootstrapUnavailable = {
  error: { message: 'Revision unavailable.', reason: 'no-publication', tag: 'RevisionUnavailable' },
  ok: false,
  requestFingerprint: 'report-manifest:v1:{}',
} as const;

const activityRange = {
  ok: true,
  range: buildReportActivityRange({
    generatedAt: '2026-08-01T10:00:00.000Z',
    hours: [{ day: '2026-08-01', hour: 9, latest: Date.parse('2026-08-01T09:40:00.000Z'), sessions: 3 }],
    period: { from: '2026-07-02', to: null, today: '2026-08-01' },
    revision,
  }),
} as const;
const activitySelection = { harness: ['Codex'], machine: [], origin: [], range: '7d' };

const quotaResult = {
  coverage: [],
  generatedAt: '2026-08-02T00:00:00.000Z',
  latest: [],
  points: [],
  skipped: 0,
  truncated: false,
};

const focusedFailure = (requestFingerprint: string) =>
  ({
    error: { message: 'Query failed.', revision, tag: 'QueryFailed' },
    ok: false,
    requestFingerprint,
    revision,
  }) as const;

const createServices = (
  seen: Array<{ operation: string; signal: AbortSignal | undefined }> = [],
): ReportRpcServices => ({
  getCampaignLabelOverrides: ({ signal }) => {
    seen.push({ operation: 'campaign.labelOverrides', signal });
    return Promise.resolve({ campaignLabelOverrides: [] });
  },
  getResetTimeline: ({ signal }) => {
    seen.push({ operation: 'quota.announcements', signal });
    return Promise.resolve({ checkedAt: quotaResult.generatedAt, events: [], stale: false });
  },
  getProviderQuotaHistory: (_input, { signal }) => {
    seen.push({ operation: 'quota.history', signal });
    return Promise.resolve(quotaResult);
  },
  getReportActivityRange: (_selection, { signal }) => {
    seen.push({ operation: 'report.activityRange', signal });
    return Promise.resolve(activityRange);
  },
  getReportPerfEnabled: ({ signal }) => {
    seen.push({ operation: 'runtime.reportPerfEnabled', signal });
    return Promise.resolve(true);
  },
  getReportRevisionBootstrap: ({ signal }) => {
    seen.push({ operation: 'report.revisionBootstrap', signal });
    return Promise.resolve(bootstrapUnavailable);
  },
  getReportRevisionManifest: ({ signal }) => {
    seen.push({ operation: 'report.revisionManifest', signal });
    return Promise.resolve(reportManifest);
  },
  runFocusedBreakdown: (_input, { signal }) => {
    seen.push({ operation: 'report.focusedBreakdown', signal });
    return Promise.resolve(focusedFailure(focusedBreakdownFingerprint(breakdownInput)));
  },
  runFocusedOverview: (_input, { signal }) => {
    seen.push({ operation: 'report.focusedOverview', signal });
    return Promise.resolve(focusedFailure(focusedOverviewFingerprint(overviewInput)));
  },
  runFocusedSupport: (input, { signal }) => {
    seen.push({ operation: 'report.focusedSupport', signal });
    return Promise.resolve(focusedFailure(focusedRevisionFingerprint('support', input)));
  },
  saveProjectGroups: (_input, { signal }) => {
    seen.push({ operation: 'projectGroup.save', signal });
    return Promise.resolve({ accepted: true as const });
  },
  setCampaignLabelOverride: (_input, { signal }) => {
    seen.push({ operation: 'campaign.setLabelOverride', signal });
    return Promise.resolve({ campaignLabelOverrides: [{ campaignKey: 'campaign-a', label: 'Alpha' }] });
  },
});

const publicErrorData = (error: unknown): unknown => {
  if (!(typeof error === 'object' && error !== null && 'data' in error)) {
    throw new Error('Expected public error data.');
  }
  return error.data;
};

const caught = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Expected the procedure to reject.');
};

describe('report RPC handler', () => {
  test('rejects a raw overlong search at both procedures before a reader runs', async () => {
    const seen: Array<{ operation: string; signal: AbortSignal | undefined }> = [];
    const router = createReportRpcRouter(createServices(seen));
    for (const text of [
      'x'.repeat(513),
      'İ'.repeat(513),
      'i\u0307'.repeat(257),
      ' '.repeat(513),
      `${'x'.repeat(512)} `,
      `${'İ'.repeat(512)} `,
    ]) {
      const input = { ...query, filters: { ...query.filters, query: text } };
      expect(await caught(call(router.report.focusedOverview, { ...overviewInput, query: input }))).toMatchObject({
        code: 'BAD_REQUEST',
      });
      expect(await caught(call(router.report.focusedBreakdown, { query: input }))).toMatchObject({
        code: 'BAD_REQUEST',
      });
    }
    expect(seen).toEqual([]);
  });

  test('dispatches all twelve operations through injected services and forwards the request signal', async () => {
    const seen: Array<{ operation: string; signal: AbortSignal | undefined }> = [];
    const router = createReportRpcRouter(createServices(seen));
    const signal = new AbortController().signal;

    await call(router.campaign.labelOverrides, {}, { signal });
    await call(router.campaign.setLabelOverride, { campaignKey: 'campaign-a', label: 'Alpha' }, { signal });
    await call(
      router.projectGroup.save,
      {
        command: 'replace-project-groups-by-reference',
        projectGroups: [
          {
            id: 'group-a',
            name: 'Group A',
            sources: [`project-source:${'a'.repeat(64)}`],
          },
        ],
        revision: 'publication-a',
      },
      { signal },
    );
    await call(router.quota.announcements, {}, { signal });
    await call(router.quota.history, quotaInput, { signal });
    await call(router.report.activityRange, activitySelection, { signal });
    await call(router.report.focusedBreakdown, breakdownInput, { signal });
    await call(router.report.focusedOverview, overviewInput, { signal });
    await call(router.report.focusedSupport, { revision }, { signal });
    await call(router.report.revisionBootstrap, {}, { signal });
    await call(router.report.revisionManifest, {}, { signal });
    await call(router.runtime.reportPerfEnabled, {}, { signal });

    expect(seen.map(({ operation }) => operation)).toEqual([
      'campaign.labelOverrides',
      'campaign.setLabelOverride',
      'projectGroup.save',
      'quota.announcements',
      'quota.history',
      'report.activityRange',
      'report.focusedBreakdown',
      'report.focusedOverview',
      'report.focusedSupport',
      'report.revisionBootstrap',
      'report.revisionManifest',
      'runtime.reportPerfEnabled',
    ]);
    expect(seen.every((entry) => entry.signal === signal)).toBe(true);
  });

  test('rejects a focused response whose identity does not match its request', async () => {
    const services = createServices();
    const router = createReportRpcRouter({
      ...services,
      runFocusedSupport: () => Promise.resolve(focusedFailure('wrong-fingerprint')),
    });

    const error = await caught(call(router.report.focusedSupport, { revision }));

    expect(error).toMatchObject({
      code: 'IncompatibleStore',
      data: {},
      message: 'The requested report support data is unavailable.',
    });
  });

  test('maps explicit service failures to typed public errors', async () => {
    const services = createServices();
    const router = createReportRpcRouter({
      ...services,
      getReportRevisionManifest: () => {
        throw new ReportRpcServiceError('Unavailable', 'Revision cache is warming.', 'warming');
      },
    });

    const error = await caught(call(router.report.revisionManifest, {}));

    expect(error).toMatchObject({
      code: 'Unavailable',
      data: { reason: 'warming' },
      message: 'Revision cache is warming.',
    });
  });

  describe('a project group save the engine refuses', () => {
    const saveInput: SaveProjectGroupsInput = {
      command: 'replace-project-groups-by-reference',
      projectGroups: [{ id: 'group-a', name: 'Group A', sources: [`project-source:${'a'.repeat(64)}`] }],
      revision: 'publication-a',
    };
    const unusedControl: UsageEngineControlClient = {
      cancelCommand: () => Promise.reject(new Error('Unexpected command cancellation')),
      changes: () => ({
        [Symbol.asyncIterator]: () => ({
          next: () => Promise.reject(new Error('Unexpected event subscription')),
        }),
      }),
      execute: () => Promise.reject(new Error('Unexpected command admission')),
      getStatus: () => Promise.reject(new Error('Unexpected status read')),
    };
    /** The public error a save gets when the engine fails its command with `code`, through the server's save. */
    const publicErrorFor = async (code: UsageEngineCommandCompletionError['code']): Promise<unknown> => {
      const router = createReportRpcRouter({
        ...createServices(),
        saveProjectGroups: async (input) => {
          const command = parseWebUsageEngineCommand(input);
          if (command.command !== 'replace-project-groups-by-reference') {
            throw new Error('Expected a project group reference command.');
          }
          await saveProjectGroupsForServer(command, unusedControl, () =>
            Promise.reject(new UsageEngineCommandCompletionError(code, 'Usage engine command failed.')),
          );
          return { accepted: true as const };
        },
      });
      const error = await caught(call(router.projectGroup.save, saveInput));
      if (!(typeof error === 'object' && error !== null && 'toJSON' in error && typeof error.toJSON === 'function')) {
        throw new Error('Expected a public error.');
      }
      return JSON.stringify(error.toJSON());
    };

    test('as stale is a conflict that says what changed and when to save again', async () => {
      expect(await publicErrorFor('project-groups-stale')).toBe(
        JSON.stringify({
          defined: true,
          code: 'Conflict',
          status: 500,
          message: 'Project groups changed since this report was read. Save again once it shows the new data.',
          data: { reason: 'project-groups-stale' },
        }),
      );
    });

    test('for any other reason keeps the unavailable answer', async () => {
      for (const code of ['command-rejected', 'command-failed', 'engine-unavailable', 'timeout'] as const) {
        expect(await publicErrorFor(code)).toBe(
          JSON.stringify({
            defined: true,
            code: 'EngineUnavailable',
            status: 500,
            message: 'Project groups are temporarily unavailable.',
            data: {},
          }),
        );
      }
    });
  });

  test('filters service reasons through the public error schema', async () => {
    const errorForReason = async (reason: string): Promise<unknown> => {
      const router = createReportRpcRouter({
        ...createServices(),
        getReportRevisionManifest: () => {
          throw new ReportRpcServiceError('Unavailable', 'Revision cache is unavailable.', reason);
        },
      });
      return await caught(call(router.report.revisionManifest, {}));
    };

    const validError = await errorForReason('schema-too-new');
    expect(validError).toMatchObject({ code: 'Unavailable' });
    expect(publicErrorData(validError)).toEqual({ reason: 'schema-too-new' });
    for (const invalidReason of ['schema.too-new', '0bad']) {
      const invalidError = await errorForReason(invalidReason);
      expect(invalidError).toMatchObject({ code: 'Unavailable' });
      expect(publicErrorData(invalidError)).toEqual({});
    }
  });

  test('preserves the exact cancellation reason before and after service awaits', async () => {
    const preAwaitReason = new Error('cancelled before service acquisition');
    const preAwaitController = new AbortController();
    preAwaitController.abort(preAwaitReason);
    let serviceCalls = 0;
    const preAwaitRouter = createReportRpcRouter({
      ...createServices(),
      getReportRevisionManifest: () => {
        serviceCalls += 1;
        return Promise.resolve(reportManifest);
      },
    });

    const preAwaitError = await caught(
      call(preAwaitRouter.report.revisionManifest, {}, { signal: preAwaitController.signal }),
    );
    expect(preAwaitError).toBe(preAwaitReason);
    expect(serviceCalls).toBe(0);

    let markServiceEntered: (() => void) | undefined;
    const serviceEntered = new Promise<void>((resolve) => {
      markServiceEntered = resolve;
    });
    let releaseService: ((value: typeof reportManifest) => void) | undefined;
    const serviceResult = new Promise<typeof reportManifest>((resolve) => {
      releaseService = resolve;
    });
    const postAwaitController = new AbortController();
    const postAwaitRouter = createReportRpcRouter({
      ...createServices(),
      getReportRevisionManifest: () => {
        markServiceEntered?.();
        return serviceResult;
      },
    });
    const request = call(postAwaitRouter.report.revisionManifest, {}, { signal: postAwaitController.signal });
    await serviceEntered;
    const postAwaitReason = new Error('cancelled during service await');
    postAwaitController.abort(postAwaitReason);
    releaseService?.(reportManifest);

    expect(await caught(request)).toBe(postAwaitReason);
  });

  test('normalizes a non-Error cancellation reason', async () => {
    const controller = new AbortController();
    const reason = { operation: 'report.revisionManifest', reason: 'superseded' };
    controller.abort(reason);
    const router = createReportRpcRouter(createServices());

    const error = await caught(call(router.report.revisionManifest, {}, { signal: controller.signal }));

    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ cause: reason, message: 'The report operation was cancelled.' });
  });

  test('answers the activity range and its closed unavailable reason as values', async () => {
    const unavailable = {
      error: { message: 'Report data is unavailable.', reason: 'no-store', tag: 'RevisionUnavailable' },
      ok: false,
    } as const;
    const available = createReportRpcRouter(createServices());
    const missing = createReportRpcRouter({
      ...createServices(),
      getReportActivityRange: () => Promise.resolve(unavailable),
    });

    expect(await call(available.report.activityRange, activitySelection)).toEqual(activityRange);
    expect(await call(missing.report.activityRange, activitySelection)).toEqual(unavailable);
  });

  test('hands the validated selection to the activity range service and refuses any other input', async () => {
    const asked: unknown[] = [];
    const router = createReportRpcRouter({
      ...createServices(),
      getReportActivityRange: (selection) => {
        asked.push(selection);
        return Promise.resolve(activityRange);
      },
    });

    await call(router.report.activityRange, activitySelection);
    expect(asked).toEqual([activitySelection]);

    for (const refused of [{}, { ...activitySelection, range: '14d' }, { ...activitySelection, origin: ['robot'] }]) {
      expect(await caught(call(router.report.activityRange, refused as never))).toMatchObject({ code: 'BAD_REQUEST' });
    }
    expect(asked).toHaveLength(1);
  });

  test('maps activity range failures to typed public errors without leaking their detail', async () => {
    const typed = createReportRpcRouter({
      ...createServices(),
      getReportActivityRange: () => {
        throw new ReportRpcServiceError('IncompatibleStore', 'The store is newer than this version.', 'schema-too-new');
      },
    });
    expect(await caught(call(typed.report.activityRange, activitySelection))).toMatchObject({
      code: 'IncompatibleStore',
      data: { reason: 'schema-too-new' },
    });

    const raw = createReportRpcRouter({
      ...createServices(),
      getReportActivityRange: () => Promise.reject(new Error('read failed at /private/usage.sqlite')),
    });
    const error = await caught(call(raw.report.activityRange, activitySelection));
    expect(error).toMatchObject({
      code: 'Unavailable',
      data: {},
      message: 'The activity range is temporarily unavailable.',
    });
    expect(JSON.stringify(error)).not.toContain('/private/');

    const malformed = createReportRpcRouter({
      ...createServices(),
      getReportActivityRange: () =>
        Promise.resolve({ ok: true, range: { ...activityRange.range, cells: [[31, 0, 1]] } }),
    });
    expect(await caught(call(malformed.report.activityRange, activitySelection))).toMatchObject({
      message: 'Output validation failed',
    });
  });

  test('never exposes raw unknown service failures', async () => {
    const services = createServices();
    const router = createReportRpcRouter({
      ...services,
      getCampaignLabelOverrides: () => {
        throw new Error('read failed at /private/history.jsonl');
      },
    });

    const error = await caught(call(router.campaign.labelOverrides, {}));
    expect(error).toMatchObject({
      code: 'Unavailable',
      data: {},
      message: 'Campaign labels are temporarily unavailable.',
    });
    expect(JSON.stringify(error)).not.toContain('/private/history.jsonl');
  });
});
