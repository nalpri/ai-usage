<script lang="ts">
  import { css } from '@ai-usage/design-system/css';
  import Popover from './popover.svelte';
  import {
    type ProvenanceMarkerFact,
    provenanceFactText,
    provenanceMarkerGlyph,
    provenanceMarkerName,
  } from './provenance';
  import { provenanceMarkerStyle, provenanceMarkerWarningStyle } from './styles';

  interface Props {
    facts: readonly ProvenanceMarkerFact[];
  }

  let { facts }: Props = $props();
  const hasWarning = $derived(facts.some((fact) => fact.severity === 'warning'));
  const name = $derived(provenanceMarkerName(facts));
  // A short explanation: the popover surface, sized to its text rather than to an action menu.
  const contentClass = css({
    zIndex: 70,
    display: 'grid',
    gap: '6px',
    maxW: 'min(60ch, calc(100vw - 32px))',
    p: '10px 12px',
    border: '1px solid token(colors.line)',
    borderRadius: 'md',
    bg: 'surface',
    boxShadow: 'overlay',
    color: 'ink',
    fontSize: '12px',
    lineHeight: 1.5,
    animation: 'fadeIn 0.12s ease-out',
  });
  const factClass = css({ m: 0 });
  // The marker often sits inside an activatable container (a Sessions row opens its drawer on a
  // click, Enter or Space). Opening the explanation must not also activate that container.
  const keepClickInMarker = (event: MouseEvent): void => {
    event.stopPropagation();
  };
  const keepActivationKeyInMarker = (event: KeyboardEvent): void => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.stopPropagation();
    }
  };
</script>

<!--
  A popover rather than a tooltip: a tap opens it as well as a pointer click or Enter/Space, and
  Escape closes it and returns focus to the marker. The marker is named by its fact labels; the
  descriptions are the content of the dialog it opens.
-->
{#if facts.length > 0}
  <Popover
    contentAriaLabel={name}
    {contentClass}
    onTriggerClick={keepClickInMarker}
    onTriggerKeydown={keepActivationKeyInMarker}
    triggerAriaLabel={name}
    triggerClass={css(provenanceMarkerStyle, hasWarning && provenanceMarkerWarningStyle)}
  >
    {#snippet trigger()}
      <span aria-hidden="true">{provenanceMarkerGlyph(facts)}</span>
    {/snippet}
    {#each facts as fact, index (index)}
      {@const text = provenanceFactText(fact)}
      <p class={factClass} data-provenance-fact><strong>{text.label}</strong>{text.rest}</p>
    {/each}
  </Popover>
{/if}
