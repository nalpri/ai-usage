import { describe, expect, test } from 'bun:test';
import { reportCaptureFingerprintForPayload } from '@ai-usage/report-core/report-capture-fingerprint';
import { assembleReport } from './report-assembly';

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

  // Recorded before plan 144 to pin localeCompare key ordering, omitted undefined fields and non-BMP text.
  test('keeps the public fingerprint of the assembled payload without duplicate table rows', () => {
    const { tableRows: _tableRows, ...payload } = assembleReport({
      configuredProjectGroups: [],
      datasets: { fixture: { a: 2, B: 1, skipped: undefined, é: [3, { e: 'x', Z: null }] } },
      generatedAt: new Date('2026-07-14T10:00:00.000Z'),
      options: { limit: null, minTokens: 1, project: null, since: null, sort: 'date' as const },
      projectGroups: [],
      rows: [],
      timeZone: 'UTC',
      warnings: [{ message: 'golden warning \u{1F600}', operation: 'test' }],
    }).payload;
    const fingerprint = reportCaptureFingerprintForPayload(payload);
    expect(fingerprint).toBe('da0e1dd7f786179daa733ae5918d33cf8cd8182178100015d5cc380628122608');
    const warnings = [{ message: 'changed warning', operation: 'test' }];
    expect(reportCaptureFingerprintForPayload({ ...payload, warnings })).not.toBe(fingerprint);
  });
});
