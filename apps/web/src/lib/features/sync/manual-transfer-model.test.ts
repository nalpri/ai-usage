import { expect, test } from 'bun:test';
import { parseMergePreviewProof } from '@ai-usage/report-core/merge-proof';
import type { UsageEngineMergePreviewOutput } from '@ai-usage/usage-engine-control';
import type { UsageMachineFleetItem } from '@ai-usage/usage-store/reader';
import { MANUAL_TRANSFER_EXPORT_ACTION } from './manual-transfer-contract';
import {
  buildSyncFleetMachineViews,
  CURRENT_MACHINE_COLLECTION_GUIDANCE,
  collectionGuidanceFor,
  formatFleetAge,
  formatManualImportSummary,
  INVALID_STORED_ROWS_EXPLANATION,
  invalidStoredRowsSummary,
  machineFreshnessStatusLabel,
  machineLabelPresentation,
  machineLabelPresentationForSnapshot,
  manualTransferMutationAvailability,
  mergeReactivationNotice,
  STALE_MACHINE_COLLECTION_GUIDANCE,
  syncMachineFreshnessLabel,
} from './manual-transfer-model';
import { buildSyncFleetComparisonRows } from './sync-machine-comparison-model';

const CLI_WORD_PATTERN = /\bcli\b/iu;
const SNAPSHOT_WORD_PATTERN = /snapshot/iu;

const fleetItem = (
  id: string,
  label: string,
  sessionCount: number,
  lastSeenAt: string,
  newestSessionAt: string | null = lastSeenAt,
): UsageMachineFleetItem => ({
  hasLocalObservedRows: false,
  hasPortableRows: true,
  id,
  label,
  lastSeenAt,
  newestSessionAt,
  sessionCount,
});

test('keeps exports readable while disabling imports outside a live engine connection', () => {
  expect(manualTransferMutationAvailability('live')).toEqual({ available: true, message: null });
  expect(manualTransferMutationAvailability('disconnected')).toEqual({
    available: false,
    message:
      'The usage engine is disconnected. Imports are disabled while reconnecting; exports and stored fleet reads remain available.',
  });
  expect(manualTransferMutationAvailability('protocol-mismatch')).toEqual({
    available: false,
    message:
      'This usage engine version is incompatible. Imports are disabled; exports and stored fleet reads remain available.',
  });
  expect(manualTransferMutationAvailability('connecting').available).toBe(false);
  expect(manualTransferMutationAvailability('stopped').available).toBe(false);
});

test('promises no imports where the server takes in no files', () => {
  expect(manualTransferMutationAvailability('live', false)).toEqual({ available: true, message: null });
  for (const [connection, reason] of [
    ['disconnected', 'The usage engine is disconnected.'],
    ['protocol-mismatch', 'This usage engine version is incompatible.'],
    ['connecting', 'Connecting to the usage engine.'],
  ] as const) {
    expect(manualTransferMutationAvailability(connection, false)).toEqual({
      available: false,
      message: `${reason} Exports and stored fleet reads remain available.`,
    });
  }
});

test('owns conservative invalid-row and stale-machine guidance without local paths', () => {
  expect(invalidStoredRowsSummary(1)).toBe('1 invalid stored row was excluded from fleet metadata.');
  expect(invalidStoredRowsSummary(2)).toBe('2 invalid stored rows were excluded from fleet metadata.');
  expect(INVALID_STORED_ROWS_EXPLANATION).toBe('Rows failed stored-row validation; details were not retained.');
  expect(STALE_MACHINE_COLLECTION_GUIDANCE.description).toContain('30-day freshness window');
  // `/sync` imports only merge files, and only its export action writes one: a CLI snapshot is refused.
  const guidanceText = [
    STALE_MACHINE_COLLECTION_GUIDANCE.summary,
    STALE_MACHINE_COLLECTION_GUIDANCE.description,
    ...STALE_MACHINE_COLLECTION_GUIDANCE.steps,
  ];
  for (const text of guidanceText) {
    expect(text).not.toMatch(CLI_WORD_PATTERN);
    expect(text).not.toMatch(SNAPSHOT_WORD_PATTERN);
    expect(text).not.toContain('/home/');
  }
  // The web export reads that machine's store without collecting, so the steps wait for its own
  // card to read fresh before exporting, and name the out-of-band copy between machines.
  expect(STALE_MACHINE_COLLECTION_GUIDANCE.steps[0]).toContain(
    syncMachineFreshnessLabel({ current: true, stale: false }),
  );
  expect(STALE_MACHINE_COLLECTION_GUIDANCE.steps[1]).toContain(MANUAL_TRANSFER_EXPORT_ACTION);
  expect(STALE_MACHINE_COLLECTION_GUIDANCE.steps[2]).toContain('Copy');
});

test('collects a stale current machine locally instead of transferring its own export', () => {
  expect(syncMachineFreshnessLabel({ current: true, stale: false })).toBe('Fresh');
  expect(syncMachineFreshnessLabel({ current: true, stale: true })).toBe('Needs collection');
  expect(syncMachineFreshnessLabel({ current: false, stale: true })).toBe('Stale');

  expect(collectionGuidanceFor({ current: false })).toBe(STALE_MACHINE_COLLECTION_GUIDANCE);
  const current = collectionGuidanceFor({ current: true });
  expect(current).toBe(CURRENT_MACHINE_COLLECTION_GUIDANCE);
  const currentText = [current.summary, current.description, ...current.steps].join('\n');
  // Its own export imported here would be refused as a self-merge.
  expect(currentText).not.toContain(MANUAL_TRANSFER_EXPORT_ACTION);
  expect(currentText).toContain('Sources');
  expect(currentText).toContain('Run all enabled');
  expect(currentText).toContain('30-day freshness window');
  expect(STALE_MACHINE_COLLECTION_GUIDANCE.steps.some((step) => step.includes(MANUAL_TRANSFER_EXPORT_ACTION))).toBe(
    true,
  );
});

test('summarizes changed and unchanged usage rows after a manual import', () => {
  const result: UsageEngineMergePreviewOutput = {
    ...parseMergePreviewProof({
      confirmationToken: `v1.${'b'.repeat(64)}`,
      documentDigest: 'a'.repeat(64),
    }),
    bundle: { generatedAt: '2026-07-30T12:00:00.000Z', machineId: 'machine-b', machineLabel: 'Peer MacBook' },
    bytes: 1024,
    kind: 'merge-preview',
    result: {
      deleted: 5,
      fleetChanged: false,
      inserted: 2,
      reactivated: 0,
      superseded: 4,
      unchanged: 6,
      updated: 3,
      warnings: 0,
    },
    rows: 20,
    warningCount: 0,
    warningItems: [],
  };

  expect(formatManualImportSummary(result)).toBe('Imported usage: 14 changed, 6 unchanged.');
});

test('names the updated rows a merge brings back to active, and only when there are some', () => {
  expect(mergeReactivationNotice(0)).toBeNull();
  expect(mergeReactivationNotice(1)).toBe(
    '1 of the updated rows was retired or superseded here and becomes active again. If this bundle is older than one you already merged, cancel.',
  );
  expect(mergeReactivationNotice(1200)).toBe(
    '1,200 of the updated rows were retired or superseded here and become active again. If this bundle is older than one you already merged, cancel.',
  );
});

test('builds a current-first fleet and marks machines outside the 30-day report window stale', () => {
  const now = Date.parse('2026-07-05T12:00:00.000Z');
  const views = buildSyncFleetMachineViews(
    { id: 'current', label: 'Current machine' },
    [
      {
        id: 'peer',
        label: 'Peer machine',
        hasLocalObservedRows: false,
        hasPortableRows: true,
        lastSeenAt: '2026-06-01T12:00:00.000Z',
        newestSessionAt: '2026-05-31T12:00:00.000Z',
        sessionCount: 3,
      },
    ],
    now,
  );
  expect(views[0]).toMatchObject({ current: true, id: 'current', sessionCount: 0, stale: true });
  const peer = views.find((machine) => machine.id === 'peer');
  expect(peer).toMatchObject({ current: false, sessionCount: 3, stale: true });
});

test('keeps duplicate machine labels independent through ID-first freshness presentations', () => {
  const now = Date.parse('2026-07-05T12:00:00.000Z');

  expect([
    machineLabelPresentation({ id: 'peer-stale', label: 'Shared label', lastSeenAt: '2026-06-01T12:00:00.000Z' }, now),
    machineLabelPresentation({ id: 'peer-fresh', label: 'Shared label', lastSeenAt: '2026-07-01T12:00:00.000Z' }, now),
  ]).toEqual([
    { freshness: 'stale', label: 'Shared label · Stale', value: 'peer-stale' },
    { freshness: 'fresh', label: 'Shared label', value: 'peer-fresh' },
  ]);
});

test('labels unavailable or omitted dashboard freshness without claiming the machine is fresh', () => {
  const observedAt = Date.parse('2026-07-05T12:00:00.000Z');
  const unavailable = {
    kind: 'unavailable',
    observedAt,
    omittedMachines: 2,
    reason: 'not-captured',
    skippedRows: 1,
  } as const;

  expect(machineFreshnessStatusLabel(unavailable)).toBe('Freshness unavailable');
  expect(machineLabelPresentationForSnapshot({ id: 'peer', label: 'Peer' }, unavailable)).toEqual({
    freshness: 'unavailable',
    label: 'Peer · Freshness unavailable',
    value: 'peer',
  });

  const partial = {
    kind: 'available',
    machines: [{ id: 'known', label: 'Known', lastSeenAt: '2026-07-05T11:00:00.000Z' }],
    observedAt,
    omittedMachines: 1,
    skippedRows: 0,
  } as const;
  expect(machineFreshnessStatusLabel(partial)).toBe('Freshness unavailable');
  expect(machineLabelPresentationForSnapshot({ id: 'known', label: 'Known' }, partial).freshness).toBe('fresh');
  expect(machineLabelPresentationForSnapshot({ id: 'omitted', label: 'Omitted' }, partial).label).toBe(
    'Omitted · Freshness unavailable',
  );
});

test('formats machine freshness as a compact relative age', () => {
  const now = Date.parse('2026-07-05T12:00:00.000Z');
  expect(formatFleetAge(null, now)).toBe('No activity recorded');
  expect(formatFleetAge('2026-07-05T11:30:00.000Z', now)).toBe('30m ago');
  expect(formatFleetAge('2026-07-03T12:00:00.000Z', now)).toBe('2d ago');
});

test('builds stable current-first machine comparison rows with explicit freshness states', () => {
  const now = Date.parse('2026-07-05T12:00:00.000Z');
  const rows = buildSyncFleetComparisonRows(
    { id: 'current', label: 'Current' },
    [
      fleetItem('peer-b', 'Peer', 3, '2026-06-01T12:00:00.000Z', '2026-05-31T12:00:00.000Z'),
      fleetItem('current', 'Current', 4, '2026-07-05T11:00:00.000Z'),
      fleetItem('peer-a', 'Peer', 3, 'invalid', null),
    ],
    now,
  );

  expect(rows.map(({ current, id, sessionSharePercent }) => ({ current, id, sessionSharePercent }))).toEqual([
    { current: true, id: 'current', sessionSharePercent: 40 },
    { current: false, id: 'peer-a', sessionSharePercent: 30 },
    { current: false, id: 'peer-b', sessionSharePercent: 30 },
  ]);
  expect(rows.reduce((total, row) => total + row.sessionSharePercent, 0)).toBe(100);
  expect(rows[0]).toMatchObject({
    freshness: 'fresh',
    freshnessLabel: 'Fresh · 1h ago',
    newestSessionLabel: '1h ago',
  });
  expect(rows[1]).toMatchObject({
    freshness: 'unavailable',
    freshnessLabel: 'Freshness unavailable',
  });
  expect(rows[2]).toMatchObject({
    freshness: 'stale',
    freshnessLabel: 'Stale · 34d ago',
  });
});

test('apportions whole percentages to 100 and keeps a zero-session fleet at zero', () => {
  const now = Date.parse('2026-07-05T12:00:00.000Z');
  const rounded = buildSyncFleetComparisonRows(
    { id: 'current', label: 'Current' },
    [
      fleetItem('current', 'Current', 1, '2026-07-05T11:00:00.000Z'),
      fleetItem('peer-b', 'B', 1, '2026-07-05T11:00:00.000Z'),
      fleetItem('peer-a', 'A', 1, '2026-07-05T11:00:00.000Z'),
    ],
    now,
  );
  expect(rounded.map((row) => row.sessionSharePercent)).toEqual([34, 33, 33]);
  expect(rounded.reduce((total, row) => total + row.sessionSharePercent, 0)).toBe(100);

  const zero = buildSyncFleetComparisonRows(
    { id: 'current', label: 'Current' },
    [fleetItem('peer', 'Peer', 0, 'invalid', null)],
    now,
  );
  expect(zero.map((row) => row.id)).toEqual(['peer']);
  expect(zero.map((row) => row.sessionSharePercent)).toEqual([0]);
  expect(zero[0]).toMatchObject({
    freshness: 'unavailable',
    freshnessLabel: 'Freshness unavailable',
  });
});
