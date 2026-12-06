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
  import { ghostButton } from '@ai-usage/design-system/report';

  let {
    fetching = false,
    onRetry = () => Promise.resolve(),
    pending,
    recoveredFocus,
    refreshError,
  }: {
    /** Whether the read the last Retry asked is being fetched now, whoever started that fetch. */
    fetching?: boolean;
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
  let retrying = $state(false);
  // The Retry's own request settled, but the read it asked may still be fetched: a request it joined
  // can be cancelled and asked again by someone else, which settles the joined promise early.
  let settling = $state(false);
  const busy = $derived(retrying || (settling && fetching));
  $effect(() => {
    if (settling && !fetching) {
      settling = false;
    }
  });
  // One retry at a time: a second activation would restart the request already in flight.
  const retry = async (): Promise<void> => {
    if (busy) {
      return;
    }
    retrying = true;
    try {
      await onRetry();
    } finally {
      retrying = false;
      settling = true;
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
  <section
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
      <div class={unavailableText}>{refreshError}</div>
      <!-- aria-disabled keeps keyboard focus on the busy control; the handler drops repeated activations. -->
      <button aria-busy={busy} aria-disabled={busy} class={cx(ghostButton, retryButton)} onclick={retry} type="button">
        Retry
      </button>
    </div>
  </section>
{:else if pending && !surfaceRefusalShown?.()}
  <p aria-live="polite" data-report-refresh-pending>Updating report…</p>
{/if}
