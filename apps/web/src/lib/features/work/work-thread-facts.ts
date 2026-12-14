import { parseWorkThreadLinkKey } from '@ai-usage/report-core/work-thread';
import type { WorkThreadRemainder } from '@ai-usage/report-core/work-thread-situation';
import type { WorkThreadFact, WorkThreadMarkers, WorkThreadRow } from '@ai-usage/report-core/work-thread-view';

/** A linked source with no observation must remain a visible unknown marker. */
export const threadDisplayMarkers = (row: Pick<WorkThreadRow, 'links' | 'markers'>): WorkThreadMarkers => {
  const local = [...row.markers.local];
  const pullRequests = [...row.markers.pullRequests];
  const jiraIssues = [...row.markers.jiraIssues];
  for (const link of row.links.filter((item) => item.detachedAt === null)) {
    const unknown = { key: link.key, latest: null, latestSuccessful: null };
    if (link.kind === 'branch' && !local.some((marker) => marker.key === link.key)) {
      local.push({ ...unknown, checkoutPath: null, lastSessionActivityAt: null, via: 'branch-link' });
    }
    if (link.kind === 'pull-request' && !pullRequests.some((marker) => marker.key === link.key)) {
      pullRequests.push({ ...unknown, mergeable: null, mergeStateStatus: null, role: null });
    }
    if (link.kind === 'jira-issue' && !jiraIssues.some((marker) => marker.key === link.key)) {
      jiraIssues.push(unknown);
    }
  }
  return { local, pullRequests, jiraIssues };
};

/** A checkout read as gone from disk whose last successful read still held local work. */
export const isLostCheckout = (remainder: WorkThreadRemainder): boolean =>
  remainder.kind === 'source-unavailable' && remainder.source === 'local' && remainder.outcome === 'missing';
export const LOST_CHECKOUT_COPY = 'Checkout gone from disk · local work was last seen there';

export const counted = (count: number, noun: string): string => `${count} ${count === 1 ? noun : `${noun}s`}`;

/** The last state a source established: its latest read when it succeeded, else its latest success. */
export const lastKnownFact = <Observation extends { readonly outcome: string }>(
  fact: WorkThreadFact<Observation>,
): Observation | null => (fact.latest?.outcome === 'observed' ? fact.latest : fact.latestSuccessful);

export const pullRequestNumber = (key: string): number | null => {
  const parsed = parseWorkThreadLinkKey('pull-request', key);
  return parsed?.kind === 'pull-request' ? parsed.number : null;
};
export const pullRequestRef = (key: string): string => {
  const number = pullRequestNumber(key);
  return number === null ? 'the PR' : `#${number}`;
};
export const ticketKey = (key: string): string | null => {
  const parsed = parseWorkThreadLinkKey('jira-issue', key);
  return parsed?.kind === 'jira-issue' ? parsed.key : null;
};

/** The changes git counted; `null` when it reported no count, so a dirty checkout never reads "0 changes". */
export const localChangeCount = (remainder: Extract<WorkThreadRemainder, { kind: 'local-files' }>): number | null => {
  const total = (remainder.modified ?? 0) + (remainder.staged ?? 0) + (remainder.untracked ?? 0);
  return total > 0 ? total : null;
};

/** Linked sessions as this machine read them: none read never means none ran elsewhere. */
export const threadSessionsLabel = (row: Pick<WorkThreadRow, 'sessionCount' | 'delegatedSessionCount'>): string => {
  if (row.sessionCount === 0 && row.delegatedSessionCount === 0) {
    return 'No sessions on this machine';
  }
  const delegated = row.delegatedSessionCount > 0 ? ` · ${row.delegatedSessionCount} delegated` : '';
  return `${counted(row.sessionCount, 'session')}${delegated}`;
};

export const runningSessionsLabel = (count: number): string => `${counted(count, 'session')} running`;
