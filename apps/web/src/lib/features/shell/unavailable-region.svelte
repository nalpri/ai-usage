<script lang="ts">
  import { css, cx } from '@ai-usage/design-system/css';
  import { ghostButton, panelLg } from '@ai-usage/design-system/svelte';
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
  const retryButton = css({ minH: '44px', minW: '44px' });
  // The compact form lives only in the desktop dock's 56px column (shown from `md`): the sentence
  // and the Retry label stay in the accessibility tree while a mark stands in for them visually.
  const compactPanel = css({ p: { md: '2px' }, minW: 0, gap: { md: 0 } });
  const compactText = css({ srOnly: { md: true } });
  const compactMark = css({ display: { base: 'none', md: 'inline' } });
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
  class={cx(panelLg, compact && compactPanel)}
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
