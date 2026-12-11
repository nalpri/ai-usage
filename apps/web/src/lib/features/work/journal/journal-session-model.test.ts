import { describe, expect, test } from 'bun:test';
import type {
  WorkJournalSessionOutput,
  WorkJournalSessionPullRequestWire,
  WorkJournalSessionVolumeWire,
} from '@ai-usage/web-contract/work';
import {
  isSessionCardEmpty,
  sessionBranchSpan,
  sessionCardCoversPullRequests,
  sessionDetailHref,
  sessionPeerWords,
  sessionPullRequestFold,
  sessionPullRequestKey,
  sessionPullRequestNeedsAuthor,
  sessionPullRequestWords,
  sessionSpanWords,
  sessionVolumeWords,
} from './journal-session-model';

const pullRequest = (
  overrides: Partial<WorkJournalSessionPullRequestWire> = {},
): WorkJournalSessionPullRequestWire => ({
  checks: 'success',
  draft: false,
  number: 12,
  observedAt: '2026-12-11T12:00:00.000Z',
  repository: 'o/r',
  reviewDecision: null,
  state: 'open',
  tie: 'session',
  title: 'Port the journal',
  unresolvedReviewThreads: 0,
  url: 'https://github.com/o/r/pull/12',
  ...overrides,
});

const volume = (overrides: Partial<WorkJournalSessionVolumeWire> = {}): WorkJournalSessionVolumeWire => ({
  apiValue: { knownCost: 12.5, state: 'measured', unpricedFreshTokens: 0 },
  calls: 42,
  tokens: { cacheRead: 2_400_000, cacheWrite: 180_000, input: 900, output: 31_000 },
  ...overrides,
});

const card = (overrides: Partial<WorkJournalSessionOutput> = {}): WorkJournalSessionOutput => ({
  branches: [],
  branchesPartial: false,
  desktopRefused: 0,
  cliSessionId: 'abc-123',
  launched: [],
  launchedCount: 0,
  launchedFrom: null,
  omittedBranches: 0,
  pullRequests: [],
  report: null,
  reportGeneratedAt: null,
  repository: null,
  ...overrides,
});

describe('the days a branch was seen on', () => {
  const span = (firstSeenAt: string | null, lastSeenAt: string | null, timeZone = 'UTC') =>
    sessionBranchSpan({ firstSeenAt, lastSeenAt }, timeZone);

  test('one day, a span inside a month, a span across months', () => {
    expect(span('2026-12-09T08:00:00.000Z', '2026-12-09T19:00:00.000Z')).toBe('9 Dec');
    expect(span('2026-12-09T08:00:00.000Z', '2026-12-11T19:00:00.000Z')).toBe('9 – 11 Dec');
    expect(span('2026-11-29T08:00:00.000Z', '2026-12-02T19:00:00.000Z')).toBe('29 Nov – 2 Dec');
  });

  test('the day is the reader’s, and one known end stands for both', () => {
    expect(span('2026-12-09T23:30:00.000Z', '2026-12-09T23:40:00.000Z', 'Europe/Paris')).toBe('10 Dec');
    expect(span(null, '2026-12-09T19:00:00.000Z')).toBe('9 Dec');
    expect(span(null, null)).toBeNull();
  });
});

describe('a pull request in words', () => {
  test('a merged or closed one says only that; one never observed says so', () => {
    expect(sessionPullRequestWords(pullRequest({ checks: 'failure', state: 'merged' }))).toBe('merged');
    expect(sessionPullRequestWords(pullRequest({ state: 'closed' }))).toBe('closed');
    expect(sessionPullRequestWords(pullRequest({ checks: null, state: null }))).toBe('not observed on GitHub');
  });

  test('an open one adds draft, checks, review and unresolved threads', () => {
    expect(sessionPullRequestWords(pullRequest())).toBe('open, checks passing');
    expect(
      sessionPullRequestWords(
        pullRequest({
          checks: 'failure',
          draft: true,
          reviewDecision: 'changes-requested',
          unresolvedReviewThreads: 2,
        }),
      ),
    ).toBe('draft, checks failing, changes requested, 2 unresolved threads');
    expect(sessionPullRequestWords(pullRequest({ checks: 'unknown', unresolvedReviewThreads: 1 }))).toBe(
      'open, 1 unresolved thread',
    );
    expect(sessionPullRequestWords(pullRequest({ checks: 'pending', reviewDecision: 'approved' }))).toBe(
      'open, checks running, approved',
    );
  });

  test('it asks something of its author only while open', () => {
    expect(sessionPullRequestNeedsAuthor(pullRequest())).toBe(false);
    expect(sessionPullRequestNeedsAuthor(pullRequest({ checks: 'failure' }))).toBe(true);
    expect(sessionPullRequestNeedsAuthor(pullRequest({ reviewDecision: 'changes-requested' }))).toBe(true);
    expect(sessionPullRequestNeedsAuthor(pullRequest({ unresolvedReviewThreads: 3 }))).toBe(true);
    expect(sessionPullRequestNeedsAuthor(pullRequest({ checks: 'failure', state: 'merged' }))).toBe(false);
  });

  test('its key tells apart one number in two repositories', () => {
    expect(sessionPullRequestKey(pullRequest())).toBe('o/r#12');
    expect(sessionPullRequestKey(pullRequest({ repository: 'o/other' }))).toBe('o/other#12');
  });
});

describe('a volume in words', () => {
  test('a measured value is whole; tokens are named one by one', () => {
    expect(sessionVolumeWords(volume())).toEqual({
      output: '31,000',
      tokens: '900 input, 2.4M cache read, 180k cache written',
      value: '$12.50',
      valueNote: null,
    });
  });

  test('a partially measured value is a lower bound and says what it leaves out', () => {
    const words = sessionVolumeWords(
      volume({ apiValue: { knownCost: 3, state: 'partially measured', unpricedFreshTokens: 5000 } }),
    );
    expect(words.value).toBe('≥ $3.00');
    expect(words.valueNote).toContain('5,000 tokens');
  });

  test('a value with no priced part has no figure, only what it leaves out', () => {
    const words = sessionVolumeWords(
      volume({ apiValue: { knownCost: 0, state: 'partially measured', unpricedFreshTokens: 19_405_214 } }),
    );
    expect(words.value).toBeNull();
    expect(words.valueNote).toContain('19.4M tokens');
  });
});

describe('a long list of pull requests', () => {
  const settled = (count: number, state: 'closed' | 'merged' | null) =>
    Array.from({ length: count }, (_, index) =>
      pullRequest({ number: 100 + index + (state === null ? 500 : 0), state }),
    );

  test('a short list is shown whole', () => {
    const list = [pullRequest(), ...settled(6, 'merged')];
    expect(sessionPullRequestFold(list)).toEqual({ folded: [], foldedWords: null, shown: list });
  });

  test('many settled ones fold behind their count; the open ones stay in sight', () => {
    const open = pullRequest({ number: 1 });
    const fold = sessionPullRequestFold([
      ...settled(5, 'merged'),
      open,
      ...settled(2, null),
      pullRequest({ number: 2, state: 'closed' }),
    ]);
    expect(fold.shown).toEqual([open]);
    expect(fold.folded).toHaveLength(8);
    expect(fold.foldedWords).toBe('5 merged, 1 closed, 2 not observed on GitHub');
  });
});

describe('the rest of the card', () => {
  const report = (startedAt: string | null, endedAt: string | null) => ({
    endedAt,
    own: volume(),
    rowId: 'row 1/2',
    startedAt,
    subAgents: { count: 0, measured: 0, volume: volume() },
    turns: null,
  });

  test('the span of the session’s row, when both ends are known and ordered', () => {
    expect(sessionSpanWords(report('2026-12-11T08:00:00.000Z', '2026-12-11T10:30:00.000Z'))).toBe('2h 30m');
    expect(sessionSpanWords(report('2026-12-03T15:49:05.000Z', '2026-12-10T16:40:11.000Z'))).toBe('7 days');
    expect(sessionSpanWords(report('2026-12-09T08:00:00.000Z', '2026-12-10T20:00:00.000Z'))).toBe('36h');
    expect(sessionSpanWords(report(null, '2026-12-11T10:30:00.000Z'))).toBeNull();
    expect(sessionSpanWords(report('2026-12-11T10:30:00.000Z', '2026-12-11T10:30:00.000Z'))).toBeNull();
  });

  test('the session’s page in the report encodes its row id', () => {
    expect(sessionDetailHref('row 1/2')).toBe('/sessions/row%201%2F2');
  });

  test('other sessions on a branch are counted, and a cut list says so', () => {
    const peer = { harness: 'Codex', rowId: null, startedAt: null, title: null };
    expect(sessionPeerWords({ peerCount: 0, peers: [] })).toBeNull();
    expect(sessionPeerWords({ peerCount: 1, peers: [peer] })).toBe('1 other session:');
    expect(sessionPeerWords({ peerCount: 9, peers: [peer, peer] })).toBe('9 other sessions, the 2 most recent:');
  });

  test('a card is empty only when the store knows nothing', () => {
    expect(isSessionCardEmpty(card())).toBe(true);
    expect(
      isSessionCardEmpty(
        card({ launchedFrom: { cliSessionId: null, createdAt: null, lastActivityAt: null, title: 'Parent' } }),
      ),
    ).toBe(false);
    expect(isSessionCardEmpty(card({ pullRequests: [pullRequest()] }))).toBe(false);
  });

  test('the card covers the registry only when it lists every pull request the registry names', () => {
    const branch = {
      directory: null,
      firstSeenAt: null,
      lastSeenAt: null,
      name: 'b',
      peerCount: 0,
      peers: [],
      pullRequests: [pullRequest()],
      shared: false,
    };
    const registry = (open: number[], merged: number[] = [], other = 0) => ({
      merged: merged.map((number) => ({ number })),
      open: open.map((number) => ({ number })),
      other,
    });
    expect(sessionCardCoversPullRequests(card({ branches: [branch] }), registry([12]))).toBe(true);
    expect(sessionCardCoversPullRequests(card({ pullRequests: [pullRequest()] }), registry([], [12]))).toBe(true);
    // A pull request declared since the last collection is in the registry only: its list stays.
    expect(sessionCardCoversPullRequests(card({ branches: [branch] }), registry([12, 13]))).toBe(false);
    expect(sessionCardCoversPullRequests(card(), registry([12]))).toBe(false);
    // A registry count carries no number to match.
    expect(sessionCardCoversPullRequests(card({ branches: [branch] }), registry([12], [], 1))).toBe(false);
    expect(isSessionCardEmpty(card({ desktopRefused: 1 }))).toBe(false);
  });
});
