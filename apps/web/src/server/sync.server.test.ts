import { expect, test } from 'bun:test';
import {
  createUsageMergeBundle,
  parseUsageMergeBundle,
  type UsageMergeBundle,
} from '@ai-usage/report-core/merge-bundle';
import { actualCost, normalizeUsageRow } from '@ai-usage/report-core/usage-row';
import { UsageStoreError } from '@ai-usage/usage-store/reader';
import { exportManualMergeBundleForServer, getSyncFleetForServer } from './sync-data.server';
import type { UsageReadModel } from './usage-read-model.server';

const generatedAt = new Date('2026-07-30T12:34:56.789Z');

// One stored row, so the export exercises row identity and content hashes, not only the envelope.
const bundle: UsageMergeBundle = createUsageMergeBundle({
  generatedAt,
  machine: { id: 'studio-id', label: 'Studio Mac' },
  rows: [
    normalizeUsageRow({
      calls: 1,
      cost: actualCost(null),
      date: generatedAt,
      endDate: generatedAt,
      harness: 'Codex',
      model: 'gpt-5',
      name: 'Studio session',
      project: 'ai-usage',
      provider: 'OpenAI',
      tokens: { cr: 0, cw: 0, in: 10, out: 5 },
    }),
  ],
});

const readModel = (overrides: Partial<UsageReadModel>): UsageReadModel => ({
  queryRevision: () => Promise.reject(new Error('Unexpected revision query')),
  readCurrentActivityRange: () => Promise.reject(new Error('Unexpected activity range query')),
  readCurrentBootstrap: () => Promise.reject(new Error('Unexpected bootstrap query')),
  readCurrentLocalProjectSources: () => Promise.reject(new Error('Unexpected source query')),
  readCurrentManifest: () => Promise.reject(new Error('Unexpected manifest query')),
  readSkillObservations: () => Promise.reject(new Error('Unexpected skill observation query')),
  readLocalMergeBundle: () => Promise.resolve(bundle),
  readLocalMachine: () => Promise.resolve(bundle.machine),
  readLocalRowLastSeen: () => Promise.reject(new Error('Unexpected last-seen read')),
  readSessionLaunches: () => Promise.reject(new Error('Unexpected launch read')),
  readSyncFleet: () =>
    Promise.resolve({
      currentMachine: bundle.machine,
      machines: [],
      omittedMachines: 0,
      skipped: 0,
    }),
  ...overrides,
});

test('reads Sync fleet directly from the injected read-only model', async () => {
  const result = await getSyncFleetForServer(readModel({}));

  expect(result).toEqual({
    data: { currentMachine: bundle.machine, machines: [], omittedMachines: 0, skipped: 0 },
    ok: true,
  });
});

test('exports the canonical exact merge text and preserves the filename convention', async () => {
  const result = await exportManualMergeBundleForServer(readModel({}));

  expect(result.ok).toBe(true);
  if (!result.ok) {
    return;
  }
  expect(result.data).toMatchObject({
    bytes: new TextEncoder().encode(result.data.text).byteLength,
    filename: 'ai-usage-studio-mac-2026-07-30T12-34-56-789Z.json',
    machine: bundle.machine,
    rows: 1,
  });
  expect(result.data.text.endsWith('\n')).toBe(true);
  expect(JSON.parse(result.data.text)).toEqual(bundle);
  // This export is the only producer of what `/sync` imports, so its text must pass the import parser.
  expect(parseUsageMergeBundle(result.data.text)).toEqual(bundle);
});

test('sanitizes reader failures without exposing the SQLite path', async () => {
  const failure = new UsageStoreError({
    message: 'Could not read /private/home/.config/ai-usage/usage.sqlite',
    operation: 'queryUsageSyncFleet',
    reason: 'store-missing',
  });
  const result = await getSyncFleetForServer(readModel({ readSyncFleet: () => Promise.reject(failure) }));

  expect(result).toEqual({
    error: {
      message: 'No durable usage data is available yet.',
      reason: 'store-missing',
      tag: 'UsageStoreReadError',
    },
    ok: false,
  });
  expect(JSON.stringify(result)).not.toContain('/private/home');
});
