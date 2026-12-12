import { expect, test } from 'bun:test';
import { demoReportPayload } from '../../foundation/report-data';
import { parseReportRevision, toWebReportPayload } from './web-report-payload';

test('removes duplicated table rows without cloning report rows', () => {
  const payload = toWebReportPayload(demoReportPayload);

  expect('tableRows' in payload).toBe(false);
  expect(payload.rows).toBe(demoReportPayload.rows);
});

test('rejects non-JSON facet values at the server-function boundary', () => {
  expect(() =>
    toWebReportPayload({
      ...demoReportPayload,
      facets: { cursor: { collectedAt: new Date() } },
    }),
  ).toThrow('Report facets must contain only JSON-serializable values');
});

test('preserves JSON datasets at the server-function boundary', () => {
  const payload = toWebReportPayload(demoReportPayload);

  expect(JSON.stringify(payload.datasets)).toBe(JSON.stringify(demoReportPayload.datasets));
});

test('drops retired Cursor attribution in both forms while retaining other JSON data', () => {
  const cursorCommitAttribution = [{ commitHash: 'old' }];
  const payload = toWebReportPayload({
    ...demoReportPayload,
    datasets: { cursorCommitAttribution },
    facets: {
      cursor: { commitAttribution: cursorCommitAttribution },
      retained: { value: 'keep me' },
    },
  });

  expect(payload.datasets?.cursorCommitAttribution).toBeUndefined();
  expect(payload.facets).toEqual({ retained: { value: 'keep me' } });
});

test('rejects non-JSON dataset values at the server-function boundary', () => {
  expect(() =>
    toWebReportPayload({
      ...demoReportPayload,
      datasets: { generatedAt: new Date() },
    }),
  ).toThrow('Report datasets must contain only JSON-serializable values');
});

test('drops legacy-only Cursor attribution without removing other Cursor facet fields', () => {
  const payload = toWebReportPayload({
    ...demoReportPayload,
    facets: { cursor: { commitAttribution: [{ commitHash: 'old' }], retained: 'keep' } },
  });
  expect(payload.facets).toEqual({ cursor: { retained: 'keep' } });
  expect(payload.datasets).toBeUndefined();
});

test('validates opaque report revisions without normalizing their identity', () => {
  expect(String(parseReportRevision('report-2026.07.13-abc_123'))).toBe('report-2026.07.13-abc_123');
  expect(() => parseReportRevision('')).toThrow('Report revision');
  expect(() => parseReportRevision(' revision-with-whitespace')).toThrow('Report revision');
  expect(() => parseReportRevision(42)).toThrow('Report revision');
});
