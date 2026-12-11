/**
 * The session card of the Work Journal (ADR 0120): what the usage store already holds about one
 * Claude session, read when the operator opens its Journal entry. The Journal itself is read live
 * from disk and stores nothing; the card is the one place where it joins the store, by the CLI
 * session id (the transcript's file stem), and it only reads.
 *
 * Every part is a stored observation with its own date: the card never says a branch or a pull
 * request was "created by" the session, only that the session recorded it.
 */

import type { ApiPriceMeasurement } from './provenance';

export const WORK_JOURNAL_SESSION_BOUNDS = {
  /** Branches listed; the most recently seen first. */
  maxBranches: 40,
  maxCliSessionId: 128,
  maxDirectory: 2048,
  /** Sessions launched from this one that are listed. */
  maxLaunched: 40,
  maxName: 512,
  /** Other sessions listed per branch. */
  maxPeersPerBranch: 6,
  /** Pull requests on the whole card. */
  maxPullRequests: 60,
  maxSubAgentRows: 4000,
  maxTitle: 512,
  maxUrl: 2048,
} as const;

export interface WorkJournalSessionTokens {
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly input: number;
  readonly output: number;
}

export interface WorkJournalSessionVolume {
  /** The volume at public API prices; a plan session costs nothing, this is a legibility measure. */
  readonly apiValue: ApiPriceMeasurement;
  readonly calls: number;
  readonly tokens: WorkJournalSessionTokens;
}

/** The session's row in the served report revision that was read. */
export interface WorkJournalSessionReport {
  readonly endedAt: string | null;
  readonly own: WorkJournalSessionVolume;
  /** The row id of that revision: the session's detail page is `/sessions/<rowId>`. */
  readonly rowId: string;
  readonly startedAt: string | null;
  /** The sub-agent rows of the same revision whose parent is this session. */
  /**
   * The session's sub-agent rows: `count` is every one of them, `volume` sums the first `measured`
   * in served order. `measured` is below `count` only past `maxSubAgentRows`.
   */
  readonly subAgents: {
    readonly count: number;
    readonly measured: number;
    readonly volume: WorkJournalSessionVolume;
  };
  readonly turns: number | null;
}

export const WORK_JOURNAL_SESSION_PULL_REQUEST_STATES = ['open', 'merged', 'closed'] as const;
export type WorkJournalSessionPullRequestState = (typeof WORK_JOURNAL_SESSION_PULL_REQUEST_STATES)[number];

export const WORK_JOURNAL_SESSION_CHECKS = ['success', 'failure', 'pending', 'unknown'] as const;
export type WorkJournalSessionChecks = (typeof WORK_JOURNAL_SESSION_CHECKS)[number];

export const WORK_JOURNAL_SESSION_REVIEW_DECISIONS = ['approved', 'changes-requested', 'review-required'] as const;
export type WorkJournalSessionReviewDecision = (typeof WORK_JOURNAL_SESSION_REVIEW_DECISIONS)[number];

/** How a pull request is tied to the session. */
export const WORK_JOURNAL_SESSION_PULL_REQUEST_TIES = ['session', 'branch'] as const;
export type WorkJournalSessionPullRequestTie = (typeof WORK_JOURNAL_SESSION_PULL_REQUEST_TIES)[number];

export interface WorkJournalSessionPullRequest {
  /** Null when the pull request was never observed successfully. */
  readonly checks: WorkJournalSessionChecks | null;
  readonly draft: boolean | null;
  readonly number: number;
  /** When GitHub was last read for it; null when the session declared it and no observation succeeded. */
  readonly observedAt: string | null;
  /** `owner/name`. */
  readonly repository: string;
  readonly reviewDecision: WorkJournalSessionReviewDecision | null;
  readonly state: WorkJournalSessionPullRequestState | null;
  /**
   * `session`: the session recorded the pull request (a transcript `pr-link` record, or the
   * Desktop registry's declared pull requests). `branch`: its head is a branch the session recorded.
   */
  readonly tie: WorkJournalSessionPullRequestTie;
  readonly title: string | null;
  readonly unresolvedReviewThreads: number | null;
  /** An https URL, else null. */
  readonly url: string | null;
}

/** Another session that recorded the same branch. */
export interface WorkJournalSessionPeer {
  /** The harness as the report names it (`Claude Code`, `Codex`…). */
  readonly harness: string;
  /** The peer's row in the same revision, when it has one. */
  readonly rowId: string | null;
  readonly startedAt: string | null;
  readonly title: string | null;
}

export interface WorkJournalSessionBranch {
  /** Where the Desktop registry says the session wrote this branch, when it says so. */
  readonly directory: string | null;
  readonly firstSeenAt: string | null;
  readonly lastSeenAt: string | null;
  readonly name: string;
  /** All the other sessions that recorded this branch; zero for a shared branch (`main`…). */
  readonly peerCount: number;
  /** The most recent of them, at most `maxPeersPerBranch`. */
  readonly peers: readonly WorkJournalSessionPeer[];
  /** Pull requests whose head is this branch. */
  readonly pullRequests: readonly WorkJournalSessionPullRequest[];
  /** True for a branch everyone merges into (`SHARED_BRANCH_NAMES`): its peers are not listed. */
  readonly shared: boolean;
}

/** A Desktop session on either side of a "launched from" relation. */
export interface WorkJournalSessionLaunch {
  readonly cliSessionId: string | null;
  readonly createdAt: string | null;
  readonly lastActivityAt: string | null;
  readonly title: string | null;
}

export interface WorkJournalSessionCard {
  /** Most recently seen first. */
  readonly branches: readonly WorkJournalSessionBranch[];
  /** True when the collector marked the session's branch record incomplete. */
  readonly branchesPartial: boolean;
  readonly cliSessionId: string;
  /**
   * Stored Claude Desktop records of this card that this version could not read: the session's own
   * (then its directories and declared pull requests are missing) or launched ones (then counted in
   * `launchedCount` and absent from `launched`).
   */
  readonly desktopRefused: number;
  /** Desktop sessions whose registry entry says they were launched from this one, newest first. */
  readonly launched: readonly WorkJournalSessionLaunch[];
  readonly launchedCount: number;
  /** The Desktop session this one was launched from, when its registry entry names one. */
  readonly launchedFrom: WorkJournalSessionLaunch | null;
  readonly omittedBranches: number;
  /** Pull requests the session recorded whose head is none of the listed branches. */
  readonly pullRequests: readonly WorkJournalSessionPullRequest[];
  /** Null when the served report has no row for the session yet: it is collected, not live. */
  readonly report: WorkJournalSessionReport | null;
  /** When the served revision that was read was generated; null when the store has none. */
  readonly reportGeneratedAt: string | null;
  /** `owner/name` of the repository the session's branches belong to, when recorded. */
  readonly repository: string | null;
}
