import { describe, expect, test } from 'bun:test';
import type { DelegationJobsOutput } from '@ai-usage/web-contract/delegation';
import { QueryObserver, type QueryObserverResult } from '@tanstack/svelte-query';
import { createWebQueryClient } from '../../../query/client';
import { delegationJobsQueryOptions } from '../../../query/options/delegation';
import { retainedQueryFailure } from '../../../query/retained-failure.svelte';
import { DelegationReadError } from '../../../rpc/delegation-client';
import { refetchAll } from '../work-read-failure';
import { WORK_DELEGATIONS_LIMIT, type WorkDelegationsShown, workDelegationsShown } from './work-delegations-model';

const EMPTY: DelegationJobsOutput = { jobs: [], omitted: 0, skipped: 0 };
const KEPT: DelegationJobsOutput = { jobs: [], omitted: 3, skipped: 0 };
const NEWER: DelegationJobsOutput = { jobs: [], omitted: 4, skipped: 0 };
const SERVER_MESSAGE = 'Delegation jobs could not be read safely.';
const refusal = () => new DelegationReadError('Unavailable', SERVER_MESSAGE, { defined: true });
const SHOWN_FAILURE = `Delegations could not be read: ${SERVER_MESSAGE}`;

describe('what the Delegations section shows over its jobs read', () => {
  test.each<[string, Error | null, DelegationJobsOutput | undefined, WorkDelegationsShown]>([
    ['reading before any answer or failure', null, undefined, { failure: null, jobs: null, reading: true }],
    ['the list once read', null, KEPT, { failure: null, jobs: KEPT, reading: false }],
    [
      'a first read that failed, with no list and no reading',
      refusal(),
      undefined,
      {
        failure: SHOWN_FAILURE,
        jobs: null,
        reading: false,
      },
    ],
    [
      'the kept list with the failure of a re-read',
      refusal(),
      KEPT,
      {
        failure: SHOWN_FAILURE,
        jobs: KEPT,
        reading: false,
      },
    ],
    [
      'fixed text for a failure the client did not name',
      new Error('x'),
      undefined,
      {
        failure: 'Delegations could not be read: The request did not complete.',
        jobs: null,
        reading: false,
      },
    ],
  ])('%s', (_case, failure, jobs, expected) => {
    expect(workDelegationsShown({ failure, jobs })).toEqual(expected);
  });
});

/**
 * The section's jobs read as a component observes it: a real Query observer over the section's options and
 * a client whose answers the test settles one by one; the failure is kept as the component keeps it
 * (`retainedQueryFailure` over every notification), and its Retry is `WorkReadFailure`'s (`refetchAll`).
 * The poll is driven by hand (`refetch`) so that no timer runs.
 */
const mountSection = () => {
  const client = createWebQueryClient();
  const asked: PromiseWithResolvers<DelegationJobsOutput>[] = [];
  const options = delegationJobsQueryOptions(
    {
      jobs: () => {
        const answer = Promise.withResolvers<DelegationJobsOutput>();
        asked.push(answer);
        return answer.promise;
      },
    },
    { limit: WORK_DELEGATIONS_LIMIT },
    { browser: true, enabled: true },
  );
  const observer = new QueryObserver(client, { ...options, refetchInterval: false });
  let kept: Error | null = null;
  let shown: WorkDelegationsShown = workDelegationsShown({ failure: null, jobs: undefined });
  const observe = (result: QueryObserverResult<DelegationJobsOutput, Error>): void => {
    kept = retainedQueryFailure(kept, result);
    shown = workDelegationsShown({ failure: kept, jobs: result.data });
  };
  observe(observer.getOptimisticResult(client.defaultQueryOptions({ ...options, refetchInterval: false })));
  const unsubscribe = observer.subscribe(observe);
  const owner = new AbortController();
  // Query notifies on a timer; two turns let a settled answer reach the observer.
  const flush = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const latest = (): PromiseWithResolvers<DelegationJobsOutput> => {
    const answer = asked.at(-1);
    if (answer === undefined) {
      throw new Error('No jobs read was asked.');
    }
    return answer;
  };
  return {
    answer: async (output: DelegationJobsOutput): Promise<void> => {
      latest().resolve(output);
      await flush();
    },
    asked: (): number => asked.length,
    fail: async (error: Error): Promise<void> => {
      latest().reject(error);
      await flush();
    },
    flush,
    /** The poll asks again, as the interval does. */
    poll: async (): Promise<void> => {
      observer.refetch().catch(() => undefined);
      await flush();
    },
    /** The Retry of the section's refusal region; resolves with whether the read answered. */
    retry: (): Promise<boolean> => refetchAll(client, () => [options], owner.signal),
    get shown(): WorkDelegationsShown {
      return shown;
    },
    unmount: (): void => {
      owner.abort();
      unsubscribe();
      client.clear();
    },
  };
};

describe('the Delegations section over the sequence of jobs reads', () => {
  test('a first read that fails shows the failure, keeps it through a Retry, and shows the list once the Retry answers', async () => {
    const section = mountSection();
    await section.flush();
    expect(section.shown).toEqual({ failure: null, jobs: null, reading: true });

    await section.fail(refusal());
    expect(section.shown).toEqual({ failure: SHOWN_FAILURE, jobs: null, reading: false });

    // The Retry is pending: Query cleared the error of a read without data, the section keeps the failure
    // (so its region and focused Retry stay) and never says it is reading.
    const retried = section.retry();
    await section.flush();
    expect(section.asked()).toBe(2);
    expect(section.shown).toEqual({ failure: SHOWN_FAILURE, jobs: null, reading: false });

    await section.answer(KEPT);
    expect(await retried).toBe(true);
    expect(section.shown).toEqual({ failure: null, jobs: KEPT, reading: false });
    section.unmount();
  });

  test('a poll that fails keeps the list with the failure above it, and a later poll that answers removes it', async () => {
    const section = mountSection();
    await section.flush();
    await section.answer(KEPT);
    expect(section.shown).toEqual({ failure: null, jobs: KEPT, reading: false });

    await section.poll();
    await section.fail(refusal());
    expect(section.shown).toEqual({ failure: SHOWN_FAILURE, jobs: KEPT, reading: false });

    // The next poll is pending: the failure and the list both stay.
    await section.poll();
    expect(section.shown).toEqual({ failure: SHOWN_FAILURE, jobs: KEPT, reading: false });

    // It answers without any Retry: the failure goes and the newer list replaces the kept one.
    await section.answer(NEWER);
    expect(section.shown).toEqual({ failure: null, jobs: NEWER, reading: false });
    section.unmount();
  });

  test('a Retry that fails settles as failed (the alert then says "Retry failed.") and keeps the failure', async () => {
    const section = mountSection();
    await section.flush();
    await section.fail(refusal());

    const retried = section.retry();
    await section.flush();
    expect(section.shown).toEqual({ failure: SHOWN_FAILURE, jobs: null, reading: false });
    await section.fail(new DelegationReadError('IncompatibleStore', 'The local store is older than this build.'));
    expect(await retried).toBe(false);
    expect(section.shown).toEqual({
      failure: 'Delegations could not be read: The local store is older than this build.',
      jobs: null,
      reading: false,
    });

    // A later Retry that answers an empty list shows that list, and no failure.
    const again = section.retry();
    await section.flush();
    await section.answer(EMPTY);
    expect(await again).toBe(true);
    expect(section.shown).toEqual({ failure: null, jobs: EMPTY, reading: false });
    section.unmount();
  });
});
