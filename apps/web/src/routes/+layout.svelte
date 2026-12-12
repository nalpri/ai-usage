<script lang="ts">
  import ProviderQuotaQueryShell from '#lib/features/shell/provider-quota-query-shell.svelte';
  import { transitionNavigation } from '#lib/features/shell/view-transitions.ts';
  import SourceControlProvider from '#lib/features/sources/source-control-provider.svelte';
  import SourceControlSummary from '#lib/features/sources/source-control-summary.svelte';
  import { mergeWebQueryHydrationStates } from '#lib/query/client.ts';
  import WebQueryProvider from '#lib/query/provider.svelte';
  import { onNavigate } from '$app/navigation';
  import { page } from '$app/state';
  import type { LayoutProps } from './$types';
  import '../../src/index.css';

  let { children, data }: LayoutProps = $props();
  const hydrationState = $derived(
    mergeWebQueryHydrationStates(data.quotaQueryState, data.activityRangeQueryState, page.data.queryState),
  );
  // onNavigate runs only after beforeNavigate guards have allowed the navigation.
  onNavigate(transitionNavigation);

  // A browser can switch :focus-visible on while typing or restoring focus after a
  // navigation. Only a deliberate keyboard navigation gesture should reveal rings.
  const keyboardNavigation = (event: KeyboardEvent) => {
    if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    const editing =
      event.target instanceof HTMLElement &&
      (event.target.isContentEditable || event.target.matches('input, textarea'));
    // Arrow keys that just scroll a panel must not light up the entire panel.
    if (event.key === 'Tab' || (event.defaultPrevented && !editing && event.key.startsWith('Arrow'))) {
      document.documentElement.toggleAttribute('data-keyboard-navigation', true);
    }
  };
</script>

<svelte:window
  onkeydown={keyboardNavigation}
  onpointerdowncapture={() => document.documentElement.removeAttribute('data-keyboard-navigation')}
/>

{#snippet sourceControlSummary()}
  <SourceControlSummary navigationKey={page.url.href} />
{/snippet}

<WebQueryProvider {hydrationState}>
  <SourceControlProvider runtimeMode={data.runtimeMode}>
    <ProviderQuotaQueryShell
      quotaE2eFailure={data.quotaE2eFailure ?? false}
      runtimeMode={data.runtimeMode}
      {sourceControlSummary}
    >
      {@render children()}
    </ProviderQuotaQueryShell>
  </SourceControlProvider>
</WebQueryProvider>
