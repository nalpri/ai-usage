<script lang="ts">
  import { css, cx } from '@ai-usage/design-system/css';
  import { ghostButton } from '../../components/button';
  import { banner, bannerError, bannerOk } from '../../components/status';
  import type { NoticeProps, NoticeTone } from './notice';

  /**
   * One operation notice. Its two live containers stay mounted for as long as the notice does and
   * only the message goes inside them: a live region inserted together with its text is announced
   * unreliably. The action, the dismiss button and the details sit outside both containers.
   *
   * The box (border, padding, and the floating position and shadow) is drawn on the smallest element
   * that holds the message and its controls: the live container itself when there are none, the
   * notice element when there are. An empty notice draws nothing and takes no space in its parent.
   * The action and the dismiss button form one control group, the box's second column, so they stay
   * on one row at their own size.
   */
  let {
    action,
    autoHideMs,
    details,
    message,
    onDismiss,
    placement = 'inline',
    tone,
    ...attributes
  }: NoticeProps = $props();

  // Only a notice without an action hides by itself (the props type refuses both). A message that
  // changes, including through `null`, shows again and restarts the clock.
  let hidden = $state(false);
  $effect(() => {
    const shown = message;
    const delay = autoHideMs;
    hidden = false;
    if (shown === null || delay === undefined) {
      return;
    }
    const timer = setTimeout(() => {
      hidden = true;
    }, delay);
    return () => clearTimeout(timer);
  });

  const toneClass: Record<NoticeTone, string | undefined> = {
    error: bannerError,
    info: undefined,
    success: bannerOk,
  };

  // Insets rather than a width computed from `100vw`, which counts a classic scrollbar and pushed
  // the box past the left edge of a narrow viewport. Once the box reaches its cap the two insets
  // cannot both hold: the automatic left margin takes the slack, so the box stays at the right.
  const floatingBox = css({
    position: 'fixed',
    zIndex: 50,
    bottom: { base: '80px', lg: '16px' },
    left: { base: '12px', sm: 'auto' },
    right: { base: '12px', sm: '16px' },
    marginLeft: 'auto',
    maxW: '420px',
    boxShadow: 'overlay',
  });
  // An empty floating container stays out of the flow and lets every pointer through.
  const floatingContainer = css({ position: 'fixed', pointerEvents: 'none' });
  const outOfFlow = css({ srOnly: true });
  const contents = css({ display: 'contents' });
  const textCell = css({ minW: 0 });
  const control = css({ minW: '24px' });
  const controlGroup = css({ display: 'flex', alignItems: 'center', gap: '2', justifySelf: 'end' });

  const visible = $derived(message !== null && !hidden);
  const hasControls = $derived(action !== undefined || onDismiss !== undefined || details !== undefined);
  // With controls the notice element is the box; without, the live container holding the text is.
  const boxed = $derived(visible && hasControls);
  const boxClass = $derived(cx(banner, toneClass[tone], placement === 'floating' && floatingBox));

  const noticeClass = $derived.by(() => {
    if (boxed) {
      return boxClass;
    }
    if (placement === 'floating') {
      return contents;
    }
    return visible ? undefined : outOfFlow;
  });
  const cellClass = $derived.by(() => {
    if (boxed) {
      return textCell;
    }
    return placement === 'floating' ? contents : undefined;
  });
  const containerClass = (containerTone: 'alert' | 'status'): string | undefined => {
    const holdsText = visible && (tone === 'error') === (containerTone === 'alert');
    if (holdsText && !hasControls) {
      return cx(boxClass, placement === 'floating' && floatingContainer);
    }
    return placement === 'floating' && !boxed ? floatingContainer : undefined;
  };
  const statusText = $derived(visible && tone !== 'error' ? message : '');
  const alertText = $derived(visible && tone === 'error' ? message : '');
</script>

<div {...attributes} class={noticeClass} data-notice={placement}>
  <div class={cellClass}>
    <p aria-live="polite" class={containerClass('status')} role="status">{statusText}</p>
    <p class={containerClass('alert')} role="alert">{alertText}</p>
  </div>
  {#if visible && details}
    {@render details()}
  {/if}
  {#if visible && (action || onDismiss)}
    <div class={controlGroup}>
      {#if action}
        <button class={cx(ghostButton, control)} disabled={action.disabled} onclick={action.onAction} type="button">
          {action.label}
        </button>
      {/if}
      {#if onDismiss}
        <button aria-label="Dismiss notification" class={cx(ghostButton, control)} onclick={onDismiss} type="button">
          <span aria-hidden="true">×</span>
        </button>
      {/if}
    </div>
  {/if}
</div>
