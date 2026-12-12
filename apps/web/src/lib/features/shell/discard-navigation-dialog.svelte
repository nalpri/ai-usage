<script lang="ts">
  import { css } from '@ai-usage/design-system/css';
  import { tick } from 'svelte';

  let {
    onDiscard,
    onKeep,
    open,
  }: {
    onDiscard: () => Promise<void>;
    onKeep: () => void;
    open: boolean;
  } = $props();

  let keepButton = $state<HTMLButtonElement>();
  let discardButton = $state<HTMLButtonElement>();
  let pending = $state(false);
  // Recorded when the dismissal is decided, not when it renders: `keep` hands focus to the editor
  // synchronously, while this effect's queued `tick` is still outstanding and would take it back.
  let dismissing = false;

  const backdrop = css({
    position: 'fixed',
    inset: 0,
    zIndex: 'modal',
    display: 'grid',
    placeItems: 'center',
    p: '20px',
    bg: 'rgba(0, 0, 0, 0.48)',
  });
  const dialog = css({
    display: 'grid',
    gap: '12px',
    w: 'min(100%, 430px)',
    p: '20px',
    border: '1px solid token(colors.lineStrong)',
    borderRadius: 'md',
    bg: 'surface',
    boxShadow: 'modal',
  });
  const actions = css({ display: 'flex', justifyContent: 'flex-end', gap: '8px' });
  const button = css({
    minH: '38px',
    px: '12px',
    border: '1px solid token(colors.lineStrong)',
    borderRadius: 'md',
    bg: 'surface',
    color: 'ink',
    fontWeight: 700,
    _focusVisible: { outline: '2px solid token(colors.accent)', outlineOffset: '2px' },
  });

  const keep = (): void => {
    dismissing = true;
    onKeep();
  };

  const discard = async (): Promise<void> => {
    pending = true;
    try {
      await onDiscard();
    } finally {
      pending = false;
    }
  };

  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && !pending) {
      event.preventDefault();
      event.stopPropagation();
      keep();
      return;
    }
    if (event.key !== 'Tab') {
      return;
    }
    const activeElement = document.activeElement;
    const focusIsOutside = activeElement !== keepButton && activeElement !== discardButton;
    const reverseFromKeep = event.shiftKey && activeElement === keepButton;
    const forwardFromDiscard = !event.shiftKey && activeElement === discardButton;
    if (focusIsOutside || reverseFromKeep || forwardFromDiscard) {
      event.preventDefault();
      event.stopPropagation();
      (event.shiftKey ? discardButton : keepButton)?.focus();
    }
  };

  $effect(() => {
    if (!open) {
      pending = false;
      return;
    }
    dismissing = false;
    tick().then(() => {
      if (!dismissing) {
        keepButton?.focus();
      }
    });
    // Window capture runs before the drawer's own document-capture Escape handler, whose layer
    // checks `defaultPrevented`. Losing that order dismisses the drawer too, which re-attempts the
    // navigation the guard just refused.
    window.addEventListener('keydown', onKeydown, true);
    return () => window.removeEventListener('keydown', onKeydown, true);
  });
</script>

{#if open}
  <div class={backdrop}>
    <div
      aria-describedby="discard-navigation-description"
      aria-labelledby="discard-navigation-title"
      aria-modal="true"
      class={dialog}
      role="alertdialog"
    >
      <h2 id="discard-navigation-title">Discard unsaved changes?</h2>
      <p id="discard-navigation-description">Your unsaved draft will be lost if you leave this page.</p>
      <div class={actions}>
        <button class={button} disabled={pending} onclick={keep} type="button" bind:this={keepButton}>
          Keep editing
        </button>
        <button class={button} disabled={pending} onclick={discard} type="button" bind:this={discardButton}>
          {pending ? 'Discarding…' : 'Discard changes'}
        </button>
      </div>
    </div>
  </div>
{/if}
