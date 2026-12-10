<script lang="ts">
  import { cx } from '@ai-usage/design-system/css';
  import { microTag, microTagAccent } from '@ai-usage/design-system/svelte';
  import type { SkillDiagnostic } from '@ai-usage/skills';
  import { fmtNum } from '../../../foundation/presentation/format';
  import { skillDiagnosticLabel } from '../../../foundation/skills-page-model';
  import { diagnosticRow, heading, muted, stack } from './styles';

  let { diagnostics }: { diagnostics: readonly SkillDiagnostic[] } = $props();
</script>

{#if diagnostics.length > 0}
  <section class={stack}>
    <h3 class={heading}>Diagnostics</h3>
    {#each diagnostics as diagnostic}
      <div class={diagnosticRow}>
        <span
          class={cx(microTag, diagnostic.severity !== 'error' && diagnostic.severity !== 'warning' && microTagAccent)}
        >
          >{diagnostic.severity}</span
        >
        <strong>{skillDiagnosticLabel(diagnostic.code)}</strong>
        <div class={muted}>{diagnostic.message}</div>
        {#if diagnostic.tokenMeasurement}
          <div class={muted} data-token-measurement>
            {fmtNum(diagnostic.tokenMeasurement.observed)}
            / {fmtNum(diagnostic.tokenMeasurement.threshold)} tokens
          </div>
        {/if}
      </div>
    {/each}
  </section>
{/if}
