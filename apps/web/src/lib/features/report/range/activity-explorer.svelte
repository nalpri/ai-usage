<!-- biome-ignore-all lint/a11y/useValidAriaValues: Svelte emits numeric slider bounds and position from typed state; time-range.spec.ts asserts the rendered values -->
<script lang="ts" module>
  import { css } from '@ai-usage/design-system/css';

  const heading = css({ display: 'grid', gap: '3px', order: { md: -2 } });
  const summaryRow = css({
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: '8px',
    color: 'muted',
    fontSize: '12px',
    order: { md: -1 },
  });
  const explorerContent = css({ display: 'grid', gap: '12px', pt: '12px' });
  const activityPanel = css({ display: 'grid', gap: '16px', minW: 0 });
  const brushAxis = css({ position: 'relative', minH: '14px', color: 'muted', fontSize: '10px', lineHeight: 1 });
  const brushTick = css({ position: 'absolute', top: 0, transform: 'translateX(-50%)', whiteSpace: 'nowrap' });
  const executiveMetricGroup = css({
    display: 'flex',
    gap: '2px',
    justifyContent: 'flex-start',
    border: 0,
    borderRadius: 'md',
    bg: 'surfaceMuted',
    m: 0,
    minW: 0,
    p: 0,
    '& > button': { flex: '1 1 auto', px: { base: '8px', md: '10px' }, fontSize: { base: '11px', md: '12px' } },
    flexWrap: 'nowrap',
    w: { base: 'full', md: 'auto' },
  });
  // Metric and grouping are the two questions a reader asks of this chart; both sit in the toolbar.
  // Interval and exact dates stay behind the disclosure.
  const toolbarRow = css({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '8px 16px',
    minW: 0,
    order: { md: -1 },
  });
  const groupByField = css({ display: 'inline-flex', alignItems: 'center', gap: '8px', minW: 0 });
  const groupByLabel = css({ color: 'muted', fontSize: '12px', fontWeight: 600, whiteSpace: 'nowrap' });
  const groupBySelect = css({
    h: { base: '44px', md: '32px' },
    px: '10px',
    border: '1px solid token(colors.lineStrong)',
    borderRadius: 'sm',
    bg: 'surface',
    color: 'ink',
    fontSize: '12px',
    fontWeight: 600,
    cursor: 'pointer',
    _focusVisible: { outline: '2px solid token(colors.accent)', outlineOffset: '2px' },
  });
  const executiveMetricButton = css({ minH: '44px' });
</script>

<script lang="ts">
  import { cx } from '@ai-usage/design-system/css';
  import {
    monthGridline,
    panelSub,
    panelTitle,
    presetButton,
    SegmentedControl,
    timeChartOptions,
    timeChartOptionsCurrent,
    timeChartOptionsSummary,
    timeChartOptionsTitle,
    timeRangeViewControls,
    timeSliderBrushColumn,
    timeSliderBrushTrack,
    timeSliderDimLeft,
    timeSliderDimRight,
    timeSliderRange,
    timeSliderRangeDrag,
    timeSliderThumb,
  } from '@ai-usage/design-system/svelte';
  import {
    type FocusedDateDomain,
    type FocusedTimelineData,
    type FocusedTimelineSeries,
    focusedTimelineDimensionDefinitions,
    focusedTimelineDimensionLabel,
    isFocusedTimelineDimension,
  } from '@ai-usage/report-core/focused-report-query';
  import { untrack } from 'svelte';
  import { afterNavigate } from '$app/navigation';
  import type { DashboardDateRangeSearch, DashboardSearch } from '../../../foundation/dashboard/dashboard-search';
  import { dateFromIndex } from '../../../foundation/date-range';
  import { createDebouncedCommit } from '../../../foundation/navigation/debounced-commit';
  import type { SearchNavigationIntent, SearchNavigationOptions } from '../../../foundation/navigation/search-intent';
  import { createSearchEditRun } from '../../../foundation/navigation/svelte/dashboard-url';
  import type {
    MigrationGranularity,
    ResolvedTimelineMetric,
    TimelineDimension,
    TimelineValue,
  } from '../../../foundation/overview-model';
  import { fmtDateOnly, fmtNum, fmtPct } from '../../../foundation/presentation/format';
  import {
    createTimeRangeControlState,
    KEYBOARD_RANGE_SETTLE_MS,
    type TimeRangeControlState,
    type TimeRangeSelectionIndexes,
    transitionTimeRangeControl,
  } from '../../../foundation/time-range-control-state';
  import ActivityTimeline from '../overview/activity-timeline.svelte';
  import { type MachineSeriesPresenter, presentTimelineValue, resolveTimelineMetric } from '../overview/timeline-model';
  import {
    legendWindowSummary,
    lowerBoundWindowLabel,
    type RetainedWindowSummary,
    selectedWindowSummary,
    type TimelineWindowMode,
    type TimelineWindowPreview,
    timelineSelectionFor,
  } from '../overview/timeline-window';
  import { type ReportRangeInput, reportRangeInputs } from './report-range-inputs';
  import {
    brushAxisTicks,
    customRangeFromIndexes,
    decideReportBrushAddress,
    decideReportBrushLanding,
    type ReportBrushAddress,
    type ReportRangeProjection,
    reportBrushPendingAfter,
    reportBrushRangeKey,
    reportRangeEditKey,
    reportRangePointerFinishType,
    reportRangeProjection,
    type TimelineGranularityPreference,
  } from './report-range-model';

  interface Props {
    activeSeriesKeys?: readonly string[];
    dateDomain: FocusedDateDomain | null;
    dimension: TimelineDimension;
    generatedAt: string;
    granularity: MigrationGranularity;
    granularityPreference?: TimelineGranularityPreference;
    machineFreshnessStatus?: string | null;
    navigate?: SearchNavigationIntent<DashboardSearch>;
    onDimensionFilter?: (dimension: TimelineDimension, key: string) => void;
    onOptionsChange?: (options: {
      dimension: TimelineDimension;
      granularity: TimelineGranularityPreference;
      value: TimelineValue;
    }) => void;
    onRangeChange?: (range: DashboardDateRangeSearch) => void;
    /** Estimated API-equivalent value of the window being dragged, or null once the committed result arrives. */
    onWindowPreview?: (preview: TimelineWindowPreview | null) => void;
    presentCampaignSeries?: (series: FocusedTimelineSeries) => FocusedTimelineSeries;
    presentMachineSeries?: MachineSeriesPresenter;
    range: DashboardDateRangeSearch;
    revision: string;
    timeline: FocusedTimelineData | null;
    value: TimelineValue;
  }

  let {
    activeSeriesKeys = [],
    dateDomain,
    dimension,
    generatedAt,
    granularity,
    granularityPreference = granularity,
    machineFreshnessStatus = null,
    navigate,
    onDimensionFilter = () => undefined,
    onOptionsChange = () => undefined,
    onRangeChange = () => undefined,
    onWindowPreview = () => undefined,
    presentCampaignSeries,
    presentMachineSeries,
    range,
    revision,
    timeline,
    value,
  }: Props = $props();

  const generatedDate = $derived(new Date(generatedAt));
  const projection = $derived(reportRangeProjection(range, generatedDate, dateDomain));
  const initialControlState = (): TimeRangeControlState =>
    createTimeRangeControlState({
      context: { selectionMaxIndex: projection.maxIndex },
      options: { dimension, granularity, value },
      selectionIndexes: projection.selectionIndexes,
    });
  let controlState = $state<TimeRangeControlState>(initialControlState());
  const editRun = createSearchEditRun(untrack(() => reportRangeEditKey(range)));
  // The range and the chart options change for different reasons, so the address carries one key
  // for each: Auto recomputing the interval after a range edit is an options change only.
  const currentAddress = (): ReportBrushAddress => ({
    optionsKey: JSON.stringify([dimension, granularity, value]),
    rangeKey: reportBrushRangeKey(range, projection),
  });
  const initialAddress = (): ReportBrushAddress => currentAddress();
  const initialRevision = (): string => revision;
  let synchronizedAddress = $state<ReportBrushAddress>(initialAddress());
  // Ranges committed here or adopted from the other brush whose navigation has not landed yet.
  let pendingRangeKeys: readonly string[] = [];
  // A navigation this brush did not send aborted what it had on its way (a history traversal, a link):
  // the address is shown again once no gesture is under way, unless the brush sends a range first.
  let superseded = $state(false);
  let synchronizedRevision = $state(initialRevision());
  let previewAwaitsCommit = false;

  // The selection becomes the address range, and so does the edit run: a range this brush drew but
  // never sent is a new edit once the address moved away from it.
  const showAddressRange = (): void => {
    controlState = createTimeRangeControlState({
      context: { selectionMaxIndex: projection.maxIndex },
      options: { dimension, granularity, value },
      selectionIndexes: projection.selectionIndexes,
    });
    pinnedProjection = null;
    editRun.synchronize(reportRangeEditKey(range));
  };

  $effect(() => {
    const address = currentAddress();
    const decision = decideReportBrushAddress(
      { ...synchronizedAddress, gesture: controlState.interaction.type !== 'idle', pendingRangeKeys, superseded },
      address,
    );
    if (decision.type === 'none' || decision.type === 'wait') {
      return;
    }
    synchronizedAddress = address;
    superseded = false;
    if (decision.type === 'apply-options') {
      controlState = { ...controlState, options: { dimension, granularity, value } };
      return;
    }
    if (decision.type === 'acknowledge') {
      pendingRangeKeys = decision.pendingRangeKeys;
      // With nothing left on its way, the selection is the address range: express it on the address scale.
      if (pendingRangeKeys.length === 0) {
        showAddressRange();
      } else {
        controlState = { ...controlState, options: { dimension, granularity, value } };
      }
      return;
    }
    pendingRangeKeys = [];
    showAddressRange();
  });

  // Every landing, whatever it changed: a navigation that is not this brush's own may abort a range
  // on its way and land on the address this brush already synchronized. SvelteKit runs this after
  // the landed address has reached the effect above.
  afterNavigate(() => {
    const address = currentAddress();
    const decision = decideReportBrushLanding(
      { ...synchronizedAddress, gesture: controlState.interaction.type !== 'idle', pendingRangeKeys, superseded },
      address,
    );
    if (decision.type === 'none') {
      return;
    }
    pendingRangeKeys = [];
    if (decision.type === 'replace') {
      synchronizedAddress = address;
      showAddressRange();
      return;
    }
    // The gesture goes on over the address: ending on any other range sends it, ending without
    // sending leaves the brush drawing the address. The brush holds the range that landed, so a range
    // it then sends is waited for alone and the address is not drawn while it is on its way. It keeps
    // the options it holds: options the landing changed are applied once the gesture ends.
    synchronizedAddress = { ...synchronizedAddress, rangeKey: address.rangeKey };
    editRun.synchronize(reportRangeEditKey(range));
    superseded = true;
  });

  $effect(() => {
    if (revision === synchronizedRevision) {
      return;
    }
    synchronizedRevision = revision;
    previewAwaitsCommit = false;
    onWindowPreview(null);
  });

  let pinnedProjection = $state<ReportRangeProjection | null>(null);
  let axisWidth = $state<number | undefined>();
  const activeProjection = $derived(pinnedProjection ?? projection);
  const ticks = $derived(
    brushAxisTicks(
      activeProjection.domainFirst,
      activeProjection.maxIndex,
      axisWidth ? Math.max(2, Math.floor(axisWidth / 44)) : undefined,
    ),
  );
  const selectionIndexFor = (edge: 'end' | 'start'): number =>
    edge === 'start' ? controlState.selectionIndexes[0] : controlState.selectionIndexes[1];
  const dateForHandle = (edge: 'end' | 'start'): Date =>
    dateFromIndex(activeProjection.domainFirst, selectionIndexFor(edge));
  const percentFor = (index: number): number =>
    activeProjection.maxIndex > 0 ? (index / activeProjection.maxIndex) * 100 : 0;
  const startPercent = $derived(percentFor(controlState.selectionIndexes[0]));
  const endPercent = $derived(percentFor(controlState.selectionIndexes[1]));
  const windowMode = $derived<TimelineWindowMode>(controlState.interaction.type === 'idle' ? 'committed' : 'dragging');
  const selection = $derived(
    timeline
      ? timelineSelectionFor(timeline.buckets, activeProjection.domainFirst, controlState.selectionIndexes, dateDomain)
      : null,
  );
  const visibleRange = $derived(selection?.buckets ?? null);
  const draggedWindowSummary = $derived(
    timeline && selection && windowMode === 'dragging'
      ? selectedWindowSummary(timeline, selection, 'cost', 'dragging')
      : null,
  );
  // Primitives, so the preview is only re-sent when its figure changes.
  const draggedWindowApiValue = $derived(draggedWindowSummary?.total ?? null);
  const draggedWindowLowerBound = $derived(draggedWindowSummary?.lowerBound ?? false);

  $effect(() => {
    const apiValue = draggedWindowApiValue;
    const lowerBound = draggedWindowLowerBound;
    if (apiValue === null && previewAwaitsCommit) {
      return;
    }
    // The preview is a fresh object each time, and parents pass an inline callback: tracking the
    // callback would re-send the preview on every parent render, which renders the parent again.
    untrack(() => onWindowPreview(apiValue === null ? null : { apiValue, lowerBound }));
  });

  const dimensionItems = focusedTimelineDimensionDefinitions;
  const rangeHandles = [
    { edge: 'start', label: 'Start date' },
    { edge: 'end', label: 'End date' },
  ] as const satisfies readonly { edge: 'end' | 'start'; label: string }[];
  const handleValueText = (edge: 'end' | 'start'): string => fmtDateOnly(dateForHandle(edge));
  const resolvedGranularityLabel = $derived(`${granularity[0]?.toUpperCase()}${granularity.slice(1)}`);
  const granularityItems = $derived([
    { label: `Auto (${resolvedGranularityLabel})`, value: 'auto' },
    { label: 'Day', value: 'day' },
    { label: 'Week', value: 'week' },
    { label: 'Month', value: 'month' },
  ] as const);
  const valueItems = [
    { label: 'API value', value: 'cost' },
    { label: 'Tokens', value: 'tokens' },
    { label: 'Sessions', value: 'sessions' },
    { label: 'Share', value: 'share' },
  ] as const;
  const valueLabels: Record<TimelineValue, string> = {
    cost: 'Estimated API-equivalent value',
    sessions: 'Sessions',
    share: 'Share',
    tokens: 'Tokens',
  };
  const resolvedMetric = $derived<ResolvedTimelineMetric>(resolveTimelineMetric(timeline, value));
  const windowSummary = $derived(
    timeline && selection ? selectedWindowSummary(timeline, selection, resolvedMetric, windowMode) : null,
  );
  // Not state: the last exact summary only feeds the legend while the figure is a lower bound.
  let lastExactWindowSummary: RetainedWindowSummary | null = null;
  const legendSummary = $derived.by(() => {
    if (!(timeline && windowSummary)) {
      return null;
    }
    const current: RetainedWindowSummary = { metric: resolvedMetric, summary: windowSummary, timeline };
    const legend = legendWindowSummary(current, lastExactWindowSummary);
    if (!windowSummary.lowerBound) {
      lastExactWindowSummary = current;
    }
    return legend;
  });
  const selectedMetricSummary = $derived.by(() => {
    const total = windowSummary?.total ?? 0;
    const lowerBound = windowSummary?.lowerBound ?? false;
    if (value === 'share') {
      return { label: `${fmtPct(total > 0 ? 100 : 0)} of selected activity`, title: null };
    }
    if (resolvedMetric === 'cost') {
      const presentation = presentTimelineValue(
        total,
        total,
        value,
        resolvedMetric,
        windowSummary?.priceMeasurement ?? {
          knownCost: 0,
          state: 'zero',
          unpricedFreshTokens: 0,
        },
      );
      const label = lowerBoundWindowLabel(presentation.label, total, lowerBound);
      return {
        label: `${label} API value${presentation.provenance ? ` · ${presentation.provenance.label}` : ''}`,
        title: presentation.provenance?.description ?? presentation.title,
      };
    }
    return { label: lowerBoundWindowLabel(`${fmtNum(total)} ${resolvedMetric}`, total, lowerBound), title: null };
  });
  const chartSummary = $derived(
    `${focusedTimelineDimensionLabel(dimension)} · ${granularity[0]?.toUpperCase()}${granularity.slice(1)} · ${
      valueLabels[value]
    }`,
  );

  // Returns whether a navigation was sent; a host without navigation takes every range.
  const commitRange = (next: DashboardDateRangeSearch, options: SearchNavigationOptions = {}): boolean => {
    if (navigate) {
      return navigate((current) => ({ ...current, range: next }), { ...options, resetScroll: false });
    }
    onRangeChange(next);
    return true;
  };

  let uncommittedPointerRange: DashboardDateRangeSearch | undefined;

  // The other range brush of the page: a range committed here reaches it before the address does.
  let rangeInput: ReportRangeInput | null = null;

  const commitSelection = (next: DashboardDateRangeSearch): boolean => {
    const options = editRun.next(reportRangeEditKey(next));
    if (!options) {
      return false;
    }
    const sent = commitRange(next, options);
    pendingRangeKeys = reportBrushPendingAfter(
      pendingRangeKeys,
      {
        range: next,
        rangeKey: reportBrushRangeKey(next, reportRangeProjection(next, generatedDate, dateDomain)),
        sent,
      },
      range,
    );
    // A range committed after it was superseded is again one this brush waits for.
    superseded = false;
    // The other brush waits only for a range that is on its way.
    if (sent) {
      rangeInput?.announce(next);
    }
    return sent;
  };

  // A range the other brush committed becomes this brush's basis at once, so a gesture that starts
  // before that commit lands cannot write the older range back over it.
  const adoptRange = (next: DashboardDateRangeSearch): void => {
    if (controlState.interaction.type !== 'idle') {
      return;
    }
    const adopted = reportRangeProjection(next, generatedDate, dateDomain);
    controlState = createTimeRangeControlState({
      context: { selectionMaxIndex: adopted.maxIndex },
      options: { dimension, granularity, value },
      selectionIndexes: adopted.selectionIndexes,
    });
    pinnedProjection = adopted;
    editRun.synchronize(reportRangeEditKey(next));
    pendingRangeKeys = reportBrushPendingAfter(
      pendingRangeKeys,
      { range: next, rangeKey: reportBrushRangeKey(next, adopted), sent: true },
      range,
    );
    superseded = false;
  };
  $effect(() => {
    const input = reportRangeInputs.register(adoptRange);
    rangeInput = input;
    return () => {
      input.unregister();
      rangeInput = null;
    };
  });

  const synchronizeSelection = (
    indexes: TimeRangeSelectionIndexes,
    basis: ReportRangeProjection,
    dragging: boolean,
  ): void => {
    const next = customRangeFromIndexes(basis, indexes);
    if (dragging) {
      uncommittedPointerRange = next;
      return;
    }
    commitSelection(next);
  };

  const applyTransition = (event: Parameters<typeof transitionTimeRangeControl>[1]): boolean => {
    const basis = pinnedProjection ?? projection;
    const transition = transitionTimeRangeControl(controlState, event, { selectionMaxIndex: basis.maxIndex });
    if (!transition.handled) {
      return false;
    }
    controlState = transition.state;
    const dragging = controlState.interaction.type !== 'idle';
    rangeInput?.holdPointer(dragging && controlState.interaction.type !== 'keyboard-run');
    for (const command of transition.commands) {
      if (command.type === 'setSelectionIndexes') {
        synchronizeSelection(command.indexes, basis, dragging);
      } else {
        previewAwaitsCommit = uncommittedPointerRange !== undefined && commitSelection(uncommittedPointerRange);
        uncommittedPointerRange = undefined;
        editRun.commit();
      }
    }
    // The selection indexes are expressed on the basis while a range of this brush is on its way.
    pinnedProjection = dragging || pendingRangeKeys.length > 0 ? basis : null;
    return true;
  };

  // A keyboard series commits once, after its last key settles; blur and a pointer press settle it
  // at once, and an unmounted explorer leaves no commit behind.
  const keyboardSettle = createDebouncedCommit(() => {
    applyTransition({ type: 'keyboardSettle' });
  }, KEYBOARD_RANGE_SETTLE_MS);
  $effect(() => () => keyboardSettle.cancel());
  // A history traversal restores another address: the series is dropped, not committed over it.
  // The shell blurs the focused handle during the traversal, so this runs before that blur flushes.
  // The traversal also aborts any range still on its way, so the brush shows the address it lands on.
  const dropKeyboardSeries = (): void => {
    keyboardSettle.cancel();
    pendingRangeKeys = [];
    superseded = true;
    if (controlState.interaction.type === 'keyboard-run') {
      uncommittedPointerRange = undefined;
      // No commit follows a dropped series, so its preview retires now rather than waiting for one.
      previewAwaitsCommit = false;
      applyTransition({ type: 'keyboardCancel' });
    }
  };

  // Any press on the page settles a pending series before the press acts, even when it does not
  // move focus: a pointer gesture on the other range brush of the page must not be overwritten by
  // this series settling after it.
  const settleKeyboardSeriesOnPress = (): void => {
    keyboardSettle.flush();
  };

  const captureHandledPointer = (event: PointerEvent, handled: boolean): void => {
    if (!handled) {
      return;
    }
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    event.preventDefault();
  };

  const beginHandle = (event: PointerEvent, handle: 'start' | 'end'): void => {
    const target = event.currentTarget as HTMLElement;
    const trackWidth = target.parentElement?.getBoundingClientRect().width ?? 0;
    captureHandledPointer(
      event,
      applyTransition({
        button: event.button,
        clientX: event.clientX,
        handle,
        interaction: 'selection-handle',
        pointerId: event.pointerId,
        trackWidth,
        type: 'pointerStart',
      }),
    );
  };

  const beginPan = (event: PointerEvent): void => {
    const target = event.currentTarget as HTMLElement;
    const trackWidth = target.parentElement?.getBoundingClientRect().width ?? 0;
    captureHandledPointer(
      event,
      applyTransition({
        button: event.button,
        clientX: event.clientX,
        interaction: 'selection-pan',
        pointerId: event.pointerId,
        trackWidth,
        type: 'pointerStart',
      }),
    );
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (applyTransition({ clientX: event.clientX, pointerId: event.pointerId, type: 'pointerMove' })) {
      event.preventDefault();
    }
  };

  const finishPointer = (event: PointerEvent): void => {
    const finishType = reportRangePointerFinishType(event.type);
    if (!applyTransition({ pointerId: event.pointerId, type: finishType })) {
      return;
    }
    const target = event.currentTarget as HTMLElement;
    if (finishType !== 'pointerCaptureLost' && target.hasPointerCapture(event.pointerId)) {
      target.releasePointerCapture(event.pointerId);
    }
    event.preventDefault();
  };

  const onHandleKeydown = (event: KeyboardEvent, edge: 'end' | 'start'): void => {
    // One input at a time across the page: a pointer drag on the other brush owns the range.
    if (
      rangeInput?.blockedByOtherPointer() ||
      !applyTransition({
        axis: 'selection',
        handle: edge,
        key: event.key,
        shiftKey: event.shiftKey,
        type: 'keyboardMove',
      })
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    keyboardSettle.schedule(undefined);
  };

  const changeDimension = (next: string): void => {
    if (isFocusedTimelineDimension(next)) {
      onOptionsChange({ dimension: next, granularity: granularityPreference, value });
    }
  };
  const changeGranularity = (next: string): void => {
    if (next === 'auto' || next === 'day' || next === 'week' || next === 'month') {
      onOptionsChange({ dimension, granularity: next, value });
    }
  };
  const changeValue = (next: string): void => {
    if (next === 'cost' || next === 'sessions' || next === 'share' || next === 'tokens') {
      onOptionsChange({ dimension, granularity: granularityPreference, value: next });
    }
  };
</script>

<svelte:window onpointerdowncapture={settleKeyboardSeriesOnPress} onpopstate={dropKeyboardSeries} />

<section aria-labelledby="activity-title" class={activityPanel} data-activity-explorer data-executive-chart>
  <div class={heading}>
    <h3 class={panelTitle} id="activity-title">Activity</h3>
    <p class={panelSub}>Daily evidence for the selected report period</p>
  </div>
  <ActivityTimeline
    {activeSeriesKeys}
    {machineFreshnessStatus}
    {onDimensionFilter}
    {...presentCampaignSeries ? { presentCampaignSeries } : {}}
    {...presentMachineSeries ? { presentMachineSeries } : {}}
    {legendSummary}
    summary={windowSummary}
    {timeline}
    {value}
    {visibleRange}
  />
  <div class={summaryRow}>
    <span>{chartSummary}</span>
    <span title={selectedMetricSummary.title ?? undefined}>{selectedMetricSummary.label}</span>
  </div>
  <div class={toolbarRow} data-activity-toolbar>
    <fieldset aria-label="Activity metric" class={executiveMetricGroup}>
      {#each valueItems as item (item.value)}
        <button
          aria-pressed={value === item.value}
          class={cx(presetButton, executiveMetricButton)}
          data-active={value === item.value ? 'true' : 'false'}
          onclick={() => changeValue(item.value)}
          type="button"
        >
          {item.label}
        </button>
      {/each}
    </fieldset>
    <!-- A native select: seven dimensions as a segmented control wrapped the toolbar at 1280px and
         pushed the hero past the first screen. The metric keeps its segments; the grouping is one
         labelled control the keyboard already knows. -->
    <label class={groupByField}>
      <span class={groupByLabel}>Group by</span>
      <select
        aria-label="Group by"
        class={groupBySelect}
        data-activity-group-by
        onchange={(event) => changeDimension(event.currentTarget.value)}
        value={dimension}
      >
        {#each dimensionItems as item (item.value)}
          <option value={item.value}>{item.label}</option>
        {/each}
      </select>
    </label>
  </div>
  <details aria-label="Explore activity" class={timeChartOptions} data-report-range-part="activity-explorer">
    <summary class={timeChartOptionsSummary}>
      <span class={timeChartOptionsTitle}>Explore activity</span>
      <!-- The current dimension/interval/metric already reads above the chart; repeating it here
           would spend the disclosure label on something the reader can see. Name what is inside. -->
      <span class={timeChartOptionsCurrent}>Interval, exact dates</span>
    </summary>
    <div class={explorerContent}>
      <div class={summaryRow}>
        <span>Exact report window</span>
        <span>{projection.summary}</span>
      </div>
      <div class={timeSliderBrushColumn} data-report-range-part="brush">
        <div
          class={timeSliderBrushTrack}
          style:--slider-range-end={`${100 - endPercent}%`}
          style:--slider-range-start={`${startPercent}%`}
        >
          {#each ticks as tick (tick.index)}
            <span aria-hidden="true" class={monthGridline} data-brush-tick-mark style:left={`${tick.pct}%`}></span>
          {/each}
          <div aria-hidden="true" class={timeSliderRange}></div>
          <div aria-hidden="true" class={timeSliderDimLeft}></div>
          <div aria-hidden="true" class={timeSliderDimRight}></div>
          <button
            aria-label="Selected report window"
            class={timeSliderRangeDrag}
            data-dragging={controlState.interaction.type === 'selection-pan' ? 'true' : undefined}
            onlostpointercapture={finishPointer}
            onpointercancel={finishPointer}
            onpointerdown={beginPan}
            onpointermove={onPointerMove}
            onpointerup={finishPointer}
            tabindex={-1}
            title="Drag selected range"
            type="button"
          ></button>
          {#each rangeHandles as { edge, label: handleLabel } (edge)}
            {@const index = selectionIndexFor(edge)}
            <button
              aria-label={handleLabel}
              aria-valuemax={activeProjection.maxIndex}
              aria-valuemin={0}
              aria-valuenow={index}
              aria-valuetext={handleValueText(edge)}
              class={timeSliderThumb}
              onblur={() => keyboardSettle.flush()}
              onkeydown={(event) => onHandleKeydown(event, edge)}
              onlostpointercapture={finishPointer}
              onpointercancel={finishPointer}
              onpointerdown={(event) => beginHandle(event, edge)}
              onpointermove={onPointerMove}
              onpointerup={finishPointer}
              role="slider"
              type="button"
              style:left={`${percentFor(index)}%`}
            ></button>
          {/each}
        </div>
        <div class={brushAxis} data-report-range-part="brush-axis" bind:clientWidth={axisWidth}>
          {#each ticks as tick (tick.index)}
            <span class={brushTick} data-brush-tick data-brush-tick-index={tick.index} style:left={`${tick.pct}%`}>
              {tick.label}
            </span>
          {/each}
        </div>
      </div>
      <div class={timeRangeViewControls}>
        <SegmentedControl
          ariaLabel="Interval"
          items={granularityItems}
          label="Interval"
          onValueChange={changeGranularity}
          value={granularityPreference}
        />
      </div>
    </div>
  </details>
</section>
