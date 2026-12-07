import type { QueryStatus } from '@tanstack/svelte-query';
import { untrack } from 'svelte';
import {
  createRetainedQueryFailure,
  type QueryFailureObservation,
  retainedServerFailureFor,
} from '../../query/retained-failure.svelte';
import { DelegationSettingsReadError } from '../../rpc/delegation-client';
import type { DelegationSettingsLoadFailure } from './delegation-load';

/** The settings have one identity, so the request the served failure and the browser read name is a constant. */
const SETTINGS_READ = 'delegation-settings';

/** What a browser failure says when the client did not give it a settings message. */
const INCOMPLETE_REQUEST = 'The request did not complete.';

/**
 * The served failure while the browser read of the settings is pending, with neither an answer nor a
 * failure of its own (`retainedServerFailureFor`); `null` otherwise.
 */
const servedWhileUnread = (
  served: DelegationSettingsLoadFailure | null,
  browser: QueryStatus,
): DelegationSettingsLoadFailure | null =>
  retainedServerFailureFor(served === null ? null : { ...served, request: SETTINGS_READ }, SETTINGS_READ, browser) ===
  null
    ? null
    : served;

/**
 * The one message the Delegation page shows for a settings failure, or `null` when it shows none. The
 * browser's own failure wins: a defined failure keeps the server's message, any other gets fixed text. The
 * served failure is shown only while the browser read is pending.
 */
export const shownDelegationSettingsFailure = (observed: {
  readonly browserFailure: Error | null;
  readonly browserStatus: QueryStatus;
  readonly served: DelegationSettingsLoadFailure | null;
}): string | null => {
  const { browserFailure } = observed;
  if (browserFailure instanceof DelegationSettingsReadError) {
    return browserFailure.message;
  }
  if (browserFailure) {
    return INCOMPLETE_REQUEST;
  }
  return servedWhileUnread(observed.served, observed.browserStatus)?.message ?? null;
};

/**
 * `shownDelegationSettingsFailure` over the page's live settings query, for the page to read as `.current`.
 * The browser failure is retained through a Retry (`createRetainedQueryFailure`); the served failure is
 * dropped for good once the browser read answers or fails, so it never comes back when that read goes
 * pending again. It must be created during component initialisation.
 */
export const createDelegationSettingsFailure = (
  served: DelegationSettingsLoadFailure | null,
  observe: () => QueryFailureObservation,
): { readonly current: string | null } => {
  const browserFailure = createRetainedQueryFailure(observe);
  let kept = $state.raw(served);
  $effect.pre(() => {
    const browserStatus = observe().status;
    if (
      servedWhileUnread(
        untrack(() => kept),
        browserStatus,
      ) === null
    ) {
      kept = null;
    }
  });
  return {
    get current() {
      return shownDelegationSettingsFailure({
        browserFailure: browserFailure.current,
        browserStatus: observe().status,
        served: kept,
      });
    },
  };
};
