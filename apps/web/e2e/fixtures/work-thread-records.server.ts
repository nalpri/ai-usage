import type { CanonicalInstant } from '@ai-usage/report-core/canonical-instant';
import type {
  CheckoutStatusObservation,
  JiraIssueObservation,
  PullRequestObservation,
} from '@ai-usage/report-core/work-attention';
import type {
  WorkIntakeCommandResult,
  WorkThreadCommand,
  WorkThreadCommandResult,
  WorkThreadLink,
  WorkThreadTaskCommand,
} from '@ai-usage/report-core/work-thread';
import type {
  WorkThreadDetailDataset,
  WorkThreadListDataset,
  WorkThreadListQuery,
  WorkThreadNativeRequest,
  WorkThreadSessionVolume,
} from '@ai-usage/report-core/work-thread-view';

/** What the made-up tasks are kept as, in the shape that the store of the application gives it back. */

interface SessionMember {
  /** The last activity in epoch milliseconds; `null` when undated. */
  readonly activeAt: number | null;
  readonly branch: string | null;
  readonly campaignRoot: boolean;
  /** The working directory that the harness recorded. */
  readonly checkoutPath: string | null;
  readonly delegatedSessions?: readonly { readonly harness: 'codex'; readonly sourceSessionId: string }[];
  readonly delegatedSessionsTruncated?: boolean;
  readonly durationMs?: number | null;
  readonly machineId: string;
  readonly origin: string | null;
  readonly parentSourceSessionId: string | null;
  /** A Session that only the Desktop application knows has no served row, and no project label. */
  readonly projectLabel: string | null;
  readonly rowId: string | null;
  readonly sourceSessionId: string;
  readonly startedAt: string | null;
  readonly title: string;
}

/** The Sessions that the links of a task name. */
export interface WorkThreadSessionEvidence {
  readonly branchCheckouts: readonly {
    readonly checkoutPath: string;
    readonly key: string;
    readonly machineId: string;
  }[];
  /** Sessions read through the branch links of the task, as links that are not stored. */
  readonly branchSessionLinks: readonly WorkThreadLink[];
  readonly generatedAt: CanonicalInstant | null;
  readonly revision: string | null;
  readonly sessions: readonly {
    /** `null` without a served row, or when that row names no campaign. */
    readonly campaign: {
      readonly key: string;
      readonly root: boolean;
      /** On the root only: the members of the campaign that are served, without the classifiers. */
      readonly shownMembers: number | null;
    } | null;
    readonly desktop: {
      readonly archived: boolean;
      readonly branch: string | null;
      readonly cliSessionId: string;
      readonly createdAt: CanonicalInstant;
      readonly cwd: string;
      readonly desktopSessionId: string;
      readonly format: string;
      readonly lastActivityAt: CanonicalInstant;
      readonly lastTurnReport: string | null;
      readonly observedAt: CanonicalInstant;
      readonly title: string;
      readonly turnSummary: { readonly detail: string; readonly needsAction: string | null } | null;
      readonly worktreePath: string | null;
    } | null;
    readonly firstPrompt: string | null;
    readonly harness: string;
    readonly member: SessionMember;
    /** `null` without a served row. */
    readonly volume: WorkThreadSessionVolume | null;
  }[];
  readonly truncated: boolean;
}

/** The latest look at a source, and the latest one that succeeded when that is another. */
interface LatestLook<Observation> {
  readonly latest: Observation;
  readonly latestObserved: Observation | null;
}

export type LatestPullRequest = LatestLook<PullRequestObservation>;
export type LatestJiraIssue = LatestLook<JiraIssueObservation>;
export type LatestCheckout = LatestLook<CheckoutStatusObservation> & {
  readonly countsChangedAt: CheckoutStatusObservation['observedAt'] | null;
};

/** How a producer of facts ended when it last ran. */
export interface WorkFactRunState {
  readonly disabled: boolean;
  readonly failed: number;
  readonly machineId: string;
  readonly message: string | null;
  readonly observed: number;
  readonly outcomeCode?: 'unauthenticated' | null;
  readonly ranAt: PullRequestObservation['observedAt'];
  readonly sourceId: 'checkouts.status' | 'github.pull-requests' | 'jira.issues';
}

export interface WorkThreadRunStates {
  readonly runs: readonly WorkFactRunState[];
  readonly skipped: number;
}

/** What a harness asked the reader in a Session, by the link key of the Session. */
export type WorkThreadNativeRequestsRead = ReadonlyMap<
  string,
  {
    readonly observedAt: CanonicalInstant | null;
    readonly partial: boolean;
    readonly requests: readonly WorkThreadNativeRequest[];
  }
>;

/** What a server asks the made-up tasks. */
export interface SyntheticWorkThreads {
  /** The answer to a command on a task names the task. Only a decision on an intake answers without one. */
  readonly executeCommand: {
    (command: WorkThreadTaskCommand): Promise<WorkThreadCommandResult>;
    (command: WorkThreadCommand): Promise<WorkThreadCommandResult | WorkIntakeCommandResult>;
  };
  readonly readDetail: (threadId: string) => Promise<WorkThreadDetailDataset | null>;
  readonly readList: (query: WorkThreadListQuery) => Promise<WorkThreadListDataset>;
}
