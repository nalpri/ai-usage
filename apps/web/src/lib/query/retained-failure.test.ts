import { describe, expect, test } from 'bun:test';
import { retainedQueryFailure } from './retained-failure.svelte';

const refused = new Error('refused');
const refusedAgain = new Error('refused again');

describe('retained query failure', () => {
  test('shows the current failure', () => {
    expect(retainedQueryFailure(null, { error: refused, fetchStatus: 'idle', status: 'error' })).toBe(refused);
    expect(retainedQueryFailure(refused, { error: refusedAgain, fetchStatus: 'idle', status: 'error' })).toBe(
      refusedAgain,
    );
  });

  test('keeps the last failure while a read without data asks again', () => {
    // Query clears the error of a query without data when the new attempt starts.
    expect(retainedQueryFailure(refused, { error: null, fetchStatus: 'fetching', status: 'pending' })).toBe(refused);
  });

  test('keeps the last failure while that attempt waits for the network', () => {
    expect(retainedQueryFailure(refused, { error: null, fetchStatus: 'paused', status: 'pending' })).toBe(refused);
  });

  test('drops the failure once an answer succeeds', () => {
    expect(retainedQueryFailure(refused, { error: null, fetchStatus: 'idle', status: 'success' })).toBeNull();
    expect(retainedQueryFailure(refused, { error: null, fetchStatus: 'fetching', status: 'success' })).toBeNull();
  });

  test('shows no failure for a first load or an attempt that settled without one', () => {
    expect(retainedQueryFailure(null, { error: null, fetchStatus: 'fetching', status: 'pending' })).toBeNull();
    expect(retainedQueryFailure(refused, { error: null, fetchStatus: 'idle', status: 'pending' })).toBeNull();
  });
});
