import { describe, expect, test } from 'bun:test';
import {
  assembleReport,
  captureReport,
  reportAssemblyInputFingerprint,
  reportCaptureFingerprint,
} from './report-assembly';

describe('pure report assembly', () => {
  test('is deterministic for an explicit clock and already-read inputs', () => {
    const input = {
      configuredProjectGroups: [],
      generatedAt: new Date('2026-07-14T10:00:00.000Z'),
      options: { limit: null, minTokens: 1, project: null, since: null, sort: 'date' as const },
      projectGroups: [],
      rows: [],
      timeZone: 'UTC',
      warnings: [{ message: 'stable warning', operation: 'test' }],
    };

    const first = assembleReport(input);
    const second = assembleReport(structuredClone(input));

    expect(second).toEqual(first);
    expect(first.payload.generatedAt).toBe('2026-07-14T10:00:00.000Z');
    expect(first.payload.warnings).toEqual(input.warnings);
  });

  test('skips assembly for identical semantic input while detecting visible changes', () => {
    const input = {
      configuredProjectGroups: [],
      datasets: { fixture: { value: 1 } },
      generatedAt: new Date('2026-07-14T10:00:00.000Z'),
      options: { limit: null, minTokens: 1, project: null, since: null, sort: 'date' as const },
      projectGroups: [],
      rows: [],
      timeZone: 'UTC',
      warnings: [{ message: 'stable warning', operation: 'test' }],
    };
    const fingerprint = reportAssemblyInputFingerprint(input);
    const unchanged = captureReport({ ...input, generatedAt: new Date('2026-07-14T10:01:00.000Z') }, fingerprint);
    const changed = captureReport(
      { ...input, warnings: [{ message: 'changed warning', operation: 'test' }] },
      fingerprint,
    );

    expect(unchanged).toEqual({ captureFingerprint: fingerprint, status: 'unchanged' });
    expect(changed.status).toBe('changed');
    expect(changed.captureFingerprint).not.toBe(fingerprint);
  });
});

// Recorded once from the implementation before plan 144 packet C and pasted as literals. The capture
// fingerprint is persisted with each publication and compared on the next capture, so its canonical
// JSON (keys ordered with `localeCompare`, `undefined` members dropped) must not move. The datasets
// carry keys whose `localeCompare` order differs from code-unit order, an `undefined` member and a
// character outside the Basic Multilingual Plane.
describe('report capture fingerprint goldens', () => {
  const input = {
    configuredProjectGroups: [],
    datasets: { fixture: { a: 2, B: 1, skipped: undefined, é: [3, { e: 'x', Z: null }] } },
    generatedAt: new Date('2026-07-14T10:00:00.000Z'),
    options: { limit: null, minTokens: 1, project: null, since: null, sort: 'date' as const },
    projectGroups: [],
    rows: [],
    timeZone: 'UTC',
    warnings: [{ message: 'golden warning \u{1F600}', operation: 'test' }],
  };

  test('the assembly input keeps its literal fingerprint', () => {
    expect(reportAssemblyInputFingerprint(input)).toBe(
      'fffb6e731d070409810deeba9f5ff77a6067d435784b374b80c0511d0ee6e0c0',
    );
  });

  test('the assembled payload keeps its literal capture fingerprint', () => {
    expect(reportCaptureFingerprint(assembleReport(input).payload)).toBe(
      'da0e1dd7f786179daa733ae5918d33cf8cd8182178100015d5cc380628122608',
    );
  });
});
