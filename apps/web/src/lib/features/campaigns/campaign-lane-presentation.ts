import type { CampaignMapNode } from '@ai-usage/report-core/campaign-map';
import { displayTitle } from '../../foundation/presentation/display-title';
import { fmtCompact, fmtMeasuredDuration } from '../../foundation/presentation/format';
import type { CampaignLane, CampaignLinkTier, CampaignSessionLane, CampaignTimeWindow } from './campaign-lanes-model';

/** A UTC instant as month-day and clock, or what is missing. */
export const laneInstant = (value: number | string | null, missing: string): string => {
  if (value === null) {
    return missing;
  }
  const instant = typeof value === 'number' ? new Date(value).toISOString() : value;
  return `${instant.slice(5, 10)} ${instant.slice(11, 19)}`;
};

/** Where an instant falls in the drawn window, in percent. Outside it, the value is below 0 or above 100. */
export const lanePercent = (window: CampaignTimeWindow, atMs: number): number =>
  ((atMs - window.fromMs) / (window.toMs - window.fromMs)) * 100;

/**
 * The name of a lane. An inherited title repeats the campaign's own on every line; the lane keeps what tells it
 * apart, because its parent stands above it.
 */
export const laneTitle = ({ title, titleInherited }: CampaignMapNode): string =>
  displayTitle(titleInherited ? (title.split(' · ')[0] ?? title) : title);

const relationship = (node: CampaignMapNode, depth: number): string => {
  if (node.relationship === 'root') {
    return 'Root session';
  }
  if (node.relationship === 'review') {
    return 'Automated review';
  }
  return depth === 0 ? 'Unresolved lineage' : `Child · level ${depth}`;
};

const activityGap = (launchMs: number, startMs: number | null): string => {
  if (startMs === null) {
    return '';
  }
  // A child can record its first line just before its parent records the launch. A long gap is not a wait: the
  // harness may have kept no dated activity of the first turns.
  return startMs - launchMs < 1000
    ? ', active at once'
    : `, first recorded activity ${fmtMeasuredDuration(startMs - launchMs)} later`;
};

const TIER_SENTENCES: Record<Exclude<CampaignLinkTier, 'launch-recorded' | 'root' | 'unresolved'>, string> = {
  'launch-maybe-missed': 'Parent declared · no launch time found, and its history was only partly read',
  'launch-not-captured': 'Parent declared · its launch times were not captured',
  'launch-unread': 'Parent declared · its launch times are not read yet',
  'lineage-unsupported': 'Lineage is not recorded by this harness',
  'parent-declared': 'Parent declared · no launch time recorded for this session',
  review: 'Attached to the campaign as an automated review',
};

/** How the lane is known to hang where it does, with the launch it was read from. */
export const laneEvidence = (lane: CampaignSessionLane, parentTitle: string | null): string => {
  if (lane.launchMs !== null) {
    const parent = parentTitle === null ? '' : `, by ${displayTitle(parentTitle)}`;
    return `Launch recorded ${laneInstant(lane.launchMs, '')} UTC${activityGap(lane.launchMs, lane.node.startMs)}${parent}`;
  }
  if (lane.tier === 'unresolved') {
    return `Lineage: ${(lane.node.lineageIssue ?? 'parent-unavailable').replaceAll('-', ' ')}`;
  }
  if (lane.tier === 'root' || lane.tier === 'launch-recorded') {
    return '';
  }
  return TIER_SENTENCES[lane.tier];
};

const counted = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/** The facts of a lane beyond its title and its link. */
export const laneFacts = ({ depth, followUps, launchesWithoutSession, node }: CampaignSessionLane): string[] => [
  relationship(node, depth),
  `${laneInstant(node.startedAt, 'Start not recorded')} → ${laneInstant(node.endedAt, 'End not recorded')} UTC`,
  ...(node.startMs !== null && node.endMs !== null ? [fmtMeasuredDuration(node.endMs - node.startMs)] : []),
  `${node.row.harness} · ${node.row.modelLabel || 'Model not recorded'}`,
  `${fmtCompact(node.row.tokenTotal)} tokens`,
  ...(followUps > 0 ? [counted(followUps, 'follow-up message', 'follow-up messages')] : []),
  ...(launchesWithoutSession > 0
    ? [counted(launchesWithoutSession, 'launch names no session', 'launches name no session')]
    : []),
];

const TIER_COUNTS: readonly (readonly [CampaignLinkTier, string, string])[] = [
  ['launch-recorded', 'recorded launch', 'recorded launches'],
  ['parent-declared', 'child without a launch time', 'children without a launch time'],
  [
    'launch-maybe-missed',
    'child without a launch time in a partly read history',
    'children without a launch time in a partly read history',
  ],
  ['launch-not-captured', 'child whose launch was not captured', 'children whose launch was not captured'],
  ['launch-unread', 'child with an unread launch', 'children with an unread launch'],
  ['review', 'automated review', 'automated reviews'],
  ['unresolved', 'session with an unresolved parent', 'sessions with an unresolved parent'],
  ['lineage-unsupported', 'session without lineage in its harness', 'sessions without lineage in their harness'],
];

/** The evidence tiers present in the loaded campaign, side by side. */
export const laneTierCounts = (tiers: Readonly<Record<CampaignLinkTier, number>>): string[] =>
  TIER_COUNTS.flatMap(([tier, one, many]) => (tiers[tier] > 0 ? [counted(tiers[tier], one, many)] : []));

/** The part of a connector one lane draws: it leaves the parent, crosses the lanes between, and lands. */
export interface LaneConnector {
  readonly active: boolean;
  readonly key: string;
  readonly part: 'cross' | 'land' | 'leave';
  readonly percent: number;
}

/**
 * The connector parts each mounted lane draws, from the recorded launches of the mounted children only: a
 * child further down draws its connector once it is scrolled to, so the map never fills with lines that end
 * nowhere in view. A parent above the mounted range still sends its line in from the top.
 */
export const laneConnectors = (input: {
  readonly activeKey: string | null;
  readonly indexes: ReadonlyMap<string, number>;
  readonly lanes: readonly CampaignLane[];
  readonly range: { readonly end: number; readonly start: number };
  readonly timeWindow: CampaignTimeWindow | null;
}): ReadonlyMap<number, readonly LaneConnector[]> => {
  const { activeKey, indexes, lanes, range, timeWindow } = input;
  const byLane = new Map<number, LaneConnector[]>();
  if (timeWindow === null) {
    return byLane;
  }
  const partAt = (at: number, parentIndex: number, index: number): LaneConnector['part'] => {
    if (at === index) {
      return 'land';
    }
    return at === parentIndex ? 'leave' : 'cross';
  };
  for (let index = range.start; index < Math.min(range.end, lanes.length); index += 1) {
    const lane = lanes[index]!;
    const parentIndex = lane.parentKey === null ? undefined : indexes.get(lane.parentKey);
    if (lane.kind !== 'session' || lane.launchMs === null || parentIndex === undefined) {
      continue;
    }
    const percent = lanePercent(timeWindow, lane.launchMs);
    if (percent < 0 || percent > 100) {
      continue;
    }
    const active = activeKey !== null && (activeKey === lane.key || activeKey === lane.parentKey);
    for (let crossed = Math.max(parentIndex, range.start); crossed <= index; crossed += 1) {
      const parts = byLane.get(crossed) ?? [];
      parts.push({ active, key: lane.key, part: partAt(crossed, parentIndex, index), percent });
      byLane.set(crossed, parts);
    }
  }
  return byLane;
};
