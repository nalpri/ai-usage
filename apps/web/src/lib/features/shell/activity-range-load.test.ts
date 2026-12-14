import { expect, spyOn, test } from 'bun:test';
import {
  buildReportActivityRange,
  defaultReportActivitySelection,
  type ReportActivitySelection,
} from '@ai-usage/report-core/report-activity-range';
import type { ReportActivityRangeResult } from '@ai-usage/web-contract/report';
import { ORPCError } from '@orpc/client';
import { activitySelectionIdentity, reportActivityRangeSelectionKey } from '../../query/options/activity-range';
import { createWebRpcClient } from '../../rpc/client';
import { activitySelectionForPage, loadOptionalActivityRange } from './activity-range-load';

const rpc = createWebRpcClient({
  url: 'http://activity.invalid/rpc',
  fetch: () => Promise.reject(new Error('Unexpected transport')),
});

const range = buildReportActivityRange({
  generatedAt: '2026-08-01T10:00:00.000Z',
  hours: [{ day: '2026-07-30', hour: 14, latest: Date.parse('2026-07-30T14:20:00.000Z'), sessions: 2 }],
  period: { from: '2026-07-02', to: null, today: '2026-08-01' },
  revision: 'revision-a',
});

const loadWith = (
  getReportActivityRange: (selection: ReportActivitySelection) => Promise<ReportActivityRangeResult>,
  selection: ReportActivitySelection = defaultReportActivitySelection,
) =>
  loadOptionalActivityRange({
    createClient: () => ({ getReportActivityRange }),
    createRpc: () => Promise.resolve(rpc),
    selection,
  });

test('an available range is dehydrated under the key of the selection it was read for', async () => {
  const week: ReportActivitySelection = { ...defaultReportActivitySelection, harness: ['Codex'], range: '7d' };
  const asked: ReportActivitySelection[] = [];

  const state = await loadWith((selection) => {
    asked.push(selection);
    return Promise.resolve({ ok: true, range });
  }, week);

  expect(asked).toEqual([week]);
  expect(state.dehydratedState.queries).toHaveLength(1);
  expect(state.dehydratedState.queries[0]?.queryKey).toEqual(
    reportActivityRangeSelectionKey(activitySelectionIdentity(week)),
  );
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
    const state = await loadOptionalActivityRange({
      createRpc: () => Promise.reject(failure),
      selection: defaultReportActivitySelection,
    });
    expect(state.dehydratedState.queries).toHaveLength(0);
    expect(logged).toHaveBeenCalledWith('Unexpected navigation prefetch failure', failure);
  } finally {
    logged.mockRestore();
  }
});

const pageSelection = (routeId: string | null, address: string): ReportActivitySelection =>
  activitySelectionForPage(routeId, new URL(address, 'http://127.0.0.1'));

test('an unrelated page never widens a refused activity search', async () => {
  const text = 'x'.repeat(513);
  expect(pageSelection('/work', `/work?q=${text}`)).toEqual(defaultReportActivitySelection);
  const selection = pageSelection('/(report)', `/?q=${text}`);
  expect(selection.query).toBe(text);
  const seen: ReportActivitySelection[] = [];
  const logged = spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const state = await loadWith((input) => {
      seen.push(input);
      return Promise.reject(new ORPCError('BAD_REQUEST'));
    }, selection);
    expect(seen).toEqual([selection]);
    expect(state.dehydratedState.queries).toHaveLength(0);
    expect(logged).toHaveBeenCalledTimes(1);
  } finally {
    logged.mockRestore();
  }
});
test('the selection of a page is the period and filters its address carries through the dashboard codec', () => {
  expect(pageSelection('/(report)', '/')).toEqual(defaultReportActivitySelection);
  expect(pageSelection('/work', '/work?range=7d&harness=%5B%22Codex%22%5D&machine=%5B%22m1%22%5D')).toEqual({
    harness: ['Codex'],
    machine: ['m1'],
    origin: [],
    range: '7d',
  });
  expect(pageSelection('/(report)', '/?harness=Codex&harness=Claude%20Code').harness).toEqual(['Claude Code', 'Codex']);
});

test("the session intake's own harness and machine filter is not the selection", () => {
  const intake = '/work/sessions';
  expect(pageSelection(intake, '/work/sessions?harness=codex,claude-code&machine=abc&range=90d')).toEqual({
    harness: [],
    machine: [],
    origin: [],
    range: '90d',
  });
  // A carried list in the codec's form stays the selection, beside the page's own list of the same name.
  expect(
    pageSelection(intake, '/work/sessions?harness=%5B%22Codex%22%5D&harness=codex&machine=abc&machine=%5B%22m1%22%5D'),
  ).toEqual({ harness: ['Codex'], machine: ['m1'], origin: [], range: '30d' });
  // The same address on another page is read whole: only the intake owns those two names.
  expect(pageSelection('/work', '/work?harness=codex').harness).toEqual(['codex']);
});
