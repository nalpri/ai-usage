import { expect, test } from 'bun:test';
import { parseCanonicalInstant } from '@ai-usage/report-core/canonical-instant';
import type { PullRequestObservation } from '@ai-usage/report-core/work-attention';
import { pullRequestLinkKey, type WorkThreadLink } from '@ai-usage/report-core/work-thread';
import { readWorkThread } from '@ai-usage/report-core/work-thread-situation';
import type { WorkThreadAssembledRow, WorkThreadPullRequestMarker } from '@ai-usage/report-core/work-thread-view';
import { threadLifecycle, threadLifecycleSummary } from './work-thread-lifecycle';

const now = parseCanonicalInstant('2026-10-24T12:00:00.000Z');
const threadId = '13000000-0000-4000-8000-000000000001';

const lifecycle = (pullRequests: readonly WorkThreadPullRequestMarker[], links: readonly WorkThreadLink[] = []) => {
  const row: WorkThreadAssembledRow = {
    afterDone: null,
    combinedThreads: [],
    delegatedSessionCount: 0,
    firstActivityAt: now,
    lastActivityAt: now,
    links,
    markers: { local: [], pullRequests, jiraIssues: [] },
    marks: [],
    nativeRequestCoverage: 'complete',
    nativeRequests: [],
    runningSessions: 0,
    sessionCount: 0,
    thread: {
      createdAt: now,
      doneAt: null,
      doneReason: null,
      followRevision: 1,
      followState: 'following',
      intent: 'change',
      machineId: 'test',
      note: null,
      objective: null,
      origin: 'user',
      originKey: null,
      projectLabel: 'Example',
      threadId,
      title: 'Update the checkout',
      updatedAt: now,
      waitingFor: null,
      waitingOn: null,
    },
    volume: {
      apiValue: { knownCost: 0, state: 'zero', unpricedFreshTokens: 0 },
      coverage: 'complete',
      incomplete: false,
      measuredSessions: 0,
      partialSessions: 0,
      rootOwnedSessions: 0,
      unmeasuredSessions: 0,
    },
  };
  return threadLifecycle({ ...row, reading: readWorkThread(row, [], now) });
};

const pullRequest = (
  number: number,
  checksRollup: PullRequestObservation['checksRollup'],
  observedAt = now,
): WorkThreadPullRequestMarker => {
  const latest: PullRequestObservation = {
    accountLabel: null,
    baseRef: 'main',
    checksRollup,
    draft: false,
    headRef: 'topic',
    host: 'github.example',
    machineId: 'test',
    mergedAt: null,
    number,
    observedAt,
    outcome: 'observed',
    outcomeMessage: null,
    repository: 'acme/shop',
    reviewDecision: null,
    state: 'OPEN',
    title: 'Change',
    updatedAt: observedAt,
    url: null,
  };
  return {
    key: pullRequestLinkKey(latest),
    latest,
    latestSuccessful: latest,
    mergeable: 'mergeable',
    mergeStateStatus: 'CLEAN',
    role: 'author',
  };
};

test('a task with links and no observations marks all eight steps unread', () => {
  const link = (kind: WorkThreadLink['kind'], key: string, index: number): WorkThreadLink => ({
    createdAt: now,
    detachedAt: null,
    key,
    kind,
    linkId: `14000000-0000-4000-8000-00000000000${index}`,
    provenance: 'user',
    threadId,
  });
  const steps = lifecycle(
    [],
    [
      link('session', 'session:test/codex/example', 1),
      link('branch', 'branch:github.example/acme/shop@topic', 2),
      link('pull-request', 'github.example/acme/shop#12', 3),
      link('jira-issue', 'jira:default/SHOP-15', 4),
    ],
  );
  expect(steps).toHaveLength(8);
  expect(steps.every((step) => step.state === 'unread')).toBe(true);
  expect(threadLifecycleSummary(steps)).toBe(
    'Sessions: Linked sessions could not be read; Push: Checkout not read on this machine; ' +
      'Pull request: State of #12 unknown; Checks: State of #12 unknown; Review: State of #12 unknown; ' +
      'Merge: State of #12 unknown; Disk: Checkout not read on this machine; Ticket: SHOP-15 state unknown',
  );
});

test('the first current failure wins over pending, stale and passing checks in both orders', () => {
  const stale = pullRequest(5, 'failure', parseCanonicalInstant('2026-10-01T12:00:00.000Z'));
  const other = [stale, pullRequest(6, 'pending'), pullRequest(7, 'success')];
  const left = pullRequest(8, 'failure');
  const right = pullRequest(9, 'failure');
  for (const { markers, detail } of [
    { markers: [...other, left, right], detail: 'Checks failing on #8' },
    { markers: [right, left, ...other], detail: 'Checks failing on #9' },
  ]) {
    const steps = lifecycle(markers);
    expect(steps.find((step) => step.key === 'checks')).toMatchObject({ state: 'failed', detail });
    expect(threadLifecycleSummary(steps)).toContain(`Checks: ${detail};`);
  }
  expect(lifecycle(other).find((step) => step.key === 'checks')).toMatchObject({
    state: 'running',
    detail: 'Checks running on #6',
  });
});
