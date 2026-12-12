<script lang="ts">
  import { css } from '@ai-usage/design-system/css';
  import UnavailableRegion from '../shell/unavailable-region.svelte';

  /**
   * The failure block of the Delegation settings: what failed, said once by the page's own alert, and the
   * region with its Retry, which does not announce it again (`announce={false}`, as a Work read failure
   * does). A Retry that fails is said by the alert. The page keeps the block mounted while it shows a
   * failure, so a Retry keeps its focused button.
   */
  let {
    message,
    onRetry,
    recoveredFocus,
  }: {
    message: string;
    onRetry: () => Promise<void>;
    /** Where focus goes when a Retry that held it answers and the page removes this block. */
    recoveredFocus: () => HTMLElement | null;
  } = $props();
  let retryFailed = $state(false);
  // While a Retry runs the alert says nothing new (its "Retry failed." is dropped then); once it settles,
  // the reader is told the state it ended in.
  let retrying = $state(false);
  const failureStack = css({ display: 'grid', gap: '8px', color: 'ink', fontSize: '13px' });
</script>

<div class={failureStack} data-delegation-settings-failure>
  <p aria-busy={retrying} role="alert">
    Delegation settings could not be read: {message}{retryFailed ? ' Retry failed.' : ''}
  </p>
  <UnavailableRegion
    announce={false}
    label="Delegation settings"
    onFailure={() => {
      retryFailed = true;
    }}
    onRetry={async () => {
      retrying = true;
      retryFailed = false;
      try {
        await onRetry();
      } finally {
        retrying = false;
      }
    }}
    {recoveredFocus}
  />
</div>
