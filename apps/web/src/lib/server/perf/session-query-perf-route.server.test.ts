import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { handleSessionQueryPerfSnapshot } from './session-query-perf-route.server';

const PERF_URL = 'http://127.0.0.1:3000/__ai-usage/perf/session-query';

describe('session query perf route', () => {
  let previousPerfFlag: string | undefined;

  beforeEach(() => {
    previousPerfFlag = process.env.AI_USAGE_PERF;
    process.env.AI_USAGE_PERF = '1';
  });

  afterEach(() => {
    if (previousPerfFlag === undefined) {
      delete process.env.AI_USAGE_PERF;
    } else {
      process.env.AI_USAGE_PERF = previousPerfFlag;
    }
  });

  test('answers nothing while the perf flag is unset', () => {
    delete process.env.AI_USAGE_PERF;

    expect(handleSessionQueryPerfSnapshot(new Request(PERF_URL))).toBeUndefined();
    expect(handleSessionQueryPerfSnapshot(new Request(PERF_URL, { method: 'DELETE' }))).toBeUndefined();
  });

  test('answers nothing for another path', () => {
    expect(handleSessionQueryPerfSnapshot(new Request('http://127.0.0.1:3000/__ai-usage/perf/other'))).toBeUndefined();
  });

  test('returns the hydration and SQLite counters on GET', async () => {
    const response = handleSessionQueryPerfSnapshot(new Request(PERF_URL));

    expect(response?.status).toBe(200);
    expect(response?.headers.get('cache-control')).toBe('no-store');
    expect(Object.keys((await response?.json()) as object).sort()).toEqual(['hydration', 'sqlite']);
  });

  test('refuses another method', () => {
    expect(handleSessionQueryPerfSnapshot(new Request(PERF_URL, { method: 'POST' }))?.status).toBe(405);
  });

  test('resets the counters on a DELETE from the listener origin', () => {
    const response = handleSessionQueryPerfSnapshot(
      new Request(PERF_URL, { headers: { origin: 'http://127.0.0.1:3000' }, method: 'DELETE' }),
    );

    expect(response?.status).toBe(204);
  });

  test('resets the counters on a DELETE with same-origin fetch metadata', () => {
    const response = handleSessionQueryPerfSnapshot(
      new Request(PERF_URL, { headers: { 'sec-fetch-site': 'same-origin' }, method: 'DELETE' }),
    );

    expect(response?.status).toBe(204);
  });

  test('refuses a DELETE whose origin cannot be verified', async () => {
    const response = handleSessionQueryPerfSnapshot(
      new Request(PERF_URL, { headers: { 'content-type': 'application/json' }, method: 'DELETE' }),
    );

    expect(response?.status).toBe(403);
    expect(response?.headers.get('cache-control')).toBe('no-store');
    expect(await response?.json()).toEqual({
      error: { message: 'The request origin could not be verified.', tag: 'CsrfRejected' },
      ok: false,
    });
  });
});
