import { describe, expect, it } from 'bun:test';
import { projectFocusedSupport } from '@ai-usage/report-core/focused-report-query';
import { demoReportPayload } from '../../../foundation/report-data';
import { LIVE_REPORT_MODE_PRESENTATION, liveReportShellModel, reportFreshnessLabel } from './report-view-model';

const support = () => {
  const { rows: _rows, tableRows: _tableRows, ...reportSupport } = demoReportPayload;
  return projectFocusedSupport(
    reportSupport,
    { harness: [], machine: [], truncated: false },
    { revision: 'revision-a' },
  );
};

describe('report SSR view model', () => {
  it('projects a bounded live bootstrap into meaningful initial report content', () => {
    const bootstrap = support();
    const model = liveReportShellModel({
      bootstrap,
      manifest: {
        captureFingerprint: 'c'.repeat(64),
        expiresAt: 2,
        generatedAt: '2026-08-01T10:00:00.000Z',
        publishedAt: 1,
        revision: 'revision-a',
        rowsBytes: 1,
        supportBytes: 1,
      },
      ok: true,
      requestFingerprint: 'report-manifest:v1:{}',
    });

    expect(model).toMatchObject({
      hasReportData: true,
      isDemo: false,
      publicationLabel: 'Compatible stored publication',
      revision: 'revision-a',
    });
    expect(model.overviewItems).toEqual(expect.arrayContaining([{ label: 'Harnesses', value: '0' }]));
    expect(reportFreshnessLabel('2026-08-01T10:00:00', model.hasReportData)).toBe('Data as of Aug 01, 10:00');
  });

  it('keeps the default presentation tied to machine and provider data', () => {
    expect(LIVE_REPORT_MODE_PRESENTATION).toEqual({
      freshnessStatus: null,
      isDemo: false,
      providerStatus: true,
      quotaHistory: 'from-providers',
    });
  });

  it('uses the established unavailable copy when no complete report exists', () => {
    const unavailable = liveReportShellModel(undefined);
    const warnings: readonly unknown[] = unavailable.warnings;
    expect(unavailable.hasReportData).toBe(false);
    expect(warnings).toEqual([]);
    expect(reportFreshnessLabel(null, false)).toBe('Report payload unavailable');
  });
});
