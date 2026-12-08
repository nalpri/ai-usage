<script lang="ts">
  import { css, cx } from '@ai-usage/design-system/css';
  import { ghostButton, panel } from '@ai-usage/design-system/svelte';
  import { onDestroy, onMount, tick } from 'svelte';
  import { askUnavailableRegionRetry, unavailableRegionStatus } from './unavailable-region-retry';

  let {
    label,
    onRetry,
    compact = false,
    announce = true,
    focusOnMount = false,
    onFailure = () => undefined,
    recoveredFocus,
  }: {
    label: string;
    onRetry: () => Promise<void>;
    compact?: boolean;
    announce?: boolean;
    focusOnMount?: boolean;
    onFailure?: () => void;
    /** Where focus goes when a Retry that held it succeeds and its owner removes this region. */
    recoveredFocus?: () => HTMLElement | null;
  } = $props();
  let retryButtonElement = $state<HTMLButtonElement>();
  let regionElement = $state<HTMLElement>();
  let alive = true;
  onDestroy(() => {
    alive = false;
  });
  onMount(() => {
    if (focusOnMount) {
      retryButtonElement?.focus();
    }
  });
  let pending = $state(false);
  let failed = $state(false);
  // The shared panel recipe, narrowed to this region's start-aligned error
  // copy at the larger radius its compact variant was drawn with.
  const unavailablePanel = css({
    borderRadius: 'lg',
    gap: '12px',
    justifyItems: 'start',
    fontSize: '13px',
  });
  const retryButton = css({ minH: '44px', minW: '44px' });
  const compactPanel = css({ p: { md: '2px', xl: '12px' }, minW: 0, gap: { md: 0, xl: '8px' } });
  const compactText = css({ srOnly: { md: true, xl: false } });
  const compactMark = css({ display: { base: 'none', md: 'inline', xl: 'none' } });
  const focusOnNothing = (): boolean => document.activeElement === null || document.activeElement === document.body;
  // Focus the reader left with this region, or that fell to nothing: a failed Retry may take it back.
  const focusStayedHere = (): boolean => focusOnNothing() || regionElement?.contains(document.activeElement) === true;
  const retry = async (): Promise<void> => {
    if (pending) {
      return;
    }
    const heldFocus = retryButtonElement !== undefined && document.activeElement === retryButtonElement;
    pending = true;
    failed = false;
    try {
      if ((await askUnavailableRegionRetry(onRetry)) === 'failed' && alive) {
        failed = true;
        onFailure();
      }
    } finally {
      if (alive) {
        pending = false;
        await tick();
        // A failed Retry keeps focus on Retry, unless the reader moved it elsewhere meanwhile.
        if (alive && failed && focusStayedHere()) {
          retryButtonElement?.focus();
        }
      }
      // The Retry succeeded and its owner removed the region: the focus it held goes where the reader
      // recovered, unless the reader moved it elsewhere meanwhile.
      if (!(alive || failed) && heldFocus && focusOnNothing()) {
        recoveredFocus?.()?.focus({ preventScroll: true });
      }
    }
  };
</script>

<section
  aria-busy={pending}
  aria-label={label}
  class={cx(panel, unavailablePanel, compact && compactPanel)}
  data-region-unavailable
  bind:this={regionElement}
>
  <p class={compact ? compactText : undefined} role={announce ? 'status' : undefined}>
    {unavailableRegionStatus(label, failed)}
  </p>
  <!-- aria-disabled retains keyboard focus (a native disabled button hands it to the body, which a
       failing re-render would then leave stranded); the handler suppresses duplicate activation. -->
  <button
    aria-disabled={pending}
    aria-label={compact ? `${label} unavailable. Retry` : undefined}
    class={cx(ghostButton, retryButton)}
    onclick={retry}
    title={compact ? `${label} is unavailable. Retry.` : undefined}
    type="button"
    bind:this={retryButtonElement}
  >
    {#if compact}
      <span aria-hidden="true" class={compactMark}>!</span>
    {/if}
    <span class={compact ? compactText : undefined}>{pending ? 'Retrying…' : 'Retry'}</span>
  </button>
</section>
