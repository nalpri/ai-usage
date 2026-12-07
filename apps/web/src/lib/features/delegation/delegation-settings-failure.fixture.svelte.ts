import { flushSync } from 'svelte';
import type { QueryFailureObservation } from '../../query/retained-failure.svelte';
import type { DelegationSettingsLoadFailure } from './delegation-load';
import { createDelegationSettingsFailure } from './delegation-settings-failure.svelte';

/**
 * The page's settings failure over a settings query the test drives, outside a component (tests). Each
 * `notify` hands it a new observation object, as the query adapter does on every observer notification.
 */
export const mountDelegationSettingsFailure = (
  served: DelegationSettingsLoadFailure | null,
  initial: QueryFailureObservation,
) => {
  let observed = $state.raw(initial);
  let failure: { readonly current: string | null } | undefined;
  const dispose = $effect.root(() => {
    failure = createDelegationSettingsFailure(served, () => observed);
  });
  flushSync();
  if (failure === undefined) {
    throw new Error('The settings failure was not created.');
  }
  const created = failure;
  return {
    dispose(): void {
      dispose();
      flushSync();
    },
    /** The settings query notified its observer with this observation. */
    notify(next: QueryFailureObservation): void {
      observed = { ...next };
      flushSync();
    },
    /** The message the page shows now, or `null`. */
    get shown(): string | null {
      return created.current;
    },
  };
};
