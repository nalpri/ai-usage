/**
 * The pure half of a Work thread read: the rules that turn gathered store records into task rows, their
 * source statuses and a task's detail. Nothing here opens the store, so the live read
 * (`work-thread-read.ts`) and the synthetic runtime (the web app's e2e and demo fixture) cross the same
 * assembly; the only step the synthetic runtime lacks is the SQLite round trip.
 */
import type { CanonicalInstant } from '@ai-usage/report-core/canonical-instant';
import { normalizeIsoTimestamp } from '@ai-usage/report-core/provider-status';
import type {
  CheckoutStatusObservation,
  JiraIssueObservation,
  PullRequestMilestoneKind,
  PullRequestObservation,
} from '@ai-usage/report-core/work-attention';
import { jiraKeysInBranch } from '@ai-usage/report-core/work-attention-facts';
import {
  jiraIssueLinkKey,
  parseWorkThreadLinkKey,
  sessionLinkKey,
  WORK_THREAD_BOUNDS,
  type WorkThread,
  type WorkThreadEvent,
  type WorkThreadLink,
} from '@ai-usage/report-core/work-thread';
import { readWorkThread } from '@ai-usage/report-core/work-thread-situation';
import {
  WORK_THREAD_VIEW_BOUNDS,
  type WorkThreadAssembledRow,
  type WorkThreadDetailDataset,
  type WorkThreadEpisode,
  type WorkThreadFact,
  type WorkThreadFactEvent,
  type WorkThreadMark,
  type WorkThreadMarkers,
  type WorkThreadReference,
  type WorkThreadRow,
  type WorkThreadSourceStatus,
  workThreadFactEventLabel,
} from '@ai-usage/report-core/work-thread-view';
import type {
  LatestCheckoutStatusObservations,
  LatestJiraIssueObservations,
  LatestPullRequestObservations,
  WorkFactRunState,
  WorkFactRunStates,
  WorkThreadSessionEvidence,
} from '@ai-usage/usage-store/reader';
import type { WorkThreadNativeRequestsRead } from './work-thread-requests';
import { keyOf, workThreadSessionTallyOf } from './work-thread-session-tally';

const DAY_MS = 86_400_000;
const text = (value: string | null | undefined): string | null =>
  value?.slice(0, WORK_THREAD_VIEW_BOUNDS.maxEpisodeText) ?? null;
const titleText = (value: string | null | undefined): string | null => text(value?.trim()) || null;
const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;
const parentKeyOf = (session: WorkThreadSessionEvidence['sessions'][number]): string | null =>
  session.member.parentSourceSessionId === null
    ? null
    : sessionLinkKey({
        harness: session.harness,
        machineId: session.member.machineId,
        sessionId: session.member.parentSourceSessionId,
      });

/** A session's latest known activity; its start stands in when no later instant was recorded. */
const sessionActivityAtOf = (session: WorkThreadSessionEvidence['sessions'][number]): CanonicalInstant | null =>
  session.desktop?.lastActivityAt ??
  (session.member.activeAt === null
    ? normalizeIsoTimestamp(session.member.startedAt)
    : normalizeIsoTimestamp(new Date(session.member.activeAt).toISOString()));

const episodeOf = (
  session: WorkThreadSessionEvidence['sessions'][number],
  parent: WorkThreadSessionEvidence['sessions'][number] | undefined,
  attestedDelegation = false,
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
): WorkThreadEpisode | null => {
  const { member, desktop, harness } = session;
  const startedAt = desktop?.createdAt ?? normalizeIsoTimestamp(member.startedAt);
  if (startedAt === null) {
    return null;
  }
  const endedAt =
    desktop?.lastActivityAt ??
    (member.activeAt === null ? null : normalizeIsoTimestamp(new Date(member.activeAt).toISOString()));
  const spanMs =
    endedAt !== null && Date.parse(endedAt) >= Date.parse(startedAt)
      ? Date.parse(endedAt) - Date.parse(startedAt)
      : null;
  let origin: WorkThreadEpisode['origin'] = null;
  if (attestedDelegation) {
    origin = 'delegated';
  } else if (member.origin === 'human') {
    origin = 'human';
  } else if (member.origin === 'subagent' || member.origin === 'delegated') {
    origin = 'delegated';
  } else if (member.origin === 'classifier' || member.origin === 'automated-review') {
    origin = 'automated-review';
  }
  return {
    nativeRequests: [],
    activeMs:
      typeof member.durationMs === 'number' && Number.isFinite(member.durationMs) && member.durationMs >= 0
        ? member.durationMs
        : null,
    children: [],
    endedAt,
    firstPrompt: text(session.firstPrompt),
    harness,
    lastInstruction: null,
    launchedBy:
      parent === undefined
        ? null
        : { harness: parent.harness, title: titleText(parent.desktop?.title) ?? titleText(parent.member.title) },
    linkKey: keyOf(session),
    machineId: member.machineId,
    origin,
    projectLabel: text(member.projectLabel),
    question: text(desktop?.turnSummary?.needsAction ?? desktop?.turnSummary?.detail),
    result: text(desktop?.lastTurnReport),
    spanMs,
    resume:
      harness === 'claude' || harness === 'codex'
        ? {
            kind: 'cli-resume',
            command: `${harness === 'claude' ? 'claude --resume' : 'codex resume'} ${quote(member.sourceSessionId)}`,
            cwd: desktop?.worktreePath ?? desktop?.cwd ?? member.checkoutPath,
          }
        : { kind: 'none', reason: 'CLI resume is not verified for this harness.' },
    // Recency and a historical completion are not evidence that a process is running now.
    running: null,
    sourceSessionId: member.sourceSessionId,
    startedAt,
    title: titleText(desktop?.title) ?? titleText(member.title),
  };
};

/** Only members of a cycle can anchor it. If none can, keep the nearest linked descendants visible. */
const episodeCycleRoots = (parents: ReadonlyMap<string, string>, canRoot: (key: string) => boolean): Set<string> => {
  const order = new Map(Array.from(parents.keys(), (key, index) => [key, index] as const));
  const seen = new Set<string>();
  const hidden = new Set<string>();
  const roots: string[] = [];
  for (const start of parents.keys()) {
    const path: string[] = [];
    let key: string | undefined = start;
    while (key !== undefined && !seen.has(key)) {
      seen.add(key);
      path.push(key);
      key = parents.get(key);
    }
    if (key === undefined) {
      continue;
    }
    const cycleStart = path.indexOf(key);
    const anchors = cycleStart < 0 ? [] : path.slice(cycleStart).filter(canRoot);
    if (anchors.length > 0) {
      // One anchor per cycle in evidence order, even when a child limit hides the next member.
      roots.push(anchors.reduce((first, next) => ((order.get(first) ?? 0) < (order.get(next) ?? 0) ? first : next)));
    } else if (cycleStart >= 0 || hidden.has(key)) {
      for (const child of path.reverse()) {
        if (canRoot(child)) {
          roots.push(child);
          break;
        }
        hidden.add(child);
      }
    }
  }
  return new Set(roots);
};

const episodesOf = (
  evidence: WorkThreadSessionEvidence,
  links: readonly WorkThreadLink[],
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
): { episodes: WorkThreadEpisode[]; omitted: boolean; delegatedKeys: ReadonlySet<string> } => {
  const linked = new Set(links.filter((link) => link.kind === 'session').map((link) => link.key));
  const sessions = new Map(evidence.sessions.map((session) => [keyOf(session), session]));
  const delegationParents = new Map<string, string>();
  for (const session of sessions.values()) {
    const parentKey = keyOf(session);
    if (session.harness !== 'claude' || !linked.has(parentKey)) {
      continue;
    }
    for (const delegated of session.member.delegatedSessions ?? []) {
      const childKey = sessionLinkKey({
        harness: delegated.harness,
        machineId: session.member.machineId,
        sessionId: delegated.sourceSessionId,
      });
      if (!delegationParents.has(childKey)) {
        delegationParents.set(childKey, parentKey);
      }
    }
  }
  const parents = new Map<string, string>();
  const episodes = new Map<string, WorkThreadEpisode>();
  let omitted = false;
  for (const [key, session] of sessions) {
    // Native lineage keeps its harness namespace; an attestation supplies only the cross-harness edge.
    const parentKey = parentKeyOf(session) ?? delegationParents.get(key);
    if (parentKey !== undefined) {
      parents.set(key, parentKey);
    }
    const episode = episodeOf(
      session,
      parentKey === undefined ? undefined : sessions.get(parentKey),
      delegationParents.has(key),
    );
    if (episode === null) {
      omitted = true;
    } else {
      episodes.set(episode.linkKey, episode);
    }
  }
  const children = new Map<string, WorkThreadEpisode[]>();
  for (const [key, episode] of episodes) {
    const parentKey = parents.get(key);
    if (parentKey !== undefined && parentKey !== key && episodes.has(parentKey)) {
      const siblings = children.get(parentKey) ?? [];
      if (siblings.length < WORK_THREAD_VIEW_BOUNDS.maxEpisodeChildren) {
        siblings.push(episode);
      } else {
        omitted = true;
      }
      children.set(parentKey, siblings);
    }
  }
  const canRoot = (key: string) => linked.has(key) && !delegationParents.has(key) && episodes.has(key);
  const roots = [...episodes.values()].filter(({ linkKey }) => {
    const parent = parents.get(linkKey);
    return canRoot(linkKey) && (parent === undefined || !episodes.has(parent));
  });
  const rendered = new Set<string>();
  const nest = (episode: WorkThreadEpisode): WorkThreadEpisode => {
    rendered.add(episode.linkKey);
    const direct = children.get(episode.linkKey) ?? [];
    return { ...episode, children: direct.filter((child) => !rendered.has(child.linkKey)).map(nest) };
  };
  const nested = roots.map(nest);
  let cycleRoots: Set<string> | undefined;
  for (const [key, episode] of episodes) {
    if (rendered.has(key) || !(linked.has(key) || delegationParents.has(key))) {
      continue;
    }
    omitted = true;
    cycleRoots ??= episodeCycleRoots(parents, canRoot);
    if (cycleRoots.has(key)) {
      nested.push(nest(episode));
    }
  }
  nested.sort(
    (left, right) => right.startedAt.localeCompare(left.startedAt) || left.linkKey.localeCompare(right.linkKey),
  );
  return {
    delegatedKeys: new Set(delegationParents.keys()),
    episodes: nested.slice(0, WORK_THREAD_VIEW_BOUNDS.maxEpisodes),
    omitted: omitted || nested.length > WORK_THREAD_VIEW_BOUNDS.maxEpisodes,
  };
};

type Observation = PullRequestObservation | JiraIssueObservation | CheckoutStatusObservation;
const observationKey = (observation: Observation): string => {
  if ('checkoutPath' in observation) {
    return `checkout:${observation.checkoutPath}`;
  }
  if ('key' in observation) {
    return `jira:${observation.key}`;
  }
  return `pr:${observation.host.toLowerCase()}/${observation.repository.toLowerCase()}#${observation.number}`;
};
const factOf = <Value extends Observation>(
  key: string,
  item: { readonly latest: Value; readonly latestObserved: Value | null } | undefined,
): WorkThreadFact<Value> => ({
  key,
  latest: item?.latest ?? null,
  latestSuccessful: item?.latest.outcome === 'observed' ? item.latest : (item?.latestObserved ?? null),
});

/** One assembled task: its row, before its reading, and what the detail and the source statuses read beside it. */
export interface WorkThreadRowRead {
  readonly episodes: readonly WorkThreadEpisode[];
  readonly evidence: WorkThreadSessionEvidence;
  readonly factEvents: readonly WorkThreadFactEvent[];
  readonly row: WorkThreadAssembledRow;
  readonly truncated: ReadonlySet<WorkThreadSourceStatus['source']>;
}

/** A fact's identity on one machine; the gathering half deduplicates its observation requests by it too. */
export const identityOf = (machineId: string, key: string): string => JSON.stringify([machineId, key]);
export const pullRequestIdentity = (
  value: Pick<PullRequestObservation, 'machineId' | 'host' | 'repository' | 'number'>,
) => identityOf(value.machineId, `pr:${value.host.toLowerCase()}/${value.repository.toLowerCase()}#${value.number}`);
/** The checkouts a task's evidence names, one per machine and path, with the linked sessions that ran in each. */
export const checkoutPathsOf = (evidence: WorkThreadSessionEvidence) => {
  const paths = [
    ...evidence.branchCheckouts.map((entry) => ({
      ...entry,
      dedicated: true,
      sessions: [] as { key: string; branch: string | null; activeAt: CanonicalInstant | null }[],
      via: 'branch-link' as const,
    })),
    ...evidence.sessions.flatMap((session) => {
      const checkoutPath = session.desktop?.worktreePath ?? session.desktop?.cwd ?? session.member.checkoutPath;
      return checkoutPath === null
        ? []
        : [
            {
              checkoutPath,
              dedicated: session.desktop?.worktreePath != null,
              key: keyOf(session),
              machineId: session.member.machineId,
              sessions: [
                {
                  key: keyOf(session),
                  branch: session.desktop === null ? session.member.branch : session.desktop.branch,
                  activeAt: sessionActivityAtOf(session),
                },
              ],
              via: 'session-checkout' as const,
            },
          ];
    }),
  ];
  const unique = new Map<string, (typeof paths)[number]>();
  for (const entry of paths) {
    const identity = identityOf(entry.machineId, entry.checkoutPath);
    const existing = unique.get(identity);
    if (existing === undefined) {
      unique.set(identity, entry);
    } else {
      unique.set(identity, { ...existing, sessions: [...existing.sessions, ...entry.sessions] });
    }
  }
  // The merge above gathers every linked session that ran in a checkout, however it was reached.
  return [...unique.values()].map((entry) => ({
    ...entry,
    lastSessionActivityAt: entry.sessions.reduce<CanonicalInstant | null>(
      (latest, { activeAt }) =>
        activeAt !== null && (latest === null || Date.parse(activeAt) > Date.parse(latest)) ? activeAt : latest,
      null,
    ),
  }));
};

const branchRef = (branch: string | null | undefined): string | null => {
  const ref = branch?.startsWith('refs/heads/') ? branch.slice('refs/heads/'.length) : branch;
  return ref == null || ref.length === 0 ? null : ref;
};

/** One task as gathered for its row: every record the assembly reads about it except the source facts. */
export interface WorkThreadRowScope {
  /** Tasks combined into this one (ADR 0080); their links are already merged into `links`. */
  readonly combinedThreads: readonly WorkThreadReference[];
  /** History of the task and its members, merged by `mergeWorkThreadEvents`. */
  readonly events: readonly WorkThreadEvent[];
  /** Linked session evidence, read for the task's active links. */
  readonly evidence: WorkThreadSessionEvidence;
  /** Active and detached links, members' links merged by `mergeWorkThreadLinks`. */
  readonly links: readonly WorkThreadLink[];
  /** The list's stored last activity of the task; absent on the detail, which derives it from the records. */
  readonly storedActivity?: CanonicalInstant | undefined;
  readonly thread: WorkThread;
}

/** The members combined into a page of kept tasks (ADR 0080), with their own links and events. */
export interface WorkThreadCombinedMembers {
  readonly eventsByThread: ReadonlyMap<string, readonly WorkThreadEvent[]>;
  /** Kept task of each combined member. */
  readonly keptOf: ReadonlyMap<string, WorkThreadReference>;
  readonly linksByThread: ReadonlyMap<string, readonly WorkThreadLink[]>;
  readonly membersOf: ReadonlyMap<string, readonly WorkThreadReference[]>;
  /** Members' history entries that no longer decode: counted, never served. */
  readonly skippedEvents: number;
}

/**
 * One active link per key across a kept task and its members; its own copy wins. Members' links read
 * as the kept task's; commands resolve a link id back to the task that holds it.
 */
export const mergeWorkThreadLinks = (
  keptId: string,
  own: readonly WorkThreadLink[],
  members: readonly WorkThreadReference[],
  combined: Pick<WorkThreadCombinedMembers, 'linksByThread'>,
): WorkThreadLink[] => {
  const all = [
    ...own,
    ...members.flatMap((member) =>
      (combined.linksByThread.get(member.threadId) ?? []).map((link) => ({ ...link, threadId: keptId })),
    ),
  ];
  const seen = new Set<string>();
  return all.filter((link) => {
    if (link.detachedAt !== null) {
      return true;
    }
    const identity = `${link.kind} ${link.kind === 'pull-request' ? link.key.toLowerCase() : link.key}`;
    if (seen.has(identity)) {
      return false;
    }
    seen.add(identity);
    return true;
  });
};

/** The history of a kept task and its members, oldest first, within the per-task bound. */
export const mergeWorkThreadEvents = (
  own: readonly WorkThreadEvent[],
  members: readonly WorkThreadReference[],
  combined: Pick<WorkThreadCombinedMembers, 'eventsByThread'>,
): WorkThreadEvent[] =>
  [...own, ...members.flatMap((member) => combined.eventsByThread.get(member.threadId) ?? [])]
    .sort((left, right) => left.at.localeCompare(right.at) || left.eventId.localeCompare(right.eventId))
    .slice(-WORK_THREAD_BOUNDS.maxEventsPerThread);

/** The latest source observations a page of tasks reads, keyed as the assembly looks them up (`workThreadRowFacts`). */
export interface WorkThreadRowFacts {
  readonly checkouts: ReadonlyMap<string, LatestCheckoutStatusObservations['items'][number]>;
  readonly jiraIssues: ReadonlyMap<string, LatestJiraIssueObservations['items'][number]>;
  readonly nativeRequests: WorkThreadNativeRequestsRead;
  readonly pullRequests: ReadonlyMap<string, LatestPullRequestObservations['items'][number]>;
  readonly truncated: ReadonlySet<WorkThreadSourceStatus['source']>;
}

/** The source records a page of tasks read: the store's latest observations, as its queries return them. */
export interface WorkThreadFactRecords {
  readonly checkouts: LatestCheckoutStatusObservations['items'];
  readonly jiraIssues: LatestJiraIssueObservations['items'];
  readonly nativeRequests: WorkThreadNativeRequestsRead;
  readonly pullRequests: LatestPullRequestObservations['items'];
  /** Sources whose read skipped or bounded some observations. */
  readonly truncated: ReadonlySet<WorkThreadSourceStatus['source']>;
}

/** Keys the latest observations by machine and source identity, as the row assembly looks them up. */
export const workThreadRowFacts = (records: WorkThreadFactRecords): WorkThreadRowFacts => ({
  nativeRequests: records.nativeRequests,
  pullRequests: new Map(records.pullRequests.map((item) => [pullRequestIdentity(item.latest), item])),
  jiraIssues: new Map(records.jiraIssues.map((item) => [identityOf(item.latest.machineId, item.latest.key), item])),
  checkouts: new Map(
    records.checkouts.map((item) => [identityOf(item.latest.machineId, item.latest.checkoutPath), item]),
  ),
  truncated: records.truncated,
});

const MERGEABLE = { MERGEABLE: 'mergeable', CONFLICTING: 'conflicting', UNKNOWN: 'unknown' } as const;

/** GitHub closes a pull request as it merges it; that closure is the merge, not a milestone of its own. */
const MERGE_CLOSURE_WINDOW_MS = 60_000;
const HISTORY_FACT_KINDS = {
  'ready-for-review': 'pull-request-ready',
  'converted-to-draft': 'pull-request-draft',
  approved: 'pull-request-approved',
  'changes-requested': 'pull-request-changes-requested',
  closed: 'pull-request-closed',
  reopened: 'pull-request-reopened',
} as const satisfies Record<PullRequestMilestoneKind, WorkThreadFactEvent['kind']>;

const factEventsOf = (pullRequests: WorkThreadMarkers['pullRequests']): WorkThreadFactEvent[] => {
  const distinct = new Map<string, WorkThreadFactEvent>();
  for (const marker of pullRequests) {
    const successful = marker.latestSuccessful;
    if (successful === null) {
      continue;
    }
    const openedAt = normalizeIsoTimestamp(successful.createdAt);
    const mergedAt = normalizeIsoTimestamp(successful.mergedAt);
    const closedAt = normalizeIsoTimestamp(successful.closedAt);
    const add = (kind: WorkThreadFactEvent['kind'], at: CanonicalInstant | null, actor: string | null = null) => {
      if (at === null) {
        return;
      }
      const identity = JSON.stringify([pullRequestIdentity(successful), kind, at, actor]);
      if (!distinct.has(identity)) {
        distinct.set(identity, {
          actor,
          at,
          key: marker.key,
          kind,
          label: `PR #${successful.number}`,
          title: titleText(successful.title),
        });
      }
    };
    add('pull-request-opened', openedAt);
    add('pull-request-merged', mergedAt);
    const history = successful.history ?? null;
    if (history === null) {
      // Without a read history, the latest closure is the only one known.
      if (mergedAt === null && successful.state !== 'MERGED') {
        add('pull-request-closed', closedAt);
      }
      continue;
    }
    for (const item of history.items) {
      const mergeClosure =
        item.kind === 'closed' &&
        mergedAt !== null &&
        Math.abs(Date.parse(item.at) - Date.parse(mergedAt)) <= MERGE_CLOSURE_WINDOW_MS;
      if (!mergeClosure) {
        add(HISTORY_FACT_KINDS[item.kind], item.at, item.actor);
      }
    }
  }
  return [...distinct.values()]
    .sort(
      (left, right) =>
        left.at.localeCompare(right.at) || left.key.localeCompare(right.key) || left.kind.localeCompare(right.kind),
    )
    .slice(-WORK_THREAD_VIEW_BOUNDS.maxFactEvents);
};

const FOLLOW_STATE_LABELS = { following: 'Following', waiting: 'Waiting', done: 'Follow-up ended' } as const;
const compareMarks = (left: WorkThreadMark, right: WorkThreadMark): number =>
  left.at.localeCompare(right.at) ||
  left.kind.localeCompare(right.kind) ||
  (left.label ?? '').localeCompare(right.label ?? '') ||
  (left.harness ?? '').localeCompare(right.harness ?? '');

const timelineMarksOf = (
  episodes: readonly WorkThreadEpisode[],
  factEvents: readonly WorkThreadFactEvent[],
  events: readonly WorkThreadEvent[],
  now: CanonicalInstant,
): WorkThreadMark[] => {
  const start = Date.parse(now) - (WORK_THREAD_VIEW_BOUNDS.maxTimelineDays + 1) * DAY_MS;
  const recent = (marks: WorkThreadMark[]) =>
    marks
      .filter(({ at }) => Date.parse(at) >= start && Date.parse(at) <= Date.parse(now))
      .sort((left, right) => compareMarks(right, left));
  // Filled in this order, newest first within each: the source's milestones (fewer than the bound),
  // then the sessions, then the operator's follow-up changes, which can be many.
  const ranked = [
    ...recent(
      factEvents.map((event) => ({
        at: event.at,
        fact: event.kind,
        harness: null,
        kind: 'event' as const,
        label: workThreadFactEventLabel(event),
        source: { key: event.key, label: event.label },
      })),
    ),
    ...recent(
      episodes.map((episode) => ({
        at: episode.startedAt,
        fact: null,
        harness: episode.harness,
        kind: 'session' as const,
        label: episode.title ?? `Session ${episode.sourceSessionId}`,
        source: null,
      })),
    ),
    ...recent(
      events.flatMap((event) =>
        event.kind === 'follow-state' && event.toState !== null
          ? [
              {
                at: event.at,
                fact: null,
                harness: null,
                kind: 'event' as const,
                label: FOLLOW_STATE_LABELS[event.toState],
                source: null,
              },
            ]
          : [],
      ),
    ),
  ];
  return ranked.slice(0, WORK_THREAD_VIEW_BOUNDS.maxMarksPerRow).sort(compareMarks);
};

const readRow = (
  { thread, links, evidence, combinedThreads, events, storedActivity }: WorkThreadRowScope,
  factsRead: WorkThreadRowFacts,
  now: CanonicalInstant,
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
): WorkThreadRowRead => {
  const active = links.filter((link) => link.detachedAt === null);
  // Sessions read through the task's branch count as linked; the row still lists stored links only.
  const sessionLinks = [...active, ...evidence.branchSessionLinks];
  const { episodes: rawEpisodes, omitted, delegatedKeys } = episodesOf(evidence, sessionLinks);
  const nativeSessions = evidence.sessions.map((session) => factsRead.nativeRequests.get(keyOf(session)));
  const allRequests = [
    ...new Map(
      nativeSessions.flatMap((item) => item?.requests ?? []).map((request) => [request.key, request]),
    ).values(),
  ].sort(
    (left, right) =>
      Number(right.state === 'open' || right.state === 'uncertain') -
        Number(left.state === 'open' || left.state === 'uncertain') ||
      (right.askedAt ?? '').localeCompare(left.askedAt ?? '') ||
      left.key.localeCompare(right.key),
  );
  const nativeRequests = allRequests.slice(0, WORK_THREAD_VIEW_BOUNDS.maxNativeRequests);
  const nativeRequestCoverage =
    evidence.truncated ||
    omitted ||
    allRequests.length > nativeRequests.length ||
    nativeSessions.some(
      (item) =>
        item === undefined ||
        item.partial ||
        item.observedAt === null ||
        Date.parse(now) - Date.parse(item.observedAt) > 7 * DAY_MS,
    )
      ? 'partial'
      : 'complete';
  const addRequests = (episode: WorkThreadEpisode): WorkThreadEpisode => ({
    ...episode,
    nativeRequests: nativeRequests.filter((request) => request.sessionKey === episode.linkKey),
    question:
      nativeRequests
        .filter(
          (request) =>
            request.sessionKey === episode.linkKey && (request.state === 'open' || request.state === 'uncertain'),
        )
        .map((request) => request.text)
        .join(' · ')
        .slice(0, WORK_THREAD_VIEW_BOUNDS.maxEpisodeText) || null,
    children: episode.children.map(addRequests),
  });
  const episodes = rawEpisodes.map(addRequests);
  const truncated = new Set(factsRead.truncated);
  if (evidence.truncated || omitted) {
    truncated.add('sessions');
  }
  const pullRequests: WorkThreadMarkers['pullRequests'][number][] = [];
  const jiraIssues: WorkThreadMarkers['jiraIssues'][number][] = [];
  for (const link of active) {
    const parsed = parseWorkThreadLinkKey(link.kind, link.key);
    if (parsed?.kind === 'pull-request') {
      const fact = factOf(
        link.key,
        factsRead.pullRequests.get(pullRequestIdentity({ ...parsed, machineId: thread.machineId })),
      );
      const successful = fact.latestSuccessful;
      const mergeable = successful?.mergeable;
      pullRequests.push({
        ...fact,
        mergeable: mergeable == null ? null : MERGEABLE[mergeable],
        mergeStateStatus: successful?.mergeStateStatus ?? null,
        role: successful?.discoveryRole ?? null,
      });
    } else if (parsed?.kind === 'jira-issue') {
      // The legacy Jira store has one default CLI authority and cannot prove an arbitrary site.
      if (parsed.site === 'default') {
        jiraIssues.push(factOf(link.key, factsRead.jiraIssues.get(identityOf(thread.machineId, parsed.key))));
      } else {
        jiraIssues.push(factOf<JiraIssueObservation>(link.key, undefined));
        truncated.add('jira');
      }
    }
  }
  for (const marker of pullRequests) {
    for (const key of jiraKeysInBranch(marker.latestSuccessful?.headRef ?? '')) {
      const linkKey = jiraIssueLinkKey({ site: 'default', key });
      if (
        !(
          jiraIssues.some((issue) => issue.key === linkKey) ||
          links.some((link) => link.key === linkKey && link.detachedAt !== null)
        )
      ) {
        jiraIssues.push(factOf(linkKey, factsRead.jiraIssues.get(identityOf(thread.machineId, key))));
      }
    }
  }
  const checkoutPaths = checkoutPathsOf(evidence);
  if (checkoutPaths.length > WORK_THREAD_BOUNDS.maxLinksPerThread) {
    truncated.add('checkouts');
  }
  const headRefs = new Set(
    pullRequests.flatMap((pullRequest) => {
      const head = branchRef(pullRequest.latestSuccessful?.headRef);
      return head === null ? [] : [head];
    }),
  );
  const local = checkoutPaths
    .slice(0, WORK_THREAD_BOUNDS.maxLinksPerThread)
    .flatMap<WorkThreadMarkers['local'][number]>((checkout) => {
      const observation = factsRead.checkouts.get(identityOf(checkout.machineId, checkout.checkoutPath));
      const marker = (linkKey: string): WorkThreadMarkers['local'][number] => ({
        ...factOf(linkKey, observation),
        checkoutPath: checkout.checkoutPath.length === 0 ? null : checkout.checkoutPath,
        lastSessionActivityAt: checkout.lastSessionActivityAt,
        via: checkout.via,
      });
      if (checkout.via === 'branch-link') {
        return [marker(checkout.key)];
      }
      const successful = observation?.latest.outcome === 'observed' ? observation.latest : observation?.latestObserved;
      const branch = branchRef(successful?.branch);
      if (branch === null) {
        if (
          checkout.dedicated &&
          checkout.sessions.some(
            (session) => pullRequests.length === 0 || headRefs.has(branchRef(session.branch) ?? ''),
          )
        ) {
          return [marker(checkout.key)];
        }
        return [];
      }
      if (pullRequests.length > 0 && !headRefs.has(branch)) {
        return [];
      }
      const key =
        pullRequests.length > 0
          ? checkout.key
          : (checkout.sessions.find((session) => branchRef(session.branch) === branch)?.key ?? null);
      return key === null ? [] : [marker(key)];
    });
  const sessions = [...new Map(evidence.sessions.map((session) => [keyOf(session), session])).values()];
  const linkedSessionKeys = new Set(sessionLinks.filter((link) => link.kind === 'session').map((link) => link.key));
  const firstActivityAt = [
    thread.createdAt,
    ...sessions.flatMap((session) => {
      const startedAt = session.desktop?.createdAt ?? normalizeIsoTimestamp(session.member.startedAt);
      return linkedSessionKeys.has(keyOf(session)) && startedAt !== null ? [startedAt] : [];
    }),
    ...pullRequests.flatMap((marker) => {
      const createdAt = normalizeIsoTimestamp(marker.latestSuccessful?.createdAt);
      return createdAt === null ? [] : [createdAt];
    }),
  ].reduce((earliest, candidate) => (Date.parse(candidate) < Date.parse(earliest) ? candidate : earliest));
  const factEvents = factEventsOf(pullRequests);
  const facts = [...pullRequests, ...jiraIssues, ...local];
  const factDates = new Map<string, CanonicalInstant>();
  for (const marker of facts) {
    const observation = marker.latestSuccessful;
    if (observation === null) {
      continue;
    }
    let instants: readonly (CanonicalInstant | null)[];
    if ('checkoutPath' in observation) {
      instants = [
        observation.lastCommitAt,
        factsRead.checkouts.get(identityOf(observation.machineId, observation.checkoutPath))?.countsChangedAt ?? null,
      ];
    } else if ('key' in observation) {
      instants = [observation.updatedAt];
    } else {
      instants = [
        observation.updatedAt,
        observation.mergedAt,
        observation.createdAt ?? null,
        observation.closedAt ?? null,
      ];
    }
    const at = instants
      .filter((instant): instant is CanonicalInstant => instant !== null)
      .sort()
      .at(-1);
    if (at !== undefined) {
      factDates.set(JSON.stringify([observation.machineId, observationKey(observation)]), at);
    }
  }
  const sessionDates = sessions.flatMap((session) => {
    const activeAt = sessionActivityAtOf(session);
    return activeAt === null ? [] : [activeAt];
  });
  const dates = [
    ...factDates.values(),
    ...sessionDates,
    ...nativeRequests.flatMap((request) =>
      [request.askedAt, request.answeredAt].filter((at): at is CanonicalInstant => at !== null),
    ),
  ];
  const after = thread.doneAt === null ? [] : dates.filter((at) => Date.parse(at) > Date.parse(thread.doneAt ?? at));
  const marks = timelineMarksOf(episodes, factEvents, events, now);
  const latest = (instants: readonly CanonicalInstant[]): CanonicalInstant =>
    instants.reduce((a, b) => (Date.parse(a) > Date.parse(b) ? a : b));
  return {
    episodes,
    evidence,
    factEvents,
    truncated,
    row: {
      nativeRequests,
      nativeRequestCoverage,
      afterDone: after.length === 0 ? null : { count: after.length, latestAt: latest(after) },
      combinedThreads,
      firstActivityAt,
      lastActivityAt:
        storedActivity ??
        latest([
          ...dates,
          ...events
            .filter(
              (event) =>
                ['follow-state', 'note', 'renamed', 'wait-satisfied'].includes(event.kind) ||
                (event.kind === 'created' && ['user', 'session'].includes(thread.origin)) ||
                (['link-added', 'link-detached'].includes(event.kind) &&
                  links.some((link) => link.key === event.linkKey && link.provenance === 'user')),
            )
            .map((event) => event.at),
          ...(dates.length === 0 ? [thread.createdAt] : []),
        ]),
      links: active,
      markers: { pullRequests, jiraIssues, local },
      marks,
      // Neither stored session family carries native lifecycle evidence; recency is not a running state.
      runningSessions: 0,
      ...workThreadSessionTallyOf({ delegatedKeys, episodes, evidence, links: sessionLinks, omitted }),
      thread,
    },
  };
};

const SOURCE_IDS = { checkouts: 'checkouts.status', github: 'github.pull-requests', jira: 'jira.issues' } as const;
const sourcesOf = (
  runs: readonly WorkFactRunState[],
  reads: readonly WorkThreadRowRead[],
  machineId: string,
  runRowsSkipped: number,
): WorkThreadSourceStatus[] => {
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
  const sources = (Object.keys(SOURCE_IDS) as (keyof typeof SOURCE_IDS)[]).map((source): WorkThreadSourceStatus => {
    const run = runs.find(
      (candidate) => candidate.machineId === machineId && candidate.sourceId === SOURCE_IDS[source],
    );
    if (run === undefined) {
      const state = runRowsSkipped ? 'unavailable' : 'never-run';
      return {
        source,
        state: reads.some((read) => read.truncated.has(source)) ? 'truncated' : state,
        lastRunAt: null,
        message: runRowsSkipped ? 'Some source run records could not be read.' : null,
      };
    }
    const observations = reads.flatMap<Observation | null>(({ row }) => {
      if (source === 'github') {
        return row.markers.pullRequests.map((item) => item.latest);
      }
      if (source === 'jira') {
        return row.markers.jiraIssues.map((item) => item.latest);
      }
      return row.markers.local.map((item) => item.latest);
    });
    let state: WorkThreadSourceStatus['state'] = 'ok';
    if (run.disabled) {
      state = 'disabled';
    } else if (run.failed > 0) {
      state =
        run.outcomeCode === 'unauthenticated' || observations.some((item) => item?.outcome === 'unauthenticated')
          ? 'unauthenticated'
          : 'failed';
    } else if (reads.some((read) => read.truncated.has(source))) {
      state = 'truncated';
    }
    return { source, state, lastRunAt: run.ranAt, message: run.message };
  });
  const evidence = reads.find((read) => read.evidence.revision !== null)?.evidence;
  const desktopObservedAt =
    reads
      .flatMap((read) => read.evidence.sessions.flatMap((session) => session.desktop?.observedAt ?? []))
      .toSorted()
      .at(-1) ?? null;
  let sessionState: WorkThreadSourceStatus['state'] =
    evidence === undefined && desktopObservedAt === null ? 'never-run' : 'ok';
  if (reads.some((read) => read.truncated.has('sessions'))) {
    sessionState = 'truncated';
  }
  const sessionMessages: string[] = [];
  if (reads.some((read) => read.truncated.has('sessions'))) {
    sessionMessages.push('Some linked session evidence was unavailable or exceeded the read bounds.');
  }
  if (reads.some((read) => read.evidence.sessions.length > 0)) {
    sessionMessages.push('Running state is unknown for the linked sessions.');
  }
  sources.push({
    source: 'sessions',
    state: sessionState,
    lastRunAt: evidence?.generatedAt ?? desktopObservedAt,
    message: sessionMessages.length > 0 ? sessionMessages.join(' ') : null,
  });
  return sources;
};

/** The run states the fact producers recorded (`queryWorkFactRunStates`). */
export type WorkThreadRunStates = WorkFactRunStates;

/** Each gathered task assembled into its row, against one `now`. */
export const assembleWorkThreadRows = (
  scopes: readonly WorkThreadRowScope[],
  facts: WorkThreadRowFacts,
  now: CanonicalInstant,
): WorkThreadRowRead[] => scopes.map((scope) => readRow(scope, facts, now));

/**
 * What the source statuses of a read are measured against: the page's assembled rows, or, for a page
 * without rows, the machine's session evidence, which still says whether a served revision exists.
 */
export type WorkThreadSourcesScope =
  | { readonly kind: 'rows'; readonly reads: readonly WorkThreadRowRead[] }
  | { readonly kind: 'empty-page'; readonly evidence: WorkThreadSessionEvidence };

/** The status of every source a read depends on, for the machine the read is about. */
export const assembleWorkThreadSources = (
  runStates: WorkThreadRunStates,
  scope: WorkThreadSourcesScope,
  machineId: string,
): WorkThreadSourceStatus[] => {
  if (scope.kind === 'rows') {
    return sourcesOf(runStates.runs, scope.reads, machineId, runStates.skipped);
  }
  const { evidence } = scope;
  return sourcesOf(runStates.runs, [], machineId, runStates.skipped).map(
    (source): WorkThreadSourceStatus =>
      source.source === 'sessions'
        ? { ...source, state: evidence.revision === null ? 'never-run' : 'ok', lastRunAt: evidence.generatedAt }
        : source,
  );
};

/** A row served with its reading, from the sources and the `generatedAt` of the page it is read in. */
const served = (row: WorkThreadAssembledRow, sources: readonly WorkThreadSourceStatus[], now: CanonicalInstant) => ({
  ...row,
  reading: readWorkThread(row, sources, now),
});

/**
 * A page of rows, in this order: the rows assembled without their reading (the scope's reads), the
 * page's source statuses from those rows, then each row's reading from those sources and `generatedAt`.
 * The sources never read a reading; the reading is computed per read and never stored.
 */
export const assembleWorkThreadPage = (
  runStates: WorkThreadRunStates,
  scope: WorkThreadSourcesScope,
  machineId: string,
  generatedAt: CanonicalInstant,
): { readonly rows: WorkThreadRow[]; readonly sources: WorkThreadSourceStatus[] } => {
  const sources = assembleWorkThreadSources(runStates, scope, machineId);
  const rows = scope.kind === 'rows' ? scope.reads.map(({ row }) => served(row, sources, generatedAt)) : [];
  return { rows, sources };
};

export interface WorkThreadDetailRecords {
  /** The kept task this one was combined into (ADR 0080); a member reads alone. */
  readonly combinedInto: WorkThreadReference | null;
  readonly facts: WorkThreadRowFacts;
  readonly runStates: WorkThreadRunStates;
  readonly scope: WorkThreadRowScope;
  /** History entries of the task and its members that no longer decode: counted, never served. */
  readonly skippedEvents: number;
}

const DETACHED_LINK_SOURCES = {
  branch: 'checkouts',
  'jira-issue': 'jira',
  'pull-request': 'github',
  session: 'sessions',
} as const satisfies Record<WorkThreadLink['kind'], WorkThreadSourceStatus['source']>;

/** One task's detail: its row, read from its adjusted sources, episodes, history and the newest detached links. */
export const assembleWorkThreadDetail = (
  records: WorkThreadDetailRecords,
  now: CanonicalInstant,
): WorkThreadDetailDataset => {
  const { scope } = records;
  const read = readRow(scope, records.facts, now);
  const detachedLinks = scope.links
    .filter((link) => link.detachedAt !== null)
    .sort(
      (left, right) =>
        (right.detachedAt ?? '').localeCompare(left.detachedAt ?? '') || right.linkId.localeCompare(left.linkId),
    );
  const omittedDetachedSources = new Set(
    detachedLinks.slice(WORK_THREAD_BOUNDS.maxLinksPerThread).map((link) => DETACHED_LINK_SOURCES[link.kind]),
  );
  const sources = assembleWorkThreadSources(
    records.runStates,
    { kind: 'rows', reads: [read] },
    scope.thread.machineId,
  ).map((source) =>
    omittedDetachedSources.has(source.source)
      ? {
          ...source,
          state: source.state === 'ok' ? ('truncated' as const) : source.state,
          message: [source.message, 'Older detached links are omitted from this history.'].filter(Boolean).join(' '),
        }
      : source,
  );
  return {
    combinedInto: records.combinedInto,
    detachedLinks: detachedLinks.slice(0, WORK_THREAD_BOUNDS.maxLinksPerThread),
    episodes: read.episodes,
    events: scope.events,
    factEvents: read.factEvents,
    generatedAt: now,
    row: served(read.row, sources, now),
    skippedEvents: records.skippedEvents,
    sources,
  };
};
