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

/**
 * Rule A, the Retry of a Work surface: it works on the reads the surface observes now, read again at
 * every turn; a read no longer observed is never asked or joined again; it is busy while any observed
 * read is being fetched and ends in the first turn where every observed read is idle, saying it
 * succeeded exactly when none holds an error; it ends, as not answered, once its owner is gone; it
 * never cancels a request in flight and never sends one for a read already being fetched.
 *
 * Each row drives real `QueryObserver`s (with the optimistic results svelte-query asks for) through a
 * sequence of events and checks, after each, the requests sent per read and where the Retry is.
 */
interface PendingRequest {
  readonly reject: (error: Error) => void;
  readonly resolve: (value: string) => void;
  readonly signal: AbortSignal;
}

const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 3; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

const createSurface = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } });
  const requests = new Map<string, PendingRequest[]>();
  const observers = new Map<string, { readonly observer: QueryObserver<string>; readonly leave: () => void }>();
  const owner = new AbortController();
  let observed: string[] = [];
  let retry: { result: boolean | 'busy'; settled: Promise<void> } | null = null;
  const optionsOf = (read: string) => ({
    _optimisticResults: 'optimistic' as const,
    queryFn: ({ signal }: { readonly signal: AbortSignal }) =>
      new Promise<string>((resolve, reject) => {
        const sent = requests.get(read) ?? [];
        sent.push({ reject, resolve, signal });
        requests.set(read, sent);
      }),
    queryKey: ['work-read', read],
  });
  const latest = (read: string): PendingRequest => {
    const sent = requests.get(read)?.at(-1);
    if (sent === undefined) {
      throw new Error(`no request was sent for ${read}`);
    }
    return sent;
  };
  return {
    /** A page the surface starts observing; observing it asks it (fetch on mount). */
    add: (read: string) => {
      const observer = new QueryObserver<string>(client, optionsOf(read));
      observers.set(read, { leave: observer.subscribe(() => undefined), observer });
      observed = [...observed, read];
    },
    answer: (read: string) => latest(read).resolve(`${read} answered`),
    /**
     * This page answers, then another query updates the cache `microtasks` later, with no flush between:
     * the cache event and the answer land in one turn, on either side of the Retry's wait.
     */
    answerThenUnrelatedUpdate: async (read: string, microtasks: number) => {
      latest(read).resolve(`${read} answered`);
      for (let tick = 0; tick < microtasks; tick += 1) {
        await Promise.resolve();
      }
      client.setQueryData(['unrelated'], microtasks);
    },
    /** The surface stops observing a page: its observer is destroyed, as a rewritten page chain does. */
    drop: (read: string) => {
      observers.get(read)?.leave();
      observers.delete(read);
      observed = observed.filter((name) => name !== read);
    },
    fail: (read: string) => latest(read).reject(new Error(`${read} refused`)),
    /**
     * The surface observes another read in place of one, as Svelte does it: the options name the new read
     * first, and a later microtask (the effect flush) moves the page's observer to it (`createQuery`'s
     * `setOptions`) or replaces the observer (`createQueries`). The new read is fetched on mount.
     */
    switchRead: async (how: 'replace' | 'retarget', from: string, to: string) => {
      observed = observed.map((name) => (name === from ? to : name));
      await Promise.resolve();
      const page = observers.get(from);
      observers.delete(from);
      if (how === 'retarget' && page !== undefined) {
        page.observer.setOptions(optionsOf(to));
        observers.set(to, page);
        return;
      }
      page?.leave();
      const observer = new QueryObserver<string>(client, optionsOf(to));
      observers.set(to, { leave: observer.subscribe(() => undefined), observer });
    },
    /** A focus refresh, as Query asks it: it joins a request in flight. */
    focus: (read: string) => {
      observers
        .get(read)
        ?.observer.refetch({ cancelRefetch: false })
        .catch(() => undefined);
    },
    /** The owner of the surface leaves: its observers go, and the Retry is told. */
    leave: () => {
      owner.abort();
      for (const read of [...observers.keys()]) {
        observers.get(read)?.leave();
        observers.delete(read);
      }
      observed = [];
    },
    press: () => {
      const pressed: { result: boolean | 'busy'; settled: Promise<void> } = {
        result: 'busy',
        settled: Promise.resolve(),
      };
      pressed.settled = refetchAll(client, () => observed.map(optionsOf), owner.signal).then((allAnswered) => {
        pressed.result = allAnswered;
      });
      retry = pressed;
    },
    /** A publication: every Work read is invalidated, which cancels and asks again a read with data. */
    publish: () => {
      client.invalidateQueries({ queryKey: ['work-read'] }).catch(() => undefined);
    },
    /** The Retry's own promise: a Retry that threw would fail the row here. */
    settled: () => retry?.settled,
    state: () => ({
      aborted: Object.fromEntries(
        [...requests].map(([read, sent]) => [read, sent.filter((request) => request.signal.aborted).length]),
      ),
      requests: Object.fromEntries([...requests].map(([read, sent]) => [read, sent.length])),
      retry: retry?.result ?? 'not pressed',
    }),
  };
};

type Surface = ReturnType<typeof createSurface>;
type Step =
  | readonly ['add' | 'answer' | 'drop' | 'fail' | 'focus', string]
  | readonly ['leave' | 'press' | 'publish']
  | readonly ['answerThenUnrelatedUpdate', string, number]
  | readonly ['answerThenPress', string, number]
  | readonly ['switchRead', 'replace' | 'retarget', string, string]
  | readonly [
      'expect',
      {
        readonly requests: Record<string, number>;
        readonly retry: boolean | 'busy' | 'not pressed';
        readonly aborted?: number;
      },
    ];

const run = async (surface: Surface, step: Exclude<Step, readonly ['expect', unknown]>): Promise<void> => {
  switch (step[0]) {
    case 'answerThenPress':
      // The read's request answers and Retry is pressed `step[2]` microtasks later, with no flush between.
      surface.answer(step[1]);
      for (let tick = 0; tick < step[2]; tick += 1) {
        await Promise.resolve();
      }
      surface.press();
      return;
    case 'answerThenUnrelatedUpdate':
      await surface.answerThenUnrelatedUpdate(step[1], step[2]);
      return;
    case 'switchRead':
      await surface.switchRead(step[1], step[2], step[3]);
      return;
    case 'add':
    case 'answer':
    case 'drop':
    case 'fail':
    case 'focus':
      surface[step[0]](step[1]);
      return;
    default:
      surface[step[0]]();
  }
};

const rows: readonly { readonly name: string; readonly steps: readonly Step[] }[] = [
  {
    name: 'one read that fails again settles as failed after one request',
    steps: [
      ['add', 'a'],
      ['fail', 'a'],
      ['press'],
      ['expect', { requests: { a: 2 }, retry: 'busy' }],
      ['fail', 'a'],
      ['expect', { requests: { a: 2 }, retry: false }],
    ],
  },
  {
    name: 'one read that answers settles as answered after one request',
    steps: [['add', 'a'], ['fail', 'a'], ['press'], ['answer', 'a'], ['expect', { requests: { a: 2 }, retry: true }]],
  },
  {
    name: 'a joined request a publication cancels and asks again is waited for, then answers',
    steps: [
      ['add', 'a'],
      ['answer', 'a'],
      ['focus', 'a'],
      ['fail', 'a'],
      ['focus', 'a'],
      ['press'],
      ['expect', { requests: { a: 3 }, retry: 'busy' }],
      ['publish'],
      ['expect', { requests: { a: 4 }, retry: 'busy' }],
      ['answer', 'a'],
      ['expect', { requests: { a: 4 }, retry: true }],
    ],
  },
  {
    name: 'a joined request a publication cancels and asks again is waited for, then fails',
    steps: [
      ['add', 'a'],
      ['answer', 'a'],
      ['focus', 'a'],
      ['fail', 'a'],
      ['focus', 'a'],
      ['press'],
      ['publish'],
      ['expect', { requests: { a: 4 }, retry: 'busy' }],
      ['fail', 'a'],
      ['expect', { requests: { a: 4 }, retry: false }],
    ],
  },
  {
    name: 'two pages: the result is read once both have ended',
    steps: [
      ['add', 'a'],
      ['add', 'b'],
      ['fail', 'a'],
      ['fail', 'b'],
      ['press'],
      ['expect', { requests: { a: 2, b: 2 }, retry: 'busy' }],
      ['answer', 'a'],
      ['expect', { requests: { a: 2, b: 2 }, retry: 'busy' }],
      ['fail', 'b'],
      ['expect', { requests: { a: 2, b: 2 }, retry: false }],
    ],
  },
  {
    name: 'two pages: a page a publication asks again is waited for after the other fails',
    steps: [
      ['add', 'a'],
      ['add', 'b'],
      ['answer', 'a'],
      ['fail', 'b'],
      ['press'],
      ['answer', 'a'],
      ['expect', { requests: { a: 2, b: 2 }, retry: 'busy' }],
      ['publish'],
      ['expect', { requests: { a: 3, b: 2 }, retry: 'busy' }],
      ['fail', 'b'],
      ['expect', { requests: { a: 3, b: 2 }, retry: 'busy' }],
      ['answer', 'a'],
      ['expect', { requests: { a: 3, b: 2 }, retry: false }],
    ],
  },
  {
    name: 'a page dropped during the Retry is never asked again, and the Retry settles',
    steps: [
      ['add', 'a'],
      ['add', 'b'],
      ['add', 'c'],
      ['answer', 'a'],
      ['fail', 'b'],
      ['fail', 'c'],
      ['press'],
      ['expect', { requests: { a: 2, b: 2, c: 2 }, retry: 'busy' }],
      // The first page's answer rewrites the chain: the third page is no longer observed.
      ['answer', 'a'],
      ['drop', 'c'],
      ['fail', 'b'],
      ['expect', { requests: { a: 2, b: 2, c: 2 }, retry: false }],
    ],
  },
  {
    name: 'a page added during the Retry is waited for',
    steps: [
      ['add', 'a'],
      ['fail', 'a'],
      ['press'],
      ['add', 'b'],
      ['expect', { requests: { a: 2, b: 1 }, retry: 'busy' }],
      ['answer', 'a'],
      ['expect', { requests: { a: 2, b: 1 }, retry: 'busy' }],
      ['answer', 'b'],
      ['expect', { requests: { a: 2, b: 1 }, retry: true }],
    ],
  },
  {
    name: 'a Retry whose owner leaves resolves as not answered and asks nothing more',
    steps: [['add', 'a'], ['fail', 'a'], ['press'], ['leave'], ['expect', { requests: { a: 2 }, retry: false }]],
  },
  {
    name: 'a request in flight when Retry is pressed is joined, not cancelled: one request in total',
    steps: [
      ['add', 'a'],
      ['answer', 'a'],
      ['focus', 'a'],
      ['press'],
      ['expect', { aborted: 0, requests: { a: 2 }, retry: 'busy' }],
      ['answer', 'a'],
      ['expect', { aborted: 0, requests: { a: 2 }, retry: true }],
    ],
  },
  // A failed read's refetch is in flight; its request answers and Retry is pressed 0 or 1 microtask later.
  // Either way the ask joins that request (no new one) while the answer is still on its way. With 0, the
  // answer lands after the Retry's wait has subscribed; with 1, it lands after the ask and before the wait
  // subscribes, so no cache event reaches the wait and only its first look sees every read idle.
  ...[0, 1].map((microtasks) => ({
    name: `a refetch in flight that answers ${microtasks} microtasks before Retry is pressed is joined and ends the Retry as answered`,
    steps: [
      ['add', 'a'],
      ['fail', 'a'],
      ['focus', 'a'],
      ['expect', { requests: { a: 2 }, retry: 'not pressed' }],
      ['answerThenPress', 'a', microtasks],
      ['expect', { aborted: 0, requests: { a: 2 }, retry: true }],
    ] satisfies readonly Step[],
  })),
  // A page's answer and another query's cache update in one turn, the update up to four microtasks
  // after the answer: the Retry must see the answer on whichever side of its wait it lands.
  ...Array.from({ length: 5 }, (_, microtasks) => ({
    name: `a page that answers ${microtasks} microtasks before an unrelated cache update still ends the Retry`,
    steps: [
      ['add', 'a'],
      ['add', 'b'],
      ['fail', 'a'],
      ['fail', 'b'],
      ['press'],
      ['fail', 'a'],
      ['expect', { requests: { a: 2, b: 2 }, retry: 'busy' }],
      ['answerThenUnrelatedUpdate', 'b', microtasks],
      ['expect', { requests: { a: 2, b: 2 }, retry: false }],
    ] satisfies readonly Step[],
  })),
  // The surface names a new read before that read's observer exists (back or forward navigation
  // rewrites the cursor chain): the Retry must wait for the new read, whichever way its observer comes.
  ...(['retarget', 'replace'] as const).flatMap((how) =>
    (['answer', 'fail'] as const).map((outcome) => ({
      name: `a read the surface observes in place of another (${how}) is waited for, then ${outcome === 'answer' ? 'answers' : 'fails'}`,
      steps: [
        ['add', 'a'],
        ['fail', 'a'],
        ['press'],
        ['expect', { requests: { a: 2 }, retry: 'busy' }],
        ['switchRead', how, 'a', 'b'],
        ['expect', { requests: { a: 2, b: 1 }, retry: 'busy' }],
        [outcome, 'b'],
        ['expect', { requests: { a: 2, b: 1 }, retry: outcome === 'answer' }],
      ] satisfies readonly Step[],
    })),
  ),
];

describe('the Retry of a Work surface (rule A)', () => {
  for (const row of rows) {
    test(row.name, async () => {
      const surface = createSurface();
      for (const step of row.steps) {
        if (step[0] === 'expect') {
          await flush();
          const { aborted, requests, retry } = surface.state();
          expect({ requests, retry }).toEqual({ requests: step[1].requests, retry: step[1].retry });
          if (step[1].aborted !== undefined) {
            expect(Object.values(aborted).reduce((total, count) => total + count, 0)).toBe(step[1].aborted);
          }
        } else {
          await run(surface, step);
          await flush();
        }
      }
      await surface.settled();
    });
  }
});
