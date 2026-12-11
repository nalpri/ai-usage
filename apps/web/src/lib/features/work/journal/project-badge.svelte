<script lang="ts" module>
  import { css } from '@ai-usage/design-system/css';

  /** One fill and monogram ink per palette slot (`project.p1`…`p8`); index = slot. */
  const SLOT_CLASSES = [
    css({ bg: 'project.p1.fill', color: 'project.p1.ink' }),
    css({ bg: 'project.p2.fill', color: 'project.p2.ink' }),
    css({ bg: 'project.p3.fill', color: 'project.p3.ink' }),
    css({ bg: 'project.p4.fill', color: 'project.p4.ink' }),
    css({ bg: 'project.p5.fill', color: 'project.p5.ink' }),
    css({ bg: 'project.p6.fill', color: 'project.p6.ink' }),
    css({ bg: 'project.p7.fill', color: 'project.p7.ink' }),
    css({ bg: 'project.p8.fill', color: 'project.p8.ink' }),
  ] as const;
  const NO_PROJECT_CLASS = css({ bg: 'surfaceMuted', color: 'ink', border: '1px solid token(colors.lineStrong)' });
</script>

<script lang="ts">
  import { projectMonogram } from '../../../foundation/presentation/project-colour';

  /**
   * A project as the Journal shows it: a small filled square in the project's colour carrying its
   * monogram, beside the project's name in normal ink. The name is what assistive technology reads;
   * the badge repeats it and is hidden from it.
   */
  let { colourSlot, name }: { colourSlot: number | null; name: string | null } = $props();

  const root = css({ display: 'inline-flex', alignItems: 'center', gap: '6px', minW: 0 });
  const badge = css({
    display: 'inline-grid',
    placeItems: 'center',
    flex: '0 0 auto',
    w: '22px',
    h: '22px',
    borderRadius: 'sm',
    fontFamily: 'mono',
    fontSize: '11px',
    fontWeight: 700,
    letterSpacing: '0.02em',
    _highContrast: { border: '1px solid CanvasText' },
  });
  const label = css({ color: 'ink', fontSize: '13px', overflowWrap: 'anywhere' });
  const missing = css({ color: 'muted', fontSize: '13px' });

  const fill = $derived(colourSlot === null ? NO_PROJECT_CLASS : (SLOT_CLASSES[colourSlot] ?? NO_PROJECT_CLASS));
</script>

<span class={root} data-project-slot={colourSlot ?? 'none'}>
  <span aria-hidden="true" class="{badge} {fill}">{name === null ? '?' : projectMonogram(name)}</span>
  {#if name === null}
    <span class={missing}>No project</span>
  {:else}
    <span class={label}>{name}</span>
  {/if}
</span>
