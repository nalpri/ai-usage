<script lang="ts" module>
  import { css } from '@ai-usage/design-system/css';

  const headline = css({
    display: 'grid',
    gridTemplateColumns: { base: 'minmax(0, 1fr)', lg: 'minmax(0, 1.05fr) minmax(0, 1fr)' },
    alignItems: 'start',
    gap: { base: '22px', lg: '48px' },
    py: { base: '12px', md: '20px' },
    minW: 0,
  });
  const answer = css({ containerType: 'inline-size', display: 'grid', gap: '16px', minW: 0 });
  const supportingMetrics = css({
    display: 'grid',
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
    gap: { base: '18px 24px', md: '24px 32px' },
    m: 0,
    minW: 0,
  });
  const breakdowns = css({
    display: 'grid',
    gridTemplateColumns: { base: 'minmax(0, 1fr)', lg: 'minmax(0, 0.8fr) minmax(0, 1.2fr)' },
    gap: { base: '28px', lg: '48px' },
    borderTop: '1px solid token(colors.line)',
    pt: { base: '24px', md: '32px' },
    minW: 0,
  });
  const answerHeading = css({ display: 'grid', gap: '8px' });
  const qualification = css({ color: 'muted', fontSize: '12px', lineHeight: 1.5, m: 0, maxW: '58ch' });
  const comparison = css({ color: 'ink', fontSize: '13px', fontWeight: 600, lineHeight: 1.45, m: 0 });
  const evidence = css({ alignContent: 'start', display: 'grid', gap: '14px', minW: 0 });
  const activityCell = css({ minW: 0, borderTop: '1px solid token(colors.line)', pt: { base: '20px', md: '28px' } });
  const groupList = css({ display: 'grid', gap: '2px', listStyle: 'none', m: 0, p: 0 });
  const groupRow = css({
    alignItems: 'center',
    borderTop: '1px solid token(colors.line)',
    display: 'grid',
    gap: '8px',
    gridTemplateColumns: 'minmax(0, 1fr) auto auto',
    minH: { base: '36px', md: '42px' },
    py: { base: '4px', md: '6px' },
  });
  const groupName = css({ alignItems: 'center', display: 'flex', gap: '8px', minW: 0, overflowWrap: 'anywhere' });
  /** A harness name with its sessions-without-counters line under it. */
  const groupNameStack = css({ display: 'grid', gap: '2px', minW: 0 });
  const groupShare = css({ color: 'muted', fontSize: '12px', textAlign: 'right', whiteSpace: 'nowrap' });
  const groupValue = css({ fontSize: '12px', fontWeight: 600, textAlign: 'right', whiteSpace: 'nowrap' });
  const metric = css({
    alignContent: 'start',
    display: 'grid',
    gap: '7px',
    m: 0,
    minW: 0,
    pt: '4px',
    '& dd, & dt': { m: 0 },
  });
  const metricValue = css({
    fontVariantNumeric: 'tabular-nums',
    fontSize: { base: '25px', md: '30px' },
    fontWeight: 500,
    letterSpacing: '-0.035em',
    lineHeight: 1.1,
  });
  /** Balanced lines keep an explanation marker beside its sentence instead of wrapping alone below it. */
  const balancedLines = css({ textWrap: 'balance' });
  /**
   * The explanation opens on demand, from a pointer, a tap or the keyboard. It wraps at a readable
   * measure, and within a 320 px viewport less its padding and the positioner's edge offset.
   */
  const explanationContent = css({
    zIndex: 70,
    display: 'grid',
    gap: '4px',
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
  const insight = css({
    borderInlineStart: '3px solid token(colors.lineStrong)',
    color: 'ink',
    display: 'grid',
    fontSize: '13px',
    gap: '4px',
    lineHeight: 1.55,
    m: 0,
    maxW: '78ch',
    ps: '14px',
  });
  const modelsHeader = css({
    alignItems: 'end',
    display: 'flex',
    flexWrap: 'wrap',
    gap: '8px 16px',
    justifyContent: 'space-between',
  });
  const modelsTitle = css({ fontSize: '14px', fontWeight: 600, m: 0 });
  const action = css({ minH: '44px', textDecoration: 'none' });
  const emptyState = css({ alignContent: 'center', display: 'grid', justifyItems: 'start', minH: '180px' });
  const emptyTitle = css({ fontSize: '20px', fontWeight: 600, m: 0 });
  const srOnly = css({ srOnly: true });
  /** A non-exact API value keeps its provenance marker on the same line. */
  const valueWithMarker = css({ alignItems: 'center', display: 'inline-flex', gap: '6px' });
</script>

<script lang="ts">
  import { cx } from '@ai-usage/design-system/css';
  import {
    editorialSection,
    executiveCaption,
    executiveEssentialLabel,
    ghostButton,
    HarnessBadge,
    numericDisplay,
    Popover,
    ProvenanceMarker,
    provenanceMarkerClass,
    sectionDivider,
  } from '@ai-usage/design-system/svelte';
  import type { ComponentProps } from 'svelte';
  import { fmtMoney } from '../../../foundation/presentation/format';
  import { aggregateApiValueMarkerFacts } from '../../../foundation/presentation/report-value';
  import { useDestinationHref } from '../../shell/navigation-owner-context';
  import ActivityExplorer from '../range/activity-explorer.svelte';
  import type { ExecutiveOverviewModel } from './executive-overview-model';
  import { explanationWithCaveat } from './period-comparison-presentation';
  import { lowerBoundWindowLabel, type TimelineWindowPreview } from './timeline-window';

  const hrefFor = useDestinationHref();

  let {
    activity,
    draggedWindowPreview = null,
    model,
    modelsHref,
    onClearFilters = () => undefined,
    onOpenModels,
  }: {
    activity?: ComponentProps<typeof ActivityExplorer>;
    draggedWindowPreview?: TimelineWindowPreview | null;
    model: ExecutiveOverviewModel;
    modelsHref: string;
    onClearFilters?: () => void;
    onOpenModels: () => void;
  } = $props();

  // A dragged window that leaves out part of its days, or a partially measured value, keeps its ≥.
  const displayedValue = $derived.by((): string => {
    if (draggedWindowPreview === null) {
      return model.primary.value.label;
    }
    const { apiValue, lowerBound } = draggedWindowPreview;
    return lowerBoundWindowLabel(fmtMoney(apiValue), apiValue, lowerBound || model.primary.provenance !== null);
  });
  const previewAttributes = $derived(draggedWindowPreview === null ? {} : ({ 'aria-busy': 'true' } as const));
  const primaryComparison = $derived(model.primary.comparison);
  const openModels = (event: MouseEvent): void => {
    if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }
    event.preventDefault();
    onOpenModels();
  };
</script>

<!--
  A popover rather than a tooltip: a tap opens it as well as a pointer or Enter, and Escape closes it.
  The trigger carries a short name; the explanation is the content of the dialog it opens.
-->
{#snippet explanationMarker(
  lines: readonly string[],
  label: string,
)}
  {#if lines.length > 0}
    <Popover
      contentAriaLabel={label}
      contentClass={explanationContent}
      triggerAriaLabel={label}
      triggerClass={provenanceMarkerClass}
      triggerTitle={label}
    >
      {#snippet trigger()}
        <span aria-hidden="true">i</span>
      {/snippet}
      {#each lines as line, index (index)}
        <span data-explanation-line>{line}</span>
      {/each}
    </Popover>
  {/if}
{/snippet}

{#if model.emptyState}
  <section aria-labelledby="executive-empty-title" class={cx(editorialSection, emptyState)}>
    <h2 class={emptyTitle} id="executive-empty-title">{model.emptyState.title}</h2>
    <p class={qualification}>{model.emptyState.description}</p>
    {#if model.emptyState.actionIntent === 'open-sources'}
      <a class={cx(ghostButton, action)} href={hrefFor('/sources')}>{model.emptyState.actionLabel}</a>
    {:else}
      <button class={cx(ghostButton, action)} onclick={onClearFilters} type="button">
        {model.emptyState.actionLabel}
      </button>
    {/if}
  </section>
{:else}
  <section aria-labelledby="executive-overview-title" class={editorialSection}>
    <h2 class={srOnly} id="executive-overview-title">Executive overview</h2>
    <div class={headline} data-overview-headline>
      <section aria-label="Estimated API-equivalent value" class={answer} data-executive-kpi>
        <div class={answerHeading} {...previewAttributes}>
          <span class={executiveEssentialLabel}>Estimated API-equivalent value</span>
          <span class={valueWithMarker}>
            <strong class={numericDisplay} style:--hero-chars={displayedValue.length}>{displayedValue}</strong>
            <ProvenanceMarker facts={model.primary.provenance === null ? [] : [model.primary.provenance]} />
          </span>
          <p class={qualification}>{model.primary.qualification}</p>
          {#if model.primary.missingCounters}
            <p class={qualification}>{model.primary.missingCounters}</p>
          {/if}
          <p
            class={cx(primaryComparison.figure ? comparison : qualification, balancedLines)}
            data-period-comparison={primaryComparison.outcome.kind}
          >
            {primaryComparison.statement}
            {@render explanationMarker(primaryComparison.explanation, 'About the API-equivalent value comparison')}
            {#if primaryComparison.caveat}
              <span class={qualification} data-period-comparison-caveat>{primaryComparison.caveat}</span>
            {/if}
          </p>
        </div>
      </section>
      <dl class={supportingMetrics} data-executive-metrics>
        {#each model.supportMetrics as supportMetric (supportMetric.key)}
          <div class={metric}>
            <dt class={executiveEssentialLabel}>{supportMetric.label}</dt>
            <dd class={metricValue}>{supportMetric.value}</dd>
            <dd class={executiveCaption}>{supportMetric.detail}</dd>
            {#if supportMetric.comparison?.figure}
              <dd class={cx(executiveCaption, balancedLines)} data-period-delta>
                {supportMetric.comparison.figure}
                vs previous period
                {@render explanationMarker(
                  explanationWithCaveat(supportMetric.comparison),
                  `About the ${supportMetric.label.toLowerCase()} comparison`,
                )}
              </dd>
            {/if}
            {#if supportMetric.qualification}
              <dd class={executiveCaption}>{supportMetric.qualification}</dd>
            {/if}
          </div>
        {/each}
      </dl>
    </div>

    {#if activity}
      <div class={activityCell}>
        <ActivityExplorer {...activity} />
      </div>
    {/if}

    {#if model.insight}
      <p class={cx(insight, sectionDivider)} data-period-insight>
        {#each model.insight.sentences as sentence}
          <span>{sentence}</span>
        {/each}
      </p>
    {/if}

    <div class={breakdowns} data-overview-breakdowns>
      <section aria-labelledby="harness-values-title" class={evidence}>
        <div>
          <h3 class={modelsTitle} id="harness-values-title">API value by harness</h3>
          <p class={executiveCaption}>Each harness, in the selected period.</p>
        </div>
        <ul class={groupList}>
          {#each model.harnesses as harness (harness.group.key)}
            <li class={groupRow}>
              <span class={groupNameStack}>
                <span class={groupName}><HarnessBadge name={harness.group.label} /></span>
                {#if harness.missingCounters}
                  <span class={executiveCaption} data-missing-counters>{harness.missingCounters}</span>
                {/if}
              </span>
              <span class={groupShare}>{harness.shareLabel}</span>
              <strong class={cx(groupValue, valueWithMarker)}
                >{harness.value.label}<ProvenanceMarker
                  facts={aggregateApiValueMarkerFacts(harness.group.priceMeasurement)}
                /></strong
              >
            </li>
          {/each}
        </ul>
      </section>
      <section aria-labelledby="top-models-title" class={evidence}>
        <div class={modelsHeader}>
          <div>
            <h3 class={modelsTitle} id="top-models-title">Top models</h3>
            <p class={executiveCaption}>Up to five models by known API-equivalent value.</p>
          </div>
          <a class={cx(ghostButton, action)} href={modelsHref} onclick={openModels}>Open Analysis → Models</a>
        </div>
        <ul class={groupList}>
          {#each model.models as modelGroup (modelGroup.group.key)}
            <li class={groupRow}>
              <span class={groupName}>{modelGroup.group.label}</span>
              <span class={groupShare}>{modelGroup.processedTokensLabel} tokens</span>
              <strong class={cx(groupValue, valueWithMarker)}
                >{modelGroup.value.label}<ProvenanceMarker
                  facts={aggregateApiValueMarkerFacts(modelGroup.group.priceMeasurement)}
                /></strong
              >
            </li>
          {/each}
        </ul>
      </section>
    </div>
  </section>
{/if}
