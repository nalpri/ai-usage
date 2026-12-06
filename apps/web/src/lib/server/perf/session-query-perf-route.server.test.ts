import { describe, expect, test } from 'bun:test';
import { handleSessionQueryPerfSnapshot, type SessionQueryPerfCapture } from './session-query-perf-route.server';

const PERF_URL = 'http://127.0.0.1:3000/__ai-usage/perf/session-query';

const fakeCapture = (enabled = true): SessionQueryPerfCapture & { readonly resets: () => number } => {
  let resetCount = 0;
  return {
    isEnabled: () => enabled,
    read: () => ({ phases: {} }),
    reset: () => {
      resetCount += 1;
    },
    resets: () => resetCount,
  };
};

describe('session query perf route', () => {
  test('answers nothing while the perf capture is disabled', () => {
    const capture = fakeCapture(false);

    expect(handleSessionQueryPerfSnapshot(new Request(PERF_URL), capture)).toBeUndefined();
    expect(handleSessionQueryPerfSnapshot(new Request(PERF_URL, { method: 'DELETE' }), capture)).toBeUndefined();
    expect(capture.resets()).toBe(0);
  });

  test('answers nothing for another path', () => {
    expect(
      handleSessionQueryPerfSnapshot(new Request('http://127.0.0.1:3000/__ai-usage/perf/other'), fakeCapture()),
    ).toBeUndefined();
  });

  test('returns the hydration and SQLite counters on GET', async () => {
    const response = handleSessionQueryPerfSnapshot(new Request(PERF_URL), fakeCapture());

    expect(response?.status).toBe(200);
    expect(response?.headers.get('cache-control')).toBe('no-store');
    const body = (await response?.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['hydration', 'sqlite']);
    expect(body.sqlite).toEqual({ phases: {} });
  });

  test('refuses another method', () => {
    expect(handleSessionQueryPerfSnapshot(new Request(PERF_URL, { method: 'POST' }), fakeCapture())?.status).toBe(405);
  });

  test('resets the counters on a DELETE from the listener origin', () => {
    const capture = fakeCapture();
    const response = handleSessionQueryPerfSnapshot(
      new Request(PERF_URL, { headers: { origin: 'http://127.0.0.1:3000' }, method: 'DELETE' }),
      capture,
    );

    expect(response?.status).toBe(204);
    expect(capture.resets()).toBe(1);
  });

  test('resets the counters on a DELETE with same-origin fetch metadata', () => {
    const capture = fakeCapture();
    const response = handleSessionQueryPerfSnapshot(
      new Request(PERF_URL, { headers: { 'sec-fetch-site': 'same-origin' }, method: 'DELETE' }),
      capture,
    );

    expect(response?.status).toBe(204);
    expect(capture.resets()).toBe(1);
  });

  test('refuses a DELETE whose origin cannot be verified and keeps the counters', async () => {
    const capture = fakeCapture();
    const response = handleSessionQueryPerfSnapshot(
      new Request(PERF_URL, { headers: { 'content-type': 'application/json' }, method: 'DELETE' }),
      capture,
    );

    expect(response?.status).toBe(403);
    expect(response?.headers.get('cache-control')).toBe('no-store');
    expect(await response?.json()).toEqual({
      error: { message: 'The request origin could not be verified.', tag: 'CsrfRejected' },
      ok: false,
    });
    expect(capture.resets()).toBe(0);
  });
});
