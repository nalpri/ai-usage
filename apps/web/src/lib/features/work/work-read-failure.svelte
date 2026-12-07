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
  } = $props();
  const client = useQueryClient();
  let retryFailed = $state(false);
  // A Retry still running when this region goes stops waiting and asks nothing more.
  const owner = new AbortController();
  onDestroy(() => {
    owner.abort();
  });
</script>

<div class={className} data-work-read-failure>
  <p role="alert">{message} {caveat}{retryFailed ? ' Retry failed.' : ''}</p>
  <UnavailableRegion
    announce={false}
    {label}
    onRetry={async () => {
      retryFailed = false;
      retryFailed = !(await refetchAll(client, reads, owner.signal));
    }}
  />
</div>
