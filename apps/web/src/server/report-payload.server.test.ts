import { expect, test } from 'bun:test';
import {
  type FocusedReportSupport,
  focusedRevisionFingerprint,
  projectFocusedSupport,
} from '@ai-usage/report-core/focused-report-query';
import {
  buildReportActivityRange,
  defaultReportActivitySelection,
  type ReportActivitySelection,
} from '@ai-usage/report-core/report-activity-range';
import {
  parseUsageEngineCommandCompletion,
  parseUsageEngineCommandResult,
  parseWebUsageEngineCommand,
  USAGE_ENGINE_PROTOCOL_VERSION,
} from '@ai-usage/usage-engine-control';
import type { UsageEngineControlClient } from '@ai-usage/usage-engine-control/client';
import { type ServedReportRevisionManifest, UsageStoreError } from '@ai-usage/usage-store/reader';
import { reportManifestRequestFingerprint } from '../lib/features/report/web-report-payload';
import { demoReportPayload } from '../lib/foundation/report-data';
import { ReportRpcServiceError } from '../lib/server/rpc/report';
import {
  getReportActivityRangeForServer,
  getReportRevisionBootstrapForServer,
  getReportRevisionManifestForServer,
  reportUnavailableReasonFor,
  saveProjectGroupsForServer,
  saveProjectGroupsFromRequestForServer,
} from './report-payload.server';
import { UsageEngineCommandCompletionError } from './usage-engine-command.server';
import type { UsageReadModel } from './usage-read-model.server';

const revision = 'revision-a';

const storeManifest: ServedReportRevisionManifest = {
  captureFingerprint: 'a'.repeat(64),
  expiresAt: 4000,
  generatedAt: demoReportPayload.generatedAt,
  machineFleetGeneration: 2,
  projectionBytes: 12_000,
  publishedAt: 2000,
  revision,
  rowCount: demoReportPayload.rows.length,
  rowsBytes: 10_000,
  supportBytes: 2000,
  usageStoreGeneration: 3,
};

const focusedSupport = () => {
  const { rows: _rows, tableRows: _tableRows, ...support } = demoReportPayload;
  return projectFocusedSupport(
    support as FocusedReportSupport,
    { harness: ['codex'], machine: [], truncated: false },
    { revision },
  );
};

const readModelWith = (overrides: Partial<UsageReadModel> = {}): UsageReadModel => ({
  queryRevision: () => Promise.reject(new Error('Unexpected exact revision query')),
  readCurrentActivityRange: () => Promise.reject(new Error('Unexpected activity range read')),
  readCurrentBootstrap: () => Promise.resolve({ manifest: storeManifest, support: focusedSupport() }),
  readCurrentLocalProjectSources: () => Promise.resolve({ revision, sources: [] }),
  readCurrentManifest: () => Promise.resolve(storeManifest),
  readSkillObservations: () => Promise.reject(new Error('Unexpected skill observation read')),
  readLocalMergeBundle: () => Promise.reject(new Error('Unexpected merge export read')),
  readLocalMachine: () => Promise.reject(new Error('Unexpected local machine read')),
  readLocalRowLastSeen: () => Promise.reject(new Error('Unexpected last-seen read')),
  readSessionLaunches: () => Promise.reject(new Error('Unexpected launch read')),
  readSyncFleet: () => Promise.reject(new Error('Unexpected Sync fleet read')),
  ...overrides,
});

test('returns the current manifest and support bootstrap from one read-model call', async () => {
  let bootstrapReads = 0;
  let manifestReads = 0;
  const result = await getReportRevisionBootstrapForServer(
    readModelWith({
      readCurrentBootstrap: () => {
        bootstrapReads += 1;
        return Promise.resolve({ manifest: storeManifest, support: focusedSupport() });
      },
      readCurrentManifest: () => {
        manifestReads += 1;
        return Promise.resolve(storeManifest);
      },
    }),
  );

  expect({ bootstrapReads, manifestReads }).toEqual({ bootstrapReads: 1, manifestReads: 0 });
  expect(result).toMatchObject({
    bootstrap: {
      requestFingerprint: focusedRevisionFingerprint('support', { revision }),
      revision,
    },
    manifest: {
      captureFingerprint: storeManifest.captureFingerprint,
      expiresAt: storeManifest.expiresAt,
      generatedAt: storeManifest.generatedAt,
      publishedAt: storeManifest.publishedAt,
      revision,
      rowsBytes: storeManifest.rowsBytes,
      supportBytes: storeManifest.supportBytes,
    },
    ok: true,
    requestFingerprint: reportManifestRequestFingerprint,
  });
});

test('reads a manifest without contacting the engine or requesting publication', async () => {
  let manifestReads = 0;
  const result = await getReportRevisionManifestForServer(
    readModelWith({
      readCurrentManifest: () => {
        manifestReads += 1;
        return Promise.resolve(storeManifest);
      },
    }),
  );

  expect(manifestReads).toBe(1);
  expect(result.ok).toBe(true);
  if (!result.ok) {
    throw new Error('Expected the current revision manifest.');
  }
  expect(String(result.manifest.revision)).toBe(revision);
});

test('uses the mode-aware read-model resolver when no direct model is injected', async () => {
  let resolutions = 0;

  const result = await getReportRevisionManifestForServer(undefined, () => {
    resolutions += 1;
    return Promise.resolve(readModelWith());
  });

  expect(resolutions).toBe(1);
  expect(result).toMatchObject({ manifest: { revision }, ok: true });
});

test('returns a stable unavailable result when the read-only store cannot be opened', async () => {
  const unavailable = readModelWith({
    readCurrentBootstrap: () => Promise.reject({ reason: 'store-missing' }),
    readCurrentManifest: () => Promise.reject({ reason: 'store-missing' }),
  });

  expect(await getReportRevisionBootstrapForServer(unavailable)).toEqual({
    error: { message: 'Report data is unavailable.', reason: 'no-store', tag: 'RevisionUnavailable' },
    ok: false,
    requestFingerprint: reportManifestRequestFingerprint,
  });
  expect(await getReportRevisionManifestForServer(unavailable)).toEqual({
    error: { message: 'Report data is unavailable.', reason: 'no-store', tag: 'RevisionUnavailable' },
    ok: false,
    requestFingerprint: reportManifestRequestFingerprint,
  });
});

test.each([
  ['store-missing', 'no-store'],
  ['revision-unavailable', 'no-publication'],
  ['schema-too-new', 'store-newer'],
  ['schema-too-old', 'store-older'],
  ['corrupt', 'store-corrupt'],
  ['busy', 'store-busy'],
  ['storage-failure', 'read-failed'],
  ['migration-failure', 'read-failed'],
] as const)(
  'maps the store failure %s to the closed reason %s without forwarding its message',
  async (storeReason, expected) => {
    const cause = new UsageStoreError({
      message: 'read /private/store/usage.sqlite: failed',
      operation: 'read',
      reason: storeReason,
    });
    expect(reportUnavailableReasonFor(cause)).toBe(expected);
    const failing = readModelWith({
      readCurrentBootstrap: () => Promise.reject(cause),
      readCurrentManifest: () => Promise.reject(cause),
    });
    const bootstrap = await getReportRevisionBootstrapForServer(failing);
    const manifest = await getReportRevisionManifestForServer(failing);
    for (const result of [bootstrap, manifest]) {
      expect(result).toEqual({
        error: { message: 'Report data is unavailable.', reason: expected, tag: 'RevisionUnavailable' },
        ok: false,
        requestFingerprint: reportManifestRequestFingerprint,
      });
      expect(JSON.stringify(result)).not.toContain('/private/');
    }
  },
);

test('answers the activity range of the selection from its own read, never through the bootstrap', async () => {
  const range = buildReportActivityRange({
    generatedAt: demoReportPayload.generatedAt,
    hours: [{ day: '2026-06-11', hour: 10, latest: Date.parse(demoReportPayload.generatedAt) - 60_000, sessions: 2 }],
    period: { from: '2026-06-05', to: '2026-06-11', today: '2026-06-11' },
    revision,
  });
  const week: ReportActivitySelection = { ...defaultReportActivitySelection, harness: ['Codex'], range: '7d' };
  const asked: ReportActivitySelection[] = [];
  const result = await getReportActivityRangeForServer(
    week,
    readModelWith({
      readCurrentActivityRange: (selection) => {
        asked.push(selection);
        return Promise.resolve(range);
      },
      readCurrentBootstrap: () => Promise.reject(new Error('The bootstrap must not be read.')),
    }),
  );

  expect(asked).toEqual([week]);
  expect(result).toEqual({ ok: true, range });
});

test.each([
  ['store-missing', 'no-store'],
  ['revision-unavailable', 'no-publication'],
  ['schema-too-new', 'store-newer'],
  ['busy', 'store-busy'],
  ['storage-failure', 'read-failed'],
] as const)(
  'keeps the activity range store failure %s typed as the closed reason %s',
  async (storeReason, expected) => {
    const cause = new UsageStoreError({
      message: 'read /private/store/usage.sqlite: failed',
      operation: 'read',
      reason: storeReason,
    });
    const result = await getReportActivityRangeForServer(
      defaultReportActivitySelection,
      readModelWith({ readCurrentActivityRange: () => Promise.reject(cause) }),
    );

    expect(result).toEqual({
      error: { message: 'Report data is unavailable.', reason: expected, tag: 'RevisionUnavailable' },
      ok: false,
    });
    expect(JSON.stringify(result)).not.toContain('/private/');
  },
);

test('propagates a cancelled activity range read instead of answering unavailable', async () => {
  const controller = new AbortController();
  const result = getReportActivityRangeForServer(
    defaultReportActivitySelection,
    readModelWith({
      readCurrentActivityRange: () => {
        controller.abort();
        return Promise.reject(new Error('aborted read'));
      },
    }),
    undefined,
    { signal: controller.signal },
  );

  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
});

test('maps a failure that is not a store error to read-failed', () => {
  expect(reportUnavailableReasonFor(new Error('engine exploded'))).toBe('read-failed');
  expect(reportUnavailableReasonFor({ reason: 'not-a-store-reason' })).toBe('read-failed');
  expect(reportUnavailableReasonFor(undefined)).toBe('read-failed');
});

test('forwards only an opaque revision-keyed project group command to the engine', async () => {
  const command = parseWebUsageEngineCommand({
    command: 'replace-project-groups-by-reference',
    projectGroups: [
      {
        id: 'group-a',
        name: 'Group A',
        sources: [`project-source:${'a'.repeat(64)}`],
      },
    ],
    revision,
  });
  if (command.command !== 'replace-project-groups-by-reference') {
    throw new Error('Expected a project group reference command fixture.');
  }
  let received: unknown;
  const control: UsageEngineControlClient = {
    cancelCommand: () => Promise.reject(new Error('Unexpected command cancellation')),
    changes: () => ({
      [Symbol.asyncIterator]: () => ({
        next: () => Promise.reject(new Error('Unexpected event subscription')),
      }),
    }),
    execute: (value) => {
      received = value;
      return Promise.resolve(
        parseUsageEngineCommandResult({
          admission: 'accepted',
          commandId: 'command-a',
          instanceId: 'instance-a',
          ok: true,
          protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
        }),
      );
    },
    getStatus: () => Promise.reject(new Error('Unexpected status read')),
  };

  expect(
    await saveProjectGroupsForServer(command, control, (_control, value) => {
      received = value;
      return Promise.resolve(
        parseUsageEngineCommandCompletion({
          command: 'replace-project-groups-by-reference',
          commandId: 'command-a',
          completedAt: '2026-07-30T10:00:00.000Z',
          output: { kind: 'none' },
          state: 'succeeded',
        }),
      );
    }),
  ).toEqual({ accepted: true });
  expect(received).toEqual(command);
  expect(JSON.stringify(received)).not.toContain('/');
});

const failingProjectGroupSave = async (failure: UsageEngineCommandCompletionError): Promise<unknown> => {
  const command = parseWebUsageEngineCommand({
    command: 'replace-project-groups-by-reference',
    projectGroups: [{ id: 'group-a', name: 'Group A', sources: [`project-source:${'a'.repeat(64)}`] }],
    revision,
  });
  if (command.command !== 'replace-project-groups-by-reference') {
    throw new Error('Expected a project group reference command fixture.');
  }
  const control: UsageEngineControlClient = {
    cancelCommand: () => Promise.reject(new Error('Unexpected command cancellation')),
    changes: () => ({
      [Symbol.asyncIterator]: () => ({
        next: () => Promise.reject(new Error('Unexpected event subscription')),
      }),
    }),
    execute: () => Promise.reject(new Error('Unexpected command admission')),
    getStatus: () => Promise.reject(new Error('Unexpected status read')),
  };
  try {
    await saveProjectGroupsForServer(command, control, () => Promise.reject(failure));
  } catch (error) {
    return error;
  }
  throw new Error('Expected the project group save to fail.');
};

test('answers a project group replacement the engine refused as stale with a conflict and its sentence', async () => {
  const error = await failingProjectGroupSave(
    new UsageEngineCommandCompletionError('project-groups-stale', 'The project groups changed after they were read.'),
  );
  expect(error).toBeInstanceOf(ReportRpcServiceError);
  expect(error).toMatchObject({
    family: 'Conflict',
    message: 'Project groups changed since this report was read. Save again once it shows the new data.',
    reason: 'project-groups-stale',
  });
});

test('passes every other engine failure of a project group save through unchanged', async () => {
  for (const code of ['command-rejected', 'command-failed', 'engine-unavailable', 'preview-stale'] as const) {
    const failure = new UsageEngineCommandCompletionError(code, 'Usage engine command failed.');
    expect(await failingProjectGroupSave(failure)).toBe(failure);
  }
});

test('rejects project group mutations from an untrusted Host before engine admission', async () => {
  const command = parseWebUsageEngineCommand({
    command: 'replace-project-groups-by-reference',
    projectGroups: [],
    revision,
  });
  if (command.command !== 'replace-project-groups-by-reference') {
    throw new Error('Expected a project group reference command fixture.');
  }
  let admissions = 0;
  const control: UsageEngineControlClient = {
    cancelCommand: () => Promise.reject(new Error('Unexpected command cancellation')),
    changes: () => ({
      [Symbol.asyncIterator]: () => ({
        next: () => Promise.reject(new Error('Unexpected event subscription')),
      }),
    }),
    execute: () => {
      admissions += 1;
      return Promise.reject(new Error('Unexpected command admission'));
    },
    getStatus: () => Promise.reject(new Error('Unexpected status read')),
  };

  try {
    await saveProjectGroupsFromRequestForServer(
      new Request('http://attacker.example/rpc/projectGroup/save', {
        headers: { host: 'attacker.example' },
        method: 'POST',
      }),
      command,
      control,
    );
    throw new Error('Expected an untrusted Host rejection.');
  } catch (error) {
    expect(error).toBeInstanceOf(Response);
    expect(error instanceof Response ? error.status : 0).toBe(403);
  }
  expect(admissions).toBe(0);
});

test('propagates an aborted project group request before engine admission', async () => {
  const command = parseWebUsageEngineCommand({
    command: 'replace-project-groups-by-reference',
    projectGroups: [],
    revision,
  });
  if (command.command !== 'replace-project-groups-by-reference') {
    throw new Error('Expected a project group reference command fixture.');
  }
  let controlCalls = 0;
  const control: UsageEngineControlClient = {
    cancelCommand: () => Promise.reject(new Error('Unexpected command cancellation')),
    changes: () => {
      controlCalls += 1;
      return {
        [Symbol.asyncIterator]: () => ({
          next: () => Promise.reject(new Error('Unexpected event subscription')),
        }),
      };
    },
    execute: () => {
      controlCalls += 1;
      return Promise.reject(new Error('Unexpected command admission'));
    },
    getStatus: () => {
      controlCalls += 1;
      return Promise.reject(new Error('Unexpected status read'));
    },
  };
  const abort = new AbortController();
  abort.abort();
  const request = new Request('http://localhost:3000/rpc/projectGroup/save', {
    headers: { host: 'localhost:3000', origin: 'http://localhost:3000' },
    method: 'POST',
    signal: abort.signal,
  });

  await expect(saveProjectGroupsFromRequestForServer(request, command, control)).rejects.toMatchObject({
    code: 'aborted',
  });
  expect(controlCalls).toBe(0);
});
