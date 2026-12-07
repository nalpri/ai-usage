import { describe, expect, test } from 'bun:test';
import { QueryClient, QueryObserver } from '@tanstack/svelte-query';
import { queryPolicy } from './policies';
import {
  askUntilReadEnds,
  currentSurfaceFailure,
  retainedQueryFailure,
  retainedQueryFailureFor,
  retainedServerFailureFor,
} from './retained-failure.svelte';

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

  test('keeps the last failure for any attempt that has not settled, a paused one included', () => {
    // The web client's reads never pause (they run whatever the browser says about the network);
    // the rule is still stated over every fetch status Query defines.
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

describe('retained query failure of a read whose key can change', () => {
  const askingAgain = { error: null, fetchStatus: 'fetching', status: 'pending' } as const;

  test('keeps the failure of a key while that key is asked again', () => {
    const kept = retainedQueryFailureFor(null, 'task-a', { error: refused, fetchStatus: 'idle', status: 'error' });
    expect(kept).toEqual({ error: refused, key: 'task-a' });
    expect(retainedQueryFailureFor(kept, 'task-a', askingAgain)).toEqual({ error: refused, key: 'task-a' });
  });

  test("never shows one key's failure while another key is read", () => {
    const kept = retainedQueryFailureFor(null, 'task-a', { error: refused, fetchStatus: 'idle', status: 'error' });
    expect(retainedQueryFailureFor(kept, 'task-b', askingAgain)).toBeNull();
    expect(
      retainedQueryFailureFor(kept, 'task-b', { error: refusedAgain, fetchStatus: 'idle', status: 'error' }),
    ).toEqual({ error: refusedAgain, key: 'task-b' });
  });
});

/**
 * Rule B, which failure a Work surface shows: a server failure names its request; it is shown only while
 * that same request is observed and the browser has neither an answer nor a failure of its own for it.
 * Otherwise the browser's own failure is shown, or its answer, or, while the read is only pending, that
 * it is being read. One row per (server failure for request A) × (observed request) × (browser read).
 */
describe('the server failure of a request a Work surface observes (rule B)', () => {
  const serverFailure = { message: 'Declared outcomes could not be read from the local store.', request: 'A' };
  const rows = [
    // Server render and hydration: the browser has not read A yet.
    { browser: 'pending', observed: 'A', shown: serverFailure },
    { browser: 'success', observed: 'A', shown: null },
    // The browser's own failure for A is the one shown.
    { browser: 'error', observed: 'A', shown: null },
    // Another window is observed and only pending: it says it is being read, not A's failure.
    { browser: 'pending', observed: 'B', shown: null },
    { browser: 'success', observed: 'B', shown: null },
    { browser: 'error', observed: 'B', shown: null },
  ] as const;
  for (const row of rows) {
    test(`A failed on the server, ${row.observed} observed, browser ${row.browser}: ${row.shown ? 'shown' : 'not shown'}`, () => {
      expect(retainedServerFailureFor(serverFailure, row.observed, row.browser)).toBe(row.shown);
    });
  }

  test('a server failure dropped once the browser read its request does not come back', () => {
    let kept: typeof serverFailure | null = serverFailure;
    kept = retainedServerFailureFor(kept, 'A', 'pending');
    expect(kept).toBe(serverFailure);
    kept = retainedServerFailureFor(kept, 'A', 'success');
    expect(kept).toBeNull();
    // A is pending again (its answer was collected): the browser reads it, the server failure is gone.
    expect(retainedServerFailureFor(kept, 'A', 'pending')).toBeNull();
  });

  test('a server failure dropped while another request was observed does not come back with its request', () => {
    let kept: typeof serverFailure | null = serverFailure;
    kept = retainedServerFailureFor(kept, 'B', 'pending');
    expect(kept).toBeNull();
    expect(retainedServerFailureFor(kept, 'A', 'pending')).toBeNull();
  });

  test('requests are compared as the browser failure compares its keys', () => {
    const invalidContext = { message: 'Invalid project context.', request: null };
    expect(retainedServerFailureFor(invalidContext, null, 'pending')).toBe(invalidContext);
    expect(retainedServerFailureFor(invalidContext, undefined, 'pending')).toBeNull();
  });
});

describe('current surface failure', () => {
  const retry = () => Promise.resolve();
  const bootstrapRefused = new Error('bootstrap refused');
  const destinationFailed = new Error('destination failed');
  const read = (failure: Error | null) => ({ failure, retry });

  test('names the first failing read, so a refused bootstrap comes before the destination it serves', () => {
    const bootstrap = read(bootstrapRefused);
    const shown = currentSurfaceFailure([
      ['bootstrap', bootstrap],
      ['destination', read(destinationFailed)],
    ]);
    expect(shown).toEqual({ failure: bootstrapRefused, read: bootstrap, source: 'bootstrap' });
  });

  test('names a later read once the reads before it answer', () => {
    const destination = read(destinationFailed);
    expect(
      currentSurfaceFailure([
        ['bootstrap', read(null)],
        ['destination', destination],
      ]),
    ).toEqual({ failure: destinationFailed, read: destination, source: 'destination' });
  });

  test('names nothing when no read fails or a read is not there', () => {
    expect(
      currentSurfaceFailure([
        ['bootstrap', read(null)],
        ['destination', null],
      ]),
    ).toBeNull();
  });
});

describe('asking a read until it ends', () => {
  /** A query whose every request the test answers, answered once already so that a cancel is silent. */
  const heldQuery = async () => {
    const answers: { readonly reject: (error: Error) => void; readonly resolve: (value: string) => void }[] = [];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } });
    const observer = new QueryObserver(client, {
      queryFn: () =>
        new Promise<string>((resolve, reject) => {
          answers.push({ reject, resolve });
        }),
      queryKey: ['held'],
    });
    const unsubscribe = observer.subscribe(() => undefined);
    await Promise.resolve();
    answers[0]?.resolve('first');
    await observer.refetch({ cancelRefetch: false });
    return {
      answers,
      client,
      join: () => observer.refetch({ cancelRefetch: false }),
      observer,
      unsubscribe,
    };
  };
  const settles = (promise: Promise<unknown>): { settled: boolean } => {
    const state = { settled: false };
    const settle = (): void => {
      state.settled = true;
    };
    promise.then(settle, settle);
    return state;
  };
  const ticks = async (): Promise<void> => {
    for (let tick = 0; tick < 10; tick += 1) {
      await Promise.resolve();
    }
  };

  test('stays pending while a publication cancels the request it joined and asks again', async () => {
    const query = await heldQuery();
    // A prefetch is already asking; the Retry joins it instead of sending another request.
    query.observer.refetch().catch(() => undefined);
    const plainJoin = settles(query.join());
    const retry = settles(askUntilReadEnds(query.join, query.join, () => true));
    expect(query.answers).toHaveLength(2);

    // The publication cancels that request (silently: the query has data) and asks again.
    query.client.invalidateQueries({ queryKey: ['held'] }).catch(() => undefined);
    await ticks();
    expect(query.answers).toHaveLength(3);
    expect(query.observer.getCurrentResult().fetchStatus).toBe('fetching');
    // A plain join settles here although the read is still being fetched; the Retry does not.
    expect(plainJoin.settled).toBe(true);
    expect(retry.settled).toBe(false);

    query.answers[2]?.reject(new Error('still refused'));
    await ticks();
    expect(retry.settled).toBe(true);
    expect(query.answers).toHaveLength(3);
    query.unsubscribe();
  });

  test('sends no request once its owner is gone, and settles', async () => {
    // As svelte-query observes it: optimistic results under the policy of a kept report, so an observer
    // with no listener left reports a stale query as being fetched while nothing is.
    const answers: { readonly reject: (error: Error) => void; readonly resolve: (value: string) => void }[] = [];
    const client = new QueryClient();
    const observer = new QueryObserver(client, {
      ...queryPolicy('current-alias-swr'),
      _optimisticResults: 'optimistic',
      queryFn: () =>
        new Promise<string>((resolve, reject) => {
          answers.push({ reject, resolve });
        }),
      queryKey: ['owned'],
    });
    const unsubscribe = observer.subscribe(() => undefined);
    await Promise.resolve();
    answers[0]?.resolve('first');
    await ticks();
    // The read fails, which marks the query stale.
    observer.refetch().catch(() => undefined);
    answers[1]?.reject(new Error('refused'));
    await ticks();
    expect(answers).toHaveLength(2);

    let mounted = true;
    const join = () => observer.refetch({ cancelRefetch: false });
    const retry = settles(askUntilReadEnds(join, join, () => mounted));
    expect(answers).toHaveLength(3);
    // The owner leaves while its Retry is pending.
    mounted = false;
    unsubscribe();
    answers[2]?.reject(new Error('refused again'));
    await ticks();
    expect(answers).toHaveLength(3);
    expect(retry.settled).toBe(true);
  });

  test('ends when the read it asked ends without being asked again', async () => {
    const query = await heldQuery();
    const retry = settles(askUntilReadEnds(query.join, query.join, () => true));
    expect(query.answers).toHaveLength(2);
    await query.client.cancelQueries({ queryKey: ['held'] });
    await ticks();
    expect(retry.settled).toBe(true);
    expect(query.answers).toHaveLength(2);
    query.unsubscribe();
  });
});
