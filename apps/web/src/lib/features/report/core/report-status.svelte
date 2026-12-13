<script lang="ts" module>
  import { getContext, setContext } from 'svelte';

  const surfaceRefusalKey = Symbol('report-surface-refusal');
  /**
   * A surface with one refusal region tells the statuses inside it whether that region shows a failure,
   * so none of them says the report is updating beside it, as a status that shows a failure does not.
   */
  export const provideSurfaceRefusal = (shown: () => boolean): void => {
    setContext(surfaceRefusalKey, shown);
  };
</script>

<script lang="ts">
  import { css, cx } from '@ai-usage/design-system/css';
  import { ghostButton } from '@ai-usage/design-system/svelte';
  import { tick } from 'svelte';

  let {
    onRetry = () => Promise.resolve(),
    pending,
    recoveredFocus,
    refreshError,
  }: {
    /** Asks the failing read again; Retry is busy until it settles, so it settles once that read ends. */
    onRetry?: () => Promise<void>;
    pending: boolean;
    /** Where focus goes when the failure clears while its Retry held focus. */
    recoveredFocus?: () => HTMLElement | null;
    refreshError?: string | null;
  } = $props();

  const unavailablePanel = css({
    border: '1px solid token(colors.line)',
    borderColor: 'status.danger',
    borderRadius: 'lg',
    bg: 'status.dangerSoft',
    p: '24px',
  });
  const unavailableText = css({ color: 'ink', fontSize: '13px' });
  const unavailableContent = css({ alignItems: 'start', display: 'grid', gap: '12px', justifyItems: 'start' });
  const retryButton = css({ minH: '44px' });
  const surfaceRefusalShown = getContext<(() => boolean) | undefined>(surfaceRefusalKey);
  // Written only by the Retry's own activation and its settling, never by an effect.
  let busy = $state(false);
  let failedRetry = $state<string | null>(null);
  $effect(() => {
    if (!refreshError) {
      failedRetry = null;
    }
  });
  // One retry at a time: a second activation would restart the request already in flight.
  const retry = async (): Promise<void> => {
    if (busy) {
      return;
    }
    busy = true;
    failedRetry = null;
    const message = refreshError;
    try {
      await onRetry();
      await tick();
      if (message && refreshError === message) {
        failedRetry = message;
      }
    } finally {
      busy = false;
    }
  };

  let region = $state<HTMLElement>();
  // Whether the reader's focus is in the region; it stays true when the region leaves the page with it.
  let regionHoldsFocus = false;
  const handleFocusOut = (event: FocusEvent): void => {
    if (event.relatedTarget instanceof Node) {
      regionHoldsFocus = region?.contains(event.relatedTarget) ?? false;
      return;
    }
    // No relatedTarget: focus moved to nothing, the window lost focus, or the focused element left the
    // page. Only an element still in the page tells the first two apart from the last.
    const left = event.target;
    queueMicrotask(() => {
      if (left instanceof Node && left.isConnected) {
        regionHoldsFocus = region?.contains(document.activeElement) ?? false;
      }
    });
  };
  // Once the failure clears, the focus its region held goes where the reader recovered, unless the
  // reader moved it elsewhere meanwhile.
  $effect(() => {
    if (refreshError || !regionHoldsFocus) {
      return;
    }
    regionHoldsFocus = false;
    if (document.activeElement === null || document.activeElement === document.body) {
      recoveredFocus?.()?.focus({ preventScroll: true });
    }
  });
</script>

{#if refreshError}
  <!-- Busy from the Retry's activation until it settles: the reader is given only the state it ends in. -->
  <section
    aria-busy={busy}
    aria-live="polite"
    class={unavailablePanel}
    data-report-refresh-error
    onfocusin={() => {
      regionHoldsFocus = true;
    }}
    onfocusout={handleFocusOut}
    bind:this={region}
  >
    <div class={unavailableContent}>
      <div class={unavailableText}>{refreshError}{failedRetry === refreshError ? ' Retry failed. Try again.' : ''}</div>
      <!-- aria-disabled keeps keyboard focus on the busy control; the handler drops repeated activations. -->
      <button aria-busy={busy} aria-disabled={busy} class={cx(ghostButton, retryButton)} onclick={retry} type="button">
        Retry
      </button>
    </div>
  </section>
{:else if pending && !surfaceRefusalShown?.()}
  <p aria-live="polite" data-report-refresh-pending>Updating report…</p>
{/if}
