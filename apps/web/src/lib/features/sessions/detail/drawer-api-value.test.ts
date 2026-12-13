import { expect, test } from 'bun:test';
import type { SerializedRow } from '@ai-usage/report-core/report-data';
import { parseSessionQueryRequest, projectSessionPage } from '@ai-usage/report-core/session-query';
import { demoReportPayload } from '../../../foundation/report-data';
import { drawerApiValue } from './drawer-api-value';

const unavailable = (row: SerializedRow): SerializedRow => ({
  ...row,
  costKnown: false,
  costApprox: 0,
  costActual: null,
  freshTokens: 0,
  tokCr: 0,
  tokCw: 0,
  tokIn: 0,
  tokOut: 0,
  tokenTotal: 0,
  usageUnavailable: true,
});
const root = unavailable(demoReportPayload.rows[0]!);
const child = unavailable(demoReportPayload.rows[1]!);
const review = demoReportPayload.rows[2]!;
const displayRow = (rows: SerializedRow[]) =>
  projectSessionPage(
    rows,
    parseSessionQueryRequest({
      cursor: null,
      filters: { fields: {}, harness: [], machine: [], origin: ['human', 'subagent'], query: '' },
      pageSize: 100,
      range: { from: null, to: null },
      revision: 'synthetic',
      sort: [{ desc: true, id: 'date' }],
    }),
  ).items[0]!.row;

test('a drawer never reports a zero API value for a session or a campaign without counters', () => {
  expect(drawerApiValue(displayRow([root]))).toMatchObject({
    label: '—',
    mention: '1 of 1 sessions without token counters',
  });
  expect(drawerApiValue(displayRow([root, child]))).toMatchObject({
    label: '—',
    mention: '2 of 2 sessions without token counters',
  });
});

test('a hidden automated review can still contribute a measured value, including a true zero', () => {
  const row = displayRow([root, child, review]);
  expect(row.campaignVisibleCount).toBe(2);
  expect(drawerApiValue(row)).toMatchObject({ label: '$0.84' });
  expect(drawerApiValue(displayRow([root, { ...review, costActual: 0, costApprox: 0 }]))).toMatchObject({
    label: '$0.00',
  });
});
