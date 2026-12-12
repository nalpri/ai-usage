import { describe, expect, test } from 'bun:test';
import type { WorkRoutingContext } from '@ai-usage/web-contract/work-routing';
import { ORPCError } from '@orpc/client';
import { QueryObserver } from '@tanstack/svelte-query';
import { createWebQueryClient } from '../client';
import { workRoutingContextQueryOptions } from './work-routing';

const context: WorkRoutingContext = {
  configPath: null,
  declarationErrors: [],
  declarations: [],
  executorObservations: [],
  generatedAt: '2026-10-21T21:05:00.000Z',
  machineId: null,
  observationRead: { skipped: 0, truncated: false },
};

describe('Work routing context Query options', () => {
  test('uses one finite-swr identity, forwards cancellation and answers the context', async () => {
    const observedSignals: AbortSignal[] = [];
    const client = createWebQueryClient();
    const options = workRoutingContextQueryOptions(
      {
        getContext: ({ signal } = {}) => {
          if (signal) {
            observedSignals.push(signal);
          }
          return Promise.resolve(context);
        },
      },
      { browser: true, enabled: true },
    );
    await expect(client.fetchQuery(options)).resolves.toEqual(context);
    expect(options).toMatchObject({
      enabled: true,
      queryKey: ['web', 'finite-swr', 'work-routing', 'context'],
      refetchOnMount: true,
      retry: false,
    });
    expect(observedSignals).toHaveLength(1);
    expect(
      workRoutingContextQueryOptions({ getContext: () => Promise.resolve(context) }, { browser: false, enabled: true })
        .enabled,
    ).toBe(false);
  });

  test('a failing read puts the query in error status with the declared error, never data', async () => {
    const client = createWebQueryClient();
    const failure = new ORPCError('Unavailable', {
      data: {},
      defined: true,
      message: 'Review routing context could not be read safely.',
      status: 500,
    });
    const observer = new QueryObserver(
      client,
      workRoutingContextQueryOptions({ getContext: () => Promise.reject(failure) }, { browser: true, enabled: true }),
    );
    const settled = new Promise<void>((resolve) => {
      const unsubscribe = observer.subscribe((current) => {
        if (current.status === 'error') {
          unsubscribe();
          resolve();
        }
      });
    });
    await settled;
    const result = observer.getCurrentResult();
    expect(result.status).toBe('error');
    expect(result.error).toBe(failure);
    expect(result.data).toBeUndefined();
  });
});
