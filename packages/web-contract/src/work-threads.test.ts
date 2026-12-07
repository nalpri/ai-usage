import { describe, expect, test } from 'bun:test';
import { parseWorkThreadCommand, WORK_THREAD_BOUNDS } from '@ai-usage/report-core/work-thread';
import {
  WORK_THREAD_PLAIN_REMAINDER_KINDS,
  WORK_THREAD_REMAINDER_KINDS,
} from '@ai-usage/report-core/work-thread-situation';
import { WORK_THREAD_VIEW_BOUNDS } from '@ai-usage/report-core/work-thread-view';
import { parse, safeParse } from 'valibot';
import {
  workThreadEpisodeSchema,
  workThreadRowSchema,
  workThreadsCommandInputSchema,
  workThreadsCommandOutputSchema,
  workThreadsContract,
  workThreadsDetailDataSchema,
  workThreadsDetailInputSchema,
  workThreadsDetailOutputSchema,
  workThreadsListInputSchema,
  workThreadsListOutputSchema,
} from './work-threads';

const id = '10000000-0000-4000-8000-000000000001';
const at = '2026-10-24T10:00:00.000Z';
const query = { cursor: null, limit: 50, project: null, search: null, tab: 'open' } as const;
const base = {
  commandId: id,
  expectedRevision: 1,
  op: 'set-follow-state',
  threadId: id,
  to: 'done',
  reason: null,
  waitingFor: null,
  waitingOn: null,
  acknowledgedRemainders: ['PR remains open'],
};
const episode = {
  nativeRequests: [],
  activeMs: 60_000,
  children: [],
  endedAt: at,
  firstPrompt: null,
  harness: 'codex',
  lastInstruction: null,
  launchedBy: null,
  linkKey: 'session:test/codex/one',
  machineId: 'test',
  origin: 'human',
  projectLabel: 'Test',
  question: null,
  result: null,
  resume: { kind: 'none', reason: 'No verified resume command.' },
  running: false,
  sourceSessionId: 'one',
  spanMs: 3_600_000,
  startedAt: at,
  title: 'Synthetic session',
};
const row = {
  nativeRequests: [],
  nativeRequestCoverage: 'complete',
  afterDone: null,
  combinedThreads: [],
  delegatedSessionCount: 20,
  firstActivityAt: at,
  lastActivityAt: at,
  links: [],
  markers: { jiraIssues: [], local: [], pullRequests: [] },
  marks: [],
  reading: {
    band: 'in-flight',
    situation: {
      action: 'copy-context',
      hint: 'undecided',
      reason: 'source-unknown',
      remainders: [{ key: id, observedAt: null, source: 'sessions', kind: 'source-unknown' }],
    },
    waitSince: { at, basis: 'activity' },
  },
  runningSessions: 0,
  sessionCount: 1,
  thread: {
    createdAt: at,
    updatedAt: at,
    doneAt: null,
    doneReason: null,
    followRevision: 1,
    followState: 'following',
    intent: 'analysis',
    machineId: 'test',
    note: null,
    objective: null,
    origin: 'user',
    originKey: null,
    projectLabel: 'Test',
    threadId: id,
    title: 'Synthetic analysis',
    waitingFor: null,
    waitingOn: null,
  },
  volume: {
    apiValue: { knownCost: 1.25, state: 'partially measured', unpricedFreshTokens: 400 },
    coverage: 'partial',
    measuredSessions: 18,
    rootOwnedSessions: 1,
    unmeasuredSessions: 2,
  },
};

describe('Work thread wire contract', () => {
  test('delegated count is required and remains separate from linked roots', () => {
    expect(parse(workThreadRowSchema, row)).toMatchObject({ sessionCount: 1, delegatedSessionCount: 20 });
    expect(parse(workThreadRowSchema, { ...row, delegatedSessionCount: 0 }).delegatedSessionCount).toBe(0);
    expect(
      parse(workThreadRowSchema, { ...row, delegatedSessionCount: Number.MAX_SAFE_INTEGER }).delegatedSessionCount,
    ).toBe(Number.MAX_SAFE_INTEGER);
    const { delegatedSessionCount: _omitted, ...missingCount } = row;
    expect(safeParse(workThreadRowSchema, missingCount).success).toBe(false);
    for (const delegatedSessionCount of [
      -1,
      0.5,
      Number.MAX_SAFE_INTEGER + 1,
      Number.POSITIVE_INFINITY,
      Number.NaN,
      '2',
      null,
      undefined,
    ]) {
      expect(safeParse(workThreadRowSchema, { ...row, delegatedSessionCount }).success).toBe(false);
    }
  });
  test('a reading is required and strict, with one shape per remainder kind', () => {
    const evidence = { key: 'github.com/test/repo#42', observedAt: at, source: 'github' } as const;
    const request = {
      key: 'request',
      sessionKey: 'session:test/codex/one',
      machineId: 'test',
      harness: 'codex',
      sourceSessionId: 'one',
      callId: null,
      questionId: null,
      askedAt: at,
      answeredAt: null,
      observedAt: at,
      text: 'Choose?',
      state: 'open',
      evidence: 'codex-request-user-input',
      detail: 'No attributable answer.',
    } as const;
    // Wire values: the brand on `observedAt` belongs to report-core, not to the JSON the schema reads.
    const every = [
      { ...evidence, source: 'sessions', kind: 'native-request', request },
      { ...evidence, source: 'local', kind: 'local-files', modified: 1, staged: null, untracked: 0 },
      { ...evidence, kind: 'unpushed-commits', count: 2 },
      { ...evidence, kind: 'running-session', count: 1 },
      { ...evidence, kind: 'unresolved-review-threads', count: 3 },
      { ...evidence, kind: 'merge-conflict', baseRef: 'main' },
      { ...evidence, kind: 'behind-base', baseRef: null },
      { ...evidence, kind: 'source-unavailable', outcome: 'network' },
      ...WORK_THREAD_PLAIN_REMAINDER_KINDS.map((kind) => ({ ...evidence, kind })),
    ];
    expect(new Set(every.map((item) => item.kind))).toEqual(new Set(WORK_THREAD_REMAINDER_KINDS));
    const withRemainders = (remainders: readonly unknown[]) => ({
      ...row,
      reading: { ...row.reading, situation: { ...row.reading.situation, remainders } },
    });
    expect<unknown>(parse(workThreadRowSchema, withRemainders(every)).reading.situation.remainders).toEqual(every);
    const { reading: _omitted, ...missingReading } = row;
    expect(safeParse(workThreadRowSchema, missingReading).success).toBe(false);
    for (const reading of [
      { ...row.reading, extra: true },
      { ...row.reading, band: 'later' },
      { ...row.reading, waitSince: { at, basis: 'observed' } },
      { ...row.reading, waitSince: { at: 'yesterday', basis: 'activity' } },
      { ...row.reading, situation: { ...row.reading.situation, hint: 'blocked' } },
      { ...row.reading, situation: { ...row.reading.situation, reason: 'nothing' } },
      { ...row.reading, situation: { ...row.reading.situation, action: 'merge' } },
    ]) {
      expect(safeParse(workThreadRowSchema, { ...row, reading }).success).toBe(false);
    }
    for (const remainder of [
      { ...evidence, kind: 'unknown-kind' },
      { ...evidence, kind: 'open-pr', count: 1 },
      { ...evidence, kind: 'unpushed-commits' },
      { ...evidence, kind: 'unpushed-commits', count: -1 },
      { ...evidence, kind: 'merge-conflict' },
      { ...evidence, kind: 'source-unavailable', outcome: '' },
      { ...evidence, kind: 'native-request', request: { ...request, extra: true } },
      { ...evidence, source: 'disk', kind: 'open-pr' },
      { ...evidence, key: '', kind: 'open-pr' },
    ]) {
      expect(safeParse(workThreadRowSchema, withRemainders([remainder])).success).toBe(false);
    }
    // The bound holds what a row can produce: its native requests, every marker list and link, the task's own.
    const bound =
      WORK_THREAD_VIEW_BOUNDS.maxNativeRequests + (5 + 9 + 3 + 1) * WORK_THREAD_BOUNDS.maxLinksPerThread + 4;
    const many = Array.from({ length: bound }, () => ({ ...evidence, kind: 'source-unknown' }));
    expect(safeParse(workThreadRowSchema, withRemainders(many)).success).toBe(true);
    expect(safeParse(workThreadRowSchema, withRemainders([...many, many[0]])).success).toBe(false);
  });
  test('a task volume is required, exact, and its API value obeys the domain measurement', () => {
    expect(row.volume).toEqual(parse(workThreadRowSchema, row).volume);
    const zero = { knownCost: 0, state: 'zero', unpricedFreshTokens: 0 };
    expect(
      parse(workThreadRowSchema, { ...row, volume: { ...row.volume, apiValue: zero, coverage: 'complete' } }).volume,
    ).toMatchObject({ apiValue: zero, coverage: 'complete' });
    const { volume: _omitted, ...missingVolume } = row;
    expect(safeParse(workThreadRowSchema, missingVolume).success).toBe(false);
    for (const volume of [
      { ...row.volume, extra: true },
      { ...row.volume, freshTokens: 400 },
      { ...row.volume, measuredSessions: -1 },
      { ...row.volume, rootOwnedSessions: 0.5 },
      { ...row.volume, unmeasuredSessions: null },
      { ...row.volume, coverage: 'unknown' },
      { ...row.volume, apiValue: { knownCost: 1, state: 'zero', unpricedFreshTokens: 0 } },
      { ...row.volume, apiValue: { knownCost: 1, state: 'measured', unpricedFreshTokens: 5 } },
      { ...row.volume, apiValue: { knownCost: -1, state: 'measured', unpricedFreshTokens: 0 } },
      { ...row.volume, apiValue: { ...zero, extra: true } },
      { ...row.volume, apiValue: null },
      null,
    ]) {
      expect(safeParse(workThreadRowSchema, { ...row, volume }).success).toBe(false);
    }
  });
  test('list identities are bounded and exact, detail requires a UUID', () => {
    expect(parse(workThreadsListInputSchema, query)).toEqual(query);
    for (const patch of [
      { limit: 101 },
      { limit: 0 },
      { tab: 'waiting' },
      { search: 'x'.repeat(201) },
      { unknown: true },
    ]) {
      expect(safeParse(workThreadsListInputSchema, { ...query, ...patch }).success).toBe(false);
    }
    expect(safeParse(workThreadsDetailInputSchema, { threadId: 'not-an-id' }).success).toBe(false);
    expect(parse(workThreadsDetailInputSchema, { threadId: id })).toEqual({ threadId: id });
  });
  test('commands are validated and normalized by the frozen parser', () => {
    const frozen = parseWorkThreadCommand(base);
    if (frozen === null) {
      throw new Error('Invalid fixture command.');
    }
    expect(parse(workThreadsCommandInputSchema, base)).toEqual(frozen);
    for (const patch of [
      { expectedRevision: 0 },
      { commandId: 'reused-label' },
      { to: 'merged' },
      { force: true },
      { waitingFor: 'review' },
    ]) {
      expect(safeParse(workThreadsCommandInputSchema, { ...base, ...patch }).success).toBe(false);
    }
    expect(
      parse(workThreadsCommandInputSchema, { commandId: id, op: 'create', title: 'Synthetic analysis' }),
    ).toMatchObject({ objective: null, links: [], intent: null });
  });
  test('all typed command failures preserve revisions and replay outcomes', () => {
    expect(
      parse(workThreadsCommandOutputSchema, { ok: true, applied: false, followRevision: 2, threadId: id }),
    ).toMatchObject({ applied: false, followRevision: 2 });
    expect(
      parse(workThreadsCommandOutputSchema, { ok: true, applied: true, followRevision: 1, threadId: null }),
    ).toMatchObject({ threadId: null });
    expect(
      parse(workThreadsCommandInputSchema, {
        commandId: id,
        dismissed: true,
        key: 'jira:default/SHOP-1',
        op: 'dismiss-intake',
      }),
    ).toMatchObject({ op: 'dismiss-intake', dismissed: true });
    expect(
      safeParse(workThreadsCommandInputSchema, { commandId: id, dismissed: true, key: 'SHOP-1', op: 'dismiss-intake' })
        .success,
    ).toBe(false);
    for (const failure of ['not-found', 'revision-conflict', 'invalid-transition', 'invalid-link']) {
      expect(
        parse(workThreadsCommandOutputSchema, { ok: false, currentRevision: 2, failure, message: 'The task changed.' }),
      ).toMatchObject({ failure });
    }
    expect(
      safeParse(workThreadsCommandOutputSchema, { ok: true, applied: true, followRevision: 0, threadId: id }).success,
    ).toBe(false);
    expect(
      safeParse(workThreadsCommandOutputSchema, {
        ok: false,
        failure: 'unavailable',
        message: 'Unavailable',
        currentRevision: null,
      }).success,
    ).toBe(false);
  });
  test('empty datasets and unavailable reads remain distinct; malformed sources are rejected', () => {
    const data = {
      counts: { done: 0, open: 0 },
      generatedAt: at,
      combineSuggestions: { items: [], truncated: false },
      jiraIntake: { items: [], truncated: false },
      machineId: 'test',
      nextCursor: null,
      projects: [],
      rows: [],
      skippedEvents: 0,
      sources: [{ lastRunAt: at, message: 'Synthetic', source: 'github', state: 'unauthenticated' }],
    };
    expect(parse(workThreadsListOutputSchema, data)).toMatchObject({
      rows: [],
      sources: [{ state: 'unauthenticated' }],
    });
    // An unavailable read is the procedure's declared error, never a value the output admits.
    expect(
      safeParse(workThreadsListOutputSchema, {
        ok: false,
        error: { tag: 'Unavailable', message: 'No reader binding.' },
      }).success,
    ).toBe(false);
    expect(safeParse(workThreadsListOutputSchema, { ok: true, data }).success).toBe(false);
    expect(Object.keys(workThreadsContract.list['~orpc'].errorMap)).toEqual(['Unavailable']);
    expect(safeParse(workThreadsListOutputSchema, { ...data, sources: [{ state: 'ignored' }] }).success).toBe(false);
    expect(safeParse(workThreadsListOutputSchema, { ...data, generatedAt: new Date(at) }).success).toBe(false);
    // Unreadable history entries are a required, non-negative count on both datasets.
    const { skippedEvents: _skipped, ...withoutSkipped } = data;
    for (const invalid of [withoutSkipped, { ...data, skippedEvents: -1 }, { ...data, skippedEvents: 1.5 }]) {
      expect(safeParse(workThreadsListOutputSchema, invalid).success).toBe(false);
    }
    expect(parse(workThreadsListOutputSchema, { ...data, skippedEvents: 2 })).toMatchObject({ skippedEvents: 2 });
    const intakeItem = { firstSeenAt: at, issue: null, key: 'jira:default/SHOP-1' };
    expect(
      safeParse(workThreadsListOutputSchema, { ...data, jiraIntake: { items: [intakeItem], truncated: false } })
        .success,
    ).toBe(true);
    expect(
      safeParse(workThreadsListOutputSchema, {
        ...data,
        jiraIntake: { items: [{ ...intakeItem, extra: true }], truncated: false },
      }).success,
    ).toBe(false);
  });
  test('a local marker carries its checkout path and last session activity, both required', () => {
    const marker = {
      checkoutPath: '/fixture/project',
      key: 'session:test/codex/one',
      lastSessionActivityAt: at,
      latest: null,
      latestSuccessful: null,
      via: 'session-checkout',
    };
    const listOf = (local: unknown) => ({
      counts: { done: 0, open: 1 },
      generatedAt: at,
      combineSuggestions: { items: [], truncated: false },
      jiraIntake: { items: [], truncated: false },
      machineId: 'test',
      nextCursor: null,
      projects: [],
      rows: [{ ...row, markers: { ...row.markers, local: [local] } }],
      skippedEvents: 0,
      sources: [],
    });
    expect(parse(workThreadsListOutputSchema, listOf(marker))).toMatchObject({
      rows: [{ markers: { local: [{ checkoutPath: '/fixture/project', lastSessionActivityAt: at }] } }],
    });
    // A branch nobody holds has no path, and a checkout no linked session ran in has no activity.
    expect(
      safeParse(workThreadsListOutputSchema, listOf({ ...marker, checkoutPath: null, lastSessionActivityAt: null }))
        .success,
    ).toBe(true);
    const { checkoutPath: _path, ...withoutPath } = marker;
    const { lastSessionActivityAt: _activity, ...withoutActivity } = marker;
    for (const invalid of [
      withoutPath,
      withoutActivity,
      { ...marker, checkoutPath: '' },
      { ...marker, checkoutPath: 'x'.repeat(4097) },
      { ...marker, lastSessionActivityAt: '2026-10-24T10:00:00Z' },
      { ...marker, lastSessionActivityAt: '2026-10-24 10:00:00' },
      { ...marker, lastSessionActivityAt: Date.parse(at) },
    ]) {
      expect(safeParse(workThreadsListOutputSchema, listOf(invalid)).success).toBe(false);
    }
  });
  test('nested delegation preserves descendants and rejects invalid or excessive nesting', () => {
    expect(
      parse(workThreadEpisodeSchema, { ...episode, children: [{ ...episode, children: [episode] }] }),
    ).toMatchObject({ children: [{ children: [episode] }] });
    expect(safeParse(workThreadEpisodeSchema, { ...episode, children: [{ ...episode, activeMs: -1 }] }).success).toBe(
      false,
    );
    // Stored rows may carry fractional milliseconds; an infinite or negative duration is rejected.
    expect(safeParse(workThreadEpisodeSchema, { ...episode, activeMs: 12.5, spanMs: 3_600_000.25 }).success).toBe(true);
    expect(safeParse(workThreadEpisodeSchema, { ...episode, activeMs: Number.POSITIVE_INFINITY }).success).toBe(false);
    // A span is never accepted as a duration of work under the old name.
    expect(safeParse(workThreadEpisodeSchema, { ...episode, durationMs: 60_000 }).success).toBe(false);
    expect(
      safeParse(workThreadEpisodeSchema, { ...episode, children: Array.from({ length: 21 }, () => episode) }).success,
    ).toBe(false);
    const cyclic: Record<string, unknown> = { ...episode };
    cyclic.children = [cyclic];
    expect(safeParse(workThreadEpisodeSchema, cyclic).success).toBe(false);
  });
});

describe('Work thread wire contract — dated facts and labels', () => {
  const detail = {
    combinedInto: null,
    detachedLinks: [],
    episodes: [episode],
    events: [],
    factEvents: [
      {
        actor: null,
        at,
        key: 'github.com/acme/app#12',
        kind: 'pull-request-opened',
        label: 'PR #12',
        title: 'Synthetic change',
      },
      {
        actor: 'reviewer',
        at,
        key: 'github.com/acme/app#12',
        kind: 'pull-request-approved',
        label: 'PR #12',
        title: 'Synthetic change',
      },
    ],
    generatedAt: at,
    row: {
      ...row,
      marks: [
        {
          at,
          fact: 'pull-request-opened',
          harness: null,
          kind: 'event',
          label: 'PR #12 opened',
          source: { key: 'github.com/acme/app#12', label: 'PR #12' },
        },
        {
          at,
          fact: 'pull-request-approved',
          harness: null,
          kind: 'event',
          label: 'PR #12 approved by reviewer',
          source: { key: 'github.com/acme/app#12', label: 'PR #12' },
        },
      ],
    },
    skippedEvents: 0,
    sources: [],
  };
  test('fact events and mark labels cross the wire', () => {
    expect(parse(workThreadsDetailDataSchema, detail)).toMatchObject({
      factEvents: [
        { kind: 'pull-request-opened', label: 'PR #12' },
        { actor: 'reviewer', kind: 'pull-request-approved' },
      ],
      row: { firstActivityAt: at, marks: [{ label: 'PR #12 opened' }, { fact: 'pull-request-approved' }] },
    });
  });
  test('the detail output is the dataset, or null for a task that does not exist; never an envelope', () => {
    expect(parse(workThreadsDetailOutputSchema, detail)).toMatchObject({ skippedEvents: 0 });
    expect(parse(workThreadsDetailOutputSchema, null)).toBeNull();
    expect(
      safeParse(workThreadsDetailOutputSchema, {
        ok: false,
        error: { tag: 'NotFound', message: 'This task could not be found.' },
      }).success,
    ).toBe(false);
    expect(safeParse(workThreadsDetailOutputSchema, { ok: true, data: detail }).success).toBe(false);
    expect(Object.keys(workThreadsContract.detail['~orpc'].errorMap)).toEqual(['Unavailable']);
  });
  test('the detail carries its unreadable history count and rejects a missing or negative one', () => {
    expect(parse(workThreadsDetailDataSchema, { ...detail, skippedEvents: 1 })).toMatchObject({ skippedEvents: 1 });
    const { skippedEvents: _skipped, ...withoutSkipped } = detail;
    expect(safeParse(workThreadsDetailDataSchema, withoutSkipped).success).toBe(false);
    expect(safeParse(workThreadsDetailDataSchema, { ...detail, skippedEvents: -1 }).success).toBe(false);
  });
  test('unknown fact kinds, observation-dated facts and empty labels are rejected', () => {
    for (const fact of [
      { ...detail.factEvents[0], kind: 'pull-request-deployed' },
      { ...detail.factEvents[0], observedAt: at },
      { ...detail.factEvents[0], label: '' },
      { ...detail.factEvents[0], actor: undefined },
    ]) {
      expect(safeParse(workThreadsDetailDataSchema, { ...detail, factEvents: [fact] }).success).toBe(false);
    }
    expect(
      safeParse(workThreadsDetailDataSchema, {
        ...detail,
        row: { ...row, marks: [{ at, fact: null, harness: null, kind: 'event', label: '', source: null }] },
      }).success,
    ).toBe(false);
    expect(
      safeParse(workThreadsDetailDataSchema, {
        ...detail,
        row: {
          ...row,
          marks: [{ at, fact: 'pull-request-deployed', harness: null, kind: 'event', label: 'x', source: null }],
        },
      }).success,
    ).toBe(false);
    const { firstActivityAt: _omitted, ...withoutOrigin } = row;
    expect(safeParse(workThreadRowSchema, withoutOrigin).success).toBe(false);
  });
});
