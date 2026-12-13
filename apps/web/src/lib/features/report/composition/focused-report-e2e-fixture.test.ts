import { afterEach, expect, test } from 'bun:test';
import { demoReportPayload } from '../../../foundation/report-data';
import {
  FOCUSED_REPORT_E2E_CONTROL_KEY,
  FOCUSED_REPORT_E2E_ENABLED_KEY,
  FOCUSED_REPORT_E2E_FAILURE_KEY,
  FOCUSED_REPORT_E2E_MODEL_TAIL_KEY,
  FOCUSED_REPORT_E2E_NO_LOCAL_DATA_KEY,
  syntheticReportRpcOptions,
} from './focused-report-e2e-fixture';

afterEach(() => {
  for (const key of [
    FOCUSED_REPORT_E2E_CONTROL_KEY,
    FOCUSED_REPORT_E2E_ENABLED_KEY,
    FOCUSED_REPORT_E2E_FAILURE_KEY,
    FOCUSED_REPORT_E2E_NO_LOCAL_DATA_KEY,
    FOCUSED_REPORT_E2E_MODEL_TAIL_KEY,
  ]) {
    Reflect.deleteProperty(globalThis, key);
  }
});
const options = () => syntheticReportRpcOptions('e2e', () => undefined);
test('demo ignores test hooks and uses its own presentation', () => {
  expect(options().rows).toEqual(demoReportPayload.rows);
  expect(options().machineFreshness?.kind).toBe('available');
  Reflect.set(globalThis, FOCUSED_REPORT_E2E_ENABLED_KEY, true);
  Reflect.set(globalThis, FOCUSED_REPORT_E2E_MODEL_TAIL_KEY, true);
  const demo = syntheticReportRpcOptions('demo', () => undefined);
  expect(demo.machineFreshness).toBeUndefined();
  expect(demo.rows).toEqual(demoReportPayload.rows);
  expect(options().machineFreshness).toBeUndefined();
  expect(options().rows.length).toBeGreaterThan(demo.rows.length);
  expect(options().support.analytics.sessionCount).toBe(options().rows.length);
  Reflect.set(globalThis, FOCUSED_REPORT_E2E_NO_LOCAL_DATA_KEY, true);
  const empty = options();
  expect(empty.rows).toHaveLength(0);
  expect(empty.support.analytics.sessionCount).toBe(0);
  expect(empty.filterOptions.machine).toHaveLength(0);
});

test('only one response fails, after the gate releases it', async () => {
  Reflect.set(globalThis, FOCUSED_REPORT_E2E_ENABLED_KEY, true);
  Reflect.set(globalThis, FOCUSED_REPORT_E2E_FAILURE_KEY, true);
  const before = options().beforeAnswer;
  if (!before) {
    throw new Error('Missing read hook');
  }
  const control = Reflect.get(globalThis, FOCUSED_REPORT_E2E_CONTROL_KEY);
  control.arm();
  const first = before('overview');
  await control.waitUntilBlocked();
  expect(Reflect.get(globalThis, FOCUSED_REPORT_E2E_FAILURE_KEY)).toBe(true);
  control.release();
  await expect(first).rejects.toMatchObject({ code: 'Unavailable' });
  await before('overview');
});
