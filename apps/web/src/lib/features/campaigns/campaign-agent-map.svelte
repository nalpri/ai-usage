<!-- biome-ignore-all lint/a11y/useValidAriaValues: Svelte bindings are evaluated at runtime; Playwright verifies the expanded state. -->
<script lang="ts">
  import { css } from '@ai-usage/design-system/css';
  import { ghostButton, toggleButton } from '@ai-usage/design-system/svelte';
  import type { CampaignMap } from '@ai-usage/report-core/campaign-map';
  import type { SessionPresentationRow } from '@ai-usage/report-core/session-query';
  import { onDestroy, type Snippet } from 'svelte';
  import { displayTitle } from '../../foundation/presentation/display-title';
  import { fmtCompact, fmtMeasuredDuration } from '../../foundation/presentation/format';
  import {
    laneConnectors,
    laneEvidence,
    laneFacts,
    laneInstant,
    lanePercent,
    laneTierCounts,
    laneTitle,
  } from './campaign-lane-presentation';
  import CampaignLaneRow from './campaign-lane-row.svelte';
  import {
    buildCampaignLanes,
    type CampaignLane,
    type CampaignLaunchAnswer,
    type CampaignTimeWindow,
    campaignLanesWindow,
    campaignLaneTicks,
    campaignReviewsKey,
  } from './campaign-lanes-model';
  import CampaignVirtualList from './campaign-virtual-list.svelte';
  import type { CampaignScrollState } from './campaign-virtual-window';

  let {
    map,
    launches,
    onOpen,
    onNearEnd,
    footer,
    navigation = $bindable({}),
    collapsed = $bindable(new Set()),
    virtualList = $bindable(),
  }: {
    map: CampaignMap;
    launches: {
      readonly answers: readonly CampaignLaunchAnswer[];
      readonly failed: boolean;
      readonly retry: () => void;
    };
    onOpen: (row: SessionPresentationRow) => void;
    onNearEnd: () => boolean;
    footer: Snippet;
    navigation?: CampaignScrollState;
    /** The lanes the reader changed: sessions start unfolded, the automated reviews start folded. */
    collapsed?: ReadonlySet<string>;
    virtualList?: { focusKey: (key: string) => Promise<boolean> } | undefined;
  } = $props();
  type Zoom = 'agents' | 'campaign' | 'rows';
  // A choice belongs to the campaign it was made on.
  let chosenZoom = $state<{ readonly campaignKey: string; readonly zoom: Zoom }>();
  const ZOOMS = [
    ['rows', 'Follow the rows'],
    ['agents', 'All launched sessions'],
    ['campaign', 'Whole campaign'],
  ] as const;
  let inView = $state.raw<{ readonly first: number; readonly last: number }>({ first: 0, last: 12 });
  let settling: ReturnType<typeof setTimeout> | undefined;
  let active = $state<string | null>(null);
  let axisWidth = $state<number>();
  const model = $derived(buildCampaignLanes(map, launches.answers, collapsed));
  const lanes = $derived(model.lanes);
  const indexes = $derived(new Map(lanes.map((lane, index) => [lane.key, index])));
  const titles = $derived(new Map(map.nodes.map((node) => [node.row.rowId, node.title])));
  const virtualRows = $derived(lanes.map((lane) => ({ key: lane.key, lane })));
  const extentOf = (lane: CampaignLane) =>
    lane.kind === 'session' && lane.key !== map.rootRowId
      ? [{ endMs: lane.node.endMs, launchMs: lane.launchMs, startMs: lane.node.startMs }]
      : [];
  const campaignWindow = $derived(campaignLanesWindow(map.nodes));
  const agentsWindow = $derived(
    campaignLanesWindow([
      ...map.nodes.filter((node) => node.row.rowId !== map.rootRowId),
      ...lanes.flatMap((lane) => extentOf(lane)),
    ]),
  );
  // The lanes stand in launch order, so scrolling them moves through time: following the rows in view keeps
  // a few minutes of work readable inside a campaign that lasted days.
  const rowsWindow = $derived(
    campaignLanesWindow(lanes.slice(inView.first, inView.last + 1).flatMap((lane) => extentOf(lane))),
  );
  const zoom = $derived(chosenZoom?.campaignKey === map.campaignKey ? chosenZoom.zoom : 'rows');
  const shownWindow = $derived.by(() => {
    if (zoom === 'campaign') {
      return campaignWindow;
    }
    return (zoom === 'rows' ? rowsWindow : agentsWindow) ?? campaignWindow;
  });
  const timeWindow = $derived.by(() => {
    if (shownWindow === null) {
      return null;
    }
    // Room for the marks that stand on either edge.
    const margin = (shownWindow.toMs - shownWindow.fromMs) * 0.02;
    return { fromMs: shownWindow.fromMs - margin, toMs: shownWindow.toMs + margin };
  });
  const ticks = $derived(
    timeWindow
      ? campaignLaneTicks(timeWindow, Math.max(4, Math.min(9, Math.floor((axisWidth ?? 480) / 76)))).map((tick) => ({
          ...tick,
          percent: lanePercent(timeWindow, tick.atMs),
        }))
      : [],
  );
  const tickPercents = $derived(ticks.map((tick) => tick.percent));
  const activeLane = $derived(active === null ? undefined : lanes[indexes.get(active) ?? -1]);
  const parentTitleOf = (lane: CampaignLane): string | null =>
    lane.parentKey === null ? null : (titles.get(lane.parentKey) ?? null);
  const follow = (first: number, last: number): void => {
    clearTimeout(settling);
    // The scale changes once the scroll rests, never under the pointer while it moves.
    settling = setTimeout(() => {
      inView = { first, last };
    }, 120);
  };
  onDestroy(() => clearTimeout(settling));
  const duration = (value: number | null): string => (value === null ? 'Not recorded' : fmtMeasuredDuration(value));
  const toggle = (key: string): void => {
    const next = new Set(collapsed);
    if (next.has(key)) {
      next.delete(key);
    } else {
      next.add(key);
    }
    collapsed = next;
  };
  const foldedSessions = $derived(
    map.nodes.some((node) => node.row.rowId !== map.rootRowId && !indexes.has(node.row.rowId)),
  );
  const unfoldAll = (): void => {
    collapsed = new Set(model.tiers.review > 1 ? [campaignReviewsKey(map)] : []);
  };

  const outer = css({ display: 'grid', gap: '10px', minW: 0 });
  const heading = css({ fontSize: '20px', fontWeight: 550, lineHeight: 1.35, overflowWrap: 'anywhere' });
  const muted = css({ color: 'muted', fontSize: '12px', lineHeight: 1.6 });
  const metrics = css({
    display: 'flex',
    flexWrap: 'wrap',
    gap: '12px 26px',
    borderBottom: '1px solid token(colors.line)',
    pb: '12px',
  });
  const metric = css({ display: 'grid', gap: '3px', fontSize: '13px', fontFamily: 'mono' });
  const label = css({ color: 'muted', fontSize: '12px', fontFamily: 'sans' });
  const visuallyHidden = css({ srOnly: true });
  const toolbar = css({
    display: 'flex',
    m: 0,
    p: 0,
    border: 0,
    minW: 0,
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '8px',
  });
  const legend = css({
    display: 'flex',
    flexWrap: 'wrap',
    gap: '4px 16px',
    color: 'muted',
    fontSize: '12px',
    lineHeight: 1.6,
  });
  const legendItem = css({ display: 'inline-flex', alignItems: 'center', gap: '6px' });
  const swatch = css({
    w: '14px',
    h: '8px',
    borderRadius: '2px',
    bg: 'chart.c2',
    '&[data-mark=root]': { bg: 'accent' },
    '&[data-mark=review]': { bg: 'chart.c4' },
    '&[data-mark=launch]': { w: '8px', borderRadius: '50%', bg: 'surface', border: '1.5px solid token(colors.muted)' },
  });
  // Reserves the scroller's gutter, so a tick stands over the same instant as the lanes below it.
  const axisFrame = css({ overflow: 'hidden', scrollbarGutter: 'stable', minW: 0 });
  const axisGrid = css({
    display: 'grid',
    gridTemplateColumns: { base: 'minmax(0, 44%) minmax(0, 1fr)', lg: 'minmax(0, 38%) minmax(0, 1fr)' },
    alignItems: 'end',
    borderBottom: '1px solid token(colors.lineStrong)',
    color: 'muted',
    fontSize: '11px',
  });
  const axis = css({ position: 'relative', h: '20px', fontFamily: 'mono' });
  const tickLabel = css({
    position: 'absolute',
    bottom: '3px',
    whiteSpace: 'nowrap',
    transform: 'translateX(-50%)',
    '&[data-edge=start]': { transform: 'none' },
    '&[data-edge=end]': { transform: 'translateX(-100%)' },
  });
  const edgeOf = (percent: number): 'end' | 'middle' | 'start' => {
    if (percent < 7) {
      return 'start';
    }
    return percent > 93 ? 'end' : 'middle';
  };
  // A fixed height: the readout names the lane under the pointer, so growing with its text would move the lanes
  // under that pointer, name another one, and never settle.
  const readout = css({
    display: 'grid',
    alignContent: 'start',
    gridTemplateColumns: { base: 'minmax(0, 1fr)', lg: 'fit-content(40%) minmax(0, 1fr)' },
    gap: '2px 8px',
    h: { base: '112px', lg: '58px' },
    overflow: 'hidden',
    p: '8px 12px',
    borderRadius: 'sm',
    bg: 'surfaceMuted',
    color: 'muted',
    fontSize: '12px',
    lineHeight: 1.55,
  });
  const readoutEvidence = css({ lineClamp: { base: 2, lg: 1 }, overflowWrap: 'anywhere' });
  const readoutLine = css({ gridColumn: '1 / -1', lineClamp: { base: 2, lg: 1 }, overflowWrap: 'anywhere' });
  const readoutTitle = css({ color: 'ink', fontWeight: 550, lineClamp: 1, overflowWrap: 'anywhere' });
</script>

<section aria-label="Agent Map" class={outer} data-campaign-map data-testid="campaign-agent-map">
  <h2 class={heading}>{map.title}</h2>
  <div class={metrics}>
    <div class={metric}><span class={label}>Sessions</span>{map.loadedCount} / {map.totalCount}</div>
    <div class={metric}>
      <span class={label}>{map.timingComplete ? 'Wall-clock span' : 'Recorded span'}</span>
      {duration(map.timingComplete ? map.wallClockDurationMs : map.observedSpanMs)}
    </div>
    <div class={metric}>
      <span class={label}>Peak overlap</span>
      {map.maxConcurrency === null
        ? 'Incomplete timing'
        : `${map.maxConcurrency} ${map.maxConcurrency === 1 ? 'session' : 'sessions'}`}
    </div>
    <div class={metric}>
      <span class={label}>Tokens in loaded sessions</span>{map.usageComplete ? '' : '≥ '}{fmtCompact(map.tokenTotal)}
    </div>
  </div>
  {#if !(map.usageComplete && map.timingComplete)}
    <p class={muted}>
      {#if !map.usageComplete}
        Token usage is partial: some session counters or campaign members are unavailable.
      {/if}
      {#if !map.timingComplete}
        Timing is incomplete. Missing timestamps remain visible, and campaign duration and overlap are not inferred from
        token usage.
      {/if}
    </p>
  {/if}
  <div class={legend}>
    <span class={legendItem}><span aria-hidden="true" class={swatch} data-mark="root"></span>Root session</span>
    {#if map.totalCount > 1}
      <span class={legendItem}><span aria-hidden="true" class={swatch}></span>Launched session</span>
    {/if}
    {#if model.tiers.review > 0}
      <span class={legendItem}><span aria-hidden="true" class={swatch} data-mark="review"></span>Automated review</span>
    {/if}
    {#if model.tiers['launch-recorded'] > 0}
      <span class={legendItem}
        ><span aria-hidden="true" class={swatch} data-mark="launch"></span>Recorded launch, dotted until the first
        recorded activity</span
      >
    {/if}
  </div>
  {#if map.nodes.length > 1}
    <p class={muted} data-campaign-link-tiers>Loaded sessions: {laneTierCounts(model.tiers).join(' · ')}</p>
  {/if}
  {#if launches.failed}
    <p class={muted} role="status">
      Some launch times could not be read. Their sessions keep their declared parent.
      <button class={ghostButton} onclick={launches.retry} type="button">Retry launch times</button>
    </p>
  {/if}
  {#if launches.answers.some((answer) => answer.result.incomplete)}
    <p class={muted}>Some stored launches are left out of this map.</p>
  {/if}
  {#if timeWindow}
    <fieldset class={toolbar}>
      <legend class={visuallyHidden}>Time shown</legend>
      {#each agentsWindow ? ZOOMS : [] as [value, text] (value)}
        <button
          aria-pressed={zoom === value ? 'true' : 'false'}
          class={toggleButton}
          onclick={() => (chosenZoom = { campaignKey: map.campaignKey, zoom: value })}
          type="button"
        >
          {text}
        </button>
      {/each}
      <span class={muted} data-campaign-window>
        {laneInstant(shownWindow?.fromMs ?? null, '')}
        → {laneInstant(shownWindow?.toMs ?? null, '')} UTC
      </span>
    </fieldset>
  {/if}
  <div class={readout} data-campaign-readout>
    {#if activeLane?.kind === 'session'}
      {@const evidence = laneEvidence(activeLane, parentTitleOf(activeLane))}
      <strong class={readoutTitle}>{laneTitle(activeLane.node)}</strong>
      <span class={readoutEvidence}>{evidence}</span>
      <span class={readoutLine}>{laneFacts(activeLane).join(' · ')}</span>
    {:else if activeLane?.kind === 'reviews'}
      <strong class={readoutTitle}>{activeLane.nodes.length} automated reviews</strong>
      <span class={readoutLine}>
        {fmtCompact(activeLane.nodes.reduce((sum, node) => sum + node.row.tokenTotal, 0))}
        tokens in loaded reviews · counted in the campaign totals above
      </span>
    {:else}
      <span class={readoutLine}
        >Point at a session, or move to it with the arrow keys, to read its launch and its times.</span
      >
    {/if}
  </div>
  <div>
    <div aria-hidden="true" class={axisFrame}>
      <div class={axisGrid}>
        <span>Session</span>
        <div class={axis} bind:clientWidth={axisWidth}>
          {#each ticks as tick (tick.atMs)}
            <span class={tickLabel} data-edge={edgeOf(tick.percent)} style:left={`${tick.percent}%`}>{tick.label}</span>
          {/each}
        </div>
      </div>
    </div>
    <CampaignVirtualList
      estimate={44}
      {footer}
      label="Campaign sessions"
      loaded={map.loadedCount}
      minimumHeight={0.62}
      onNearEnd={() => !collapsed.has(map.rootRowId) && onNearEnd()}
      onVisible={follow}
      rows={virtualRows}
      surface="map"
      bind:this={virtualList}
      bind:navigation
    >
      {#snippet children(
        _entry,
        _index,
        _range,
      )}
        {@const connectors = laneConnectors({ activeKey: active, indexes, lanes, range: _range, timeWindow })}
        <CampaignLaneRow
          active={active === _entry.key}
          connectors={connectors.get(_index) ?? []}
          lane={_entry.lane}
          onActive={(key) => (active = key)}
          {onOpen}
          onToggle={toggle}
          parentTitle={parentTitleOf(_entry.lane)}
          ticks={tickPercents}
          {timeWindow}
        />
      {/snippet}
    </CampaignVirtualList>
  </div>
  <p class={muted}>
    Recorded session spans · UTC. Overlap shows concurrent session lifetimes; it does not prove continuous agent
    activity.
  </p>
  {#if foldedSessions}
    <button class={ghostButton} onclick={unfoldAll} type="button">Show all {map.loadedCount} loaded sessions</button>
  {/if}
</section>
