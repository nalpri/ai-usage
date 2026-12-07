import { describe, expect, test } from 'bun:test';
import type { DashboardDateRangeSearch } from '../../../foundation/dashboard/dashboard-search';
import { createReportRangeInputs } from './report-range-inputs';

const keyed: DashboardDateRangeSearch = { from: '2026-01-06', mode: 'custom', to: '2026-01-22' };

describe('createReportRangeInputs', () => {
  test('a committed range reaches every other brush, not the one that committed it', () => {
    const inputs = createReportRangeInputs();
    const period: DashboardDateRangeSearch[] = [];
    const activity: DashboardDateRangeSearch[] = [];
    const periodInput = inputs.register((range) => period.push(range));
    inputs.register((range) => activity.push(range));

    periodInput.announce(keyed);

    expect(activity).toEqual([keyed]);
    expect(period).toEqual([]);
  });

  test('an unregistered brush receives nothing', () => {
    const inputs = createReportRangeInputs();
    const activity: DashboardDateRangeSearch[] = [];
    const periodInput = inputs.register(() => undefined);
    inputs.register((range) => activity.push(range)).unregister();

    periodInput.announce(keyed);

    expect(activity).toEqual([]);
  });

  test('a pointer drag on one brush blocks keyboard edits on the other until it ends', () => {
    const inputs = createReportRangeInputs();
    const periodInput = inputs.register(() => undefined);
    const activityInput = inputs.register(() => undefined);

    periodInput.holdPointer(true);
    expect(activityInput.blockedByOtherPointer()).toBe(true);
    expect(periodInput.blockedByOtherPointer()).toBe(false);

    // Only the owner can release the range.
    activityInput.holdPointer(false);
    expect(activityInput.blockedByOtherPointer()).toBe(true);
    periodInput.holdPointer(false);
    expect(activityInput.blockedByOtherPointer()).toBe(false);
  });

  test('an unmounted drag owner releases the range', () => {
    const inputs = createReportRangeInputs();
    const periodInput = inputs.register(() => undefined);
    const activityInput = inputs.register(() => undefined);

    periodInput.holdPointer(true);
    periodInput.unregister();

    expect(activityInput.blockedByOtherPointer()).toBe(false);
  });
});
