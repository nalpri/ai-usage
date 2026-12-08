<script lang="ts">
  import { css } from '@ai-usage/design-system/css';
  import { commandButtonStyle, panelSub, panelTitle } from '@ai-usage/design-system/svelte';
  import { Portal } from '@ark-ui/svelte/portal';
  import { onDestroy } from 'svelte';
  import { createDiscardDialogController } from './discard-dialog-controller';

  let {
    description,
    idPrefix,
    onDiscard,
    onKeep,
    open,
    restoreFocus,
  }: {
    description: string;
    idPrefix: string;
    onDiscard: () => Promise<void> | void;
    onKeep: () => void;
    open: boolean;
    restoreFocus?: () => void;
  } = $props();

  let keepButton = $state<HTMLButtonElement>();
  let discardButton = $state<HTMLButtonElement>();
  const decision = createDiscardDialogController({
    onDiscard: async () => await onDiscard(),
    onKeep: () => onKeep(),
  });
  let pending = $state(decision.pending.getState());
  const stopPending = decision.pending.subscribe((next) => {
    pending = next;
  });
  onDestroy(stopPending);

  const backdrop = css({
    position: 'fixed',
    inset: 0,
    zIndex: 'modal',
    display: 'grid',
    placeItems: 'center',
    p: '18px',
    bg: 'rgba(0, 0, 0, 0.55)',
    backdropFilter: 'blur(6px)',
  });
  const dialog = css({
    display: 'grid',
    gap: '18px',
    w: 'min(440px, 100%)',
    p: '26px',
    border: '1px solid token(colors.lineStrong)',
    borderRadius: 'md',
    bg: 'surface',
    boxShadow: 'modal',
  });
  const actions = css({
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: '8px',
    alignItems: 'center',
  });
  const keepButtonStyle = css({
    minH: '44px',
    px: '12px',
    border: '1px solid token(colors.lineStrong)',
    borderRadius: 'md',
    bg: 'accentTint',
    color: 'accent',
    fontWeight: 600,
    cursor: 'pointer',
    _hover: { borderColor: 'accent' },
    _focusVisible: { outline: '2px solid token(colors.accent)', outlineOffset: '2px' },
  });
  const discardButtonStyle = css.raw({
    borderColor: 'transparent',
    _hover: { bg: 'status.dangerSoft', borderColor: 'status.danger' },
  });

  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      decision.keep();
      return;
    }
    if (event.key !== 'Tab') {
      return;
    }
    if (pending) {
      event.preventDefault();
      event.stopPropagation();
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

  // A portal mounts its children after the parent's first tick. Focus follows the mounted
  // button so a scrolled editor never leaves keyboard focus behind the confirmation.
  $effect(() => {
    if (open && keepButton) {
      keepButton.focus();
    }
  });

  $effect(() => {
    if (!open) {
      return;
    }
    const returnFocusElement = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    // Consume confirmation keys before the underlying drawer's document-capture listener.
    window.addEventListener('keydown', onKeydown, true);
    return () => {
      window.removeEventListener('keydown', onKeydown, true);
      queueMicrotask(() => {
        if (restoreFocus) {
          restoreFocus();
        } else if (returnFocusElement?.isConnected) {
          returnFocusElement.focus();
        }
      });
    };
  });
</script>

{#if open}
  <Portal>
    <div class={backdrop} data-discard-confirmation>
      <div
        aria-describedby={`${idPrefix}-description`}
        aria-labelledby={`${idPrefix}-title`}
        aria-modal="true"
        class={dialog}
        role="alertdialog"
      >
        <h2 class={panelTitle} id={`${idPrefix}-title`}>Discard unsaved changes?</h2>
        <p class={panelSub} id={`${idPrefix}-description`}>{description}</p>
        <div class={actions}>
          <button
            class={keepButtonStyle}
            disabled={pending}
            onclick={decision.keep}
            type="button"
            bind:this={keepButton}
          >
            Keep editing
          </button>
          <button
            {...pending ? { 'aria-busy': 'true' as const } : {}}
            class={css(commandButtonStyle, discardButtonStyle)}
            disabled={pending}
            onclick={decision.discard}
            type="button"
            bind:this={discardButton}
          >
            {pending ? 'Discarding…' : 'Discard changes'}
          </button>
        </div>
      </div>
    </div>
  </Portal>
{/if}
