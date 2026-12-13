import { describe, expect, test } from 'bun:test';
import { type CanonicalInstant, parseCanonicalInstant } from '@ai-usage/report-core/canonical-instant';
import type { PullRequestObservation } from '@ai-usage/report-core/work-attention';
import {
  pullRequestLinkKey,
  sessionLinkKey,
  type WorkThread,
  type WorkThreadLink,
} from '@ai-usage/report-core/work-thread';
import { deriveWorkThreadSituation, readWorkThread } from '@ai-usage/report-core/work-thread-situation';
import { WORK_THREAD_VIEW_BOUNDS } from '@ai-usage/report-core/work-thread-view';
import type { WorkThreadSessionEvidence } from '@ai-usage/usage-store/reader';
import {
  assembleWorkThreadDetail,
  assembleWorkThreadPage,
  assembleWorkThreadRows,
  assembleWorkThreadSources,
  mergeWorkThreadLinks,
  type WorkThreadFactRecords,
  type WorkThreadRowScope,
  type WorkThreadRunStates,
  workThreadRowFacts,
} from './work-thread-assembly';

const MACHINE = 'assembly-machine';
const NOW = parseCanonicalInstant('2026-10-24T12:00:00.000Z');
const KEPT = '13000000-0000-4000-8000-000000000001';
const MEMBER = '13000000-0000-4000-8000-000000000002';
const instant = (value: string): CanonicalInstant => parseCanonicalInstant(value);

const thread = (threadId = KEPT): WorkThread => ({
  createdAt: instant('2026-10-20T09:00:00.000Z'),
  doneAt: null,
  doneReason: null,
  followRevision: 1,
  followState: 'following',
  intent: 'change',
  machineId: MACHINE,
  note: null,
  objective: 'Assemble one task from its records.',
  origin: 'user',
  originKey: null,
  projectLabel: null,
  threadId,
  title: 'A task',
  updatedAt: instant('2026-10-20T09:00:00.000Z'),
  waitingFor: null,
  waitingOn: null,
});

const link = (key: string, overrides: Partial<WorkThreadLink> = {}): WorkThreadLink => ({
  createdAt: instant('2026-10-20T09:00:00.000Z'),
  detachedAt: null,
  key,
  kind: 'pull-request',
  linkId: crypto.randomUUID(),
  provenance: 'user',
  threadId: KEPT,
  ...overrides,
});

const evidence = (overrides: Partial<WorkThreadSessionEvidence> = {}): WorkThreadSessionEvidence => ({
  branchCheckouts: [],
  branchSessionLinks: [],
  generatedAt: null,
  revision: null,
  sessions: [],
  truncated: false,
  ...overrides,
});

const pullRequest = (overrides: Partial<PullRequestObservation> = {}): PullRequestObservation => ({
  accountLabel: 'Fixture account',
  baseRef: 'main',
  checksRollup: 'success',
  closedAt: null,
  createdAt: instant('2026-10-21T08:00:00.000Z'),
  draft: false,
  headRef: 'feat/assembly',
  host: 'github.example',
  machineId: MACHINE,
  mergedAt: null,
  number: 7,
  observedAt: instant('2026-10-24T11:00:00.000Z'),
  outcome: 'observed',
  outcomeMessage: null,
  repository: 'fixture/shop',
  reviewDecision: null,
  state: 'OPEN',
  title: 'A pull request',
  updatedAt: instant('2026-10-23T08:00:00.000Z'),
  unresolvedReviewThreads: 0,
  url: 'https://github.example/fixture/shop/pull/7',
  ...overrides,
});

const facts = (records: Partial<WorkThreadFactRecords> = {}) =>
  workThreadRowFacts({
    checkouts: [],
    jiraIssues: [],
    nativeRequests: new Map(),
    pullRequests: [],
    truncated: new Set(),
    ...records,
  });

const scope = (overrides: Partial<WorkThreadRowScope> = {}): WorkThreadRowScope => ({
  combinedThreads: [],
  events: [],
  evidence: evidence(),
  links: [],
  thread: thread(),
  ...overrides,
});

const RUN_STATES: WorkThreadRunStates = {
  runs: (['checkouts.status', 'github.pull-requests', 'jira.issues'] as const).map((sourceId) => ({
    disabled: false,
    failed: 0,
    machineId: MACHINE,
    message: null,
    observed: 1,
    ranAt: instant('2026-10-24T11:00:00.000Z'),
    sourceId,
  })),
  skipped: 0,
};

const linkedSessionRead = (parents: readonly (readonly [string, string | null, (readonly string[])?])[]) => {
  const sessions: WorkThreadSessionEvidence['sessions'] = parents.map(([id, parent, launches]) => ({
    campaign: null,
    desktop: null,
    firstPrompt: null,
    harness: launches ? 'claude' : 'codex',
    member: {
      activeAt: null,
      branch: null,
      campaignRoot: false,
      checkoutPath: null,
      delegatedSessions: (launches ?? []).map((sourceSessionId) => ({ harness: 'codex', sourceSessionId })),
      delegatedSessionsTruncated: false,
      durationMs: null,
      machineId: MACHINE,
      origin: parent === null ? 'human' : 'subagent',
      parentSourceSessionId: parent,
      projectLabel: null,
      rowId: `row-${id}`,
      sourceSessionId: id,
      startedAt: NOW,
      title: id,
    },
    volume: null,
  }));
  const links = sessions.map(({ harness, member }) =>
    link(sessionLinkKey({ harness, machineId: MACHINE, sessionId: member.sourceSessionId }), { kind: 'session' }),
  );
  const [read] = assembleWorkThreadRows([scope({ links, evidence: evidence({ sessions }) })], facts(), NOW);
  if (!read) {
    throw new Error('Expected a task with linked sessions');
  }
  return read;
};

describe('work thread assembly', () => {
  test('a child listed before its cyclic parents appears once under its parent with one timeline root', () => {
    const read = linkedSessionRead([
      ['child', 'left'],
      ['left', 'right'],
      ['right', 'left'],
    ]);
    expect(read.episodes.map((episode) => episode.sourceSessionId)).toEqual(['left']);
    expect(read.episodes[0]?.children.map((child) => child.sourceSessionId)).toEqual(['child', 'right']);
    expect(read.episodes[0]?.children.every((child) => child.children.length === 0)).toBe(true);
    expect(read.row.marks.map((mark) => mark.label)).toEqual(['left']);
    expect(read.row.sessionCount).toBe(3);
    expect(read.truncated.has('sessions')).toBe(true);
    expect(read.row.volume.incomplete).toBe(true);
  });

  test('a separately linked child stays visible when every cyclic parent is a delegated session', () => {
    const read = linkedSessionRead([
      ['launcher', null, ['left', 'right']],
      ['child', 'left'],
      ['left', 'right'],
      ['right', 'left'],
    ]);
    expect(read.episodes.map((episode) => episode.sourceSessionId).sort()).toEqual(['child', 'launcher']);
    expect(read.row.sessionCount).toBe(2);
    expect(read.row.delegatedSessionCount).toBe(0);
    expect(read.truncated.has('sessions')).toBe(true);
  });

  test('a self-parent is a visible cycle with incomplete evidence', () => {
    const read = linkedSessionRead([['left', 'left']]);
    expect(read.episodes.map((episode) => episode.sourceSessionId)).toEqual(['left']);
    expect(read.truncated.has('sessions')).toBe(true);
    expect(read.row.volume.incomplete).toBe(true);
  });

  test('a cycle member omitted by the child cap cannot become a second root', () => {
    const { maxEpisodeChildren } = WORK_THREAD_VIEW_BOUNDS;
    const children = Array.from({ length: maxEpisodeChildren }, (_, index) => [`child-${index}`, 'left'] as const);
    const read = linkedSessionRead([['left', 'right'], ...children, ['right', 'left']]);
    expect(read.episodes.map((episode) => episode.sourceSessionId)).toEqual(['left']);
    expect(read.episodes[0]?.children).toHaveLength(maxEpisodeChildren);
    expect(read.row.sessionCount).toBe(maxEpisodeChildren + 1);
    expect(read.evidence.sessions).toHaveLength(maxEpisodeChildren + 2);
    expect(read.truncated.has('sessions')).toBe(true);
  });

  test('a linked child beyond the child limit stays in the evidence without becoming a root', () => {
    const { maxEpisodeChildren } = WORK_THREAD_VIEW_BOUNDS;
    const children = Array.from({ length: maxEpisodeChildren }, (_, index) => [`child-${index}`, 'left'] as const);
    const read = linkedSessionRead([['left', 'right'], ['right', 'left'], ...children]);
    expect(read.episodes.map((episode) => episode.sourceSessionId)).toEqual(['left']);
    expect(read.episodes[0]?.children).toHaveLength(maxEpisodeChildren);
    expect(read.row.sessionCount).toBe(maxEpisodeChildren + 1);
    expect(read.evidence.sessions).toHaveLength(maxEpisodeChildren + 2);
    expect(read.truncated.has('sessions')).toBe(true);
  });

  test('a merged pull request closed within a minute of its merge yields one merged fact event', () => {
    const mergedAt = instant('2026-10-23T14:00:00.000Z');
    const observation = pullRequest({
      closedAt: instant('2026-10-23T14:00:30.000Z'),
      history: {
        complete: true,
        items: [{ actor: 'fixture-author', at: instant('2026-10-23T14:00:30.000Z'), kind: 'closed' }],
      },
      mergedAt,
      state: 'MERGED',
    });
    const key = pullRequestLinkKey(observation);
    const [read] = assembleWorkThreadRows(
      [scope({ links: [link(key)] })],
      facts({ pullRequests: [{ latest: observation, latestObserved: null }] }),
      NOW,
    );
    expect(read?.factEvents.map((event) => [event.kind, event.at])).toEqual([
      ['pull-request-opened', instant('2026-10-21T08:00:00.000Z')],
      ['pull-request-merged', mergedAt],
    ]);
    expect(read?.row.marks.filter((mark) => mark.fact !== null).map((mark) => mark.label)).toEqual([
      'PR #7 opened',
      'PR #7 merged',
    ]);
  });

  test("a combined task's member links merge into the kept task, whose own copy wins", () => {
    const own = link('github.example/fixture/shop#7', { linkId: 'own-copy' });
    const memberCopy = link('github.example/Fixture/Shop#7', { linkId: 'member-copy', threadId: MEMBER });
    const memberOnly = link('jira:default/SHOP-1', { kind: 'jira-issue', linkId: 'member-only', threadId: MEMBER });
    const detached = link('github.example/fixture/shop#8', {
      detachedAt: instant('2026-10-22T09:00:00.000Z'),
      linkId: 'member-detached',
      threadId: MEMBER,
    });
    const merged = mergeWorkThreadLinks(KEPT, [own], [{ threadId: MEMBER, title: 'A member' }], {
      linksByThread: new Map([[MEMBER, [memberCopy, memberOnly, detached]]]),
    });
    expect(merged.map((item) => [item.linkId, item.threadId])).toEqual([
      ['own-copy', KEPT],
      ['member-only', KEPT],
      ['member-detached', KEPT],
    ]);
  });

  test('a source whose fact read was truncated reads truncated, even after a successful run', () => {
    const reads = assembleWorkThreadRows([scope()], facts({ truncated: new Set(['github']) }), NOW);
    const sources = assembleWorkThreadSources(RUN_STATES, { kind: 'rows', reads }, MACHINE);
    expect(sources.map((source) => [source.source, source.state])).toEqual([
      ['checkouts', 'ok'],
      ['github', 'truncated'],
      ['jira', 'ok'],
      ['sessions', 'never-run'],
    ]);
  });

  test('an empty page reads its sessions source from the served revision alone', () => {
    const empty = (served: Partial<WorkThreadSessionEvidence>) =>
      assembleWorkThreadSources(RUN_STATES, { kind: 'empty-page', evidence: evidence(served) }, MACHINE).find(
        (source) => source.source === 'sessions',
      );
    expect(empty({})).toEqual({ lastRunAt: null, message: null, source: 'sessions', state: 'never-run' });
    const generatedAt = instant('2026-10-24T10:00:00.000Z');
    expect(empty({ generatedAt, revision: 'revision-1' })).toEqual({
      lastRunAt: generatedAt,
      message: null,
      source: 'sessions',
      state: 'ok',
    });
  });

  test('the detail keeps the newest detached links within the bound and says older ones are omitted', () => {
    const detachedLinks = Array.from({ length: 66 }, (_, index) =>
      link(`github.example/fixture/shop#${100 + index}`, {
        detachedAt: instant(`2026-10-22T09:${String(index % 60).padStart(2, '0')}:00.000Z`),
        linkId: `detached-${String(index).padStart(2, '0')}`,
      }),
    );
    const detail = assembleWorkThreadDetail(
      {
        combinedInto: null,
        facts: facts(),
        runStates: RUN_STATES,
        scope: scope({ links: detachedLinks }),
        skippedEvents: 2,
      },
      NOW,
    );
    expect(detail.detachedLinks).toHaveLength(64);
    expect(detail.skippedEvents).toBe(2);
    expect(detail.generatedAt).toBe(NOW);
    expect(detail.sources.find((source) => source.source === 'github')).toMatchObject({
      message: 'Older detached links are omitted from this history.',
      state: 'truncated',
    });
    expect(detail.sources.find((source) => source.source === 'jira')?.state).toBe('ok');
  });
});

describe('a page serves each row with its reading', () => {
  const SESSION = sessionLinkKey({ harness: 'codex', machineId: MACHINE, sessionId: 'one' });
  const withSession = scope({ links: [link(SESSION, { kind: 'session' })], evidence: evidence({ truncated: true }) });
  const withoutSession = scope({ thread: thread(MEMBER) });

  test('the sources come first and never read the reading', () => {
    const reads = assembleWorkThreadRows([withSession, withoutSession], facts(), NOW);
    const sources = assembleWorkThreadSources(RUN_STATES, { kind: 'rows', reads }, MACHINE);
    const page = assembleWorkThreadPage(RUN_STATES, { kind: 'rows', reads }, MACHINE, NOW);
    expect(page.sources).toEqual(sources);
    // The same rows with their readings attached measure the same sources.
    const served = reads.map((read, index) => ({ ...read, row: page.rows[index] ?? read.row }));
    expect(assembleWorkThreadSources(RUN_STATES, { kind: 'rows', reads: served }, MACHINE)).toEqual(sources);
    expect(page.rows.map((row) => row.thread.threadId)).toEqual([KEPT, MEMBER]);
  });

  test("a served row's situation is the row's own with the sessions remainder of the page's sources", () => {
    const reads = assembleWorkThreadRows([withSession, withoutSession], facts(), NOW);
    const page = assembleWorkThreadPage(RUN_STATES, { kind: 'rows', reads }, MACHINE, NOW);
    expect(page.sources.find((source) => source.source === 'sessions')?.state).toBe('truncated');
    const [sessionRow, plainRow] = page.rows;
    const [sessionRead, plainRead] = reads;
    if (!(sessionRow && plainRow && sessionRead && plainRead)) {
      throw new Error('Expected two served rows');
    }
    const sessionsRemainder = {
      key: SESSION,
      observedAt: null,
      source: 'sessions' as const,
      kind: 'source-unavailable' as const,
      outcome: 'truncated',
    };
    expect(sessionRow.reading.situation).toEqual(deriveWorkThreadSituation(sessionRead.row, NOW, [sessionsRemainder]));
    expect(sessionRow.reading.situation.remainders).toContainEqual(sessionsRemainder);
    // The truncated sessions source is on the rows that have sessions only.
    expect(plainRow.reading.situation).toEqual(deriveWorkThreadSituation(plainRead.row, NOW));
    expect(plainRow.reading.situation.remainders.some((item) => item.source === 'sessions')).toBe(false);
    expect(plainRow.reading).toEqual(readWorkThread(plainRead.row, page.sources, NOW));
  });

  test('an empty page has no rows, and its sources say whether a served revision exists', () => {
    const generatedAt = instant('2026-10-24T10:00:00.000Z');
    const page = assembleWorkThreadPage(
      RUN_STATES,
      { kind: 'empty-page', evidence: evidence({ generatedAt, revision: 'revision-1' }) },
      MACHINE,
      NOW,
    );
    expect(page.rows).toEqual([]);
    expect(page.sources.find((source) => source.source === 'sessions')).toMatchObject({ state: 'ok' });
  });

  test('the detail reads its row from its sources after the omitted detached links are counted', () => {
    const revision = { generatedAt: instant('2026-10-24T11:00:00.000Z'), revision: 'revision-1' };
    const detached = Array.from({ length: 65 }, (_, index) =>
      link(sessionLinkKey({ harness: 'codex', machineId: MACHINE, sessionId: `old-${index}` }), {
        detachedAt: instant(`2026-10-22T09:${String(index % 60).padStart(2, '0')}:00.000Z`),
        kind: 'session',
        linkId: `detached-${String(index).padStart(2, '0')}`,
      }),
    );
    const detail = assembleWorkThreadDetail(
      {
        combinedInto: null,
        facts: facts(),
        runStates: RUN_STATES,
        scope: scope({ links: [link(SESSION, { kind: 'session' }), ...detached], evidence: evidence(revision) }),
        skippedEvents: 0,
      },
      NOW,
    );
    expect(detail.sources.find((source) => source.source === 'sessions')?.state).toBe('truncated');
    expect(detail.row.reading).toEqual(readWorkThread(detail.row, detail.sources, NOW));
    expect(detail.row.reading.situation.remainders).toContainEqual(
      expect.objectContaining({ key: SESSION, source: 'sessions', kind: 'source-unavailable', outcome: 'truncated' }),
    );
  });
});
