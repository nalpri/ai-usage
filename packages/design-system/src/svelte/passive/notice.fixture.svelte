<script lang="ts">
  import { tick } from 'svelte';
  import Notice from './notice.svelte';

  let actions = $state(0);
  let dismissals = $state(0);
  let passiveMessage = $state<string | null>(null);

  // A consumer reports the same result again by clearing it first, as a new operation does.
  const reportPassive = async (): Promise<void> => {
    passiveMessage = null;
    await tick();
    passiveMessage = 'Synthetic refresh finished.';
  };
</script>

<section aria-label="Notice fixture">
  <div data-testid="notice-empty"><Notice message={null} tone="info" /></div>
  <div data-testid="notice-error"><Notice message="Synthetic failure." tone="error" /></div>
  <div data-testid="notice-success"><Notice message="Synthetic save finished." tone="success" /></div>
  <div data-testid="notice-info"><Notice message="Synthetic work in progress." tone="info" /></div>
  <div data-actions={actions} data-dismissals={dismissals} data-testid="notice-controls">
    <Notice
      action={{ label: 'Undo synthetic change', onAction: () => (actions += 1) }}
      data-synthetic-notice
      message="Synthetic change made."
      onDismiss={() => (dismissals += 1)}
      tone="success"
    >
      {#snippet details()}
        <ul>
          <li>Synthetic detail</li>
        </ul>
      {/snippet}
    </Notice>
  </div>
  <div data-testid="notice-auto-hide">
    <button onclick={reportPassive} type="button">Report synthetic refresh</button>
    <Notice autoHideMs={300} message={passiveMessage} placement="floating" tone="success" />
  </div>
  <div data-testid="notice-floating-empty"><Notice message={null} placement="floating" tone="info" /></div>
</section>
