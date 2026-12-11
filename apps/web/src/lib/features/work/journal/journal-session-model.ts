import type {
  WorkJournalSessionBranchWire,
  WorkJournalSessionOutput,
  WorkJournalSessionPullRequestWire,
  WorkJournalSessionVolumeWire,
} from '@ai-usage/web-contract/work';
import { fmtCompact, fmtCount, fmtDuration } from '../../../foundation/presentation/format';
import { aggregateApiValuePresentation } from '../../../foundation/presentation/report-value';
import { sessionRoutePathname } from '../../sessions/detail/session-route';

/**
 * Presentation model of a Journal session card (ADR 0120): the words the card writes for what the
 * usage store holds about one session. Every state is text: a pull request's state, its checks and
 * its review are never colour alone.
 */

const dayFormatter = (timeZone: string) =>
  new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone });

/** The days a branch was seen on: `9 Dec`, or `9 – 11 Dec` when it spans several. `null` when undated. */
export const sessionBranchSpan = (
  branch: Pick<WorkJournalSessionBranchWire, 'firstSeenAt' | 'lastSeenAt'>,
  timeZone: string,
): string | null => {
  const first = branch.firstSeenAt ?? branch.lastSeenAt;
  const last = branch.lastSeenAt ?? branch.firstSeenAt;
  if (first === null || last === null) {
    return null;
  }
  const format = dayFormatter(timeZone);
  const from = format.format(new Date(first));
  const to = format.format(new Date(last));
  if (from === to) {
    return from;
  }
  const [fromDay, fromMonth] = from.split(' ');
  const [, toMonth] = to.split(' ');
  if (fromMonth === toMonth) {
    return `${fromDay} – ${to}`;
  }
  return `${from} – ${to}`;
};

const CHECK_WORDS: Record<NonNullable<WorkJournalSessionPullRequestWire['checks']>, string | null> = {
  failure: 'checks failing',
  pending: 'checks running',
  success: 'checks passing',
  unknown: null,
};

const REVIEW_WORDS: Record<NonNullable<WorkJournalSessionPullRequestWire['reviewDecision']>, string> = {
  approved: 'approved',
  'changes-requested': 'changes requested',
  'review-required': 'review required',
};

/**
 * The state of a pull request in words. A merged or closed one says only that; an open one adds
 * draft, checks, review and unresolved threads. One never observed says so instead of a state.
 */
export const sessionPullRequestWords = (pullRequest: WorkJournalSessionPullRequestWire): string => {
  if (pullRequest.state === null) {
    return 'not observed on GitHub';
  }
  if (pullRequest.state !== 'open') {
    return pullRequest.state;
  }
  const words = [pullRequest.draft === true ? 'draft' : 'open'];
  const checks = pullRequest.checks === null ? null : CHECK_WORDS[pullRequest.checks];
  if (checks !== null) {
    words.push(checks);
  }
  if (pullRequest.reviewDecision !== null) {
    words.push(REVIEW_WORDS[pullRequest.reviewDecision]);
  }
  const threads = pullRequest.unresolvedReviewThreads ?? 0;
  if (threads > 0) {
    words.push(fmtCount(threads, 'unresolved thread'));
  }
  return words.join(', ');
};

/** True for an open pull request that asks something of its author: failing checks, changes requested, open threads. */
export const sessionPullRequestNeedsAuthor = (pullRequest: WorkJournalSessionPullRequestWire): boolean =>
  pullRequest.state === 'open' &&
  (pullRequest.checks === 'failure' ||
    pullRequest.reviewDecision === 'changes-requested' ||
    (pullRequest.unresolvedReviewThreads ?? 0) > 0);

export const sessionPullRequestKey = (pullRequest: WorkJournalSessionPullRequestWire): string =>
  `${pullRequest.repository}#${pullRequest.number}`;

export interface SessionVolumeWords {
  /** The output tokens, the card's leading figure: `1.2M`. */
  readonly output: string;
  /** The other counters: `416 input, 42.5M cache read, 1.2M cache written`. */
  readonly tokens: string;
  /** The API-equivalent value, `$412.30` or `≥ $12.00`; `null` when no part of it is priced. */
  readonly value: string | null;
  /** What the value leaves out when it is a lower bound or unknown; `null` when it is whole. */
  readonly valueNote: string | null;
}

export const sessionVolumeWords = (volume: WorkJournalSessionVolumeWire): SessionVolumeWords => {
  const priced = aggregateApiValuePresentation(volume.apiValue);
  const { tokens } = volume;
  return {
    output: fmtCompact(tokens.output),
    tokens: [
      `${fmtCompact(tokens.input)} input`,
      `${fmtCompact(tokens.cacheRead)} cache read`,
      `${fmtCompact(tokens.cacheWrite)} cache written`,
    ].join(', '),
    value: priced.status === 'unknown' ? null : priced.label,
    valueNote: priced.status === 'exact' ? null : priced.title,
  };
};

const DAY_MS = 86_400_000;

/**
 * How long the session's row spans, from its first to its last record: a duration under two days,
 * whole days from there on. `null` when either end is missing.
 */
export const sessionSpanWords = (report: NonNullable<WorkJournalSessionOutput['report']>): string | null => {
  if (report.startedAt === null || report.endedAt === null) {
    return null;
  }
  const elapsed = Date.parse(report.endedAt) - Date.parse(report.startedAt);
  if (!(elapsed > 0)) {
    return null;
  }
  if (elapsed >= 2 * DAY_MS) {
    return `${Math.round(elapsed / DAY_MS)} days`;
  }
  return fmtDuration(elapsed);
};

/** The session's own page in the report: the row id belongs to the revision the card was read from. */
export const sessionDetailHref = (rowId: string): string => sessionRoutePathname({ kind: 'session', rowId });

/** `3 other sessions`, with how many are listed when the list is cut. */
export const sessionPeerWords = (branch: Pick<WorkJournalSessionBranchWire, 'peerCount' | 'peers'>): string | null => {
  if (branch.peerCount === 0) {
    return null;
  }
  const count = fmtCount(branch.peerCount, 'other session');
  if (branch.peers.length < branch.peerCount) {
    return `${count}, the ${branch.peers.length} most recent:`;
  }
  return `${count}:`;
};

/** True when the card holds nothing the store knows about the session. */
export const isSessionCardEmpty = (card: WorkJournalSessionOutput): boolean =>
  card.report === null &&
  card.desktopRefused === 0 &&
  card.branches.length === 0 &&
  card.pullRequests.length === 0 &&
  card.launched.length === 0 &&
  card.launchedFrom === null;

/**
 * True when the card lists every pull request the live registry names for the session, so the
 * registry's bare list adds nothing. The store is collected: a pull request declared since the last
 * collection is in the registry only, and a registry count with no number cannot be matched.
 */
export const sessionCardCoversPullRequests = (
  card: WorkJournalSessionOutput,
  registry: {
    readonly merged: readonly { readonly number: number }[];
    readonly open: readonly { readonly number: number }[];
    readonly other: number;
  },
): boolean => {
  if (registry.other > 0) {
    return false;
  }
  const listed = new Set(
    [...card.pullRequests, ...card.branches.flatMap((branch) => branch.pullRequests)].map((item) => item.number),
  );
  return [...registry.open, ...registry.merged].every((item) => listed.has(item.number));
};

/** Above this many settled pull requests, the settled ones fold behind their count. */
const SETTLED_PULL_REQUESTS_SHOWN = 6;

export interface SessionPullRequestFold {
  /** The settled ones (merged, closed, never observed) when they are too many to list at once. */
  readonly folded: readonly WorkJournalSessionPullRequestWire[];
  /** `26 merged, 7 not observed on GitHub`; `null` when nothing is folded. */
  readonly foldedWords: string | null;
  /** Listed at once: every open one, and the settled ones when they are few. */
  readonly shown: readonly WorkJournalSessionPullRequestWire[];
}

/**
 * A long list of pull requests keeps the open ones in sight and folds the settled ones behind their
 * count, so a session that merged thirty does not bury the one still waiting.
 */
export const sessionPullRequestFold = (
  pullRequests: readonly WorkJournalSessionPullRequestWire[],
): SessionPullRequestFold => {
  const open = pullRequests.filter((item) => item.state === 'open');
  const settled = pullRequests.filter((item) => item.state !== 'open');
  if (settled.length <= SETTLED_PULL_REQUESTS_SHOWN) {
    return { folded: [], foldedWords: null, shown: pullRequests };
  }
  const merged = settled.filter((item) => item.state === 'merged').length;
  const closed = settled.filter((item) => item.state === 'closed').length;
  const unobserved = settled.length - merged - closed;
  const words: string[] = [];
  if (merged > 0) {
    words.push(`${merged} merged`);
  }
  if (closed > 0) {
    words.push(`${closed} closed`);
  }
  if (unobserved > 0) {
    words.push(`${unobserved} not observed on GitHub`);
  }
  return { folded: settled, foldedWords: words.join(', '), shown: open };
};
