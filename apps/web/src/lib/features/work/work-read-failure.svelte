<script lang="ts">
  import { useQueryClient } from '@tanstack/svelte-query';
  import { onDestroy } from 'svelte';
  import UnavailableRegion from '../shell/unavailable-region.svelte';
  import { type ObservedRead, refetchAll } from './work-read-failure';

  /**
   * The one refusal region of a failed Work read: what failed (the message its error names) and the
   * shared Retry. The parent keeps it mounted while the failure is retained, so a Retry keeps its
   * focused button and the region is never replaced by a fresh one while the read is asked again.
   */
  let {
    caveat,
    class: className = 'wt-alert',
    label,
    message,
    reads,
    recoveredFocus,
  }: {
    /** What the failure does not establish (that there is nothing to show). */
    caveat: string;
    class?: string;
    /** Names the read in the region and on its Retry. */
    label: string;
    message: string;
    /**
     * The reads the Retry asks again: the options the surface observes them with, read at every turn of
     * the Retry (`refetchAll`). A failed Retry is announced, not thrown.
     */
    reads: () => readonly ObservedRead[];
    /**
     * The named container of what replaces this failure, at its place: focus goes there when the parent
     * removes the failure while its Retry holds focus (`UnavailableRegion`).
     */
    recoveredFocus: () => HTMLElement | null;
  } = $props();
  const client = useQueryClient();
  let retryFailed = $state(false);
  // While a Retry runs the message says nothing new (the Retry's own "Retry failed." is dropped then);
  // once it settles, the reader is given exactly the state it ended in.
  let retrying = $state(false);
  // A Retry still running when this region goes stops waiting and asks nothing more.
  const owner = new AbortController();
  onDestroy(() => {
    owner.abort();
  });
</script>

<div class={className} data-work-read-failure>
  <p aria-busy={retrying} role="alert">{message} {caveat}{retryFailed ? ' Retry failed.' : ''}</p>
  <UnavailableRegion
    announce={false}
    {label}
    onRetry={async () => {
      retrying = true;
      retryFailed = false;
      try {
        retryFailed = !(await refetchAll(client, reads, owner.signal));
      } finally {
        retrying = false;
      }
    }}
    {recoveredFocus}
  />
</div>
