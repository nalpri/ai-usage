<!-- biome-ignore-all lint/a11y/useValidAriaValues: Svelte emits numeric slider bounds and position from typed state; time-range.spec.ts asserts the rendered values -->
<script lang="ts" module>
  import { css } from '@ai-usage/design-system/css';

  const brushAxis = css({ position: 'relative', minH: '14px', color: 'muted', fontSize: '12px', lineHeight: 1 });
  const brushTick = css({ position: 'absolute', top: 0, transform: 'translateX(-50%)', whiteSpace: 'nowrap' });
</script>

<script lang="ts">
  import {
    monthGridline,
    timeSliderBrushColumn,
    timeSliderBrushTrack,
    timeSliderDimLeft,
    timeSliderDimRight,
    timeSliderRange,
    timeSliderRangeDrag,
    timeSliderThumb,
  } from '@ai-usage/design-system/svelte';
  import type { FocusedDateDomain } from '@ai-usage/report-core/focused-report-query';
  import { untrack } from 'svelte';
  import { afterNavigate } from '$app/navigation';
  import type { DashboardDateRangeSearch, DashboardSearch } from '../../../foundation/dashboard/dashboard-search';
  import { dateFromIndex } from '../../../foundation/date-range';
  import { createDebouncedCommit } from '../../../foundation/navigation/debounced-commit';
  import type { SearchNavigationIntent, SearchNavigationOptions } from '../../../foundation/navigation/search-intent';
  import { createSearchEditRun } from '../../../foundation/navigation/svelte/dashboard-url';
  import { fmtDateOnly } from '../../../foundation/presentation/format';
  import {
    createTimeRangeControlState,
    KEYBOARD_RANGE_SETTLE_MS,
    type TimeRangeControlState,
    type TimeRangeSelectionIndexes,
    transitionTimeRangeControl,
  } from '../../../foundation/time-range-control-state';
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
  } from './report-range-model';

  interface Props {
    dateDomain: FocusedDateDomain | null;
    generatedAt: string;
    navigate?: SearchNavigationIntent<DashboardSearch>;
    onRangeChange?: (range: DashboardDateRangeSearch) => void;
    range: DashboardDateRangeSearch;
  }

  let { dateDomain, generatedAt, navigate, onRangeChange = () => undefined, range }: Props = $props();

  const generatedDate = $derived(new Date(generatedAt));
  const projection = $derived(reportRangeProjection(range, generatedDate, dateDomain));
  // The control state machine also carries chart options; this brush never emits option
  // transitions, so the stored values are inert.
  const inertOptions = { dimension: 'harness', granularity: 'day', value: 'cost' } as const;
  const initialControlState = (): TimeRangeControlState =>
    createTimeRangeControlState({
      context: { selectionMaxIndex: projection.maxIndex },
      options: inertOptions,
      selectionIndexes: projection.selectionIndexes,
    });
  let controlState = $state<TimeRangeControlState>(initialControlState());
  const editRun = createSearchEditRun(untrack(() => reportRangeEditKey(range)));
  // This brush has no chart options: its options key never changes.
  const OPTIONS_KEY = '';
  const currentAddress = (): ReportBrushAddress => ({
    optionsKey: OPTIONS_KEY,
    rangeKey: reportBrushRangeKey(range, projection),
  });
  const initialAddress = (): ReportBrushAddress => currentAddress();
  let synchronizedAddress = $state<ReportBrushAddress>(initialAddress());
  // Ranges committed here or adopted from the other brush whose navigation has not landed yet.
  let pendingRangeKeys: readonly string[] = [];
  // A navigation this brush did not send aborted what it had on its way (a history traversal, a link):
  // the address is shown again once no gesture is under way, unless the brush sends a range first.
  let superseded = $state(false);

  // The selection becomes the address range, and so does the edit run: a range this brush drew but
  // never sent is a new edit once the address moved away from it.
  const showAddressRange = (): void => {
    controlState = createTimeRangeControlState({
      context: { selectionMaxIndex: projection.maxIndex },
      options: inertOptions,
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
    if (decision.type === 'acknowledge') {
      pendingRangeKeys = decision.pendingRangeKeys;
      // With nothing left on its way, the selection is the address range: express it on the address scale.
      if (pendingRangeKeys.length === 0) {
        showAddressRange();
      }
      return;
    }
    if (decision.type === 'replace') {
      pendingRangeKeys = [];
      showAddressRange();
    }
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
    // it then sends is waited for alone and the address is not drawn while it is on its way.
    synchronizedAddress = { ...synchronizedAddress, rangeKey: address.rangeKey };
    editRun.synchronize(reportRangeEditKey(range));
    superseded = true;
  });

  // Dragging pins the projection so the index origin — and with it the scale — cannot move
  // underneath the pointer when the committed range starts before the data. The pin stays while a
  // range of this brush is on its way, because the selection indexes are expressed on it.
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
  const percentFor = (index: number): number =>
    activeProjection.maxIndex > 0 ? (index / activeProjection.maxIndex) * 100 : 0;
  const startPercent = $derived(percentFor(controlState.selectionIndexes[0]));
  const endPercent = $derived(percentFor(controlState.selectionIndexes[1]));
  const rangeHandles = [
    { edge: 'start', label: 'Start date' },
    { edge: 'end', label: 'End date' },
  ] as const satisfies readonly { edge: 'end' | 'start'; label: string }[];
  const handleValueText = (edge: 'end' | 'start'): string =>
    fmtDateOnly(dateFromIndex(activeProjection.domainFirst, selectionIndexFor(edge)));

  // Returns whether a navigation was sent; a host without navigation takes every range.
  const commitRange = (next: DashboardDateRangeSearch, options: SearchNavigationOptions): boolean => {
    if (navigate) {
      return navigate((current) => ({ ...current, range: next }), { ...options, resetScroll: false });
    }
    onRangeChange(next);
    return true;
  };

  // The other range brush of the page: a range committed here reaches it before the address does.
  let rangeInput: ReportRangeInput | null = null;

  const commitSelection = (next: DashboardDateRangeSearch): void => {
    const options = editRun.next(reportRangeEditKey(next));
    if (!options) {
      return;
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
      options: inertOptions,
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

  let uncommittedPointerRange: DashboardDateRangeSearch | undefined;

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
        if (uncommittedPointerRange !== undefined) {
          commitSelection(uncommittedPointerRange);
          uncommittedPointerRange = undefined;
        }
        editRun.commit();
      }
    }
    pinnedProjection = dragging || pendingRangeKeys.length > 0 ? basis : null;
    return true;
  };

  // A keyboard series commits once, after its last key settles; blur and a pointer press settle it
  // at once, and an unmounted brush leaves no commit behind.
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
</script>

<svelte:window onpointerdowncapture={settleKeyboardSeriesOnPress} onpopstate={dropKeyboardSeries} />

<div class={timeSliderBrushColumn} data-report-range-part="period-brush">
  <div
    class={timeSliderBrushTrack}
    style:--slider-range-end={`${100 - endPercent}%`}
    style:--slider-range-start={`${startPercent}%`}
  >
    {#each ticks as tick (tick.index)}
      <span aria-hidden="true" class={monthGridline} data-period-brush-tick-mark style:left={`${tick.pct}%`}></span>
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
  <div class={brushAxis} data-report-range-part="period-brush-axis" bind:clientWidth={axisWidth}>
    {#each ticks as tick (tick.index)}
      <span class={brushTick} data-brush-tick-index={tick.index} data-period-brush-tick style:left={`${tick.pct}%`}>
        {tick.label}
      </span>
    {/each}
  </div>
</div>
