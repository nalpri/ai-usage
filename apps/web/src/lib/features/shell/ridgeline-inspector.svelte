<script lang="ts">
  import { css } from '@ai-usage/design-system/css';
  import type { ReportActivityRange } from '@ai-usage/report-core/report-activity-range';
  import { onDestroy, untrack } from 'svelte';
  import type { AnalysisToolbar } from './analysis-toolbar';
  import { inspectionScale } from './ridgeline-inspection';
  import type { SceneSpan } from './ridgeline-scene';

  let {
    range,
    analysis,
    disabled,
    span,
    top,
    bottom,
    illuminate,
  }: {
    range: ReportActivityRange;
    analysis: AnalysisToolbar;
    disabled: boolean;
    span: SceneSpan;
    top: number;
    bottom: number;
    illuminate: (selection: SceneSpan | null) => void;
  } = $props();

  const scale = $derived(inspectionScale(range, analysis.timeZone));
  let target = $state<HTMLDivElement>();
  const keyboardFocus = () =>
    document.documentElement.hasAttribute('data-keyboard-navigation') && target?.matches(':focus');
  let index = $state(0);
  let anchor = $state<number>();
  let captured = $state<number>();
  let active = $state(false);
  let widening = $state(false);
  let pointer = $state(0);
  let keyboardIndex = 0;
  const width = $derived(span.right - span.left);
  const position = (i: number) => (width * i) / (scale.count - 1);
  const sample = $derived(scale.inspect(index, anchor));
  const text = $derived(
    `${sample.label} · ${sample.sessions.toLocaleString()} ${sample.sessions === 1 ? 'session' : 'sessions'}`,
  );
  const left = $derived(anchor === undefined ? pointer : Math.min(position(anchor), pointer));
  const right = $derived(anchor === undefined ? pointer : Math.max(position(anchor), pointer));
  const hint = $derived.by(() => {
    if (widening) {
      return 'Release to zoom out · Esc to cancel';
    }
    if (scale.hourly && !sample.hour) {
      return 'Hour unavailable · Shift-click to zoom out';
    }
    if (captured !== undefined) {
      return 'Release to filter · Esc to cancel';
    }
    if (!analysis.canZoomOut) {
      return 'Click to zoom · Drag for a range';
    }
    if (scale.hourly) {
      return 'Click for hour · Shift-click to zoom out';
    }
    return 'Drag for range · Shift-click to zoom out';
  });
  const palette = css({ color: 'scene.range' });
  const readout = css({ bg: 'surface', color: 'ink', border: '1px solid token(colors.line)', boxShadow: 'popover' });
  const muted = css({ color: 'muted' });
  const count = css({ color: 'accent' });

  $effect(() => {
    if (active) {
      illuminate({ left: span.left + left, right: span.left + right });
    } else {
      illuminate(null);
    }
  });
  onDestroy(() => illuminate(null));

  const reset = () => {
    active = false;
    widening = false;
    anchor = undefined;
    captured = undefined;
  };
  // Keep a stable keyboard target while a new selection loads and morphs.
  $effect(() => {
    const current = scale;
    const locked = disabled;
    const element = target;
    untrack(() => {
      reset();
      index = Math.min(current.count - 1, index);
      if (!locked && element && keyboardFocus()) {
        focus();
      }
    });
  });
  const explore = (event: PointerEvent & { currentTarget: HTMLElement }) => {
    if (disabled || !event.isPrimary || (captured !== undefined && event.pointerId !== captured)) {
      return;
    }
    if (anchor !== undefined && captured === undefined) {
      return;
    }
    const box = event.currentTarget.getBoundingClientRect();
    pointer = Math.max(0, Math.min(width, event.clientX - box.left));
    index = scale.indexAt(pointer / width);
    active = true;
  };
  const start = (event: PointerEvent & { currentTarget: HTMLElement }) => {
    if (disabled || event.button !== 0 || !event.isPrimary) {
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    captured = event.pointerId;
    anchor = undefined;
    explore(event);
    widening = event.shiftKey && analysis.canZoomOut;
    if (!(scale.hourly || widening)) {
      anchor = index;
    }
  };
  const apply = () => {
    const selected = sample;
    if (scale.hourly && !selected.hour) {
      return;
    }
    reset();
    if (selected.hour) {
      analysis.selectHour(selected.hour);
      return;
    }
    analysis.selectRange({ mode: 'custom', from: selected.from, to: selected.to });
  };
  const finish = (event: PointerEvent & { currentTarget: HTMLElement }) => {
    if (disabled || captured !== event.pointerId) {
      return;
    }
    if (widening) {
      reset();
      analysis.zoomOut(false);
      return;
    }
    explore(event);
    apply();
  };
  const focus = () => {
    if (disabled || captured !== undefined) {
      return;
    }
    keyboardIndex = index;
    pointer = position(index);
    active = true;
  };
  const cancel = (element: HTMLElement) => {
    if (captured !== undefined && element.hasPointerCapture(captured)) {
      element.releasePointerCapture(captured);
    }
    reset();
    if (keyboardFocus()) {
      focus();
    }
  };
  const move = (event: KeyboardEvent & { currentTarget: HTMLElement }) => {
    if (event.key === 'Escape') {
      cancel(event.currentTarget);
      return;
    }
    if (disabled || captured !== undefined) {
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    if (event.key === '-' || event.key === '0') {
      event.preventDefault();
      anchor = undefined;
      focus();
      analysis.zoomOut(event.key === '0');
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (active) {
        apply();
      } else {
        focus();
      }
      return;
    }
    const steps: Record<string, number> = {
      ArrowRight: 1,
      ArrowLeft: -1,
      ArrowUp: 1,
      ArrowDown: -1,
      PageUp: 7,
      PageDown: -7,
      Home: -scale.count,
      End: scale.count,
    };
    const step = steps[event.key];
    if (typeof step !== 'number') {
      return;
    }
    event.preventDefault();
    if (event.shiftKey && !scale.hourly) {
      anchor ??= index;
    } else {
      anchor = undefined;
    }
    index = Math.max(0, Math.min(scale.count - 1, index + step));
    focus();
  };
</script>

<svelte:window onblur={reset} />
<span hidden id="activity-inspection-help"
  >{scale.hourly
    ? 'Use the arrow keys to inspect an hour. Enter filters the report.'
    : 'Use the arrow keys to inspect dates. Shift with arrows selects a range. Enter filters the report. Escape cancels.'}
  Minus zooms out. Zero shows all time.</span
>
<div
  aria-describedby="activity-inspection-help"
  aria-disabled={disabled}
  aria-keyshortcuts="- 0"
  aria-label="Explore activity"
  aria-valuemax={scale.count - 1}
  aria-valuemin={0}
  aria-valuenow={index}
  aria-valuetext={text}
  class={['inspector', palette]}
  data-ridgeline-inspector
  onblur={reset}
  onfocus={() => {
    if (keyboardFocus()) {
      focus();
    }
  }}
  onkeydown={move}
  onlostpointercapture={reset}
  onpointercancel={reset}
  onpointerdown={start}
  onpointerleave={() => {
    if (captured !== undefined) {
      return;
    }
    if (keyboardFocus()) {
      index = keyboardIndex;
      focus();
      return;
    }
    reset();
  }}
  onpointermove={explore}
  onpointerup={finish}
  role="slider"
  tabindex={disabled ? -1 : 0}
  bind:this={target}
  style:height={`${bottom - top}px`}
  style:left={`${span.left}px`}
  style:top={`${top}px`}
  style:width={`${width}px`}
>
  {#if active}
    <div
      class="marker"
      style:left={`${left}px`}
      style:width={`${right - left}px`}
      class:interval={right > left + 1}
    ></div>
    <div
      aria-hidden="true"
      class={['readout', readout]}
      data-activity-readout
      style:left={`clamp(min(50%, 112px), ${pointer}px, max(50%, 100% - 112px))`}
    >
      <div>
        <strong>{sample.label}</strong>
        <span class={count}>{sample.sessions.toLocaleString()} {sample.sessions === 1 ? 'session' : 'sessions'}</span>
      </div>
      <small class={muted}>{hint}</small>
    </div>
  {/if}
</div>

<style>
  .inspector {
    position: absolute;
    z-index: 1;
    touch-action: pan-y pinch-zoom;
    cursor: crosshair;
    user-select: none;
    /* The marker and date readout locate keyboard focus on the time axis. */
    outline: none;
    border-radius: 12px;
  }
  .inspector[aria-disabled="true"] {
    pointer-events: none;
  }
  .marker,
  .readout {
    position: absolute;
    pointer-events: none;
  }
  .marker {
    inset-block: 6px 0;
    border-left: 1px solid color-mix(in srgb, currentColor 78%, transparent);
    mask-image: linear-gradient(transparent, currentColor 26%, currentColor 92%, transparent);
  }
  .interval {
    background: color-mix(in srgb, currentColor 9%, transparent);
    border-right: 1px solid currentColor;
  }
  .readout {
    bottom: 6px;
    width: max-content;
    max-width: min(100%, 240px);
    padding: 9px 13px;
    font-size: 13px;
    font-variant-numeric: tabular-nums;
    line-height: 1.45;
    border-radius: 10px;
    transform: translateX(-50%);
  }
  .readout div {
    display: flex;
    flex-wrap: wrap;
    gap: 3px 12px;
    justify-content: space-between;
  }
  small {
    display: block;
    margin-top: 2px;
    font-size: 11px;
  }
  @media print, (forced-colors: active) {
    .inspector {
      display: none;
    }
  }
</style>
