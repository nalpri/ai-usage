import { describe, expect, test } from 'bun:test';
import { retainedQueryFailure } from '../../query/retained-failure.svelte';
import { combinedReadObservation, refetchAll } from './work-read-failure';

const answered = { error: null, fetchStatus: 'idle', status: 'success' } as const;
const failed = (error: Error) => ({ error, fetchStatus: 'idle', status: 'error' }) as const;
const retrying = { error: null, fetchStatus: 'fetching', status: 'pending' } as const;

describe('several pages of one read, observed as one', () => {
  test('the first failing page names the failure', () => {
    const first = new Error('page 2 failed');
    const second = new Error('page 3 failed');
    expect(combinedReadObservation([answered, failed(first), failed(second)])).toEqual({
      error: first,
      fetchStatus: 'idle',
      status: 'error',
    });
  });

  test('the read succeeded only once every page has, and no page means not yet', () => {
    expect(combinedReadObservation([answered, answered]).status).toBe('success');
    expect(combinedReadObservation([answered, retrying]).status).toBe('pending');
    expect(combinedReadObservation([])).toEqual({ error: null, fetchStatus: 'idle', status: 'pending' });
  });

  test('a failure is kept while its Retry runs, and goes once every page answers', () => {
    const failure = new Error('page 2 failed');
    // Query clears the error of a page without data as soon as it asks again.
    let kept = retainedQueryFailure(null, combinedReadObservation([answered, failed(failure)]));
    expect(kept).toBe(failure);
    kept = retainedQueryFailure(kept, combinedReadObservation([{ ...answered, fetchStatus: 'fetching' }, retrying]));
    expect(kept).toBe(failure);
    // The first page answers before the one that failed: the failure still stands.
    kept = retainedQueryFailure(kept, combinedReadObservation([answered, retrying]));
    expect(kept).toBe(failure);
    kept = retainedQueryFailure(kept, combinedReadObservation([answered, answered]));
    expect(kept).toBeNull();
  });

  test('a Retry that fails again names the new failure; one that settles without data lets it go', () => {
    const first = new Error('first');
    const again = new Error('again');
    expect(retainedQueryFailure(first, combinedReadObservation([answered, failed(again)]))).toBe(again);
    expect(
      retainedQueryFailure(first, combinedReadObservation([answered, { ...retrying, fetchStatus: 'idle' }])),
    ).toBeNull();
  });

  test('a paused page keeps the read waiting rather than idle', () => {
    expect(combinedReadObservation([answered, { ...retrying, fetchStatus: 'paused' }]).fetchStatus).toBe('paused');
  });
});

describe('asking every page again', () => {
  test('says whether all of them answered', async () => {
    const asked: string[] = [];
    const page = (name: string, error: Error | null) => ({
      refetch: () => {
        asked.push(name);
        return Promise.resolve({ error });
      },
    });
    expect(await refetchAll([page('a', null), page('b', null)])).toBe(true);
    expect(await refetchAll([page('c', null), page('d', new Error('still failing'))])).toBe(false);
    expect(asked).toEqual(['a', 'b', 'c', 'd']);
  });
});
