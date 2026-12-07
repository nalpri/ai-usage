import { describe, expect, test } from 'bun:test';
import type { DelegationSettingsQueryClient } from '../../query/options/delegation';
import { createWebRpcClient } from '../../rpc/client';
import { DelegationSettingsReadError } from '../../rpc/delegation-client';
import { deferredDelegationPageData, loadDelegationPageData } from './delegation-load';
import { SYNTHETIC_DELEGATION_SETTINGS } from './delegation-synthetic';

const URL_WITH_SECTION = new URL('http://delegation.invalid/delegation?section=models');

const loadWith = (client: DelegationSettingsQueryClient) =>
  loadDelegationPageData(
    {
      rpc: createWebRpcClient({
        fetch: () => Promise.reject(new Error('The injected Delegation client owns this acquisition.')),
        url: 'http://delegation.invalid/rpc',
      }),
      url: URL_WITH_SECTION,
    },
    { createClient: () => client },
  );

describe('Delegation document load', () => {
  test('dehydrates the settings it read, with no failure', async () => {
    const data = await loadWith({ settings: () => Promise.resolve(SYNTHETIC_DELEGATION_SETTINGS) });

    expect(data.section).toBe('models');
    expect(data.settingsFailure).toBeNull();
    expect(data.queryState.dehydratedState.queries).toHaveLength(1);
    expect(data.queryState.dehydratedState.queries[0]?.state.data).toEqual(SYNTHETIC_DELEGATION_SETTINGS);
  });

  test('carries a failed settings read as page data, with its tag and message, instead of throwing', async () => {
    const data = await loadWith({
      settings: () =>
        Promise.reject(
          new DelegationSettingsReadError('IncompatibleStore', 'The local store is older than this build.', {
            defined: true,
            reason: 'incompatible-store',
          }),
        ),
    });

    expect(data.section).toBe('models');
    expect(data.settingsFailure).toEqual({
      message: 'The local store is older than this build.',
      tag: 'IncompatibleStore',
    });
    // A failed read is never dehydrated: the browser asks it again on mount.
    expect(data.queryState.dehydratedState.queries).toEqual([]);
  });

  test('a failure that is not the typed settings error keeps the fixed text, never its own message', async () => {
    const data = await loadWith({ settings: () => Promise.reject(new Error('engine at /private/store.sqlite')) });

    expect(data.settingsFailure).toEqual({ message: 'Delegation settings are unavailable.', tag: 'Unavailable' });
    expect(data.queryState.dehydratedState.queries).toEqual([]);
  });

  test('an aborted load stays aborted', async () => {
    const abort = new DOMException('The operation was aborted.', 'AbortError');
    await expect(loadWith({ settings: () => Promise.reject(abort) })).rejects.toBe(abort);
  });

  test('a client-side entry carries no failure and no settings', () => {
    const data = deferredDelegationPageData(URL_WITH_SECTION);

    expect(data.settingsFailure).toBeNull();
    expect(data.queryState.dehydratedState.queries).toEqual([]);
  });
});
