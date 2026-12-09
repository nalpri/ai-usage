<script lang="ts">
  import { css, cx } from '@ai-usage/design-system/css';
  import { ghostButton } from '@ai-usage/design-system/report';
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
    /**
     * Where focus goes when its owner removes this region while the Retry holds focus: after a Retry that
     * succeeded, or after another read of the same data answered.
     */
    recoveredFocus?: () => HTMLElement | null;
  } = $props();
  let retryButtonElement = $state<HTMLButtonElement>();
  let regionElement = $state<HTMLElement>();
  let alive = true;
  // Whether the Retry holds focus, kept by its own focus events: Svelte removes a destroyed block's DOM
  // before its teardown runs, so `document.activeElement` is already the body in `onDestroy`.
  let retryHoldsFocus = false;
  let focusHandedOn = false;
  const focusOnNothing = (): boolean => document.activeElement === null || document.activeElement === document.body;
  const canTakeFocus = (target: HTMLElement): boolean =>
    target.isConnected && target.closest('[inert]') === null && target.checkVisibility();
  // The focus the Retry held goes to what came back, once, unless the reader moved it elsewhere meanwhile.
  const handOnFocus = (): void => {
    const target = focusHandedOn || !focusOnNothing() ? null : recoveredFocus?.();
    if (target && canTakeFocus(target)) {
      focusHandedOn = true;
      target.focus({ preventScroll: true });
    }
  };
  const releaseFocus = (event: FocusEvent): void => {
    if (event.relatedTarget !== null) {
      retryHoldsFocus = false;
      return;
    }
    // No relatedTarget: the reader moved focus to nothing, the window lost focus, or the button was
    // removed while focused. A removed button never handed focus back to the reader, and after a window
    // blur the button is still the document's active element.
    const button = event.currentTarget;
    queueMicrotask(() => {
      if (button instanceof Node && button.isConnected && document.activeElement !== button) {
        retryHoldsFocus = false;
      }
    });
  };
  onDestroy(() => {
    alive = false;
    if (retryHoldsFocus && recoveredFocus) {
      // What came back is rendered by the flush that removed this region.
      tick().then(handOnFocus);
    }
  });
  onMount(() => {
    if (focusOnMount) {
      retryButtonElement?.focus();
    }
  });
  let pending = $state(false);
  let failed = $state(false);
  const panel = css({
    border: '1px solid token(colors.line)',
    borderRadius: 'lg',
    p: '16px',
    display: 'grid',
    gap: '12px',
    justifyItems: 'start',
    color: 'ink',
    fontSize: '13px',
  });
  const retryButton = css({ minH: '44px', minW: '44px' });
  const compactPanel = css({ p: { md: '2px', xl: '12px' }, minW: 0, gap: { md: 0, xl: '8px' } });
  const compactText = css({ srOnly: { md: true, xl: false } });
  const compactMark = css({ display: { base: 'none', md: 'inline', xl: 'none' } });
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
      if (!(alive || failed) && heldFocus) {
        handOnFocus();
      }
    }
  };
</script>

<section
  aria-busy={pending}
  aria-label={label}
  class={cx(panel, compact && compactPanel)}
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
    onblur={releaseFocus}
    onclick={retry}
    onfocus={() => {
      retryHoldsFocus = true;
    }}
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
