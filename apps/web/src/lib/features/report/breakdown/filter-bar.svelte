<script lang="ts">
  import { Tooltip } from '@ai-usage/design-system/svelte';
  import {
    type FocusedTimelineDimension as Dimension,
    focusedTimelineDimensionDefinitions,
    focusedTimelineDimensionLabel,
    isFocusedTimelineDimension,
    MAX_SELECTION_GROUPS,
  } from '@ai-usage/report-core/focused-report-query';
  import { isSessionOrigin } from '@ai-usage/report-core/session-query';
  import { createQuery, skipToken } from '@tanstack/svelte-query';
  import { type ComponentProps, onMount, type Snippet, tick } from 'svelte';
  import { browser } from '$app/env';
  import { afterNavigate } from '$app/navigation';
  import {
    type DashboardDateRangeSearch,
    type DashboardSearch,
    serializeDashboardTimeCell,
    withoutDashboardTimeCell,
  } from '../../../foundation/dashboard/dashboard-search';
  import type { SearchNavigationIntent } from '../../../foundation/navigation/search-intent';
  import { immutableRevisionKey } from '../../../query/keys';
  import { webQueryPolicies } from '../../../query/policies';
  import { useAnalysisToolbar } from '../../shell/analysis-toolbar';
  import ReportPeriodControl from '../range/report-period-control.svelte';
  import { reportRangeEditKey, reportRangeProjection, widerReportRange } from '../range/report-range-model';
  import { shouldFocusReportFilter } from './filter-shortcut';
  import type { BreakdownNavigation } from './navigation';
  import {
    type FilterSource,
    groupLabel,
    type Suggestion,
    selectionQuery,
    selectionSuggestions,
    valuesFor,
    withoutDimension,
  } from './selection';
  import SelectionGroups from './selection-groups.svelte';
  import { analysisBar, button, selectionPalette } from './styles';

  let {
    activityRevision,
    children,
    presentMachineLabel,
    freshnessStatus = null,
    freshnessUnavailable = false,
    navigation,
    navigate,
    search,
    source,
    period,
  }: {
    activityRevision?: string | undefined;
    freshnessStatus?: string | null;
    freshnessUnavailable?: boolean;
    navigation: BreakdownNavigation;
    navigate: SearchNavigationIntent<DashboardSearch>;
    children?: Snippet;
    presentMachineLabel: (value: string) => string;
    search: DashboardSearch;
    source: FilterSource;
    period?: ComponentProps<typeof ReportPeriodControl> | undefined;
  } = $props();

  // The URL still owns the selection. These return destinations only remember
  // the exact parent of a wave gesture, including arbitrary dragged intervals.
  interface ZoomStep {
    readonly child: string;
    readonly hour: string | undefined;
    readonly parent: DashboardDateRangeSearch;
  }
  let steps = $state.raw<ZoomStep[]>([]);
  const currentRangeKey = $derived(reportRangeEditKey(search.range));
  let lastRange: string | undefined;
  let waveDestination: string | undefined;
  afterNavigate(({ type }) => {
    // A date edited in the period picker or a chart starts a new exploration.
    // A history traversal can still revisit an earlier step of this one.
    if (type !== 'popstate' && lastRange !== currentRangeKey && waveDestination !== currentRangeKey) {
      steps = [];
    }
    lastRange = currentRangeKey;
    waveDestination = undefined;
  });
  const position = $derived(steps.findIndex((step) => step.child === currentRangeKey));
  const wider = $derived(steps[position]?.parent ?? widerReportRange(search.range, new Date(source.generatedAt)));
  const clearHour = $derived(!!search.timeCell && steps[position]?.hour !== search.timeCell);
  const zoomed = $derived(search.range.mode !== 'all' || search.timeCell !== undefined);
  const zoomOptions = { keepFocus: true, resetScroll: false };
  const zoomIn = (range: DashboardDateRangeSearch) => {
    const child = reportRangeEditKey(range);
    const parent = search.range;
    const hour = search.timeCell;
    const ancestors = position < 0 ? [] : steps.slice(position);
    if (navigate((current) => ({ ...current, range }), zoomOptions) && child !== reportRangeEditKey(parent)) {
      waveDestination = child;
      steps = [{ child, parent, hour }, ...ancestors];
    }
  };
  const zoomOut = (all: boolean) => {
    if (!zoomed) {
      return;
    }
    let range = clearHour ? search.range : wider;
    if (all) {
      range = { mode: 'all' };
    }
    const keepHour = !(all || clearHour);
    if (
      range.mode === 'all' &&
      !(keepHour && search.timeCell) &&
      document.activeElement?.closest('[data-activity-zoom]')
    ) {
      // The full history has no zoom actions, so hand keyboard focus to the period control.
      periodMenu?.querySelector('summary')?.focus({ preventScroll: true });
    }
    const sent = navigate(
      (current) => ({
        ...(keepHour ? current : withoutDashboardTimeCell(current)),
        range,
      }),
      zoomOptions,
    );
    if (sent) {
      waveDestination = reportRangeEditKey(range);
    }
  };

  const register = useAnalysisToolbar();
  let inHeader = $state(false);
  onMount(() => {
    if (!register) {
      return;
    }
    inHeader = true;
    return register({
      get canInspect() {
        return !(source.awaitingRevision || source.choices);
      },
      get canZoomOut() {
        return zoomed;
      },
      controls,
      get activityRevision() {
        return activityRevision;
      },
      get timeZone() {
        return source.timeZone;
      },
      selectRange: zoomIn,
      selectHour: (cell) => {
        const timeCell = serializeDashboardTimeCell(cell);
        navigate((current) => {
          if (current.timeCell === timeCell) {
            return withoutDashboardTimeCell(current);
          }
          return { ...current, timeCell };
        }, zoomOptions);
      },
      zoomOut,
    });
  });
  let input = $state<HTMLInputElement>();
  let periodMenu = $state<HTMLDetailsElement>();
  let thenSelect = $state<HTMLSelectElement>();
  let open = $state(false);
  let draft = $state('');
  let axis = $state<Dimension>();
  let highlight = $state(-1);
  let adding = $state(false);
  const primary = $derived(search.group?.[0]);
  const secondary = $derived(search.group?.[1]);
  const dates = $derived(reportRangeProjection(search.range, new Date(source.generatedAt), period?.dateDomain ?? null));
  const periodLabels = {
    '7d': 'Last 7 days',
    '30d': 'Last 30 days',
    '90d': 'Last 90 days',
    today: 'Today',
    all: 'All time',
    custom: 'Custom',
  };
  let needle = $state('');
  $effect(() => {
    const value = draft.trim();
    if (!value) {
      needle = '';
      return;
    }
    const timer = setTimeout(() => {
      needle = value;
    }, 150);
    return () => clearTimeout(timer);
  });
  const waiting = $derived(!source.choices && draft.trim() !== needle);
  // A single observer can mount while the outgoing Skills page still watches the cache.
  // Quota choices come from the page itself and never request a report breakdown.
  const suggestions = createQuery(() => {
    if (source.choices) {
      return {
        ...webQueryPolicies.immutableRevision,
        enabled: false,
        queryFn: skipToken,
        queryKey: immutableRevisionKey('quota-filters', 'local', 'choices', 'quotas'),
      };
    }
    return selectionQuery(
      source,
      axis ? withoutDimension(search, axis) : search,
      axis ? [axis] : [],
      browser && open && !waiting && Boolean(axis || needle),
      needle,
    );
  });
  const options = $derived.by(() => {
    if (source.awaitingRevision && !draft.trim()) {
      return [];
    }
    if (source.choices) {
      return selectionSuggestions(search, source.choices, axis, draft, true);
    }
    return selectionSuggestions(search, waiting ? [] : (suggestions.data ?? []), axis, draft);
  });
  const close = () => {
    open = false;
    axis = undefined;
    draft = '';
    highlight = -1;
  };
  const closeMenus = () => {
    close();
    if (periodMenu) {
      periodMenu.open = false;
    }
    adding = false;
  };
  const focusSearch = (event: KeyboardEvent): void => {
    if (!event.defaultPrevented && event.key === 'Escape' && periodMenu?.open) {
      if (periodMenu) {
        periodMenu.open = false;
      }
      periodMenu?.querySelector('summary')?.focus();
      return;
    }
    const target = event.target;
    const editableTarget =
      target instanceof HTMLElement &&
      (target.isContentEditable ||
        target.matches('input, textarea, select') ||
        target.closest('[contenteditable="true"]') !== null);
    if (
      shouldFocusReportFilter({
        altKey: event.altKey,
        ctrlKey: event.ctrlKey,
        defaultPrevented: event.defaultPrevented,
        editableTarget,
        isComposing: event.isComposing,
        key: event.key,
        metaKey: event.metaKey,
      })
    ) {
      event.preventDefault();
      input?.focus();
      open = true;
    }
  };
  const apply = (option: Suggestion | undefined) => {
    if (!option) {
      return;
    }
    if (option.kind === 'dimension') {
      axis = option.dimension;
      draft = '';
      highlight = -1;
      return;
    }
    if (option.kind === 'text') {
      navigation.setQuery(option.value);
    } else {
      const { dimension, key } = option.group;
      if (key === null) {
        return;
      }
      if (dimension === 'origin' && isSessionOrigin(key)) {
        navigation.setOrigin([...search.origin, key]);
      } else if (dimension === 'campaign') {
        navigation.setFieldFilter('campaign', key);
      } else {
        navigation.setTimelineDimensionFilter(dimension, key);
      }
    }
    close();
  };
  const caption = $derived.by(() => {
    if (source.awaitingRevision) {
      return 'Press Enter to search when the report is available.';
    }
    if (axis) {
      return `Choose ${focusedTimelineDimensionLabel(axis).toLowerCase()}`;
    }
    if (source.choices) {
      return 'Filter quotas by';
    }
    if (draft.trim()) {
      return 'Search or choose a matching filter';
    }
    return 'Filter sessions by';
  });
  const highlightOption = (event: KeyboardEvent) => {
    const count = options.length;
    if (!count) {
      return;
    }
    const step = event.key === 'ArrowDown' ? 1 : -1;
    if (highlight < 0) {
      highlight = step > 0 ? 0 : count - 1;
    } else {
      highlight = (highlight + step + count) % count;
    }
    tick().then(() => document.getElementById(`suggestion-${highlight}`)?.scrollIntoView({ block: 'nearest' }));
  };
  const move = (event: KeyboardEvent) => {
    if (event.isComposing) {
      return;
    }
    if (event.key === 'Escape' || (event.key === 'Backspace' && !draft && axis)) {
      event.preventDefault();
      if (axis) {
        axis = undefined;
        draft = '';
        highlight = -1;
      } else {
        close();
      }
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!open) {
        open = true;
        return;
      }
      if (highlight >= 0 || draft.trim()) {
        apply(options[Math.max(highlight, 0)]);
      }
      return;
    }
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') {
      return;
    }
    event.preventDefault();
    open = true;
    highlightOption(event);
  };
  const setGroups = (first: string, next?: string) => {
    adding = false;
    navigate(
      (current) => {
        const { group: _old, ...rest } = current;
        if (!isFocusedTimelineDimension(first)) {
          return rest;
        }
        const group = [first];
        if (isFocusedTimelineDimension(next) && next !== first) {
          group.push(next);
        }
        return { ...rest, group };
      },
      { keepFocus: true, resetScroll: false },
    );
  };
  const choosePeriod = (event: MouseEvent) => {
    if (
      event.target instanceof Element &&
      event.target.closest('button[data-active],button[aria-pressed]') &&
      !event.target.closest('[aria-label^="Choose a custom"]')
    ) {
      if (periodMenu) {
        periodMenu.open = false;
      }
      periodMenu?.querySelector('summary')?.focus();
    }
  };
  function dismissPeriod(event: Event) {
    if (periodMenu?.open && event.target instanceof Node && !periodMenu.contains(event.target) && periodMenu) {
      periodMenu.open = false;
    }
  }
  function periodEvents(node: HTMLDetailsElement) {
    node.addEventListener('click', choosePeriod);
    return {
      destroy() {
        node.removeEventListener('click', choosePeriod);
      },
    };
  }
</script>
<svelte:window
  onfocusin={dismissPeriod}
  onkeydown={focusSearch}
  onpointerdown={dismissPeriod}
  onpopstate={closeMenus}
/>
{#snippet controls()}
  <div class={['selection', analysisBar, selectionPalette]} data-dashboard-filter-stack>
    <div class="bar">
      {#if !source.awaitingRevision}
        <details class="period" bind:this={periodMenu} use:periodEvents>
          <summary aria-label={`Period, ${periodLabels[search.range.mode]}`}>
            {periodLabels[search.range.mode]}<span aria-hidden="true">⌄</span>
          </summary>
          <div class="panel calendar">
            <ReportPeriodControl
              dateDomain={period?.dateDomain ?? null}
              generatedAt={source.generatedAt}
              {navigate}
              onRangeChange={navigation.setDateRange}
              range={search.range}
            />
          </div>
        </details>
      {/if}
      <div class="entry">
        <svg
          aria-hidden="true"
          fill="none"
          height="16"
          stroke="currentColor"
          stroke-width="1.6"
          viewBox="0 0 20 20"
          width="16"
        >
          <circle cx="8.25" cy="8.25" r="6.1" />
          <path d="m13 13 5 5" stroke-linecap="round" />
        </svg>
        {#if axis}
          <span class="type">{focusedTimelineDimensionLabel(axis)}</span>
        {/if}
        <input
          aria-activedescendant={highlight < 0 ? undefined : `suggestion-${highlight}`}
          aria-autocomplete="list"
          aria-controls="analysis-options"
          aria-expanded={open}
          aria-keyshortcuts="/"
          aria-label={source.choices
            ? 'Filter quotas by harness or machine'
            : 'Filter sessions by title, project, model, provider, or harness'}
          autocomplete="off"
          maxlength="512"
          onblur={close}
          onclick={() => (open = true)}
          onfocus={() => (open = true)}
          oninput={() => {
            highlight = -1;
            open = true;
          }}
          onkeydown={move}
          placeholder={axis ? 'Find a value…' : 'Search or filter…'}
          role="combobox"
          bind:this={input}
          bind:value={draft}
        >
        <kbd aria-hidden="true">/</kbd>
        <div
          aria-label={source.choices ? 'Quota filters' : 'Session filters'}
          class="panel options"
          hidden={!open}
          id="analysis-options"
          onmousedown={(event) => event.preventDefault()}
          role="listbox"
          tabindex="-1"
        >
          <div class="caption" role="presentation">
            {caption}
          </div>
          {#each options as option, i (i)}
            <div
              aria-selected={highlight === i}
              id={`suggestion-${i}`}
              onclick={() => apply(option)}
              onkeydown={move}
              role="option"
              tabindex="-1"
            >
              {#if option.kind === 'dimension'}
                <span>{focusedTimelineDimensionLabel(option.dimension)}</span>
                <small>{valuesFor(search, option.dimension).length || ''} ›</small>
              {:else if option.kind === 'text'}
                <span class="type">Search text</span><span class="value">{option.value}</span><small>Enter</small>
              {:else}
                {@const label =
                  option.group.dimension === 'machine' && option.group.key
                    ? presentMachineLabel(option.group.key)
                    : groupLabel(option.group)}
                <span class="type">{focusedTimelineDimensionLabel(option.group.dimension)}</span>
                <span class="value" title={label}>{label}</span>
                {#if option.group.sessions !== undefined}
                  <small
                    >{option.group.sessions.toLocaleString()}
                    {option.group.sessions === 1 ? 'session' : 'sessions'}</small
                  >
                {/if}
              {/if}
            </div>
          {/each}
          {#if !source.awaitingRevision && (waiting || suggestions.isFetching)}
            <div class="caption" role="presentation">Loading values…</div>
          {:else if suggestions.isError}
            <div class="caption" role="presentation">Values unavailable. Close and reopen to retry.</div>
          {:else if !(source.awaitingRevision || options.length)}
            <div class="caption" role="presentation">No more matches. Press Esc to return.</div>
          {/if}
          {#if axis && (suggestions.data?.length ?? 0) > MAX_SELECTION_GROUPS}
            <div class="caption" role="presentation">
              Top {MAX_SELECTION_GROUPS} values. Narrow with text or period for more.
            </div>
          {/if}
        </div>
      </div>
      {#if !source.choices}
        <div class="grouping">
          <label
            >Group by
            <select
              aria-label="Group by"
              data-activity-group-by
              onchange={(event) => setGroups(event.currentTarget.value, secondary)}
              value={primary ?? ''}
            >
              <option value="">Auto</option>
              {#each focusedTimelineDimensionDefinitions as d (d.value)}
                <option value={d.value}>{d.label}</option>
              {/each}
            </select>
          </label>
          {#if primary}
            {#if secondary || adding}
              <label
                >Then by<select
                  aria-label="Then by"
                  onblur={() => (adding = false)}
                  onchange={(event) => setGroups(primary, event.currentTarget.value)}
                  value={secondary ?? ''}
                  bind:this={thenSelect}
                >
                  <option value="">None</option>
                  {#each focusedTimelineDimensionDefinitions.filter((item) => item.value !== primary) as d (d.value)}
                    <option value={d.value}>{d.label}</option>
                  {/each}
                </select></label
              >
            {:else}
              <button
                onclick={async () => {
                  adding = true;
                  await tick();
                  thenSelect?.focus();
                }}
                type="button"
              >
                + Then by
              </button>
            {/if}
          {/if}
        </div>
      {/if}
    </div>
  </div>
{/snippet}
{#if !inHeader}
  {@render controls()}
{/if}
{#if !source.awaitingRevision}
  <div class={['context', selectionPalette]} data-analysis-period>
    <span>{dates.summary}</span>
    {#if zoomed}
      <div class="zoom" data-activity-zoom>
        <button
          onclick={() => zoomOut(false)}
          title={clearHour
            ? 'Show all hours in this period'
            : reportRangeProjection(wider, new Date(source.generatedAt), period?.dateDomain ?? null).summary}
          type="button"
        >
          <svg
            aria-hidden="true"
            fill="none"
            height="15"
            stroke="currentColor"
            stroke-linecap="round"
            stroke-width="1.5"
            viewBox="0 0 16 16"
            width="15"
          >
            <circle cx="6.5" cy="6.5" r="5" />
            <path d="M4.5 6.5h4m2 4 4 4" />
          </svg>
          Zoom out
        </button>
        {#if search.range.mode !== 'all' && (search.timeCell || wider.mode !== 'all')}
          <button onclick={() => zoomOut(true)} title="Show all dates and hours" type="button">All time</button>
        {/if}
      </div>
    {/if}
    {#if freshnessStatus && freshnessUnavailable}
      <Tooltip toggleOnClick>
        {#snippet content()}
          <span class="freshness-explanation"
            >No source freshness observation is available for this report revision.</span
          >
        {/snippet}
        {#snippet trigger(
          _triggerProps,
        )}
          <button
            {..._triggerProps}
            aria-label={`Collection source status: ${freshnessStatus}`}
            aria-live="polite"
            class={button}
            data-filter-actions
            type="button"
          >
            {freshnessStatus}
          </button>
        {/snippet}
      </Tooltip>
    {:else if freshnessStatus}
      <span aria-label="Collection source status" data-filter-actions role="status">{freshnessStatus}</span>
    {/if}
  </div>
{/if}
{@render children?.()}
{#if primary && !source.awaitingRevision && !source.choices}
  <SelectionGroups {navigate} {search} {source} />
{/if}
<style>
  .selection {
    position: relative;
    z-index: 21;
    min-width: 0;
    font-size: 14px;
    color: var(--analysis-ink);
    border-radius: 10px;
  }
  /* During server rendering the slot has its final dimensions but the snippet still
     belongs to the route. Once mounted the exact same controls render in the header. */
  :global([data-app-shell-content] main) .selection {
    position: absolute;
    visibility: hidden;
  }
  @supports (position-anchor: --analysis-toolbar) {
    :global([data-app-shell-content] main) .selection {
      position-anchor: --analysis-toolbar;
      top: anchor(top);
      left: anchor(left);
      width: anchor-size(width);
      visibility: visible;
    }
  }
  .bar {
    position: relative;
    display: flex;
    align-items: center;
    min-height: 42px;

    border: 1px solid var(--analysis-line);
    border-radius: 10px;
    isolation: isolate;
    transition:
      border-color 160ms ease,
      box-shadow 160ms ease;
  }
  .bar:hover {
    border-color: var(--analysis-line-strong);
  }
  :global([data-keyboard-navigation]) .bar:has(input:focus) {
    border-color: color-mix(in srgb, var(--analysis-accent) 76%, transparent);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--analysis-accent) 10%, transparent);
  }
  .entry:focus-within svg {
    color: var(--analysis-accent);
  }
  summary,
  .grouping button,
  select {
    min-height: 38px;
    font: inherit;
    font-weight: 600;
    color: inherit;
    cursor: pointer;
    background: transparent;
    border: 0;
  }
  summary {
    display: flex;
    gap: 12px;
    align-items: center;
    padding: 0 16px;
    color: var(--analysis-accent);
    white-space: nowrap;
    list-style: none;
  }
  summary::-webkit-details-marker {
    display: none;
  }
  summary span {
    transform: translateY(-2px);
  }
  @media (forced-colors: none) {
    :global([data-keyboard-navigation]) :is(summary, .grouping button, select):focus-visible {
      color: var(--analysis-accent);
      outline: none;
      background: var(--analysis-accent-soft);
      border-radius: 8px;
      box-shadow: inset 0 0 0 1px var(--analysis-accent);
    }
  }
  .entry {
    position: relative;
    display: flex;
    flex: 1;
    gap: 12px;
    align-items: center;
    min-width: 0;
    padding: 0 14px;
    color: var(--analysis-muted);
    border-inline: 1px solid var(--analysis-line);
  }
  .entry input {
    flex: 1;
    width: 100%;
    min-width: 0;
    height: 38px;
    padding: 0;
    font: inherit;
    color: var(--analysis-ink);
    caret-color: var(--analysis-accent);
    outline: none;
    background: transparent;
    border: 0;
  }

  .entry input::placeholder {
    color: var(--analysis-muted);
  }
  kbd {
    padding: 0 6px;
    font-size: 12px;
    border: 1px solid var(--analysis-line-strong);
    border-radius: 4px;
  }
  .grouping,
  .grouping label,
  .context {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
    font-size: 13px;
    color: var(--analysis-muted);
  }
  .grouping {
    justify-content: space-between;
    padding: 0 12px;
  }
  .grouping label {
    gap: 6px;
  }
  select {
    color: var(--analysis-ink);
    max-width: 132px;
    field-sizing: content;
    appearance: auto;
  }
  option {
    color: var(--analysis-ink);
    background: var(--analysis-surface);
  }
  .grouping button {
    padding-inline: 4px;
    color: var(--analysis-accent);
  }
  .context {
    justify-content: space-between;
    margin: 9px 0 2px;
    font-size: 12px;
  }
  .freshness-explanation {
    display: block;
    max-width: min(320px, calc(100vw - 48px));
    white-space: normal;
  }
  .zoom {
    display: flex;
    gap: 8px;
    align-items: center;
    margin-left: auto;
  }
  .zoom button {
    display: inline-flex;
    gap: 6px;
    align-items: center;
    min-height: 32px;
    padding: 0 8px;
    font-weight: 600;
    color: var(--analysis-muted);
    cursor: pointer;
    background: transparent;
    border: 0;
    border-radius: 6px;
  }
  .zoom button:first-child {
    color: var(--analysis-accent);
  }
  .zoom button:hover,
  .zoom button:focus-visible {
    color: var(--analysis-ink);
    background: var(--analysis-accent-soft);
  }
  :where(.period:not([open])) .calendar {
    display: none;
  }
  .panel {
    position: absolute;
    left: 0;
    z-index: 2;
    max-height: min(48dvh, 400px);
    padding: 8px;
    overflow-y: auto;
    overscroll-behavior: contain;
    color: var(--analysis-ink);
    background: var(--analysis-surface);
    border: 1px solid var(--analysis-line-strong);
    border-radius: 10px;
    box-shadow: 0 16px 44px #0003;
  }
  .calendar {
    top: calc(100% + 6px);
    width: min(700px, 100%);
    padding: 15px;
  }
  .options {
    top: calc(100% + 10px);
    width: clamp(580px, 100%, 680px);
    max-width: calc(100vw - 240px);
  }
  .options[hidden] {
    display: none;
  }
  [role="option"] {
    display: flex;
    gap: 10px;
    align-items: center;
    justify-content: space-between;
    min-height: 44px;
    padding: 7px 12px;
    font-size: 14px;
    cursor: pointer;
    border-radius: 6px;
  }
  [role="option"]:hover,
  [role="option"][aria-selected="true"] {
    background: var(--analysis-accent-soft);
  }
  [role="option"][aria-selected="true"] {
    outline: 2px solid var(--analysis-accent);
    outline-offset: -2px;
  }
  .value {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .type {
    font-size: 13px;
    color: var(--analysis-accent);
  }
  .options .type {
    min-width: 85px;
  }
  small,
  .caption {
    font-size: 12px;
    color: var(--analysis-muted);
  }
  .caption {
    padding: 7px 12px;
  }
  @media screen and (max-width: 980px) {
    .bar {
      flex-wrap: wrap;
    }
    .entry {
      position: static;
      border-right: 0;
    }
    .grouping {
      gap: 12px;
      justify-content: flex-start;
      width: 100%;
      border-top: 1px solid var(--analysis-line);
    }
    .options,
    .calendar {
      top: 49px;
      left: 0;
      width: 100%;
      max-width: 100%;
    }
    .period summary,
    .entry input,
    select,
    .grouping button {
      min-height: 44px;
    }
  }
  @media screen and (max-width: 600px) {
    .selection {
      font-size: 13px;
    }
    summary {
      gap: 5px;
      padding-inline: 10px;
    }
    .entry {
      gap: 6px;
      padding: 0 9px;
    }
    .entry input {
      font-size: 16px;
    }
    .entry input::placeholder {
      font-size: 13px;
    }
    kbd {
      display: none;
    }
    .grouping {
      gap: 0 8px;
      justify-content: space-between;
      padding: 0 8px;
    }
    .grouping label,
    .grouping button {
      font-size: 12px;
    }
    .grouping label {
      gap: 3px;
    }
    [role="option"] {
      flex-wrap: wrap;
      gap: 4px;
      padding: 6px;
      font-size: 13px;
    }
    .options .type {
      width: 100%;
      font-size: 12px;
    }
    .context {
      gap: 4px 10px;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .bar {
      transition: none;
    }
  }
  @media (forced-colors: active) {
    [role="option"][aria-selected="true"],
    .entry input:focus-visible,
    select:focus-visible,
    .grouping button:focus-visible,
    summary:focus-visible {
      outline: 2px solid Highlight;
    }
  }
  @media print {
    .selection,
    .context {
      display: none;
    }
  }
</style>
