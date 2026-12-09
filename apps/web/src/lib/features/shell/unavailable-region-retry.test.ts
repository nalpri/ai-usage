import { describe, expect, test } from 'bun:test';
import { unavailableRegionStatus } from './unavailable-region-retry';

// The region is given no failure kind (a server refusal, an unreadable or incompatible store, a failed chunk
// import and a render error all show it), so it states only that the region is unavailable, never that the
// failure is temporary.
describe('unavailableRegionStatus', () => {
  test('says the region is unavailable, without promising the failure passes', () => {
    expect(unavailableRegionStatus('Report view', false)).toBe('Report view is unavailable.');
  });

  test('adds the failed Retry to the same sentence', () => {
    expect(unavailableRegionStatus('Report view', true)).toBe('Report view is unavailable. Retry failed. Try again.');
  });
});
