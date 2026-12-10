<script lang="ts" module>
  let atmosphereDrawn = false;
</script>

<script lang="ts">
  import { css } from '@ai-usage/design-system/css';
  import { PageHeader } from '@ai-usage/design-system/svelte';
  import { onMount, type Snippet } from 'svelte';
  import { atmosphereContours } from './header-atmosphere';

  let {
    heading,
    eyebrow = null,
    description,
    meta,
    actions,
    variant,
  }: {
    heading: string;
    eyebrow?: string | null;
    description?: string;
    meta?: Snippet | undefined;
    actions?: Snippet | undefined;
    variant?: string;
  } = $props();

  const atmosphere = css({
    position: 'absolute',
    insetBlock: 0,
    insetInlineStart: { base: '25%', md: '38%' },
    insetInlineEnd: 0,
    overflow: 'hidden',
    pointerEvents: 'none',
    zIndex: 0,
    color: 'accent',
    opacity: { base: 0.16, md: 0.2 },
    '& svg': { w: 'full', h: 'full' },
    _print: { display: 'none' },
    _highContrast: { display: 'none' },
    // The ridgeline scene behind the shell replaces the contours in the dark scheme.
    _darkScheme: { display: 'none' },
  });
  // Marks the page head the ridgeline scene stands on, without a box of its own: the header lays
  // out exactly as before.
  const sceneHead = css({ display: 'contents' });
  const contours = $derived(atmosphereContours(variant ?? heading));
  const draw = !atmosphereDrawn;
  onMount(() => {
    atmosphereDrawn = true;
  });
</script>

{#snippet decoration()}
  <div aria-hidden="true" class={[atmosphere, draw && 'draw']} data-workspace-atmosphere>
    <div class="atmosphere-motion">
      <svg aria-hidden="true" fill="none" preserveAspectRatio="none" viewBox="0 -140 720 560">
        {#each contours as path, index}
          <path
            d={path}
            pathLength="1"
            stroke="currentColor"
            stroke-width="1"
            style:animation-delay={`${index * 12}ms`}
          />
        {/each}
      </svg>
    </div>
  </div>
{/snippet}

<div class={sceneHead} data-scene-head>
  <PageHeader {actions} {decoration} {description} {eyebrow} {heading} {meta} />
</div>

<style>
  [data-workspace-atmosphere] {
    view-transition-name: workspace-atmosphere;
  }
  .atmosphere-motion {
    width: 100%;
    height: 100%;
    mask-image: linear-gradient(to right, transparent, black 35%);
    transform-origin: center;
    animation: drift 50s ease-in-out infinite alternate;
    will-change: transform;
  }
  .draw path {
    animation: draw-in 780ms ease-out both;
  }
  @keyframes drift {
    from {
      transform: translate(-8px, 3px) scale(1);
    }
    to {
      transform: translate(12px, -5px) scale(1.025);
    }
  }
  @keyframes draw-in {
    from {
      stroke-dasharray: 1;
      stroke-dashoffset: 1;
    }
    to {
      stroke-dasharray: 1;
      stroke-dashoffset: 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .atmosphere-motion,
    .draw path {
      animation: none;
    }
    .atmosphere-motion {
      will-change: auto;
    }
  }
  @media print {
    .atmosphere-motion,
    .draw path {
      animation: none;
    }
  }
</style>
