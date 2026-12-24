import { describe, expect, test } from 'bun:test';
import {
  collectionSourceDefinitions,
  type SourceControlEntryView,
  type SourceControlView,
} from '@ai-usage/report-core/source-control';
import type { SourceControlClientState, SourceControlConnectionState } from '../../foundation/source-control-client';
import { summarizeSourceControlStatus } from './source-control-summary-model';

const definition = collectionSourceDefinitions[0];
const secondDefinition = collectionSourceDefinitions[1];
if (definition === undefined || secondDefinition === undefined) {
  throw new Error('The source-control catalogue must expose two synthetic fixture sources.');
}

const sourceEntry = (
  overrides: Partial<SourceControlEntryView> & Pick<SourceControlEntryView, 'id' | 'label'>,
): SourceControlEntryView => ({
  availability: 'detected',
  cadenceMs: definition.cadenceMs,
  lastOutcome: 'success',
  lifecycle: 'scheduled',
  policy: 'enabled',
  reason: { code: 'none' },
  warnings: [],
  ...overrides,
});

const snapshotOf = (sources: SourceControlEntryView[], runningCount = 0): SourceControlView => ({
  generatedAt: '2026-08-23T10:00:00.000Z',
  generation: 7,
  instanceId: 'summary-model-test',
  publication: {
    acknowledgedRequestGeneration: 1,
    dirty: false,
    dirtyGeneration: 0,
    lastOutcome: 'success',
    pendingDemand: false,
    publishedGeneration: 1,
    queued: false,
    requestedGeneration: 1,
    rtkCompletedGeneration: 1,
    rtkRequiredGeneration: 1,
    running: false,
  },
  queueDepth: 0,
  runningCount,
  sources,
});

const stateOf = (
  snapshot: SourceControlView | null,
  connection: SourceControlConnectionState = 'live',
): SourceControlClientState => ({
  commandError: null,
  connection,
  pendingCommand: null,
  publication: null,
  snapshot,
});

const healthy = sourceEntry({ id: definition.id, label: definition.label });
const warned = sourceEntry({ id: definition.id, label: definition.label, lastOutcome: 'warning' });
const secondWarned = sourceEntry({ id: secondDefinition.id, label: secondDefinition.label, lastOutcome: 'warning' });

describe('collection source pill status', () => {
  test('keeps historical uncertainty accessible without a global warning, but retains mixed active problems', () => {
    const history = sourceEntry({
      id: definition.id,
      label: definition.label,
      lastOutcome: 'warning',
      warnings: [{ code: 'historicalMetricValidation', message: '13 historical sessions have uncertain metrics.' }],
    });
    const status = summarizeSourceControlStatus(stateOf(snapshotOf([history])));
    expect(status.label).toBe('Up to date');
    expect(status.warningSources).toEqual([]);
    expect(status.historicalSources).toEqual([definition.label]);
    expect(
      summarizeSourceControlStatus(
        stateOf(snapshotOf([{ ...history, warnings: [...history.warnings, { code: 'metricValidation' }] }])),
      ).label,
    ).toBe('Needs attention');
    expect(summarizeSourceControlStatus(stateOf(snapshotOf([{ ...history, lastOutcome: 'failed' }]))).label).toBe(
      'Needs attention',
    );
  });

  test('does not treat an uninstalled or unsupported harness as a broken collection', () => {
    expect(
      summarizeSourceControlStatus(stateOf(snapshotOf([healthy, { ...secondWarned, availability: 'not-detected' }])))
        .warningSources,
    ).toEqual([]);
    expect(
      summarizeSourceControlStatus(stateOf(snapshotOf([healthy, { ...secondWarned, availability: 'unsupported' }])))
        .warningSources,
    ).toEqual([]);
  });

  test('reads as not-yet-known before the first snapshot arrives', () => {
    const status = summarizeSourceControlStatus(stateOf(null, 'stopped'));

    expect(status.label).toBe('Checking…');
    expect(status.phase).toBe('checking');
    expect(status.tone).toBe('info');
    expect(status.generation).toBeNull();
  });

  test('counts and names the enabled sources whose last run needs attention', () => {
    const status = summarizeSourceControlStatus(stateOf(snapshotOf([warned, healthy])));

    expect(status.label).toBe('Needs attention');
    expect(status.tone).toBe('warning');
    expect(status.warningSources).toEqual([definition.label]);
  });

  test('keeps the header compact when multiple sources need attention', () => {
    expect(summarizeSourceControlStatus(stateOf(snapshotOf([warned, secondWarned]))).label).toBe('Needs attention');
  });

  test('ignores a disabled source that failed', () => {
    const disabled = sourceEntry({
      id: secondDefinition.id,
      label: secondDefinition.label,
      lastOutcome: 'failed',
      policy: 'disabled',
    });

    const status = summarizeSourceControlStatus(stateOf(snapshotOf([healthy, disabled])));

    expect(status.label).toBe('Up to date');
    expect(status.warningSources).toEqual([]);
  });

  test('reports running collection independently of warnings', () => {
    const running = sourceEntry({ id: definition.id, label: definition.label, lifecycle: 'running' });

    const status = summarizeSourceControlStatus(stateOf(snapshotOf([running, secondWarned], 1)));

    expect(status.label).toBe('Updating…');
    expect(status.detail).toContain(definition.label);
    expect(status.phase).toBe('collecting');
    expect(status.tone).toBe('info');
    expect(status.warningSources).toEqual([secondDefinition.label]);
  });

  test('distinguishes queued work, preparation and failed publication', () => {
    const snapshot = snapshotOf([healthy]);
    expect(
      summarizeSourceControlStatus(stateOf({ ...snapshot, publication: { ...snapshot.publication, queued: true } }))
        .phase,
    ).toBe('queued');
    expect(
      summarizeSourceControlStatus(stateOf({ ...snapshot, publication: { ...snapshot.publication, running: true } }))
        .phase,
    ).toBe('preparing');
    expect(
      summarizeSourceControlStatus(
        stateOf({ ...snapshot, publication: { ...snapshot.publication, lastOutcome: 'failed', pendingDemand: true } }),
      ).phase,
    ).toBe('failed');
  });

  test('tells the reason of a publication that fails until something changes', () => {
    const snapshot = snapshotOf([healthy]);
    const publication = { ...snapshot.publication, lastFailure: 'It is too large.', lastOutcome: 'failed' } as const;
    expect(summarizeSourceControlStatus(stateOf({ ...snapshot, publication })).detail).toBe('It is too large.');
  });

  test('reads as ready when every enabled source is healthy', () => {
    const status = summarizeSourceControlStatus(stateOf(snapshotOf([healthy])));

    expect(status.label).toBe('Up to date');
    expect(status.tone).toBe('ok');
    expect(status.generation).toBe(7);
  });

  test('keeps a lost stream visible without discarding the snapshot it already has', () => {
    const status = summarizeSourceControlStatus(stateOf(snapshotOf([healthy]), 'disconnected'));

    expect(status.label).toBe('Reconnecting');
    expect(status.tone).toBe('warning');
    expect(status.generation).toBe(7);
  });

  test('does not report an old running snapshot as current activity after disconnect', () => {
    const snapshot = snapshotOf([healthy], 1);
    expect(summarizeSourceControlStatus(stateOf(snapshot, 'disconnected')).phase).toBe('unavailable');
  });

  test('K30: does not claim "Up to date" without an enabled source', () => {
    const disabled = { ...healthy, policy: 'disabled' as const };
    for (const sources of [[], [disabled]]) {
      const status = summarizeSourceControlStatus(stateOf(snapshotOf(sources)));
      expect(status.phase).toBe('inactive');
      expect(status.label).toBe('No active source');
      expect(status.tone).toBe('warning');
    }
  });

  test('K30: reads as inactive when no enabled session source detected input', () => {
    const notDetected = { ...healthy, availability: 'not-detected' as const, lastOutcome: 'not-run' as const };
    const unsupported = { ...secondWarned, availability: 'unsupported' as const, lastOutcome: 'not-run' as const };
    expect(summarizeSourceControlStatus(stateOf(snapshotOf([notDetected, unsupported]))).phase).toBe('inactive');
  });

  test('K30: a provider-usage source alone is no evidence for the session report', () => {
    const provider = collectionSourceDefinitions.find((candidate) => candidate.group === 'provider-usage');
    if (provider === undefined) {
      throw new Error('The catalogue must expose a provider-usage source.');
    }
    const status = summarizeSourceControlStatus(
      stateOf(snapshotOf([sourceEntry({ id: provider.id, label: provider.label })])),
    );
    expect(status.phase).toBe('inactive');
  });

  test('K30: waits while a detected session source has not collected successfully', () => {
    const pending = { ...healthy, lastOutcome: 'not-run' as const };
    const status = summarizeSourceControlStatus(stateOf(snapshotOf([pending])));
    expect(status.phase).toBe('waiting');
    expect(status.label).toBe('Not collected yet');
    expect(status.tone).toBe('info');
  });

  test('K30: stays current after an engine restart that has not republished yet', () => {
    const snapshot = snapshotOf([healthy]);
    const restarted = { ...snapshot, publication: { ...snapshot.publication, lastOutcome: 'not-run' as const } };
    const status = summarizeSourceControlStatus(stateOf(restarted));
    expect(status.phase).toBe('current');
    expect(status.label).toBe('Up to date');
  });

  test('K30: a warned collection is still evidence of freshness', () => {
    const history = sourceEntry({
      id: definition.id,
      label: definition.label,
      lastOutcome: 'warning',
      warnings: [{ code: 'historicalMetricValidation', message: 'Historical metrics are uncertain.' }],
    });
    expect(summarizeSourceControlStatus(stateOf(snapshotOf([history]))).phase).toBe('current');
  });
});
