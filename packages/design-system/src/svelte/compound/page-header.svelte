<script lang="ts">
  import { css } from '@ai-usage/design-system/css';
  import type { PageHeaderProps } from './page-header';

  let { actions, decoration, description, eyebrow = null, heading, meta }: PageHeaderProps = $props();

  const header = css.raw({
    position: 'relative',
    isolation: 'isolate',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: '20px',
    minW: 0,
    pb: '3',
    _darkScheme: {
      alignItems: 'flex-start',
      minH: { base: 'auto', md: 'clamp(160px, 23vh, 244px)' },
      pt: { md: '4' },
      pb: { base: '6', md: '10' },
      _highContrast: { minH: 'auto' },
    },
  });
  const copy = css({ position: 'relative', zIndex: 1, display: 'grid', gap: '3', minW: 0, maxW: '100%' });
  const label = css({ textStyle: 'eyebrow', color: 'muted' });
  const title = css({ color: 'ink', textStyle: 'display', overflowWrap: 'anywhere' });
  const subtitle = css({ color: 'muted', textStyle: 'bodySm', lineHeight: 1.6, maxW: '65ch' });
  const actionRow = css({
    position: 'relative',
    zIndex: 1,
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '8px',
    maxW: '100%',
    _print: { display: 'none' },
  });
</script>

<header class={css(header)} data-workspace-header>
  {#if decoration}
    {@render decoration()}
  {/if}
  <div class={copy} style:view-transition-name="workspace-copy">
    {#if eyebrow}
      <p class={label}>{eyebrow}</p>
    {/if}
    <h1 class={title} data-display-title>{heading}</h1>
    {#if description}
      <p class={subtitle}>{description}</p>
    {/if}
    {#if meta}
      {@render meta()}
    {/if}
  </div>
  {#if actions}
    <div class={actionRow} style:view-transition-name="workspace-actions">{@render actions()}</div>
  {/if}
</header>

<style>
  h1 {
    view-transition-name: workspace-title;
  }
</style>
