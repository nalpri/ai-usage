<script lang="ts">
  import { onDestroy } from 'svelte';
  import UnavailableRegion from '../shell/unavailable-region.svelte';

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
    onRetry,
  }: {
    /** What the failure does not establish (that there is nothing to show). */
    caveat: string;
    class?: string;
    /** Names the read in the region and on its Retry. */
    label: string;
    message: string;
    /**
     * Asks the read again; resolves whether it answered. A failed Retry is announced, not thrown.
     * `mounted` says whether this region is still there: its owner, which holds the queries, outlives it.
     */
    onRetry: (mounted: () => boolean) => Promise<boolean>;
  } = $props();
  let retryFailed = $state(false);
  let mounted = true;
  onDestroy(() => {
    mounted = false;
  });
</script>

<div class={className} data-work-read-failure>
  <p role="alert">{message} {caveat}{retryFailed ? ' Retry failed.' : ''}</p>
  <UnavailableRegion
    announce={false}
    {label}
    onRetry={async () => {
      retryFailed = false;
      retryFailed = !(await onRetry(() => mounted));
    }}
  />
</div>
