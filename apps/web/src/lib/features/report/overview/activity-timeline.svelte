<script lang="ts" module>
  import { css } from '@ai-usage/design-system/css';

  const chart = css({ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '8px', minW: 0 });
  const plot = css({
    position: 'relative',
    display: 'block',
    minH: { base: '150px', lg: '120px' },
    // A dense window must never escape the panel, whatever the bucket count.
    overflow: 'hidden',
    // 8px horizontal inset matches the hover overlay and the crosshair correction.
    p: '8px 8px 0',
    borderBottom: '1px solid token(colors.line)',
  });
  // Flex, not a `repeat(N, minmax(4px, 1fr))` grid: a minmax floor multiplies
  // into a minimum width the container cannot honour, so 249 day buckets pushed
  // the bars about a thousand pixels past the panel. Flex items shrink instead,
  // and `timelineBucketLayout` caps the per-bucket minimum at its fair share.
  const seriesStack = css({
    display: 'flex',
    alignItems: 'flex-end',
    justifyContent: 'center',
    w: 'full',
    h: { base: '140px', lg: '110px' },
    minW: 0,
    // Marks only; the hover overlay above owns pointer input.
    pointerEvents: 'none',
  });
  const bucketClass = css({
    display: 'flex',
    flex: '1 1 0',
    flexDirection: 'column-reverse',
    h: { base: '140px', lg: '110px' },
    minW: 0,
  });
  const gapBands = css({
    position: 'absolute',
    insetInline: '4px',
    bottom: '1px',
    display: 'flex',
    h: '6px',
    minW: 0,
    pointerEvents: 'none',
  });
  const gapBand = css({
    flex: '1 1 0',
    minW: 0,
    border: '1px solid token(colors.lineStrong)',
    borderRadius: '1px',
    bg: 'surfaceMuted',
    backgroundImage: 'repeating-linear-gradient(135deg, transparent 0 2px, token(colors.lineStrong) 2px 3px)',
  });
  const gapEmpty = css({ flex: '1 1 0', minW: 0 });
  // The bars are scaled against the tallest bucket in the window, so without a marked peak the
  // chart shows shape but no magnitude. Two references — this rule and the plot's bottom border —
  // are enough to read a value at this size; a full axis would not fit the compact geometry.
  const peakRule = css({
    position: 'absolute',
    insetInline: '8px',
    top: '8px',
    borderTop: '1px dashed token(colors.line)',
    pointerEvents: 'none',
  });
  const peakValue = css({
    position: 'absolute',
    top: '11px',
    insetInlineEnd: '10px',
    // The tallest bucket sits under this label whenever the peak falls at the right edge, so the
    // text needs its own ground to stay readable over a series fill.
    px: '3px',
    bg: 'surface',
    color: 'muted',
    fontSize: '12px',
    lineHeight: 1,
    pointerEvents: 'none',
  });
  // No `bg` here: the series swatch owns the fill, and a base `bg` atom would
  // race it on stylesheet order rather than losing to it.
  const segment = css({ minH: '1px', borderTop: '1px solid token(colors.surface)' });
  const tickRow = css({
    position: 'relative',
    minH: '18px',
    overflow: 'hidden',
    color: 'muted',
    fontSize: '12px',
  });
  const tick = css({ position: 'absolute', top: 0, transform: 'translateX(-50%)', whiteSpace: 'nowrap' });
  const boundaries = css({ display: 'flex', justifyContent: 'space-between', color: 'muted', fontSize: '12px' });
  const legend = css({ display: 'flex', flexWrap: 'wrap', gap: '8px 12px', mt: '4px' });
  const legendButton = css({
    display: 'inline-flex',
    gap: '6px',
    alignItems: 'center',
    p: '3px 5px',
    borderRadius: 'sm',
    fontSize: '12px',
    _hover: { bg: 'track' },
    _disabled: { cursor: 'default', opacity: 0.8 },
  });
  const swatch = css({ display: 'inline-block', w: '9px', h: '9px', borderRadius: 'sm' });
  const gapSwatch = css({
    display: 'inline-block',
    w: '9px',
    h: '9px',
    borderRadius: 'sm',
    bg: 'muted',
    opacity: 0.55,
  });
  const percentage = css({ color: 'muted', textStyle: 'numeric' });
  const legendEntry = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0 4px' });
  const rangeTotal = css({ fontWeight: 600, textStyle: 'numeric', mr: '4px' });
  const readout = css({ display: 'grid', gap: '5px', p: '9px', borderRadius: 'md', bg: 'track', fontSize: '12px' });
  const readoutRow = css({ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: '8px' });
  const valueWithMarker = css({ alignItems: 'center', display: 'inline-flex', flexWrap: 'wrap', gap: '4px' });
  const empty = css({
    display: 'grid',
    placeItems: 'center',
    minH: { base: '150px', lg: '120px' },
    color: 'muted',
    fontSize: '12px',
  });
</script>

<script lang="ts">
  import { cx } from '@ai-usage/design-system/css';
  import {
    accentFill,
    type DimensionSwatch,
    dimensionSwatch,
    migrationCrosshair,
    migrationTrend,
    migrationTrendDown,
    migrationTrendUp,
    monthGridline,
    ProvenanceMarker,
    timelineHoverLayer,
  } from '@ai-usage/design-system/svelte';
  import type { FocusedTimelineData, FocusedTimelineSeries } from '@ai-usage/report-core/focused-report-query';
  import { type ApiPriceMeasurement, apiPriceMeasurement } from '@ai-usage/report-core/provenance';
  import { tick as afterDomUpdate, onMount } from 'svelte';
  import type { ResolvedTimelineMetric, TimelineValue } from '../../../foundation/overview-model';
  import { fmtCompact, fmtDateOnly, fmtMoney, fmtPct } from '../../../foundation/presentation/format';
  import type { TimeRangeIndexRange } from '../../../foundation/time-range-control-state';
  import {
    type CampaignSeriesPresenter,
    type MachineSeriesPresenter,
    missingCounterMention,
    presentTimelineSeries,
    presentTimelineValue,
    resolveTimelineMetric,
    retainTimelineTickLabels,
    type TimelineValuePresentation,
    timelineGapValue,
    timelineMetricLabel,
    timelineOtherDisclosure,
    timelineReadoutFor,
    timelineSeriesIsFilterable,
    timelineSharePercent,
    timelineTrendIsVisible,
  } from './timeline-model';
  import {
    classifiedBucketPriceMeasurement,
    classifiedBucketValue,
    lowerBoundWindowLabel,
    type SelectedWindowSummary,
    timelineBucketCenterPercent,
    timelineBucketLayout,
    timelineMonthTickId,
    timelinePlotLeft,
    type VisibleTimelineSummary,
    visibleTimelineBars,
    visibleTimelineBounds,
    visibleTimelineMaximum,
    visibleTimelineMonthTicks,
  } from './timeline-window';
  import { originGapDescription } from './view-model';

  interface Props {
    activeSeriesKeys?: readonly string[];
    /** What the legend lists and divides shares by; the last exact summary while `summary` is a lower bound. */
    legendSummary?: VisibleTimelineSummary | null;
    machineFreshnessStatus?: string | null;
    /** The report leaves out measured sessions with fewer tokens; 0 when it leaves none out. */
    minTokens?: number;
    onDimensionFilter?: (dimension: FocusedTimelineData['dimension'], key: string) => void;
    onInspect?: (index: number) => void;
    presentCampaignSeries?: CampaignSeriesPresenter;
    presentMachineSeries?: MachineSeriesPresenter;
    /** Totals of the selected days, from `selectedWindowSummary`; empty when absent. */
    summary?: SelectedWindowSummary | null;
    timeline: FocusedTimelineData | null;
    value: TimelineValue;
    /** Bucket indexes the report range selects; the whole domain when absent. */
    visibleRange?: TimeRangeIndexRange | null;
  }

  const unchangedCampaignSeries: CampaignSeriesPresenter = (series) => series;
  const unchangedMachineSeries: MachineSeriesPresenter = (_key, label) => ({ freshness: 'unavailable', label });
  const emptyPriceMeasurement = apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost: 0 });

  let {
    activeSeriesKeys = [],
    machineFreshnessStatus = null,
    minTokens = 0,
    onDimensionFilter = () => undefined,
    onInspect = () => undefined,
    presentCampaignSeries: campaignPresenter = unchangedCampaignSeries,
    presentMachineSeries: machinePresenter = unchangedMachineSeries,
    summary: windowSummary = null,
    legendSummary: retainedLegendSummary = null,
    timeline,
    value,
    visibleRange = null,
  }: Props = $props();

  let inspectedIndex = $state<number | null>(null);
  let hoveredKey = $state<string | null>(null);
  let retainedTickIds = $state<ReadonlySet<string> | null>(null);
  let tickRowElement: HTMLDivElement | undefined = $state();
  let boundaryRowElement: HTMLDivElement | undefined = $state();
  const presentedSeries = $derived(
    timeline ? presentTimelineSeries(timeline, campaignPresenter, machinePresenter) : [],
  );
  const seriesRankByKey = $derived(new Map((timeline?.series ?? []).map((series, rank) => [series.key, rank])));
  const seriesByKey = $derived(new Map((timeline?.series ?? []).map((series) => [series.key, series])));
  const metric = $derived<ResolvedTimelineMetric>(resolveTimelineMetric(timeline, value));
  const metricLabel = $derived(timelineMetricLabel(value, metric));
  // The report range owns which buckets are on screen. Everything downstream —
  // scale, ticks, boundary dates, pointer hit-testing — reads this one window.
  const visibleWindow = $derived<TimeRangeIndexRange>(
    timeline ? (visibleRange ?? { from: 0, to: Math.max(0, timeline.buckets.length - 1) }) : { from: 0, to: 0 },
  );
  const bars = $derived(timeline ? visibleTimelineBars(timeline, visibleWindow, metric) : []);
  const layout = $derived(timelineBucketLayout(bars.length));
  // Scale against the tallest bucket inside the window, so narrowing the range
  // rescales the chart instead of flattening it against a domain-wide peak.
  const windowMaximum = $derived(timeline ? Math.max(1, visibleTimelineMaximum(timeline, visibleWindow, metric)) : 1);
  const summary = $derived<SelectedWindowSummary>(
    windowSummary ?? {
      gap: 0,
      lowerBound: false,
      priceMeasurement: emptyPriceMeasurement,
      total: 0,
      totalsByKey: new Map<string, number>(),
    },
  );
  // A lower-bound total would drop series and inflate shares, so the legend may read
  // the last exact summary while the brush moves.
  const legendSummary = $derived<VisibleTimelineSummary>(retainedLegendSummary ?? summary);
  // A series carrying nothing in the window is noise, but an active filter must
  // stay visible so it can be cleared.
  const legendSeries = $derived(
    presentedSeries.filter(
      (series) => (legendSummary.totalsByKey.get(series.key) ?? 0) > 0 || activeSeriesKeys.includes(series.key),
    ),
  );
  const monthTicks = $derived(timeline ? visibleTimelineMonthTicks(timeline, visibleWindow) : []);
  const bounds = $derived(timeline ? visibleTimelineBounds(timeline, visibleWindow) : { first: '', last: '' });
  const tickMeasurementRevision = $derived(monthTicks.map(timelineMonthTickId).join('|'));
  const readoutData = $derived(
    timeline && inspectedIndex !== null ? timelineReadoutFor(timeline, value, inspectedIndex, presentedSeries) : null,
  );

  const peakLabel = $derived.by((): string => {
    if (value === 'share') {
      return '100%';
    }
    return metric === 'cost' ? fmtMoney(windowMaximum) : fmtCompact(windowMaximum);
  });

  const heightFor = (barTotal: number, amount: number): number => {
    if (value === 'share') {
      return timelineSharePercent(amount, barTotal);
    }
    return (amount / windowMaximum) * 100;
  };
  const presentedAmount = (amount: number, total: number, priceMeasurement: ApiPriceMeasurement) =>
    presentTimelineValue(amount, total, value, metric, priceMeasurement);
  const missingCounters = (totals: { readonly sessions: number; readonly tokens: number }): string | null =>
    value === 'cost' ? missingCounterMention(totals, minTokens) : null;
  /** The value of a bucket, or of the part its origin gap leaves out, unless none of its sessions was measured. */
  const presentedBucketAmount = (
    mention: string | null,
    amount: number,
    total: number,
    priceMeasurement: ApiPriceMeasurement,
  ): TimelineValuePresentation & { readonly mention: string | null } =>
    mention
      ? { label: '—', mention, provenance: null, title: mention }
      : { ...presentedAmount(amount, total, priceMeasurement), mention };
  const accessibleAmount = (presentation: ReturnType<typeof presentedBucketAmount>): string => {
    const label = presentation.mention ? `${presentation.label} · ${presentation.mention}` : presentation.label;
    return presentation.provenance ? `${label}. ${presentation.provenance.label}.` : label;
  };
  const inspect = (index: number): void => {
    inspectedIndex = index;
    onInspect(index);
  };
  let chartElement: HTMLDivElement | undefined = $state();
  let legendElement: HTMLUListElement | undefined = $state();
  let readoutElement: HTMLDivElement | undefined = $state();
  let hoverLayerElement: HTMLButtonElement | undefined = $state();
  // The readout carries the marker that explains a non-exact value. The inspected day is held while
  // the pointer is over the chart (but not its legend) or the readout marker's popover, or while
  // focus is on the inspection layer, in the readout or in that popover: releasing it would unmount
  // the focused marker and drop focus to the page. The popover is portalled out of the chart, so
  // both signals are read at the document, and a popover counts only when the readout's own marker
  // controls it: an unrelated explanation elsewhere on the page neither holds nor freezes the chart.
  const inMarkerPopover = (target: EventTarget | null): boolean => {
    const content = target instanceof Element ? target.closest('[data-scope="popover"][data-part="content"]') : null;
    if (!(content?.id && readoutElement)) {
      return false;
    }
    return [...readoutElement.querySelectorAll('[aria-controls]')].some(
      (trigger) => trigger.getAttribute('aria-controls') === content.id,
    );
  };
  const pointerHolds = (target: EventTarget | null): boolean =>
    inMarkerPopover(target) ||
    (target instanceof Element && chartElement?.contains(target) === true && legendElement?.contains(target) !== true);
  // Focus in the readout or its marker's popover pins the inspected day: the pointer does not move it.
  const focusPins = (target: EventTarget | null): boolean =>
    inMarkerPopover(target) || (target instanceof Node && readoutElement?.contains(target) === true);
  // Focus on the inspection layer holds the inspection too, but the pointer still moves it there.
  const focusHolds = (target: EventTarget | null): boolean =>
    focusPins(target) || (hoverLayerElement !== undefined && target === hoverLayerElement);
  let pointerInside = false;
  const releaseUnlessHeld = (): void => {
    if (!(pointerInside || focusHolds(document.activeElement))) {
      inspectedIndex = null;
    }
  };
  $effect(() => {
    const onMouseOut = (event: MouseEvent): void => {
      const wasInside = pointerInside;
      pointerInside = pointerHolds(event.relatedTarget);
      if (wasInside && !pointerInside) {
        releaseUnlessHeld();
      }
    };
    // Focus leaving the readout or popover may land nowhere (an outside click on the page body), so
    // the decision waits for the focus to settle.
    let frame = 0;
    const onFocusOut = (event: FocusEvent): void => {
      if (focusHolds(event.target) && !focusHolds(event.relatedTarget)) {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(releaseUnlessHeld);
      }
    };
    document.addEventListener('mouseout', onMouseOut);
    document.addEventListener('focusout', onFocusOut);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('mouseout', onMouseOut);
      document.removeEventListener('focusout', onFocusOut);
    };
  });
  // Pointer and keyboard address the buckets actually drawn, so inspection can
  // never land on a day the report range excluded. While focus is in the readout or its marker's
  // popover, the pointer does not move the inspection out from under that focus.
  const inspectFromPointer = (event: MouseEvent): void => {
    pointerInside = true;
    if (bars.length === 0 || focusPins(document.activeElement)) {
      return;
    }
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    if (box.width <= 0) {
      return;
    }
    const offset = Math.min(
      bars.length - 1,
      Math.max(0, Math.floor(((event.clientX - box.left) / box.width) * bars.length)),
    );
    const bar = bars[offset];
    if (bar) {
      inspect(bar.index);
    }
  };
  const onChartKeydown = (event: KeyboardEvent): void => {
    if (bars.length === 0) {
      return;
    }
    const firstIndex = bars[0]?.index ?? 0;
    const lastIndex = bars.at(-1)?.index ?? firstIndex;
    const current = inspectedIndex ?? firstIndex;
    let next: number | null = null;
    if (event.key === 'ArrowLeft') {
      next = Math.max(firstIndex, current - 1);
    } else if (event.key === 'ArrowRight') {
      next = Math.min(lastIndex, current + 1);
    } else if (event.key === 'Home') {
      next = firstIndex;
    } else if (event.key === 'End') {
      next = lastIndex;
    }
    if (next !== null) {
      event.preventDefault();
      inspect(next);
    }
  };
  const labelBoxes = (root: HTMLElement | undefined, selector: string) =>
    root
      ? [...root.querySelectorAll<HTMLElement>(selector)].map((element) => {
          const box = element.getBoundingClientRect();
          return { id: element.dataset.timelineLabelId ?? '', left: box.left, right: box.right };
        })
      : [];
  const measureTickCollisions = (): void => {
    const ticks = labelBoxes(tickRowElement, '[data-timeline-tick]');
    const boundaries = labelBoxes(boundaryRowElement, '[data-timeline-boundary]');
    retainedTickIds = new Set(retainTimelineTickLabels(ticks, boundaries).map(({ id }) => id));
  };
  $effect(() => {
    if (!tickMeasurementRevision) {
      retainedTickIds = null;
      return;
    }

    retainedTickIds = null;
    let cancelled = false;
    afterDomUpdate().then(() => {
      if (!cancelled) {
        measureTickCollisions();
      }
    });
    return () => {
      cancelled = true;
    };
  });

  onMount(() => {
    let disposed = false;
    const frame = requestAnimationFrame(measureTickCollisions);
    document.fonts.ready.then(() => {
      if (!disposed) {
        measureTickCollisions();
      }
    });
    const observer = new ResizeObserver(measureTickCollisions);
    if (tickRowElement) {
      observer.observe(tickRowElement);
    }
    if (boundaryRowElement) {
      observer.observe(boundaryRowElement);
    }
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  });

  const pressedAria = (pressed: boolean): { readonly 'aria-pressed': 'false' | 'true' } => ({
    'aria-pressed': pressed ? 'true' : 'false',
  });

  const seriesFreshness = (series: FocusedTimelineSeries): string | undefined =>
    timeline?.dimension === 'machine' ? machinePresenter(series.key, series.label).freshness : undefined;

  // Harness and model series carry branded semantic tokens; only the open-ended
  // dimensions fall back to a hash-derived hue. Calling the hash directly for
  // every dimension collapsed Codex and OpenCode onto neighbouring tans.
  const swatchFor = (key: string): DimensionSwatch => {
    if (!timeline) {
      return {};
    }
    const series = seriesByKey.get(key);
    const rank = seriesRankByKey.get(key);
    return dimensionSwatch(timeline.dimension, key, {
      aggregate: (series?.memberKeys?.length ?? 0) > 0,
      ...(rank === undefined ? {} : { rank }),
    });
  };
</script>

<div
  class={chart}
  data-timeline-labels-settled={retainedTickIds === null ? 'false' : 'true'}
  data-timeline-metric={metric}
  bind:this={chartElement}
>
  {#if timeline && timeline.buckets.length > 0}
    <ul
      aria-busy={summary.lowerBound ? 'true' : undefined}
      aria-label={`${timeline.dimension} timeline legend`}
      class={legend}
      data-report-range-part="total-legend"
      bind:this={legendElement}
    >
      <!-- Only the session count earns a slot here. In value mode this restated the hero verbatim,
           and in share mode it was a constant 100%; the per-series shares below carry the split. -->
      {#if value !== 'share' && metric !== 'cost'}
        {@const summaryValue = presentedAmount(summary.total, summary.total, summary.priceMeasurement)}
        {@const rangeTotalLabel = lowerBoundWindowLabel(summaryValue.label, summary.total, summary.lowerBound)}
        <li class={rangeTotal} data-report-range-total>{rangeTotalLabel}</li>
      {/if}
      {#each legendSeries as series (series.key)}
        {@const total = legendSummary.totalsByKey.get(series.key) ?? 0}
        {@const active = activeSeriesKeys.includes(series.key)}
        {@const filterable = timelineSeriesIsFilterable(timeline.dimension, series)}
        {@const marker = swatchFor(series.key)}
        {@const disclosure = timelineOtherDisclosure(series)}
        <li class={legendEntry} data-timeline-legend-entry={disclosure ? 'aggregate' : 'series'}>
          <button
            {...pressedAria(active)}
            class={legendButton}
            data-active={active ? 'true' : 'false'}
            data-machine-freshness={seriesFreshness(series)}
            data-series-key={series.key}
            disabled={!filterable}
            onclick={() => filterable && onDimensionFilter(timeline.dimension, series.key)}
            onmouseenter={() => (hoveredKey = series.key)}
            onmouseleave={() => (hoveredKey = null)}
            title={filterable ? `${active ? 'Clear or replace' : 'Filter by'} ${series.label}` : series.label}
            type="button"
          >
            <span
              aria-hidden="true"
              class={cx(swatch, marker.className ?? accentFill)}
              style:background={marker.style?.background}
            ></span>
            {series.label}
            <span class={percentage}>{fmtPct(timelineSharePercent(total, legendSummary.total))}</span>
          </button>
          {#if series.labelConflict}
            <!-- Rows of this key carried more than one label; the server shows the smallest. -->
            <ProvenanceMarker
              facts={[
                {
                  description: `Several labels share this key; showing «${series.label}»`,
                  label: 'Merged labels',
                  severity: 'info',
                },
              ]}
            />
          {/if}
          {#if disclosure}
            <details data-timeline-other-members>
              <summary class={legendButton}>{disclosure.label}</summary>
              <ul class={legend}>
                {#each disclosure.items as item, index (`${index}:${item}`)}
                  <li class={legendButton}>{item}</li>
                {/each}
              </ul>
            </details>
          {/if}
        </li>
      {/each}
      {#if timeline.unclassified && legendSummary.gap > 0}
        <li class={legendButton} data-origin-unclassified-legend title={originGapDescription(timeline.unclassified)}>
          <span aria-hidden="true" class={gapSwatch}></span>Not classified
          <span class={percentage}>{fmtPct(timelineSharePercent(legendSummary.gap, legendSummary.total))}</span>
        </li>
      {/if}
    </ul>
    <div class={plot} data-bucket-index={inspectedIndex ?? 0} data-report-range-part="chart">
      <span aria-hidden="true" class={peakRule} data-timeline-peak-rule></span>
      <span aria-hidden="true" class={peakValue} data-timeline-peak-value>{peakLabel}</span>
      {#each monthTicks as monthTick (timelineMonthTickId(monthTick))}
        <span
          aria-hidden="true"
          class={monthGridline}
          data-month-gridline
          style:left={timelinePlotLeft(monthTick.pct)}
        ></span>
      {/each}
      <span
        class={seriesStack}
        data-origin-series-stack={timeline.dimension === 'origin' ? '' : undefined}
        data-timeline-series-stack
        style:gap={layout.bucketGap}
        style:justify-content={layout.stackJustify}
      >
        {#each bars as bar (bar.bucket.date)}
          {@const barValue = presentedBucketAmount(
            missingCounters(bar.bucket) ??
              missingCounters({
                sessions: classifiedBucketValue(bar.bucket, 'sessions'),
                tokens: classifiedBucketValue(bar.bucket, 'tokens'),
              }),
            bar.total,
            bar.total,
            classifiedBucketPriceMeasurement(bar.bucket),
          )}
          <span
            aria-label={`${fmtDateOnly(bar.bucket.date)} · ${metricLabel}: ${accessibleAmount(barValue)}`}
            class={bucketClass}
            role="img"
            title={barValue.title ?? undefined}
            style:max-width={layout.bucketMaxWidth}
            style:min-width={layout.bucketMinWidth}
          >
            {#each bar.segments as segmentEntry (segmentEntry.key)}
              {@const marker = swatchFor(segmentEntry.key)}
              <span
                class={cx(segment, marker.className ?? accentFill)}
                data-series-key={segmentEntry.key}
                style:background={marker.style?.background}
                style:height={`${heightFor(bar.total, segmentEntry.value)}%`}
                style:opacity={hoveredKey === null || hoveredKey === segmentEntry.key ? 1 : 0.26}
              ></span>
            {/each}
          </span>
        {/each}
      </span>
      {#if timeline.dimension === 'origin' && timeline.unclassified}
        <span
          aria-hidden="true"
          class={gapBands}
          data-origin-unclassified-band
          style:gap={layout.bucketGap}
          style:justify-content={layout.stackJustify}
        >
          {#each bars as bar (bar.bucket.date)}
            {#if bar.bucket.unclassified}
              <span
                class={gapBand}
                data-origin-gap-sessions={bar.bucket.unclassified.sessions}
                title={originGapDescription(bar.bucket.unclassified)}
                style:max-width={layout.bucketMaxWidth}
                style:min-width={layout.bucketMinWidth}
              ></span>
            {:else}
              <span
                class={gapEmpty}
                style:max-width={layout.bucketMaxWidth}
                style:min-width={layout.bucketMinWidth}
              ></span>
            {/if}
          {/each}
        </span>
      {/if}
      <!-- Inspection lives on its own transparent overlay so the bars stay
      non-interactive marks and the crosshair can sit above them. -->
      <button
        aria-label="Inspect activity timeline. Use arrow keys to inspect days."
        class={timelineHoverLayer}
        onfocus={() => inspect(inspectedIndex ?? bars[0]?.index ?? 0)}
        onkeydown={onChartKeydown}
        onmousemove={inspectFromPointer}
        title="Inspect activity in the selected report range"
        type="button"
        bind:this={hoverLayerElement}
      ></button>
      {#if inspectedIndex !== null}
        <span
          aria-hidden="true"
          class={migrationCrosshair}
          data-timeline-crosshair
          style:left={timelinePlotLeft(timelineBucketCenterPercent(inspectedIndex - visibleWindow.from, bars.length))}
        ></span>
      {/if}
    </div>
    <div class={tickRow} data-report-range-part="chart-axis" data-timeline-tick-row bind:this={tickRowElement}>
      {#each monthTicks as monthTick (timelineMonthTickId(monthTick))}
        {@const tickId = timelineMonthTickId(monthTick)}
        <span
          class={tick}
          data-timeline-label-id={tickId}
          data-timeline-tick
          style:left={`${monthTick.pct}%`}
          style:visibility={retainedTickIds?.has(tickId) === false ? 'hidden' : undefined}
          >{monthTick.label}</span
        >
      {/each}
    </div>
    <div class={boundaries} data-timeline-boundary-row bind:this={boundaryRowElement}>
      <span data-timeline-boundary data-timeline-label-id="from">{fmtDateOnly(bounds.first)}</span>
      <span data-timeline-boundary data-timeline-label-id="to">{fmtDateOnly(bounds.last)}</span>
    </div>

    {#if timeline.dimension === 'machine' && machineFreshnessStatus}
      <p class={percentage} data-machine-freshness-status>{machineFreshnessStatus}</p>
    {/if}
    {#if readoutData}
      {@const readoutValue = presentedBucketAmount(
        missingCounters(readoutData.bucket),
        readoutData.total,
        readoutData.total,
        readoutData.bucket.priceMeasurement,
      )}
      <div aria-live="polite" class={readout} data-timeline-readout role="status" bind:this={readoutElement}>
        <div class={readoutRow}>
          <strong>{fmtDateOnly(readoutData.bucket.date)}</strong>
          <span class={valueWithMarker}
            >{metricLabel}: {readoutValue.label}{readoutValue.mention ? ` · ${readoutValue.mention}` : ''}
            {#if readoutValue.provenance}
              <span>{readoutValue.provenance.label}</span>
              <ProvenanceMarker facts={[readoutValue.provenance]} />
            {/if}
          </span>
        </div>
        {#each readoutData.rows as row (row.key)}
          {@const showTrend = readoutData.hasPrevious && timelineTrendIsVisible(row.delta)}
          {@const rowValue = presentedAmount(row.value, readoutData.total, row.priceMeasurement)}
          <div class={readoutRow} data-active={hoveredKey === row.key ? 'true' : 'false'}>
            <span>{row.label}</span>
            <span class={valueWithMarker}>
              {rowValue.label}
              {#if rowValue.provenance}
                <ProvenanceMarker facts={[rowValue.provenance]} />
              {/if}
              · {fmtPct(timelineSharePercent(row.value, readoutData.total))}
              {#if showTrend}
                {@const rose = (row.delta ?? 0) >= 0}
                <span class={cx(migrationTrend, rose ? migrationTrendUp : migrationTrendDown)} data-timeline-trend
                  >{rose ? '▲' : '▼'} {fmtPct(Math.abs(row.delta ?? 0))}</span
                >
              {/if}
            </span>
          </div>
        {/each}
        {#if readoutData.bucket.unclassified}
          {@const gapValue = presentedBucketAmount(
            missingCounters(readoutData.bucket.unclassified),
            timelineGapValue(readoutData.bucket.unclassified, readoutData.metric),
            readoutData.total,
            readoutData.bucket.unclassified.priceMeasurement,
          )}
          <div class={readoutRow} title={originGapDescription(readoutData.bucket.unclassified)}>
            <span>Not classified</span>
            <span class={valueWithMarker}
              >{gapValue.label}{gapValue.mention ? ` · ${gapValue.mention}` : ''}
              {#if gapValue.provenance}
                <ProvenanceMarker facts={[gapValue.provenance]} />
              {/if}</span
            >
          </div>
        {/if}
      </div>
    {/if}
  {:else}
    <p class={empty}>No dated sessions in range</p>
  {/if}
</div>
