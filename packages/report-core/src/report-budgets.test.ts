import { describe, expect, test } from 'bun:test';
import {
  MAX_BREAKDOWN_REFRESH_BYTES,
  MAX_OVERVIEW_REFRESH_BYTES,
  MAX_REPORT_RUNNER_ARTIFACT_BYTES,
  MAX_SESSION_QUERY_DATABASE_BYTES,
  MAX_SESSION_QUERY_PAGE_SIZE,
  MAX_SESSION_QUERY_RESULT_BYTES,
} from './report-budgets';

describe('frozen report acceptance budgets', () => {
  test('keeps supported result and artifact ceilings explicit', () => {
    expect(MAX_OVERVIEW_REFRESH_BYTES).toBe(2 * 1024 * 1024);
    expect(MAX_BREAKDOWN_REFRESH_BYTES).toBe(64 * 1024 * 1024);
    expect(MAX_SESSION_QUERY_PAGE_SIZE).toBe(200);
    expect(MAX_SESSION_QUERY_RESULT_BYTES).toBe(2 * 1024 * 1024);
    expect(MAX_REPORT_RUNNER_ARTIFACT_BYTES).toBe(128 * 1024 * 1024);
    expect(MAX_SESSION_QUERY_DATABASE_BYTES).toBe(512 * 1024 * 1024);
  });
});
