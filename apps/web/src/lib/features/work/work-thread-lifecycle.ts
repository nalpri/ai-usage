import {
  isUnreadRemainder,
  settledPullRequests,
  type WorkThreadRemainder,
} from '@ai-usage/report-core/work-thread-situation';
import type {
  WorkThreadMarkers,
  WorkThreadPullRequestMarker,
  WorkThreadRow,
} from '@ai-usage/report-core/work-thread-view';
import {
  counted,
  isLostCheckout,
  LOST_CHECKOUT_COPY,
  lastKnownFact,
  localChangeCount,
  pullRequestNumber,
  pullRequestRef,
  runningSessionsLabel,
  threadDisplayMarkers,
  threadSessionsLabel,
  ticketKey,
} from './work-thread-facts';

export const THREAD_LIFECYCLE_STEPS = [
  { key: 'sessions', short: 'Sess', name: 'Sessions' },
  { key: 'push', short: 'Push', name: 'Push' },
  { key: 'pull-request', short: 'PR', name: 'Pull request' },
  { key: 'checks', short: 'CI', name: 'Checks' },
  { key: 'review', short: 'Rev', name: 'Review' },
  { key: 'merge', short: 'Merge', name: 'Merge' },
  { key: 'disk', short: 'Disk', name: 'Disk' },
  { key: 'ticket', short: 'Ticket', name: 'Ticket' },
] as const;
type ThreadLifecycleKey = (typeof THREAD_LIFECYCLE_STEPS)[number]['key'];

/** Worst first: when several facts apply to one step, the first state of this order wins. */
const LIFECYCLE_SEVERITY = ['failed', 'yours', 'running', 'unread', 'upcoming', 'done', 'none'] as const;
type ThreadLifecycleState = (typeof LIFECYCLE_SEVERITY)[number];

export interface ThreadLifecycleStep {
  /** A short plain phrase for the fact that decided the state. */
  readonly detail: string;
  readonly key: ThreadLifecycleKey;
  readonly name: string;
  readonly short: string;
  readonly state: ThreadLifecycleState;
}

const [legendStep] = THREAD_LIFECYCLE_STEPS;
export const THREAD_LIFECYCLE_LEGEND: readonly ThreadLifecycleStep[] = [
  { ...legendStep, state: 'done', name: 'Done', detail: 'the step is complete' },
  { ...legendStep, state: 'yours', name: 'Yours', detail: 'the step waits on you' },
  { ...legendStep, state: 'running', name: 'Running', detail: 'the step moves without you' },
  { ...legendStep, state: 'failed', name: 'Failing', detail: 'the step failed' },
  { ...legendStep, state: 'upcoming', name: 'To come', detail: 'the step has not started' },
  { ...legendStep, state: 'unread', name: 'Not read', detail: 'its source was not read' },
  { ...legendStep, state: 'none', name: 'Not applicable', detail: 'the task has no such step' },
];

type PullRequestFact = NonNullable<WorkThreadPullRequestMarker['latest']>;

interface LifecycleFact {
  readonly detail: string;
  readonly state: ThreadLifecycleState;
}
interface LifecycleContext {
  /** Observed markers plus the links never read, so an unread link still holds its step. */
  readonly display: WorkThreadMarkers;
  readonly remainders: readonly WorkThreadRemainder[];
  readonly sessions: Pick<WorkThreadRow, 'links' | 'sessionCount' | 'delegatedSessionCount' | 'nativeRequestCoverage'>;
  readonly settled: boolean;
  readonly unreadPullRequests: ReadonlySet<string>;
}

/** Ties keep the first fact in source order. The fallback applies only to an empty step. */
const worstFact = (facts: readonly LifecycleFact[], otherwise: LifecycleFact): LifecycleFact => {
  let worst: LifecycleFact | undefined;
  for (const fact of facts) {
    if (worst === undefined || LIFECYCLE_SEVERITY.indexOf(fact.state) < LIFECYCLE_SEVERITY.indexOf(worst.state)) {
      worst = fact;
    }
  }
  return worst ?? otherwise;
};

/** The known remainders that speak for a step; they are the single source of what waits. */
const projectedFacts = (
  remainders: readonly WorkThreadRemainder[],
  project: (remainder: WorkThreadRemainder) => LifecycleFact | null,
): readonly LifecycleFact[] =>
  remainders.flatMap((remainder) => {
    const fact = project(remainder);
    return fact === null ? [] : [fact];
  });

/**
 * The pull requests whose GitHub read is not current (never read, failed or aged). What was last
 * known of them is not a fact to act on: a merge is terminal, everything else may have changed.
 */
const unreadPullRequestKeys = (remainders: readonly WorkThreadRemainder[]): ReadonlySet<string> =>
  new Set(
    remainders.flatMap((remainder) =>
      remainder.source === 'github' && isUnreadRemainder(remainder) ? [remainder.key] : [],
    ),
  );

const pullRequestUnknown = (key: string): LifecycleFact => ({
  state: 'unread',
  detail: `State of ${pullRequestRef(key)} unknown`,
});

const pullRequestNotRead = (key: string): LifecycleFact => ({
  state: 'unread',
  detail: `${pullRequestRef(key)} not read`,
});

/**
 * The known remainders of pull requests that speak for a step. One read from a pull request whose
 * read is not current shows as not read: its last known fact is not what waits now.
 */
const projectedPullRequestFacts = (
  { remainders, unreadPullRequests }: LifecycleContext,
  project: (remainder: WorkThreadRemainder) => LifecycleFact | null,
): readonly LifecycleFact[] =>
  projectedFacts(remainders, (remainder) => {
    const fact = project(remainder);
    if (fact !== null && remainder.source === 'github' && unreadPullRequests.has(remainder.key)) {
      return pullRequestNotRead(remainder.key);
    }
    return fact;
  });

/** What the pull request steps show while the task has no pull request. */
const withoutPullRequestFact = ({ display }: LifecycleContext): LifecycleFact =>
  display.local.length > 0
    ? { state: 'upcoming', detail: 'No pull request yet' }
    : { state: 'none', detail: 'No pull request' };

/**
 * One base fact per pull request for the steps a pull request goes through. A merged or closed
 * pull request, one never read and someone else's read the same on each of them; `ownOpen` says
 * what the operator's own open pull request shows on the step. A merge is terminal and counts by
 * its last known state; any other state whose read is not current shows as not read.
 */
const pullRequestBaseFacts = (
  { display, unreadPullRequests }: LifecycleContext,
  ownOpen: (fact: PullRequestFact, key: string) => LifecycleFact,
): readonly LifecycleFact[] =>
  display.pullRequests.map((marker): LifecycleFact => {
    const fact = lastKnownFact(marker);
    if (!fact?.state) {
      return pullRequestUnknown(marker.key);
    }
    if (fact.state === 'MERGED') {
      return { state: 'done', detail: 'Merged' };
    }
    if (unreadPullRequests.has(marker.key)) {
      return pullRequestNotRead(marker.key);
    }
    if (fact.state === 'CLOSED') {
      return { state: 'none', detail: 'Closed without merge' };
    }
    if (marker.role === 'review-requested' || marker.role === 'team-review-requested') {
      return { state: 'none', detail: "Someone else's pull request" };
    }
    return ownOpen(fact, marker.key);
  });

const sessionsLifecycleFact = ({ sessions: row, remainders }: LifecycleContext): LifecycleFact => {
  if (row.sessionCount + row.delegatedSessionCount === 0) {
    if (row.links.some((link) => link.kind === 'session' && link.detachedAt === null)) {
      return { state: 'unread', detail: 'Linked sessions could not be read' };
    }
    return { state: 'none', detail: threadSessionsLabel(row) };
  }
  const partlyRead =
    row.nativeRequestCoverage === 'partial' ||
    remainders.some((remainder) => isUnreadRemainder(remainder) && remainder.source === 'sessions');
  const base: LifecycleFact = partlyRead
    ? { state: 'unread', detail: `${threadSessionsLabel(row)} · not fully read` }
    : { state: 'done', detail: threadSessionsLabel(row) };
  const waits = projectedFacts(remainders, (remainder) => {
    switch (remainder.kind) {
      case 'running-session':
        return { state: 'running', detail: runningSessionsLabel(remainder.count) };
      case 'native-request':
        return { state: 'yours', detail: 'An agent waits for your answer' };
      default:
        return null;
    }
  });
  return worstFact([...waits, base], base);
};

const pushLifecycleFact = ({ remainders, display }: LifecycleContext): LifecycleFact => {
  const unpushed = remainders.reduce((sum, item) => sum + (item.kind === 'unpushed-commits' ? item.count : 0), 0);
  if (unpushed > 0) {
    return { state: 'yours', detail: `${counted(unpushed, 'commit')} to push` };
  }
  if (display.pullRequests.some((marker) => lastKnownFact(marker) !== null)) {
    // The pull request is what establishes the push, not a checkout read.
    return { state: 'done', detail: 'Pushed · a pull request exists' };
  }
  if (display.local.length === 0) {
    if (display.pullRequests.length > 0) {
      return { state: 'unread', detail: 'Push state unknown' };
    }
    return { state: 'none', detail: 'No branch or pull request' };
  }
  // A checkout never read, or whose read failed, may hold commits: another one, pushed, says nothing of it.
  const unread = display.local.some(
    (marker) => marker.latest?.outcome !== 'observed' && marker.latest?.outcome !== 'missing',
  );
  if (unread) {
    return { state: 'unread', detail: 'Checkout not read on this machine' };
  }
  const onDisk = display.local.flatMap((marker) => (marker.latest?.outcome === 'observed' ? [marker.latest] : []));
  if (onDisk.length === 0) {
    return { state: 'unread', detail: 'Checkout gone from disk · push state unknown' };
  }
  if (onDisk.every((fact) => fact.ahead === 0)) {
    return { state: 'done', detail: 'Branch pushed' };
  }
  if (onDisk.some((fact) => fact.upstream === null)) {
    return { state: 'upcoming', detail: 'Branch not pushed yet' };
  }
  return { state: 'unread', detail: 'Push state unknown' };
};

const PULL_REQUEST_STATE_WORDS = { OPEN: 'open', MERGED: 'merged', CLOSED: 'closed without merge' } as const;

const pullRequestLifecycleFact = (context: LifecycleContext): LifecycleFact => {
  const drafts = projectedPullRequestFacts(context, (remainder) => {
    if (remainder.kind !== 'draft-pr') {
      return null;
    }
    const number = pullRequestNumber(remainder.key);
    return { state: 'yours', detail: number === null ? 'Draft pull request' : `Draft #${number}` };
  });
  const known: string[] = [];
  const unread: LifecycleFact[] = [];
  for (const marker of context.display.pullRequests) {
    const state = lastKnownFact(marker)?.state;
    if (state && state !== 'MERGED' && context.unreadPullRequests.has(marker.key)) {
      unread.push(pullRequestNotRead(marker.key));
    } else if (state) {
      known.push(`${pullRequestRef(marker.key)} ${PULL_REQUEST_STATE_WORDS[state]}`);
    } else {
      unread.push(pullRequestUnknown(marker.key));
    }
  }
  const [only] = known;
  const read: readonly LifecycleFact[] =
    only === undefined
      ? []
      : [{ state: 'done', detail: known.length === 1 ? only : counted(known.length, 'pull request') }];
  return worstFact([...drafts, ...unread, ...read], withoutPullRequestFact(context));
};

const checksLifecycleFact = (context: LifecycleContext): LifecycleFact =>
  worstFact(
    [
      ...projectedPullRequestFacts(context, (remainder) => {
        switch (remainder.kind) {
          case 'failing-checks':
            return { state: 'failed', detail: `Checks failing on ${pullRequestRef(remainder.key)}` };
          case 'pending-checks':
            return { state: 'running', detail: `Checks running on ${pullRequestRef(remainder.key)}` };
          default:
            return null;
        }
      }),
      ...pullRequestBaseFacts(context, (fact) =>
        fact.checksRollup === 'success'
          ? { state: 'done', detail: 'Checks pass' }
          : { state: 'unread', detail: 'Checks not reported' },
      ),
    ],
    withoutPullRequestFact(context),
  );

const ownOpenReviewFact = (fact: PullRequestFact): LifecycleFact => {
  if (fact.reviewDecision === 'APPROVED') {
    return { state: 'done', detail: 'Approved' };
  }
  if (fact.draft === true) {
    return { state: 'upcoming', detail: 'Draft · review not started' };
  }
  return { state: 'none', detail: 'No review required' };
};

const reviewLifecycleFact = (context: LifecycleContext): LifecycleFact =>
  worstFact(
    [
      ...projectedPullRequestFacts(context, (remainder) => {
        switch (remainder.kind) {
          case 'changes-requested':
            return { state: 'yours', detail: `Changes requested on ${pullRequestRef(remainder.key)}` };
          case 'unresolved-review-threads':
            return {
              state: 'yours',
              detail: `${counted(remainder.count, 'review thread')} to address on ${pullRequestRef(remainder.key)}`,
            };
          case 'review-requested':
            return { state: 'yours', detail: `Your review is requested on ${pullRequestRef(remainder.key)}` };
          case 'awaiting-review':
            return { state: 'running', detail: 'Waiting on reviewers' };
          case 'team-review-requested':
            return { state: 'upcoming', detail: 'Your team was asked · take it or leave it' };
          default:
            return null;
        }
      }),
      ...pullRequestBaseFacts(context, ownOpenReviewFact),
    ],
    withoutPullRequestFact(context),
  );

const mergeLifecycleFact = (context: LifecycleContext): LifecycleFact =>
  worstFact(
    [
      ...projectedPullRequestFacts(context, (remainder) => {
        switch (remainder.kind) {
          case 'merge-conflict':
            return { state: 'failed', detail: `Conflicts on ${pullRequestRef(remainder.key)}` };
          case 'ready-to-merge':
            return { state: 'yours', detail: `${pullRequestRef(remainder.key)} ready to merge` };
          default:
            return null;
        }
      }),
      ...pullRequestBaseFacts(context, (_fact, key) => ({
        state: 'upcoming',
        detail: context.remainders.some((remainder) => remainder.kind === 'behind-base' && remainder.key === key)
          ? 'Behind its base'
          : 'Not merged yet',
      })),
    ],
    withoutPullRequestFact(context),
  );

const diskLifecycleFact = ({ settled, remainders, display }: LifecycleContext): LifecycleFact => {
  // Only files wait on the operator. A checkout on disk asks nothing by itself: the list cannot
  // tell a dedicated worktree from a primary clone.
  const waits = projectedFacts(remainders, (remainder) => {
    if (isLostCheckout(remainder)) {
      return { state: 'unread', detail: LOST_CHECKOUT_COPY };
    }
    if (remainder.kind !== 'local-files') {
      return null;
    }
    const count = localChangeCount(remainder);
    return {
      state: 'yours',
      detail: count === null ? 'Local changes on disk' : `${counted(count, 'local change')} on disk`,
    };
  });
  const checkouts = display.local.map((marker): LifecycleFact => {
    if (marker.latest?.outcome === 'observed') {
      return { state: 'upcoming', detail: settled ? 'Checkout still on disk' : 'Checkout on disk' };
    }
    if (marker.latest?.outcome === 'missing') {
      return { state: 'done', detail: 'Checkout gone from disk' };
    }
    return { state: 'unread', detail: 'Checkout not read on this machine' };
  });
  // Without any checkout marker there is no disk to speak of, whatever a remainder says.
  return worstFact(checkouts.length > 0 ? [...waits, ...checkouts] : [], {
    state: 'none',
    detail: 'No checkout linked',
  });
};

const ticketLifecycleFact = ({ remainders, display }: LifecycleContext): LifecycleFact => {
  const waits = projectedFacts(remainders, (remainder) => {
    switch (remainder.kind) {
      case 'jira-open':
        return { state: 'yours', detail: `${ticketKey(remainder.key) ?? 'Ticket'} to update` };
      case 'jira-after-merge':
        return { state: 'running', detail: 'Moves on without you' };
      default:
        return null;
    }
  });
  const tickets = display.jiraIssues.map((marker): LifecycleFact => {
    const name = ticketKey(marker.key) ?? 'Ticket';
    const fact = lastKnownFact(marker);
    if (fact?.statusCategory === 'done') {
      return { state: 'done', detail: `${name} done` };
    }
    const unread = remainders.some(
      (remainder) => isUnreadRemainder(remainder) && remainder.source === 'jira' && remainder.key === marker.key,
    );
    if (fact === null || unread) {
      return { state: 'unread', detail: `${name} state unknown` };
    }
    // An unfinished ticket that is nobody's step yet: its pull request is still open.
    return { state: 'upcoming', detail: `${name} follows the open pull request` };
  });
  return worstFact(tickets.length > 0 ? [...waits, ...tickets] : [], { state: 'none', detail: 'No ticket' });
};

/**
 * The task's eight fixed positions, from its first session to its ticket. Each state is the worst
 * of the known remainders that speak for the step (what waits, as the situation ranks it) and of
 * the base state its markers establish; a source that was not read shows as unread, never as done.
 */
export const threadLifecycle = (row: WorkThreadRow): readonly ThreadLifecycleStep[] => {
  const { remainders } = row.reading.situation;
  const context: LifecycleContext = {
    display: threadDisplayMarkers(row),
    remainders,
    sessions: row,
    settled: settledPullRequests(row) !== null,
    unreadPullRequests: unreadPullRequestKeys(remainders),
  };
  const facts: Record<ThreadLifecycleKey, LifecycleFact> = {
    sessions: sessionsLifecycleFact(context),
    push: pushLifecycleFact(context),
    'pull-request': pullRequestLifecycleFact(context),
    checks: checksLifecycleFact(context),
    review: reviewLifecycleFact(context),
    merge: mergeLifecycleFact(context),
    disk: diskLifecycleFact(context),
    ticket: ticketLifecycleFact(context),
  };
  return THREAD_LIFECYCLE_STEPS.map((step) => ({ ...step, ...facts[step.key] }));
};

export const threadLifecycleLabel = (step: ThreadLifecycleStep): string => `${step.name}: ${step.detail}`;

/** The rail in words, for assistive technology: "Sessions: 3 sessions; Push: Pushed; …". */
export const threadLifecycleSummary = (steps: readonly ThreadLifecycleStep[]): string =>
  steps.map(threadLifecycleLabel).join('; ');
