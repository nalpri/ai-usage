import type { CanonicalInstant } from './canonical-instant';
import { type ApiPriceMeasurement, combineApiPriceMeasurements } from './provenance';
import type { CheckoutStatusObservation, JiraIssueObservation, PullRequestObservation } from './work-attention';
import type { WorkThread, WorkThreadEvent, WorkThreadLink } from './work-thread';
// Type-only: the reading is interpreted in the situation module, which reads the assembled row from here.
import type { WorkThreadReading } from './work-thread-situation';

/**
 * The read model of the Work view (plan 123): what the reader assembles for one Work thread from
 * the thread store, the fact stores and the served sessions, and what the browser renders. Facts
 * are carried as observations with their own dates and outcomes; the view never turns a missing
 * or failed read into "nothing to do".
 */

export const WORK_THREAD_VIEW_BOUNDS = {
  /** Milestone, session and follow-up marks per row, in that priority, for the scrolling timeline. */
  maxMarksPerRow: 240,
  /** How far back the timeline reaches, whatever the tasks' first activity. */
  maxTimelineDays: 366,
  maxNativeRequests: 64,
  maxEpisodes: 100,
  maxEpisodeChildren: 20,
  maxEpisodeText: 1000,
  /**
   * Pull request openings, merges and history milestones across the task's linked pull requests.
   * Below `maxMarksPerRow`, so the timeline always keeps them and still has room for sessions.
   */
  maxFactEvents: 192,
  maxPageSize: 100,
  defaultPageSize: 50,
  maxSearch: 200,
  maxProjects: 200,
  /** Assigned Jira issues awaiting the operator's choice, shown at once above the tasks. */
  maxJiraIntake: 100,
  /** Ticket groups proposed for combination at once. */
  maxCombineSuggestions: 50,
  /** Participants and blockers one suggestion previews; a larger group is reported, not listed. */
  maxCombineParticipants: 16,
  maxCombineBlockers: 12,
} as const;

export const WORK_THREAD_TABS = ['open', 'done'] as const;
/** `open` lists Following and Waiting threads; `done` lists the operator's ended follow-ups. */
export type WorkThreadTab = (typeof WORK_THREAD_TABS)[number];

export interface WorkThreadListQuery {
  readonly cursor: string | null;
  readonly limit: number;
  readonly project: string | null;
  /** Matched against the title, linked keys (PR number, Jira key, branch) and linked session titles. */
  readonly search: string | null;
  readonly tab: WorkThreadTab;
}

/** How a source answered on its latest run, from `work_fact_run_state`; never inferred from emptiness. */
export const WORK_THREAD_SOURCE_STATES = [
  'ok',
  'never-run',
  'disabled',
  'unavailable',
  'unauthenticated',
  'failed',
  'truncated',
] as const;
export type WorkThreadSourceState = (typeof WORK_THREAD_SOURCE_STATES)[number];

export interface WorkThreadSourceStatus {
  readonly lastRunAt: CanonicalInstant | null;
  readonly message: string | null;
  readonly source: 'checkouts' | 'github' | 'jira' | 'sessions';
  readonly state: WorkThreadSourceState;
}

/** A dated fact with the latest attempt beside the latest success, as the fact store keeps them. */
export interface WorkThreadFact<Observation> {
  readonly key: string;
  readonly latest: Observation | null;
  readonly latestSuccessful: Observation | null;
}

export interface WorkThreadLocalMarker extends WorkThreadFact<CheckoutStatusObservation> {
  /**
   * The checkout the marker stands for, as the branch link or the session named it; known even
   * when no observation exists. `null` when no path is known (the stored path is empty, or the
   * browser added the marker for a linked branch that no checkout on this machine is known to hold).
   */
  readonly checkoutPath: string | null;
  /**
   * Latest activity among the thread's linked sessions that ran in this checkout (same machine,
   * same path); `null` when none of them did. Says nothing about sessions outside the thread.
   */
  readonly lastSessionActivityAt: CanonicalInstant | null;
  /** The branch link or linked session the checkout was reached through. */
  readonly via: 'branch-link' | 'session-checkout';
}

/** Why a discovered pull request concerns the operator; `null` when it came through a link. */
export type WorkThreadPullRequestRole = 'author' | 'review-requested' | 'team-review-requested' | null;

export interface WorkThreadPullRequestMarker extends WorkThreadFact<PullRequestObservation> {
  /** Mergeability as GitHub reported it; `null` when unknown. Behind the base is not a conflict. */
  readonly mergeable: 'mergeable' | 'conflicting' | 'unknown' | null;
  readonly mergeStateStatus: string | null;
  readonly role: WorkThreadPullRequestRole;
}

export interface WorkThreadMarkers {
  readonly jiraIssues: readonly WorkThreadFact<JiraIssueObservation>[];
  readonly local: readonly WorkThreadLocalMarker[];
  readonly pullRequests: readonly WorkThreadPullRequestMarker[];
}

/** One dated point of the timeline. Placement only: not proportional to any duration. */
export interface WorkThreadMark {
  readonly at: CanonicalInstant;
  /** The source milestone an event mark stands for, so the lane draws it without reading its label. */
  readonly fact: WorkThreadFactEventKind | null;
  readonly harness: string | null;
  readonly kind: 'session' | 'event';
  /** What the mark stands for (a session title, "PR #12 opened"), for its accessible name and detail. */
  readonly label: string | null;
  /** The linked source a milestone comes from ("PR #12"), so the lane draws one track per pull request. */
  readonly source: { readonly key: string; readonly label: string } | null;
}

/** One native question. Presentation acknowledgements and unrelated messages are never answers. */
export interface WorkThreadNativeRequest {
  readonly answeredAt: CanonicalInstant | null;
  readonly askedAt: CanonicalInstant | null;
  readonly callId: string | null;
  readonly detail: string;
  readonly evidence: 'codex-request-user-input' | 'codex-request-user-input-async' | 'claude-desktop-declaration';
  readonly harness: string;
  readonly key: string;
  readonly machineId: string;
  readonly observedAt: CanonicalInstant;
  readonly questionId: string | null;
  readonly sessionKey: string;
  readonly sourceSessionId: string;
  readonly state: 'open' | 'answered' | 'uncertain' | 'withdrawn';
  readonly text: string;
}

/** One session's usage as its served row carries it; the evidence holds `null` when the row has none to read. */
export interface WorkThreadSessionVolume {
  /** The row's canonical API-value measurement (ADR 0018), as `usageRowApiPriceMeasurement` gives it. */
  readonly apiValue: ApiPriceMeasurement;
  /** The harness recorded the session's counters only in part. */
  readonly partial: boolean;
  /**
   * The row has the shape of a Codex fork whose usage its root owns, as `codexForkUsageOwnedByRoot`
   * (`usage-row.ts`) tells it. Only a candidate: the assembly confirms it against a measured campaign root
   * in the same task.
   */
  readonly rootOwnedCandidate: boolean;
  /** The harness recorded no usage counters for the session: its zeros are not a measured zero. */
  readonly usageUnavailable: boolean;
}

/** The usage of the sessions a task counts, as one canonical API value with its coverage. */
export interface WorkThreadVolume {
  /** Canonical API-value aggregate of the measured sessions (ADR 0018). */
  readonly apiValue: ApiPriceMeasurement;
  /**
   * `partial` when any session of the task is unmeasured, unread, bounded out or partial. Separate from
   * `apiValue.state`, which says that some measured tokens have no published price.
   */
  readonly coverage: 'complete' | 'partial';
  /**
   * The read did not reach every session of the task: its evidence was bounded, a linked session could not be
   * read, or a campaign has members the read did not reach. One of the causes of `coverage: 'partial'`.
   */
  readonly incomplete: boolean;
  /** Sessions whose served row carried usage counters. */
  readonly measuredSessions: number;
  /** Measured sessions whose harness recorded the counters only in part: counted, and a lower bound. */
  readonly partialSessions: number;
  /** Codex forks whose usage is already counted in their measured root in this task. */
  readonly rootOwnedSessions: number;
  /** Counted sessions with no usage: no served row, usage unavailable, unreadable values. */
  readonly unmeasuredSessions: number;
}

/** Pricing gaps are independent of whether all session counters were observed. */
export const workThreadVolumeCoverage = (
  counts: Pick<WorkThreadVolume, 'incomplete' | 'partialSessions' | 'unmeasuredSessions'>,
): WorkThreadVolume['coverage'] => {
  if (counts.incomplete || counts.unmeasuredSessions > 0 || counts.partialSessions > 0) {
    return 'partial';
  }
  return 'complete';
};

/**
 * Sums the sessions a task counts. A session without a readable volume, or whose usage is unavailable,
 * is unmeasured and adds nothing; a root-owned Codex fork adds nothing and lowers nothing when its root
 * is measured in the same task, since its usage is in the root's. Unknown is never summed as zero.
 */
export const workThreadVolumeOf = (input: {
  /** The evidence was bounded, a session could not be read, or a campaign has members the read did not reach. */
  readonly incomplete: boolean;
  readonly sessions: readonly {
    /** Set by the assembly: the candidate's campaign root is a measured session of this task. */
    readonly rootMeasuredInTask: boolean;
    readonly volume: WorkThreadSessionVolume | null;
  }[];
}): WorkThreadVolume => {
  const measured: ApiPriceMeasurement[] = [];
  let partialSessions = 0;
  let rootOwnedSessions = 0;
  let unmeasuredSessions = 0;
  for (const { volume, rootMeasuredInTask } of input.sessions) {
    if (volume?.rootOwnedCandidate && rootMeasuredInTask) {
      rootOwnedSessions++;
    } else if (volume === null || volume.usageUnavailable) {
      unmeasuredSessions++;
    } else {
      measured.push(volume.apiValue);
      partialSessions += volume.partial ? 1 : 0;
    }
  }
  return {
    apiValue: combineApiPriceMeasurements(measured),
    coverage: workThreadVolumeCoverage({ incomplete: input.incomplete, partialSessions, unmeasuredSessions }),
    incomplete: input.incomplete,
    measuredSessions: measured.length,
    partialSessions,
    rootOwnedSessions,
    unmeasuredSessions,
  };
};

/**
 * A row as the reader assembles it from records, before its reading: what `readWorkThread`
 * interprets, and what the page's source statuses are computed from.
 */
export interface WorkThreadAssembledRow {
  /** Facts newer than `doneAt` on a Done thread: shown, never reopening it silently (plan 123 decision 3). */
  readonly afterDone: { readonly count: number; readonly latestAt: CanonicalInstant } | null;
  /** Tasks combined into this one (ADR 0080); their links and history read as this task's. */
  readonly combinedThreads: readonly WorkThreadReference[];
  /**
   * Sessions those linked sessions delegated (subagents, automated reviews), nested under their
   * parent and counted apart: they are part of the work, not more work to follow.
   */
  readonly delegatedSessionCount: number;
  /**
   * The earliest dated evidence of the work: the thread's creation, its linked sessions' starts and
   * its linked pull requests' creation. A discovered thread is younger than the work it tracks.
   */
  readonly firstActivityAt: CanonicalInstant;
  readonly lastActivityAt: CanonicalInstant;
  readonly links: readonly WorkThreadLink[];
  readonly markers: WorkThreadMarkers;
  readonly marks: readonly WorkThreadMark[];
  readonly nativeRequestCoverage: 'complete' | 'partial';
  readonly nativeRequests: readonly WorkThreadNativeRequest[];
  /** Linked sessions still active by their own last activity, when the reader can tell. */
  readonly runningSessions: number;
  /** Linked sessions themselves (the episodes of the thread), without their delegated children. */
  readonly sessionCount: number;
  readonly thread: WorkThread;
  /**
   * Usage of the sessions counted in `sessionCount` and `delegatedSessionCount`; not additive across
   * tasks, since a session may be linked to several.
   */
  readonly volume: WorkThreadVolume;
}

/** A served row: the assembled row with its reading, computed per read in the page it was read in, never stored. */
export interface WorkThreadRow extends WorkThreadAssembledRow {
  readonly reading: WorkThreadReading;
}

export interface WorkThreadReference {
  readonly threadId: string;
  readonly title: string;
}

/** One task proposed for a combination, with what the preview shows of it. */
export interface WorkThreadCombineParticipant {
  readonly followRevision: number;
  readonly origin: WorkThread['origin'];
  /** Pull request link keys the task holds itself. */
  readonly pullRequestKeys: readonly string[];
  readonly sessionCount: number;
  readonly threadId: string;
  readonly title: string;
}

/**
 * Open tasks that follow the same ticket and could become one (ADR 0080). `blockers` lists what the
 * operator must settle first; a suggestion with blockers is shown but cannot be applied.
 */
export interface WorkThreadCombineSuggestion {
  readonly blockers: readonly string[];
  readonly issue: JiraIssueObservation | null;
  readonly keptThreadId: string;
  readonly participants: readonly WorkThreadCombineParticipant[];
  /** `jira:<site>/<KEY>` */
  readonly ticketKey: string;
}

/**
 * An issue Jira assigns to the operator that no open task follows yet. Assignment alone is not a
 * commitment: the operator follows it, attaches it to a task, or dismisses it.
 */
export interface WorkThreadJiraIntakeItem {
  /** First time discovery returned the issue as assigned. */
  readonly firstSeenAt: CanonicalInstant;
  /** Latest successful observation; `null` until the issue has been read. */
  readonly issue: JiraIssueObservation | null;
  /** `jira:<site>/<KEY>`, as a task link names it. */
  readonly key: string;
}

export interface WorkThreadListDataset {
  readonly combineSuggestions: {
    readonly items: readonly WorkThreadCombineSuggestion[];
    readonly truncated: boolean;
  };
  readonly counts: { readonly done: number; readonly open: number };
  readonly generatedAt: CanonicalInstant;
  readonly jiraIntake: { readonly items: readonly WorkThreadJiraIntakeItem[]; readonly truncated: boolean };
  readonly machineId: string;
  readonly nextCursor: string | null;
  readonly projects: readonly string[];
  readonly rows: readonly WorkThreadRow[];
  /** Stored history entries of the listed tasks that could not be read: counted, never served. */
  readonly skippedEvents: number;
  readonly sources: readonly WorkThreadSourceStatus[];
}

/** A resume path the product has verified for this harness; nothing else is offered. */
export type WorkThreadResumePath =
  | { readonly command: string; readonly cwd: string | null; readonly kind: 'cli-resume' }
  | { readonly kind: 'none'; readonly reason: string };

export interface WorkThreadEpisode {
  /**
   * Recorded turn time of the session (the union of its turn intervals, as the collectors compute
   * it); `null` when the harness records none. Never derived from the span.
   */
  readonly activeMs: number | null;
  readonly children: readonly WorkThreadEpisode[];
  readonly endedAt: CanonicalInstant | null;
  readonly firstPrompt: string | null;
  readonly harness: string;
  readonly lastInstruction: string | null;
  /** The parent session's harness and title when the session was delegated by a declared parent. */
  readonly launchedBy: { readonly harness: string; readonly title: string | null } | null;
  readonly linkKey: string;
  readonly machineId: string;
  readonly nativeRequests: readonly WorkThreadNativeRequest[];
  readonly origin: 'human' | 'delegated' | 'automated-review' | null;
  readonly projectLabel: string | null;
  /** What the session declared it needs from the operator, as dated by the session. */
  readonly question: string | null;
  readonly result: string | null;
  readonly resume: WorkThreadResumePath;
  readonly running: boolean | null;
  readonly sourceSessionId: string;
  /**
   * First to last observed activity of the session. It contains pauses: a conversation that exists
   * for days is not days of work, so it is shown as a span, never as work time.
   */
  readonly spanMs: number | null;
  readonly startedAt: CanonicalInstant;
  readonly title: string | null;
}

export const WORK_THREAD_FACT_EVENT_KINDS = [
  'pull-request-opened',
  'pull-request-ready',
  'pull-request-draft',
  'pull-request-changes-requested',
  'pull-request-approved',
  'pull-request-reopened',
  'pull-request-merged',
  'pull-request-closed',
] as const;
export type WorkThreadFactEventKind = (typeof WORK_THREAD_FACT_EVENT_KINDS)[number];

/**
 * A dated fact of a linked source placed in the task's thread beside the sessions. It carries the
 * source's own date (a pull request's `createdAt`, `mergedAt`, a review's `submittedAt`), never the
 * instant the product observed it, and it is not stored as a thread event.
 */
export interface WorkThreadFactEvent {
  /** Who acted, when the source says (a reviewer's login); `null` otherwise. */
  readonly actor: string | null;
  readonly at: CanonicalInstant;
  /** The linked source's qualified key. */
  readonly key: string;
  readonly kind: WorkThreadFactEventKind;
  /** The source's short name, e.g. "PR #12". */
  readonly label: string;
  readonly title: string | null;
}

const FACT_EVENT_VERBS = {
  'pull-request-opened': 'opened',
  'pull-request-ready': 'ready for review',
  'pull-request-draft': 'converted to draft',
  'pull-request-changes-requested': 'changes requested',
  'pull-request-approved': 'approved',
  'pull-request-reopened': 'reopened',
  'pull-request-merged': 'merged',
  'pull-request-closed': 'closed',
} as const satisfies Record<WorkThreadFactEventKind, string>;

/** "PR #12 approved by alex": the one wording of a fact, for marks, history rows and accessible names. */
export const workThreadFactEventLabel = (event: Pick<WorkThreadFactEvent, 'actor' | 'kind' | 'label'>): string =>
  `${event.label} ${FACT_EVENT_VERBS[event.kind]}${event.actor === null ? '' : ` by ${event.actor}`}`;

export interface WorkThreadDetailDataset {
  /** Set when this task was combined into another: it is read-only history until separated. */
  readonly combinedInto: WorkThreadReference | null;
  readonly detachedLinks: readonly WorkThreadLink[];
  readonly episodes: readonly WorkThreadEpisode[];
  readonly events: readonly WorkThreadEvent[];
  readonly factEvents: readonly WorkThreadFactEvent[];
  readonly generatedAt: CanonicalInstant;
  readonly row: WorkThreadRow;
  /** Stored history entries of this task and its combined members that could not be read. */
  readonly skippedEvents: number;
  readonly sources: readonly WorkThreadSourceStatus[];
}
