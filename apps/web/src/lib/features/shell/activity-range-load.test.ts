import { expect, spyOn, test } from 'bun:test';
import { buildReportActivityRange } from '@ai-usage/report-core/report-activity-range';
import type { ReportActivityRangeResult } from '@ai-usage/web-contract/report';
import { ORPCError } from '@orpc/client';
import { reportActivityRangeKey } from '../../query/options/activity-range';
import { createWebRpcClient } from '../../rpc/client';
import { loadOptionalActivityRange } from './activity-range-load';

const rpc = createWebRpcClient({
  url: 'http://activity.invalid/rpc',
  fetch: () => Promise.reject(new Error('Unexpected transport')),
});

const range = buildReportActivityRange({
  generatedAt: '2026-08-01T10:00:00.000Z',
  revision: 'revision-a',
  sessionsByDay: new Map([['2026-07-30', 2]]),
  to: '2026-08-01',
});

const loadWith = (getReportActivityRange: () => Promise<ReportActivityRangeResult>) =>
  loadOptionalActivityRange({
    createClient: () => ({ getReportActivityRange }),
    createRpc: () => Promise.resolve(rpc),
  });

test('an available range is dehydrated under its current-alias key', async () => {
  const state = await loadWith(() => Promise.resolve({ ok: true, range }));

  expect(state.dehydratedState.queries).toHaveLength(1);
  expect(state.dehydratedState.queries[0]?.queryKey).toEqual(reportActivityRangeKey());
  expect(state.dehydratedState.queries[0]?.state).toMatchObject({ data: range, status: 'success' });
});

test('an unavailable report dehydrates nothing and is not reported as a defect', async () => {
  const logged = spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const state = await loadWith(() =>
      Promise.resolve({
        error: { message: 'Report data is unavailable.', reason: 'no-publication', tag: 'RevisionUnavailable' },
        ok: false,
      }),
    );
    expect(state.dehydratedState.queries).toHaveLength(0);
    expect(logged).not.toHaveBeenCalled();
  } finally {
    logged.mockRestore();
  }
});

test('an expected RPC failure dehydrates nothing and is not reported', async () => {
  const logged = spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const state = await loadWith(() => Promise.reject(new ORPCError('Unavailable')));
    expect(state.dehydratedState.queries).toHaveLength(0);
    expect(logged).not.toHaveBeenCalled();
  } finally {
    logged.mockRestore();
  }
});

test.each(['INTERNAL_SERVER_ERROR', 'OUTPUT_VALIDATION_ERROR'])(
  'reports unexpected RPC code %s without failing the document',
  async (code) => {
    const logged = spyOn(console, 'error').mockImplementation(() => undefined);
    const error = new ORPCError(code);
    try {
      const state = await loadWith(() => Promise.reject(error));
      expect(state.dehydratedState.queries).toHaveLength(0);
      expect(logged).toHaveBeenCalledWith('Unexpected navigation prefetch failure', error);
    } finally {
      logged.mockRestore();
    }
  },
);

test('a defect in acquiring the client is reported, but still cannot fail the document', async () => {
  const logged = spyOn(console, 'error').mockImplementation(() => undefined);
  const failure = new TypeError('Activity invariant violated');
  try {
    const state = await loadOptionalActivityRange({ createRpc: () => Promise.reject(failure) });
    expect(state.dehydratedState.queries).toHaveLength(0);
    expect(logged).toHaveBeenCalledWith('Unexpected navigation prefetch failure', failure);
  } finally {
    logged.mockRestore();
  }
});
