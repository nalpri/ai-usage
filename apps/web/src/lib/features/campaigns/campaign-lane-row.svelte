<!-- biome-ignore-all lint/a11y/useValidAriaValues: Svelte bindings are evaluated at runtime; Playwright verifies the expanded state. -->
<script lang="ts">
  import { css } from '@ai-usage/design-system/css';
  import type { CampaignMapNode } from '@ai-usage/report-core/campaign-map';
  import type { SessionPresentationRow } from '@ai-usage/report-core/session-query';
  import { fmtCompact, fmtMeasuredDuration } from '../../foundation/presentation/format';
  import { type LaneConnector, laneEvidence, laneFacts, lanePercent, laneTitle } from './campaign-lane-presentation';
  import type { CampaignLane, CampaignTimeWindow } from './campaign-lanes-model';

  let {
    lane,
    active,
    connectors,
    ticks,
    timeWindow,
    parentTitle,
    onActive,
    onOpen,
    onToggle,
  }: {
    lane: CampaignLane;
    active: boolean;
    connectors: readonly LaneConnector[];
    ticks: readonly number[];
    timeWindow: CampaignTimeWindow | null;
    parentTitle: string | null;
    onActive: (key: string) => void;
    onOpen: (row: SessionPresentationRow) => void;
    onToggle: (key: string) => void;
  } = $props();

  const STEP = 14;
  const depth = $derived(Math.min(lane.depth, 8));
  const joint = (level: number): number => level * STEP + 12;
  const inside = (percent: number): boolean => percent >= 0 && percent <= 100;
  const span = (node: CampaignMapNode): { from: number; to: number } | null => {
    const from = node.startMs ?? node.endMs;
    const to = node.endMs ?? node.startMs;
    return timeWindow === null || from === null || to === null
      ? null
      : { from: lanePercent(timeWindow, from), to: lanePercent(timeWindow, to) };
  };
  const bar = $derived(lane.kind === 'session' ? span(lane.node) : null);
  const launch = $derived(
    lane.kind === 'session' && lane.launchMs !== null && timeWindow !== null
      ? lanePercent(timeWindow, lane.launchMs)
      : null,
  );
  const marks = $derived(
    lane.kind === 'session' && timeWindow !== null
      ? lane.launchMarks.map((at) => lanePercent(timeWindow, at)).filter(inside)
      : [],
  );
  const reviewBars = $derived(
    lane.kind === 'reviews'
      ? lane.nodes.flatMap((node) => {
          const extent = span(node);
          return extent && extent.to >= 0 && extent.from <= 100
            ? [{ from: Math.max(0, extent.from), key: node.row.rowId, to: Math.min(100, extent.to) }]
            : [];
        })
      : [],
  );
  const recorded = $derived(lane.kind === 'session' && lane.tier === 'launch-recorded');
  const evidence = $derived(lane.kind === 'session' ? laneEvidence(lane, parentTitle) : '');
  const activate = (): void => onActive(lane.key);

  const row = css({
    position: 'relative',
    display: 'grid',
    gridTemplateColumns: { base: 'minmax(0, 44%) minmax(0, 1fr)', lg: 'minmax(0, 38%) minmax(0, 1fr)' },
    minH: '44px',
    '&[data-active=true]': { bg: 'accentTint' },
  });
  const gutter = css({ position: 'absolute', inset: '0 auto 0 0', color: 'lineStrong', pointerEvents: 'none' });
  const guide = css({ position: 'absolute', w: 0, borderLeft: '1px solid currentColor' });
  const elbow = css({
    position: 'absolute',
    top: '50%',
    w: '9px',
    borderTop: '1px solid currentColor',
    '&[data-recorded=false]': { borderTopStyle: 'dashed' },
  });
  const toggleClass = css({
    position: 'absolute',
    zIndex: 1,
    top: '50%',
    transform: 'translate(-50%, -50%)',
    display: 'grid',
    placeItems: 'center',
    w: '24px',
    h: '24px',
    p: 0,
    border: 0,
    bg: 'transparent',
    cursor: 'pointer',
    _focusVisible: { outline: '2px solid token(colors.accent)', borderRadius: 'sm' },
  });
  const toggleBox = css({
    display: 'grid',
    placeItems: 'center',
    w: '14px',
    h: '14px',
    border: '1px solid token(colors.lineStrong)',
    borderRadius: '3px',
    bg: 'surface',
    color: 'ink',
    fontFamily: 'mono',
    fontSize: '11px',
    lineHeight: 1,
  });
  const laneButton = css({
    gridColumn: '1 / -1',
    display: 'grid',
    gridTemplateColumns: 'subgrid',
    minW: 0,
    p: 0,
    border: 0,
    bg: 'transparent',
    color: 'ink',
    textAlign: 'left',
    cursor: 'pointer',
    borderRadius: 'sm',
    _focusVisible: { outline: '2px solid token(colors.accent)', outlineOffset: '-2px' },
  });
  const labelCell = css({ display: 'grid', alignContent: 'center', gap: '1px', minW: 0, py: '4px', pr: '12px' });
  const titleText = css({
    lineClamp: { base: 2, lg: 1 },
    fontSize: '12px',
    fontWeight: 550,
    lineHeight: 1.4,
    overflowWrap: 'anywhere',
  });
  const meta = css({
    display: 'block',
    overflow: 'hidden',
    color: 'muted',
    fontSize: '11px',
    lineHeight: 1.45,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  });
  const visuallyHidden = css({ srOnly: true });
  const plot = css({ position: 'relative', minW: 0, overflow: 'hidden' });
  const drawing = css({ position: 'absolute', inset: 0, w: 'full', h: 'full' });
  const gridLine = css({ stroke: 'line', strokeWidth: 1 });
  const connector = css({
    stroke: 'muted',
    strokeOpacity: 0.45,
    strokeWidth: 1,
    '&[data-active=true]': { stroke: 'accent', strokeOpacity: 1, strokeWidth: 2 },
  });
  const wait = css({ stroke: 'muted', strokeWidth: 1, strokeDasharray: '2 3' });
  const landing = css({
    fill: 'surface',
    stroke: 'muted',
    strokeWidth: 1.5,
    '&[data-active=true]': { stroke: 'accent' },
  });
  const launchMark = css({ fill: 'muted' });
  const reviewMark = css({ fill: 'chart.c4' });
  const barClass = css({
    position: 'absolute',
    top: '50%',
    h: '10px',
    minW: '3px',
    maxW: 'full',
    transform: 'translateY(-50%)',
    borderRadius: '3px',
    bg: 'chart.c2',
    '&[data-relationship=root]': { bg: 'accent' },
    '&[data-relationship=review]': { bg: 'chart.c4' },
    '&[data-timing=missing-end], &[data-timing=missing-start]': { borderRadius: '50%' },
  });
  const outside = css({
    position: 'absolute',
    top: '50%',
    transform: 'translateY(-50%)',
    color: 'muted',
    fontSize: '11px',
  });
  const missing = css({
    position: 'absolute',
    top: '50%',
    transform: 'translateY(-50%)',
    color: 'muted',
    fontSize: '11px',
  });
</script>

{#snippet label(
  heading: string,
  detail: string,
)}
  <span class={titleText}>{heading}</span>
  <span class={meta}>{detail}</span>
{/snippet}

<div
  class={row}
  data-active={active ? 'true' : 'false'}
  data-campaign-node={lane.kind === 'session' ? '' : undefined}
  data-campaign-reviews={lane.kind === 'reviews' ? '' : undefined}
  data-depth={lane.depth}
  data-link={lane.kind === 'session' ? lane.tier : undefined}
  data-relationship={lane.kind === 'session' ? lane.node.relationship : undefined}
  data-row-id={lane.key}
  onfocusin={activate}
  onpointerenter={activate}
  role="presentation"
>
  <span aria-hidden="true" class={gutter}>
    {#each lane.guides.slice(0, depth) as continues, level (level)}
      {#if continues}
        <span class={guide} style:inset-block="0" style:left={`${joint(level)}px`}></span>
      {/if}
    {/each}
    {#if depth > 0}
      <span
        class={guide}
        style:bottom={lane.lastSibling ? '50%' : '0'}
        style:left={`${joint(depth - 1)}px`}
        style:top="0"
      ></span>
      <span
        class={elbow}
        data-recorded={recorded || lane.kind === 'reviews' ? 'true' : 'false'}
        style:left={`${joint(depth - 1)}px`}
      ></span>
    {/if}
    {#if lane.hasChildren && lane.open}
      <span class={guide} style:bottom="0" style:left={`${joint(depth)}px`} style:top="50%"></span>
    {/if}
  </span>
  {#if lane.kind === 'session' && lane.hasChildren}
    <button
      aria-expanded={lane.open}
      aria-label={`${lane.open ? 'Collapse' : 'Expand'} descendants of ${laneTitle(lane.node)}`}
      class={toggleClass}
      onclick={() => onToggle(lane.key)}
      type="button"
      style:left={`${joint(depth)}px`}
    >
      <span aria-hidden="true" class={toggleBox}>{lane.open ? '−' : '+'}</span>
    </button>
  {/if}
  <!-- Named by its content so the visible text is part of the accessible name (WCAG 2.5.3):
       a hidden "Open session" prefix carries the action, and the hidden facts repeat the readout. -->
  <button
    aria-expanded={lane.kind === 'reviews' ? lane.open : undefined}
    class={laneButton}
    onclick={() => (lane.kind === 'reviews' ? onToggle(lane.key) : onOpen(lane.node.row))}
    type="button"
  >
    <span class={labelCell} style:padding-left={`${joint(depth) + 14}px`}>
      {#if lane.kind === 'reviews'}
        {@render label(
          `${lane.nodes.length} automated reviews`,
          lane.open ? 'Unfolded below' : 'Folded · select to list them',
        )}
      {:else}
        <span class={titleText}><span class={visuallyHidden}>Open session </span>{laneTitle(lane.node)}</span>
        <span aria-hidden="true" class={meta}
          >{lane.node.row.modelLabel || 'Model not recorded'}
          · {fmtCompact(lane.node.row.tokenTotal)} tokens{lane.node.startMs !== null && lane.node.endMs !== null
            ? ` · ${fmtMeasuredDuration(lane.node.endMs - lane.node.startMs)}`
            : ''}</span
        >
        <span class={visuallyHidden}>{laneFacts(lane).join(' · ')}</span>
        {#if lane.tier === 'unresolved' || lane.tier === 'lineage-unsupported'}
          <span class={meta}>{evidence}</span>
        {:else if evidence}
          <span class={visuallyHidden}>{evidence}</span>
        {/if}
      {/if}
    </span>
    <span aria-hidden="true" class={plot}>
      <svg aria-hidden="true" class={drawing}>
        {#each ticks as percent (percent)}
          <line class={gridLine} x1={`${percent}%`} x2={`${percent}%`} y1="0" y2="100%" />
        {/each}
        {#each connectors as line (line.key)}
          <line
            class={connector}
            data-active={line.active ? 'true' : 'false'}
            data-campaign-connector={line.part}
            x1={`${line.percent}%`}
            x2={`${line.percent}%`}
            y1={line.part === 'leave' ? '50%' : '0'}
            y2={line.part === 'land' ? '50%' : '100%'}
          />
        {/each}
        {#each reviewBars as review (review.key)}
          <rect
            class={reviewMark}
            height="10"
            rx="1"
            transform="translate(0 -5)"
            width={`${Math.max(0.3, review.to - review.from)}%`}
            x={`${review.from}%`}
            y="50%"
          />
        {/each}
        {#if launch !== null && bar && bar.from > launch}
          <line class={wait} x1={`${Math.max(0, launch)}%`} x2={`${Math.min(100, bar.from)}%`} y1="50%" y2="50%" />
        {/if}
      </svg>
      {#if lane.kind === 'session'}
        {#if bar === null}
          <span class={missing}>Timing {lane.node.timingStatus.replaceAll('-', ' ')}</span>
        {:else if bar.to < 0}
          <span class={outside} style:left="0">‹ earlier</span>
        {:else if bar.from > 100}
          <span class={outside} style:right="0">later ›</span>
        {:else}
          <span
            class={barClass}
            data-campaign-bar
            data-relationship={lane.node.relationship}
            data-timing={lane.node.timingStatus}
            style:left={`${Math.max(0, bar.from)}%`}
            style:width={`${Math.min(100, bar.to) - Math.max(0, bar.from)}%`}
          ></span>
        {/if}
      {/if}
      <svg aria-hidden="true" class={drawing}>
        {#each marks as percent, index (index)}
          <rect class={launchMark} height="5" transform="translate(0 7)" width="1" x={`${percent}%`} y="50%" />
        {/each}
        {#if launch !== null && inside(launch)}
          <circle class={landing} cx={`${launch}%`} cy="50%" data-active={active ? 'true' : 'false'} r="3" />
        {/if}
      </svg>
    </span>
  </button>
</div>
