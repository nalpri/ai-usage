<script lang="ts">
  import { css } from '@ai-usage/design-system/css';
  import type { Snippet } from 'svelte';
  import RecoverableRegion from '../../shell/recoverable-region.svelte';

  let {
    children,
    kind,
    pending,
    stale = pending,
    onRetry,
  }: {
    children: Snippet;
    kind: 'overview' | 'panel';
    pending: boolean;
    stale?: boolean;
    onRetry: () => Promise<void>;
  } = $props();
  // Stale figures keep their full contrast: the person goes on reading them while a request is held
  // or after it failed. A dashed frame marks the region instead (lineStrong meets the 3:1 non-text
  // contrast against the canvas in both schemes), drawn after the same 180 ms wait. The frame sits
  // level with the region's bottom, which meets the report status below, and 8px outside its sides,
  // where the region's content starts; its top is set below. The stale values key on
  // the region's own `data-report-stale` so they never compete with the base atoms. The frame
  // fades by opacity, not by a transparent colour: forced colours repaint a transparent border.
  const output = css({
    minW: 0,
    position: 'relative',
    transitionProperty: 'none',
    _after: {
      content: '""',
      position: 'absolute',
      inset: '0 -8px',
      borderColor: 'lineStrong',
      borderRadius: 'md',
      borderStyle: 'dashed',
      borderWidth: '2px',
      opacity: 0,
      pointerEvents: 'none',
      transitionDelay: 'inherit',
      transitionDuration: '120ms',
      transitionProperty: 'opacity',
      transitionTimingFunction: 'ease',
    },
    // The overview opens on empty space (its section and headline padding, 30px or more above its
    // first line at every width), so its frame starts 12px down, clear of the chip row's controls
    // that end where the region begins. A panel's first controls (the Sessions toolbar, the Analysis
    // tab list) start at its top edge, so its frame stays level with that edge: the frame's top runs
    // along the top of those controls, with no gap to the chip row just above.
    '&[data-report-region="overview"]': { _after: { top: '3' } },
    '&[data-report-stale]': { transitionDelay: '180ms', _after: { opacity: 1 } },
  });
</script>

<RecoverableRegion
  busy={pending && stale}
  class={output}
  label={kind === 'overview' ? 'Report overview' : 'Report table'}
  {onRetry}
  region={kind}
  {stale}
>
  {@render children()}
</RecoverableRegion>
