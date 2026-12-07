import { describe, expect, test } from 'bun:test';
import { QueryClient, QueryObserver } from '@tanstack/svelte-query';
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
        return Promise.resolve({ error, fetchStatus: 'idle' as const });
      },
    });
    expect(await refetchAll([page('a', null), page('b', null)], () => true)).toBe(true);
    expect(await refetchAll([page('c', null), page('d', new Error('still failing'))], () => true)).toBe(false);
    expect(asked).toEqual(['a', 'b', 'c', 'd']);
  });

  test('joins a read already in flight instead of cancelling it and asking again', async () => {
    const requests: { readonly resolve: (value: string) => void; readonly signal: AbortSignal }[] = [];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } });
    const observer = new QueryObserver(client, {
      queryFn: ({ signal }) =>
        new Promise<string>((resolve) => {
          requests.push({ resolve, signal });
        }),
      queryKey: ['work-read'],
    });
    const unsubscribe = observer.subscribe(() => undefined);
    await Promise.resolve();
    requests[0]?.resolve('first answer');
    await observer.refetch({ cancelRefetch: false });
    // A focus or publication refresh of a read that answered once is running when Retry is pressed.
    observer.refetch().catch(() => undefined);
    expect(requests).toHaveLength(2);
    const retried = refetchAll([observer], () => true);
    await Promise.resolve();
    expect(requests).toHaveLength(2);
    expect(requests[1]?.signal.aborted).toBe(false);
    requests[1]?.resolve('answered');
    expect(await retried).toBe(true);
    expect(requests).toHaveLength(2);
    unsubscribe();
  });

  test('a Retry whose joined read is cancelled and asked again waits for the new answer', async () => {
    const requests: { readonly reject: (error: Error) => void; readonly resolve: (value: string) => void }[] = [];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } });
    const observer = new QueryObserver(client, {
      queryFn: () =>
        new Promise<string>((resolve, reject) => {
          requests.push({ reject, resolve });
        }),
      queryKey: ['work-read'],
    });
    const unsubscribe = observer.subscribe(() => undefined);
    await Promise.resolve();
    requests[0]?.resolve('first answer');
    await observer.refetch({ cancelRefetch: false });
    // A refresh fails: Query keeps the answer and the failure beside it.
    const refresh = observer.refetch();
    requests[1]?.reject(new Error('refused'));
    await refresh;
    expect(observer.getCurrentResult().error).not.toBeNull();
    // A focus refresh is running when Retry is pressed; the Retry joins it.
    observer.refetch().catch(() => undefined);
    let settled = false;
    const retried = refetchAll([observer], () => true).then((allAnswered) => {
      settled = true;
      return allAnswered;
    });
    expect(requests).toHaveLength(3);
    // A publication cancels the joined request (silently, the query has data) and asks again.
    client.invalidateQueries({ queryKey: ['work-read'] }).catch(() => undefined);
    for (let tick = 0; tick < 10; tick += 1) {
      await Promise.resolve();
    }
    expect(requests).toHaveLength(4);
    expect(settled).toBe(false);
    requests[3]?.resolve('answered');
    expect(await retried).toBe(true);
    expect(requests).toHaveLength(4);
    unsubscribe();
  });

  test('a Retry whose owner is gone stops waiting and says it did not answer', async () => {
    let mounted = true;
    const asked: string[] = [];
    const retried = refetchAll(
      [
        {
          refetch: () => {
            asked.push('page');
            mounted = false;
            return Promise.resolve({ error: null, fetchStatus: 'fetching' as const });
          },
        },
      ],
      () => mounted,
    );
    expect(await retried).toBe(false);
    expect(asked).toEqual(['page']);
  });
});
