import type { CampaignMap, CampaignMapNode } from '@ai-usage/report-core/campaign-map';
import { isHarnessKey } from '@ai-usage/report-core/harness-metadata';
import {
  MAX_SESSION_LAUNCH_QUERY_PARENTS,
  type SessionLaunch,
  type SessionLaunchesRequest,
  type SessionLaunchesResult,
} from '@ai-usage/report-core/session-launch-query';
import type { SessionPresentationRow } from '@ai-usage/report-core/session-query';

/** One settled launches read, with the machine and harness its session ids belong to. */
export interface CampaignLaunchAnswer {
  readonly request: SessionLaunchesRequest;
  readonly result: SessionLaunchesResult;
}

/**
 * How the map knows where a lane hangs. The tiers are counted side by side, never summed (ADR 0017):
 * - `launch-recorded`: the parent's own history dates the launch and names this session;
 * - `parent-declared`: the session declares its parent, whose captured history dates no launch of it;
 * - `launch-maybe-missed`: the same, but the capture of the parent's history was partial, so a launch may exist;
 * - `launch-not-captured`: the session declares its parent, whose launches were never captured (another
 *   machine, an expired transcript, a harness without launch evidence);
 * - `launch-unread`: the launches of its parent are not read yet, or could not be read;
 * - `review`: an automated review, attached to the campaign by its origin;
 * - `lineage-unsupported`: the harness records no lineage at all;
 * - `unresolved`: no loaded parent could be named.
 */
export type CampaignLinkTier =
  | 'launch-maybe-missed'
  | 'launch-not-captured'
  | 'launch-recorded'
  | 'launch-unread'
  | 'lineage-unsupported'
  | 'parent-declared'
  | 'review'
  | 'root'
  | 'unresolved';

interface LaneBase {
  readonly depth: number;
  /** For each depth left of the lane's own elbow, whether that ancestor line continues below this lane. */
  readonly guides: readonly boolean[];
  readonly hasChildren: boolean;
  readonly key: string;
  /** Whether a later sibling keeps the parent's line going. */
  readonly lastSibling: boolean;
  readonly open: boolean;
  readonly parentKey: string | null;
}

export interface CampaignSessionLane extends LaneBase {
  /** Later messages the parent sent to this session. */
  readonly followUps: number;
  readonly kind: 'session';
  /** Launches this session made that name no session. */
  readonly launchesWithoutSession: number;
  /** When this session launched each loaded session under it, folded or not. */
  readonly launchMarks: readonly number[];
  /** When the parent launched the session. Only a recorded launch has one; a start time never stands in. */
  readonly launchMs: number | null;
  readonly node: CampaignMapNode;
  readonly tier: CampaignLinkTier;
}

/** The automated reviews of the campaign, counted in one lane that unfolds. */
export interface CampaignReviewLane extends LaneBase {
  readonly kind: 'reviews';
  readonly nodes: readonly CampaignMapNode[];
}

export type CampaignLane = CampaignReviewLane | CampaignSessionLane;

export interface CampaignLanes {
  readonly lanes: readonly CampaignLane[];
  readonly tiers: Readonly<Record<CampaignLinkTier, number>>;
}

export interface CampaignTimeWindow {
  readonly fromMs: number;
  readonly toMs: number;
}

const LINEAGE_UNSUPPORTED = 'origin-unsupported';

const identity = (machineId: string, harnessKey: string, sourceSessionId: string): string =>
  JSON.stringify([machineId, harnessKey, sourceSessionId]);

const rowIdentity = ({ source }: SessionPresentationRow): string | null =>
  source?.machineId && source.harnessKey && source.sourceSessionId
    ? identity(source.machineId, source.harnessKey, source.sourceSessionId)
    : null;

/** The launch reads one loaded page of members needs, one per machine and harness and never over the bound. */
export const campaignLaunchRequests = (rows: readonly SessionPresentationRow[]): SessionLaunchesRequest[] => {
  const groups = new Map<
    string,
    { harnessKey: SessionLaunchesRequest['harnessKey']; ids: string[]; machineId: string }
  >();
  for (const { origin, source } of rows) {
    // A review never launches a session.
    if (origin === 'classifier' || !(source?.machineId && source.sourceSessionId && isHarnessKey(source.harnessKey))) {
      continue;
    }
    const key = JSON.stringify([source.machineId, source.harnessKey]);
    const group = groups.get(key) ?? { harnessKey: source.harnessKey, ids: [], machineId: source.machineId };
    group.ids.push(source.sourceSessionId);
    groups.set(key, group);
  }
  return [...groups.values()].flatMap(({ harnessKey, ids, machineId }) =>
    Array.from({ length: Math.ceil(ids.length / MAX_SESSION_LAUNCH_QUERY_PARENTS) }, (_, index) => ({
      harnessKey,
      machineId,
      parentSourceSessionIds: ids.slice(
        index * MAX_SESSION_LAUNCH_QUERY_PARENTS,
        (index + 1) * MAX_SESSION_LAUNCH_QUERY_PARENTS,
      ),
    })),
  );
};

interface RecordedLaunch {
  readonly atMs: number;
  readonly parent: string;
}

interface LaunchIndex {
  /** Each captured parent, with whether its whole history was read. */
  readonly captured: ReadonlyMap<string, boolean>;
  readonly followUps: ReadonlyMap<string, number>;
  readonly read: ReadonlySet<string>;
  /** The recorded launches of each session, earliest first. */
  readonly spawns: ReadonlyMap<string, readonly RecordedLaunch[]>;
  readonly withoutSession: ReadonlyMap<string, number>;
}

const addOne = (counts: Map<string, number>, key: string): void => {
  counts.set(key, (counts.get(key) ?? 0) + 1);
};

const indexLaunches = (answers: readonly CampaignLaunchAnswer[]): LaunchIndex => {
  const captured = new Map<string, boolean>();
  const followUps = new Map<string, number>();
  const read = new Set<string>();
  const spawns = new Map<string, RecordedLaunch[]>();
  const withoutSession = new Map<string, number>();
  const add = (launch: SessionLaunch, parent: string, child: string | null): void => {
    if (launch.kind === 'message') {
      if (child !== null) {
        addOne(followUps, child);
      }
      return;
    }
    if (child === null) {
      addOne(withoutSession, parent);
      return;
    }
    const known = spawns.get(child) ?? [];
    known.push({ atMs: Date.parse(launch.occurredAt), parent });
    spawns.set(child, known);
  };
  for (const { request, result } of answers) {
    const named = (sourceSessionId: string) => identity(request.machineId, request.harnessKey, sourceSessionId);
    for (const id of request.parentSourceSessionIds) {
      read.add(named(id));
    }
    for (const { complete, sourceSessionId } of result.parents) {
      captured.set(named(sourceSessionId), complete);
    }
    for (const launch of result.launches) {
      add(
        launch,
        named(launch.parentSourceSessionId),
        launch.childSourceSessionId === null ? null : named(launch.childSourceSessionId),
      );
    }
  }
  for (const known of spawns.values()) {
    known.sort((left, right) => left.atMs - right.atMs);
  }
  return { captured, followUps, read, spawns, withoutSession };
};

/**
 * The parent of each session as its launch names it, else as its row declares it. Claude rows declare the
 * enclosing session for a nested agent, and only the launch names the agent that started it. A launch that
 * would close a loop is not followed, and when several sessions claim one launch the declared parent settles it.
 */
const lanesParents = (
  nodes: readonly CampaignMapNode[],
  byIdentity: ReadonlyMap<string, string>,
  launches: LaunchIndex,
): Map<string, string | null> => {
  const parents = new Map(nodes.map((node) => [node.row.rowId, node.parentRowId]));
  const reaches = (from: string, target: string): boolean => {
    let current: string | null | undefined = from;
    for (let step = 0; current && step <= nodes.length; step += 1) {
      if (current === target) {
        return true;
      }
      current = parents.get(current);
    }
    return false;
  };
  for (const node of nodes) {
    const own = rowIdentity(node.row);
    const claims = (own === null ? undefined : launches.spawns.get(own)) ?? [];
    const claimants = claims.map((claim) => byIdentity.get(claim.parent));
    if (node.relationship === 'root' || (node.parentRowId !== null && claimants.includes(node.parentRowId))) {
      continue;
    }
    const parent = claimants.find((claimant) => claimant !== undefined);
    if (parent && !reaches(parent, node.row.rowId)) {
      parents.set(node.row.rowId, parent);
    }
  }
  return parents;
};

const linkTier = (
  node: CampaignMapNode,
  parent: SessionPresentationRow | null,
  recorded: boolean,
  launches: LaunchIndex,
): CampaignLinkTier => {
  if (node.row.originProvenance === LINEAGE_UNSUPPORTED) {
    return 'lineage-unsupported';
  }
  if (node.relationship === 'root') {
    return node.lineageIssue === null ? 'root' : 'unresolved';
  }
  if (recorded) {
    return 'launch-recorded';
  }
  if (node.relationship === 'review') {
    return 'review';
  }
  if (parent === null) {
    return 'unresolved';
  }
  const parentIdentity = rowIdentity(parent);
  if (parentIdentity === null) {
    return 'launch-not-captured';
  }
  if (!launches.read.has(parentIdentity)) {
    return 'launch-unread';
  }
  const complete = launches.captured.get(parentIdentity);
  if (complete === undefined) {
    return 'launch-not-captured';
  }
  return complete ? 'parent-declared' : 'launch-maybe-missed';
};

export const campaignReviewsKey = (map: Pick<CampaignMap, 'rootRowId'>): string => `reviews:${map.rootRowId}`;

/** A lane to place: a session, or the review group when it has no node. */
interface LaneEntry {
  readonly key: string;
  readonly node: CampaignMapNode | null;
}

/** The launches of each session, by the session that made them. */
const launchMarksByParent = (
  facts: ReadonlyMap<string, { readonly launchMs: number | null }>,
  parents: ReadonlyMap<string, string | null>,
): Map<string, number[]> => {
  const marks = new Map<string, number[]>();
  for (const [id, { launchMs }] of facts) {
    const parent = parents.get(id);
    if (launchMs !== null && parent) {
      const known = marks.get(parent) ?? [];
      known.push(launchMs);
      marks.set(parent, known);
    }
  }
  return marks;
};

/**
 * The lanes of the Agent Map, top to bottom: the root, its folded reviews, then each launched session under
 * the one that launched it. `toggled` holds the lanes the reader changed: a session lane starts open and the
 * review lane starts folded.
 */
export const buildCampaignLanes = (
  map: CampaignMap,
  answers: readonly CampaignLaunchAnswer[],
  toggled: ReadonlySet<string>,
): CampaignLanes => {
  const launches = indexLaunches(answers);
  const byId = new Map(map.nodes.map((node) => [node.row.rowId, node]));
  const byIdentity = new Map(
    map.nodes.flatMap((node) => {
      const own = rowIdentity(node.row);
      return own === null ? [] : [[own, node.row.rowId] as const];
    }),
  );
  const parents = lanesParents(map.nodes, byIdentity, launches);
  const children = new Map<string | null, CampaignMapNode[]>();
  for (const node of map.nodes) {
    const parent = parents.get(node.row.rowId) ?? null;
    const siblings = children.get(parent) ?? [];
    siblings.push(node);
    children.set(parent, siblings);
  }
  // A review that has sessions of its own stays an ordinary lane, so folding never hides them.
  const reviews = map.nodes.filter((node) => node.relationship === 'review' && !children.has(node.row.rowId));
  const folded = new Set(reviews.length > 1 ? reviews.map((node) => node.row.rowId) : []);
  const reviewsKey = campaignReviewsKey(map);
  const tiers: Record<CampaignLinkTier, number> = {
    'launch-maybe-missed': 0,
    'launch-not-captured': 0,
    'launch-recorded': 0,
    'launch-unread': 0,
    'lineage-unsupported': 0,
    'parent-declared': 0,
    review: 0,
    root: 0,
    unresolved: 0,
  };
  const facts = new Map(
    map.nodes.map((node) => {
      const own = rowIdentity(node.row);
      const parentId = parents.get(node.row.rowId) ?? null;
      const claims = (own === null ? undefined : launches.spawns.get(own)) ?? [];
      const launchMs =
        parentId === null ? null : (claims.find(({ parent }) => byIdentity.get(parent) === parentId)?.atMs ?? null);
      const tier = linkTier(
        node,
        parentId === null ? null : (byId.get(parentId)?.row ?? null),
        launchMs !== null,
        launches,
      );
      tiers[tier] += 1;
      return [
        node.row.rowId,
        {
          followUps: own === null ? 0 : (launches.followUps.get(own) ?? 0),
          launchMs,
          launchesWithoutSession: own === null ? 0 : (launches.withoutSession.get(own) ?? 0),
          tier,
        },
      ] as const;
    }),
  );
  const marks = launchMarksByParent(facts, parents);
  const startOf = (node: CampaignMapNode): number =>
    facts.get(node.row.rowId)?.launchMs ?? node.startMs ?? node.endMs ?? Number.POSITIVE_INFINITY;

  const entriesUnder = (parent: string | null): LaneEntry[] => {
    const sessions = (children.get(parent) ?? [])
      .filter((node) => !folded.has(node.row.rowId))
      .map((node) => ({ key: node.row.rowId, node }));
    if (parent !== null) {
      sessions.sort((left, right) =>
        startOf(left.node) === startOf(right.node) ? 0 : startOf(left.node) - startOf(right.node),
      );
    }
    return parent === map.rootRowId && folded.size > 0 ? [{ key: reviewsKey, node: null }, ...sessions] : sessions;
  };

  const lanes: CampaignLane[] = [];
  const visit = (siblings: readonly LaneEntry[], parentKey: string | null, depth: number, guides: readonly boolean[]) =>
    siblings
      .map((entry, index) => ({ depth, entry, guides, lastSibling: index === siblings.length - 1, parentKey }))
      .toReversed();
  const pending = visit(entriesUnder(null), null, 0, []);
  while (pending.length > 0) {
    const { depth, entry, guides, lastSibling, parentKey } = pending.pop()!;
    const { key, node } = entry;
    const below =
      node === null ? reviews.map((review) => ({ key: review.row.rowId, node: review })) : entriesUnder(key);
    const open = node === null ? toggled.has(key) : !toggled.has(key);
    const base = { depth, guides, hasChildren: below.length > 0, key, lastSibling, open, parentKey };
    if (node === null) {
      lanes.push({ ...base, kind: 'reviews', nodes: reviews });
    } else {
      lanes.push({ ...base, ...facts.get(key)!, kind: 'session', launchMarks: marks.get(key) ?? [], node });
    }
    if (open) {
      pending.push(...visit(below, key, depth + 1, depth === 0 ? [] : [...guides, !lastSibling]));
    }
  }
  return { lanes, tiers };
};

/** The recorded extent of some sessions and of their launches, or none when they have no timestamp. */
export const campaignLanesWindow = (
  extents: readonly (Pick<CampaignMapNode, 'endMs' | 'startMs'> & { readonly launchMs?: number | null })[],
): CampaignTimeWindow | null => {
  let fromMs = Number.POSITIVE_INFINITY;
  let toMs = Number.NEGATIVE_INFINITY;
  for (const { endMs, launchMs = null, startMs } of extents) {
    for (const at of [startMs, endMs, launchMs]) {
      if (at !== null) {
        fromMs = Math.min(fromMs, at);
        toMs = Math.max(toMs, at);
      }
    }
  }
  return fromMs <= toMs ? { fromMs, toMs: Math.max(toMs, fromMs + 1) } : null;
};

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const TICK_STEPS = [
  SECOND,
  5 * SECOND,
  15 * SECOND,
  30 * SECOND,
  MINUTE,
  2 * MINUTE,
  5 * MINUTE,
  10 * MINUTE,
  15 * MINUTE,
  30 * MINUTE,
  HOUR,
  2 * HOUR,
  3 * HOUR,
  6 * HOUR,
  12 * HOUR,
  DAY,
  2 * DAY,
  7 * DAY,
  14 * DAY,
  28 * DAY,
  91 * DAY,
  364 * DAY,
];

export interface CampaignLaneTick {
  readonly atMs: number;
  readonly label: string;
}

/** UTC ticks at a round step, at most `count` of them. A step of a day or more reads as dates. */
export const campaignLaneTicks = ({ fromMs, toMs }: CampaignTimeWindow, count: number): CampaignLaneTick[] => {
  const span = toMs - fromMs;
  const step =
    TICK_STEPS.find((candidate) => span / candidate <= count - 1) ??
    TICK_STEPS.at(-1)! * Math.ceil(span / TICK_STEPS.at(-1)! / count);
  const ticks: CampaignLaneTick[] = [];
  for (let atMs = Math.ceil(fromMs / step) * step; atMs <= toMs; atMs += step) {
    const instant = new Date(atMs).toISOString();
    let label = instant.slice(11, 16);
    if (step >= DAY || (span > DAY && atMs % DAY === 0)) {
      label = instant.slice(5, 10);
    } else if (step < MINUTE) {
      label = instant.slice(11, 19);
    }
    ticks.push({ atMs, label });
  }
  return ticks;
};
