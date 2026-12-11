<script lang="ts" module>
  import { css } from '@ai-usage/design-system/css';

  /** One fill per palette slot (`project.p1`…`p8`); index = slot. */
  const SLOT_FILLS = [
    css({ bg: 'project.p1.fill' }),
    css({ bg: 'project.p2.fill' }),
    css({ bg: 'project.p3.fill' }),
    css({ bg: 'project.p4.fill' }),
    css({ bg: 'project.p5.fill' }),
    css({ bg: 'project.p6.fill' }),
    css({ bg: 'project.p7.fill' }),
    css({ bg: 'project.p8.fill' }),
  ] as const;
  const NO_PROJECT_FILL = css({ bg: 'lineStrong' });
  const spine = css({
    display: 'block',
    w: '3px',
    minH: '20px',
    borderRadius: 'full',
    _highContrast: { bg: 'CanvasText' },
  });
  const dot = css({
    display: 'inline-block',
    flex: '0 0 auto',
    w: '8px',
    h: '8px',
    borderRadius: 'xs',
    _highContrast: { bg: 'CanvasText' },
  });
</script>

<script lang="ts">
  /**
   * A project's colour as a mark without text: a spine down the side of a row, or a dot before a name.
   * The project's name is always written beside it by the caller, so the mark is hidden from
   * assistive technology and colour is never the only channel.
   */
  let { colourSlot, shape }: { colourSlot: number | null; shape: 'dot' | 'spine' } = $props();

  const fill = $derived(colourSlot === null ? NO_PROJECT_FILL : (SLOT_FILLS[colourSlot] ?? NO_PROJECT_FILL));
</script>

<span
  aria-hidden="true"
  class="{shape === 'spine' ? spine : dot} {fill}"
  data-project-slot={colourSlot ?? 'none'}
></span>
