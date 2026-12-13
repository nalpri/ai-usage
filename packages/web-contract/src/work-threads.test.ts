import { describe, expect, test } from 'bun:test';
import { contractSchema, normalizedBy } from '@ai-usage/report-core/schema-boundary';
import { parseWorkThreadCommand, WORK_THREAD_BOUNDS } from '@ai-usage/report-core/work-thread';
import {
  WORK_THREAD_PLAIN_REMAINDER_KINDS,
  WORK_THREAD_REMAINDER_KINDS,
} from '@ai-usage/report-core/work-thread-situation';
import { WORK_THREAD_VIEW_BOUNDS } from '@ai-usage/report-core/work-thread-view';
import * as Schema from 'effect/Schema';
import { ownedParser } from './schema-conventions';
import { type StandardSchemaLike, standardOutcome, standardValidate } from './test-fixtures/standard-schema';
import {
  workThreadsCommandInputSchema,
  workThreadsCommandOutputSchema,
  workThreadsContract,
  workThreadsDetailInputSchema,
  workThreadsDetailOutputSchema,
  workThreadsListInputSchema,
  workThreadsListOutputSchema,
  workValue,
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
    incomplete: true,
    measuredSessions: 18,
    partialSessions: 1,
    rootOwnedSessions: 1,
    unmeasuredSessions: 2,
  },
};
const emptyList = {
  combineSuggestions: { items: [], truncated: false },
  counts: { done: 0, open: 1 },
  generatedAt: at,
  jiraIntake: { items: [], truncated: false },
  machineId: 'test',
  nextCursor: null,
  projects: [],
  rows: [],
  skippedEvents: 0,
  sources: [],
};
const emptyDetail = {
  combinedInto: null,
  detachedLinks: [],
  episodes: [],
  events: [],
  factEvents: [],
  generatedAt: at,
  row,
  skippedEvents: 0,
  sources: [],
};
/** A list answer carrying one row: rows and episodes are read through the procedure outputs. */
const listWith = (value: unknown) => ({ ...emptyList, rows: [value] });
/** A detail answer carrying one episode. */
const detailWith = (value: unknown) => ({ ...emptyDetail, episodes: [value] });
const decoded = <Output>(schema: StandardSchemaLike<Output>, value: unknown): Output => {
  const result = standardValidate(schema, value);
  if (!result.ok) {
    throw new Error(`Refused at ${result.paths.join(', ')}`);
  }
  return result.value;
};
const rowOf = (value: unknown) => {
  const decodedRow = decoded(workThreadsListOutputSchema, listWith(value)).rows[0];
  if (decodedRow === undefined) {
    throw new Error('The list answer lost its row.');
  }
  return decodedRow;
};
const episodeOf = (value: unknown) => decoded(workThreadsDetailOutputSchema, detailWith(value))?.episodes[0];

describe('Work thread wire contract', () => {
  test('delegated count is required and remains separate from linked roots', () => {
    expect(rowOf(row)).toMatchObject({ sessionCount: 1, delegatedSessionCount: 20 });
    expect(rowOf({ ...row, delegatedSessionCount: 0 }).delegatedSessionCount).toBe(0);
    expect(rowOf({ ...row, delegatedSessionCount: Number.MAX_SAFE_INTEGER }).delegatedSessionCount).toBe(
      Number.MAX_SAFE_INTEGER,
    );
    const { delegatedSessionCount: _omitted, ...missingCount } = row;
    expect(standardValidate(workThreadsListOutputSchema, listWith(missingCount)).ok).toBe(false);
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
      expect(standardValidate(workThreadsListOutputSchema, listWith({ ...row, delegatedSessionCount })).ok).toBe(false);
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
    const withSituation = (patch: Record<string, unknown>) => ({
      ...row,
      reading: { ...row.reading, situation: { ...row.reading.situation, ...patch } },
    });
    const withRemainders = (remainders: readonly unknown[]) => withSituation({ remainders });
    const refuses = (value: unknown) => standardValidate(workThreadsListOutputSchema, listWith(value)).ok === false;
    expect<unknown>(rowOf(withRemainders(every)).reading.situation.remainders).toEqual(every);
    // The reading of an analysis or a review with no evidence: nothing remains, no end is suggested.
    const noEvidence = { action: 'copy-context', hint: 'undecided', reason: 'next-step', remainders: [] };
    expect<unknown>(rowOf(withSituation(noEvidence)).reading.situation).toEqual(noEvidence);
    const { reading: _omitted, ...missingReading } = row;
    expect(refuses(missingReading)).toBe(true);
    for (const reading of [
      null,
      { ...row.reading, extra: true },
      { ...row.reading, band: 'later' },
      { ...row.reading, waitSince: { at, basis: 'observed' } },
      { ...row.reading, waitSince: { at: 'yesterday', basis: 'activity' } },
      { ...row.reading, waitSince: { at, basis: 'activity', extra: true } },
      { ...row.reading, situation: { ...row.reading.situation, hint: 'blocked' } },
      { ...row.reading, situation: { ...row.reading.situation, reason: 'nothing' } },
      { ...row.reading, situation: { ...row.reading.situation, action: 'merge' } },
      { ...row.reading, situation: { ...row.reading.situation, extra: true } },
    ]) {
      expect(refuses({ ...row, reading })).toBe(true);
    }
    for (const remainder of [
      { ...evidence, kind: 'unknown-kind' },
      evidence,
      { ...evidence, kind: 'open-pr', count: 1 },
      { ...evidence, kind: 'unpushed-commits' },
      { ...evidence, kind: 'unpushed-commits', count: -1 },
      { ...evidence, kind: 'merge-conflict' },
      { ...evidence, kind: 'merge-conflict', baseRef: 'r'.repeat(WORK_THREAD_BOUNDS.maxKey + 1) },
      { ...evidence, kind: 'source-unavailable', outcome: '' },
      { ...evidence, kind: 'native-request', request: { ...request, extra: true } },
      { ...evidence, source: 'disk', kind: 'open-pr' },
      { ...evidence, key: '', kind: 'open-pr' },
      { ...evidence, observedAt: '2026-10-24T10:00:00Z', kind: 'open-pr' },
    ]) {
      expect(refuses(withRemainders([remainder]))).toBe(true);
    }
    // Each count of a local-files remainder is a nullable count: null is unknown, never negative or fractional.
    const localFiles = { ...evidence, source: 'local', kind: 'local-files', modified: 0, staged: 0, untracked: 0 };
    const unknownCounts = { ...localFiles, modified: null, staged: null, untracked: null };
    expect<unknown>(rowOf(withRemainders([unknownCounts])).reading.situation.remainders).toEqual([unknownCounts]);
    for (const field of ['modified', 'staged', 'untracked'] as const) {
      expect(refuses(withRemainders([{ ...localFiles, [field]: -1 }]))).toBe(true);
      expect(refuses(withRemainders([{ ...localFiles, [field]: 0.5 }]))).toBe(true);
    }
    // The bound holds what a row can produce: its native requests, every marker list and link, the task's own.
    const bound =
      WORK_THREAD_VIEW_BOUNDS.maxNativeRequests + (5 + 9 + 3 + 1) * WORK_THREAD_BOUNDS.maxLinksPerThread + 4;
    const many = Array.from({ length: bound }, () => ({ ...evidence, kind: 'source-unknown' }));
    expect(rowOf(withRemainders(many)).reading.situation.remainders).toHaveLength(bound);
    expect(refuses(withRemainders([...many, many[0]]))).toBe(true);
  });
  test('coverage follows the read and its counters independently of pricing', () => {
    const refuses = (value: unknown) => !standardValidate(workThreadsListOutputSchema, listWith(value)).ok;
    const complete = {
      ...row.volume,
      measuredSessions: 20,
      incomplete: false,
      partialSessions: 0,
      unmeasuredSessions: 0,
      coverage: 'complete',
    };
    expect(rowOf({ ...row, volume: complete }).volume.coverage).toBe('complete');
    expect(refuses({ ...row, volume: { ...complete, coverage: 'partial' } })).toBe(true);
    for (const gap of [{ incomplete: true }, { unmeasuredSessions: 1, measuredSessions: 19 }, { partialSessions: 1 }]) {
      const volume = { ...complete, ...gap };
      expect(refuses({ ...row, volume })).toBe(true);
      expect(rowOf({ ...row, volume: { ...volume, coverage: 'partial' } }).volume.coverage).toBe('partial');
    }
    expect(refuses({ ...row, volume: { ...row.volume, partialSessions: row.volume.measuredSessions + 1 } })).toBe(true);
  });

  test('a task volume is required, exact, and its API value obeys the domain measurement', () => {
    expect(row.volume).toEqual(rowOf(row).volume);
    const zero = { knownCost: 0, state: 'zero', unpricedFreshTokens: 0 };
    expect(
      rowOf({
        ...row,
        volume: {
          ...row.volume,
          apiValue: zero,
          measuredSessions: 20,
          coverage: 'complete',
          incomplete: false,
          unmeasuredSessions: 0,
          partialSessions: 0,
        },
      }).volume,
    ).toMatchObject({
      apiValue: zero,
      coverage: 'complete',
    });
    const { volume: _omitted, ...missingVolume } = row;
    expect(standardValidate(workThreadsListOutputSchema, listWith(missingVolume)).ok).toBe(false);
    const { incomplete: _incomplete, ...missingIncomplete } = row.volume;
    const { partialSessions: _partialSessions, ...missingPartialSessions } = row.volume;
    for (const volume of [
      { ...row.volume, extra: true },
      { ...row.volume, freshTokens: 400 },
      { ...row.volume, measuredSessions: -1 },
      { ...row.volume, rootOwnedSessions: 0.5 },
      missingIncomplete,
      missingPartialSessions,
      { ...row.volume, incomplete: 'yes' },
      { ...row.volume, partialSessions: -1 },
      { ...row.volume, partialSessions: 1.5 },
      { ...row.volume, unmeasuredSessions: null },
      { ...row.volume, coverage: 'unknown' },
      { ...row.volume, apiValue: { knownCost: 1, state: 'zero', unpricedFreshTokens: 0 } },
      { ...row.volume, apiValue: { knownCost: 1, state: 'measured', unpricedFreshTokens: 5 } },
      { ...row.volume, apiValue: { knownCost: -1, state: 'measured', unpricedFreshTokens: 0 } },
      { ...row.volume, apiValue: { ...zero, extra: true } },
      { ...row.volume, apiValue: null },
      null,
    ]) {
      expect(standardValidate(workThreadsListOutputSchema, listWith({ ...row, volume })).ok).toBe(false);
    }
  });
  test('list identities are bounded and exact, detail requires a UUID', () => {
    expect(decoded(workThreadsListInputSchema, query)).toEqual(query);
    for (const patch of [
      { limit: 101 },
      { limit: 0 },
      { tab: 'waiting' },
      { search: 'x'.repeat(201) },
      { unknown: true },
    ]) {
      expect(standardValidate(workThreadsListInputSchema, { ...query, ...patch }).ok).toBe(false);
    }
    expect(standardValidate(workThreadsDetailInputSchema, { threadId: 'not-an-id' }).ok).toBe(false);
    expect(decoded(workThreadsDetailInputSchema, { threadId: id })).toEqual({ threadId: id });
  });
  test('commands are validated and normalized by the command schema', () => {
    const frozen = parseWorkThreadCommand(base);
    if (frozen === null) {
      throw new Error('Invalid fixture command.');
    }
    expect(decoded(workThreadsCommandInputSchema, base)).toEqual(frozen);
    for (const patch of [
      { expectedRevision: 0 },
      { commandId: 'reused-label' },
      { to: 'merged' },
      { force: true },
      { waitingFor: 'review' },
    ]) {
      expect(standardValidate(workThreadsCommandInputSchema, { ...base, ...patch }).ok).toBe(false);
    }
    expect(
      decoded(workThreadsCommandInputSchema, { commandId: id, op: 'create', title: 'Synthetic analysis' }),
    ).toMatchObject({ objective: null, links: [], intent: null });
  });
  test('all typed command failures preserve revisions and replay outcomes', () => {
    expect(
      decoded(workThreadsCommandOutputSchema, { ok: true, applied: false, followRevision: 2, threadId: id }),
    ).toMatchObject({ applied: false, followRevision: 2 });
    expect(
      decoded(workThreadsCommandOutputSchema, { ok: true, applied: true, followRevision: 1, threadId: null }),
    ).toMatchObject({ threadId: null });
    expect(
      decoded(workThreadsCommandInputSchema, {
        commandId: id,
        dismissed: true,
        key: 'jira:default/SHOP-1',
        op: 'dismiss-intake',
      }),
    ).toMatchObject({ op: 'dismiss-intake', dismissed: true });
    expect(
      standardValidate(workThreadsCommandInputSchema, {
        commandId: id,
        dismissed: true,
        key: 'SHOP-1',
        op: 'dismiss-intake',
      }).ok,
    ).toBe(false);
    for (const failure of ['not-found', 'revision-conflict', 'invalid-transition', 'invalid-link']) {
      expect(
        decoded(workThreadsCommandOutputSchema, {
          ok: false,
          currentRevision: 2,
          failure,
          message: 'The task changed.',
        }),
      ).toMatchObject({ failure });
    }
    expect(
      standardValidate(workThreadsCommandOutputSchema, { ok: true, applied: true, followRevision: 0, threadId: id }).ok,
    ).toBe(false);
    expect(
      standardValidate(workThreadsCommandOutputSchema, {
        ok: false,
        failure: 'unavailable',
        message: 'Unavailable',
        currentRevision: null,
      }).ok,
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
    expect(decoded(workThreadsListOutputSchema, data)).toMatchObject({
      rows: [],
      sources: [{ state: 'unauthenticated' }],
    });
    // An unavailable read is the procedure's declared error, never a value the output admits.
    expect(
      standardValidate(workThreadsListOutputSchema, {
        ok: false,
        error: { tag: 'Unavailable', message: 'No reader binding.' },
      }).ok,
    ).toBe(false);
    expect(standardValidate(workThreadsListOutputSchema, { ok: true, data }).ok).toBe(false);
    expect(Object.keys(workThreadsContract.list['~orpc'].errorMap)).toEqual(['Unavailable']);
    expect(standardValidate(workThreadsListOutputSchema, { ...data, sources: [{ state: 'ignored' }] }).ok).toBe(false);
    expect(standardValidate(workThreadsListOutputSchema, { ...data, generatedAt: new Date(at) }).ok).toBe(false);
    // Unreadable history entries are a required, non-negative count on both datasets.
    const { skippedEvents: _skipped, ...withoutSkipped } = data;
    for (const invalid of [withoutSkipped, { ...data, skippedEvents: -1 }, { ...data, skippedEvents: 1.5 }]) {
      expect(standardValidate(workThreadsListOutputSchema, invalid).ok).toBe(false);
    }
    expect(decoded(workThreadsListOutputSchema, { ...data, skippedEvents: 2 })).toMatchObject({ skippedEvents: 2 });
    const intakeItem = { firstSeenAt: at, issue: null, key: 'jira:default/SHOP-1' };
    expect(
      standardValidate(workThreadsListOutputSchema, { ...data, jiraIntake: { items: [intakeItem], truncated: false } })
        .ok,
    ).toBe(true);
    expect(
      standardValidate(workThreadsListOutputSchema, {
        ...data,
        jiraIntake: { items: [{ ...intakeItem, extra: true }], truncated: false },
      }).ok,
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
    expect(decoded(workThreadsListOutputSchema, listOf(marker))).toMatchObject({
      rows: [{ markers: { local: [{ checkoutPath: '/fixture/project', lastSessionActivityAt: at }] } }],
    });
    // A branch nobody holds has no path, and a checkout no linked session ran in has no activity.
    expect(
      standardValidate(
        workThreadsListOutputSchema,
        listOf({ ...marker, checkoutPath: null, lastSessionActivityAt: null }),
      ).ok,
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
      expect(standardValidate(workThreadsListOutputSchema, listOf(invalid)).ok).toBe(false);
    }
  });
  test('nested delegation preserves descendants and rejects invalid or excessive nesting', () => {
    expect(episodeOf({ ...episode, children: [{ ...episode, children: [episode] }] })).toMatchObject({
      children: [{ children: [episode] }],
    });
    expect(
      standardValidate(
        workThreadsDetailOutputSchema,
        detailWith({ ...episode, children: [{ ...episode, activeMs: -1 }] }),
      ).ok,
    ).toBe(false);
    // Stored rows may carry fractional milliseconds; an infinite or negative duration is rejected.
    expect(
      standardValidate(workThreadsDetailOutputSchema, detailWith({ ...episode, activeMs: 12.5, spanMs: 3_600_000.25 }))
        .ok,
    ).toBe(true);
    expect(
      standardValidate(workThreadsDetailOutputSchema, detailWith({ ...episode, activeMs: Number.POSITIVE_INFINITY }))
        .ok,
    ).toBe(false);
    // A span is never accepted as a duration of work under the old name.
    expect(standardValidate(workThreadsDetailOutputSchema, detailWith({ ...episode, durationMs: 60_000 })).ok).toBe(
      false,
    );
    expect(
      standardValidate(
        workThreadsDetailOutputSchema,
        detailWith({ ...episode, children: Array.from({ length: 21 }, () => episode) }),
      ).ok,
    ).toBe(false);
    const cyclic: Record<string, unknown> = { ...episode };
    cyclic.children = [cyclic];
    expect(standardValidate(workThreadsDetailOutputSchema, detailWith(cyclic)).ok).toBe(false);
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
    expect(decoded(workThreadsDetailOutputSchema, detail)).toMatchObject({
      factEvents: [
        { kind: 'pull-request-opened', label: 'PR #12' },
        { actor: 'reviewer', kind: 'pull-request-approved' },
      ],
      row: { firstActivityAt: at, marks: [{ label: 'PR #12 opened' }, { fact: 'pull-request-approved' }] },
    });
  });
  test('the detail output is the dataset, or null for a task that does not exist; never an envelope', () => {
    expect(decoded(workThreadsDetailOutputSchema, detail)).toMatchObject({ skippedEvents: 0 });
    expect(decoded(workThreadsDetailOutputSchema, null)).toBeNull();
    expect(
      standardValidate(workThreadsDetailOutputSchema, {
        ok: false,
        error: { tag: 'NotFound', message: 'This task could not be found.' },
      }).ok,
    ).toBe(false);
    expect(standardValidate(workThreadsDetailOutputSchema, { ok: true, data: detail }).ok).toBe(false);
    expect(Object.keys(workThreadsContract.detail['~orpc'].errorMap)).toEqual(['Unavailable']);
  });
  test('the detail carries its unreadable history count and rejects a missing or negative one', () => {
    expect(decoded(workThreadsDetailOutputSchema, { ...detail, skippedEvents: 1 })).toMatchObject({ skippedEvents: 1 });
    const { skippedEvents: _skipped, ...withoutSkipped } = detail;
    expect(standardValidate(workThreadsDetailOutputSchema, withoutSkipped).ok).toBe(false);
    expect(standardValidate(workThreadsDetailOutputSchema, { ...detail, skippedEvents: -1 }).ok).toBe(false);
  });
  test('unknown fact kinds, observation-dated facts and empty labels are rejected', () => {
    for (const fact of [
      { ...detail.factEvents[0], kind: 'pull-request-deployed' },
      { ...detail.factEvents[0], observedAt: at },
      { ...detail.factEvents[0], label: '' },
      { ...detail.factEvents[0], actor: undefined },
    ]) {
      expect(standardValidate(workThreadsDetailOutputSchema, { ...detail, factEvents: [fact] }).ok).toBe(false);
    }
    expect(
      standardValidate(workThreadsDetailOutputSchema, {
        ...detail,
        row: { ...row, marks: [{ at, fact: null, harness: null, kind: 'event', label: '', source: null }] },
      }).ok,
    ).toBe(false);
    expect(
      standardValidate(workThreadsDetailOutputSchema, {
        ...detail,
        row: {
          ...row,
          marks: [{ at, fact: 'pull-request-deployed', harness: null, kind: 'event', label: 'x', source: null }],
        },
      }).ok,
    ).toBe(false);
    const { firstActivityAt: _omitted, ...withoutOrigin } = row;
    expect(standardValidate(workThreadsListOutputSchema, listWith(withoutOrigin)).ok).toBe(false);
  });
});

// Plan 148 packet B4: recorded on the former schemas before the Effect Schema conversion. An
// accepted case pins the whole decoded value, so the normalization of the frozen domain parsers
// (missing optional keys become `null`, timestamps become canonical, unknown observation keys are
// dropped) is pinned too; a refused case pins the faulty paths. The cases marked "Effect Schema"
// changed with the conversion, each a malformed value still refused: unknown keys are all reported
// (the former schemas stopped at the first), and an array is refused at the root (the former
// schemas read it as an object).
describe('Work thread contract characterization', () => {
  type Expected =
    | { readonly ok: true; readonly value: unknown }
    | { readonly ok: false; readonly paths: readonly string[] };
  const accepted = (value: unknown): Expected => ({ ok: true, value });
  const refused = (...paths: string[]): Expected => ({ ok: false, paths });
  const sparseAt = '2026-10-24T10:00:00Z';
  const sparseThread = {
    createdAt: at,
    followRevision: 1,
    followState: 'following',
    machineId: 'test',
    origin: 'user',
    threadId: id,
    title: 'Synthetic analysis',
    updatedAt: at,
  };
  const normalizedThread = {
    ...sparseThread,
    doneAt: null,
    doneReason: null,
    intent: null,
    note: null,
    objective: null,
    originKey: null,
    projectLabel: null,
    waitingFor: null,
    waitingOn: null,
  };
  const sparseLink = {
    createdAt: at,
    key: 'session:test/codex/one',
    kind: 'session',
    linkId: id,
    provenance: 'user',
    threadId: id,
  };
  const normalizedLink = { ...sparseLink, detachedAt: null };
  const sparseCheckout = {
    checkoutPath: '/fixture/project',
    machineId: 'test',
    observedAt: sparseAt,
    outcome: 'observed',
    zzDropped: 1,
  };
  const normalizedCheckout = {
    ahead: null,
    behind: null,
    branch: null,
    checkoutPath: '/fixture/project',
    dirty: null,
    headSha: null,
    lastCommitAt: null,
    machineId: 'test',
    modifiedCount: null,
    observedAt: at,
    outcome: 'observed',
    stagedCount: null,
    untrackedCount: null,
    upstream: null,
  };
  const sparsePullRequest = {
    host: 'github.com',
    machineId: 'test',
    number: 12,
    observedAt: sparseAt,
    outcome: 'observed',
    repository: 'acme/app',
  };
  const normalizedPullRequest = {
    accountLabel: null,
    baseRef: null,
    checksRollup: null,
    closedAt: null,
    createdAt: null,
    discoveryRole: null,
    draft: null,
    headRef: null,
    host: 'github.com',
    machineId: 'test',
    mergeable: null,
    mergeStateStatus: null,
    mergedAt: null,
    number: 12,
    observedAt: at,
    outcome: 'observed',
    outcomeMessage: null,
    repository: 'acme/app',
    reviewDecision: null,
    state: null,
    title: null,
    unresolvedReviewThreads: null,
    updatedAt: null,
    url: null,
  };
  const sparseJira = { key: 'SHOP-1', machineId: 'test', observedAt: sparseAt, outcome: 'observed' };
  const normalizedJira = {
    assigneeLabel: null,
    commentCount: null,
    comments: [],
    key: 'SHOP-1',
    machineId: 'test',
    observedAt: at,
    outcome: 'observed',
    outcomeMessage: null,
    parentKey: null,
    sprint: null,
    status: null,
    statusCategory: null,
    summary: null,
    updatedAt: null,
  };
  const markersOf = (checkout: unknown, pullRequest: unknown, jira: unknown) => ({
    jiraIssues: [{ key: 'jira:default/SHOP-1', latest: jira, latestSuccessful: null }],
    local: [
      {
        checkoutPath: '/fixture/project',
        key: 'session:test/codex/one',
        lastSessionActivityAt: at,
        latest: checkout,
        latestSuccessful: checkout,
        via: 'session-checkout',
      },
    ],
    pullRequests: [
      {
        key: 'pull-request:github.com/acme/app#12',
        latest: pullRequest,
        latestSuccessful: null,
        mergeable: 'mergeable',
        mergeStateStatus: 'CLEAN',
        role: 'author',
      },
    ],
  });
  const participant = {
    followRevision: 1,
    origin: 'user',
    pullRequestKeys: [],
    sessionCount: 0,
    threadId: id,
    title: 'Synthetic analysis',
  };
  const fullRowOf = (thread: unknown, link: unknown, markers: unknown) => ({
    ...row,
    combinedThreads: [{ threadId: id, title: 'Synthetic analysis' }],
    links: [link],
    markers,
    marks: [{ at, fact: null, harness: 'codex', kind: 'session', label: null, source: null }],
    thread,
  });
  const fullListOf = (thread: unknown, link: unknown, markers: unknown, jira: unknown) => ({
    ...emptyList,
    combineSuggestions: {
      items: [
        { blockers: [], issue: jira, keptThreadId: id, participants: [participant, participant], ticketKey: 'k' },
      ],
      truncated: false,
    },
    jiraIntake: { items: [{ firstSeenAt: at, issue: jira, key: 'jira:default/SHOP-1' }], truncated: true },
    projects: ['Test'],
    rows: [fullRowOf(thread, link, markers)],
    sources: [{ lastRunAt: null, message: null, source: 'sessions', state: 'ok' }],
  });
  const sparseList = fullListOf(
    sparseThread,
    sparseLink,
    markersOf(sparseCheckout, sparsePullRequest, sparseJira),
    sparseJira,
  );
  const normalizedList = fullListOf(
    normalizedThread,
    normalizedLink,
    markersOf(normalizedCheckout, normalizedPullRequest, normalizedJira),
    normalizedJira,
  );
  const listWithRow = (patch: Record<string, unknown>) => listWith({ ...row, ...patch });
  const { reading: _reading, ...withoutReading } = row;
  const unknownKind = { key: 'github.com/acme/app#12', kind: 'unknown-kind', observedAt: null, source: 'github' };
  const listCases: readonly (readonly [string, unknown, Expected])[] = [
    ['an empty list', emptyList, accepted(emptyList)],
    ['a full list read through the frozen parsers', sparseList, accepted(normalizedList)],
    ['an extra key at the root', { ...emptyList, zz: 1 }, refused('zz')],
    // Effect Schema: the former schema answered `zy` only.
    ['two extra keys at the root', { ...emptyList, zy: 1, zz: 1 }, refused('zy', 'zz')],
    ['an extra key inside a row', listWithRow({ zz: 1 }), refused('rows.0.zz')],
    ['an extra key inside the volume', listWithRow({ volume: { ...row.volume, zz: 1 } }), refused('rows.0.volume.zz')],
    [
      'an extra key inside a mark',
      listWithRow({ marks: [{ at, fact: null, harness: null, kind: 'session', label: null, source: null, zz: 1 }] }),
      refused('rows.0.marks.0.zz'),
    ],
    [
      'an extra key inside a source',
      { ...emptyList, sources: [{ lastRunAt: null, message: null, source: 'jira', state: 'ok', zz: 1 }] },
      refused('sources.0.zz'),
    ],
    [
      'an extra key inside a combine participant',
      {
        ...emptyList,
        combineSuggestions: {
          items: [
            {
              blockers: [],
              issue: null,
              keptThreadId: id,
              participants: [participant, { ...participant, zz: 1 }],
              ticketKey: 'k',
            },
          ],
          truncated: false,
        },
      },
      refused('combineSuggestions.items.0.participants.1.zz'),
    ],
    [
      'a combine suggestion with one participant',
      {
        ...emptyList,
        combineSuggestions: {
          items: [{ blockers: [], issue: null, keptThreadId: id, participants: [participant], ticketKey: 'k' }],
          truncated: false,
        },
      },
      refused('combineSuggestions.items.0.participants'),
    ],
    ['rows one over the bound', { ...emptyList, rows: Array.from({ length: 101 }, () => row) }, refused('rows')],
    [
      'links one over the bound',
      listWithRow({ links: Array.from({ length: 65 }, () => sparseLink) }),
      refused('rows.0.links'),
    ],
    ['a thread its parser refuses', listWithRow({ thread: { ...row.thread, zz: 1 } }), refused('rows.0.thread')],
    ['a link its parser refuses', listWithRow({ links: [{ ...sparseLink, key: 'x' }] }), refused('rows.0.links.0')],
    [
      'a checkout observation its parser refuses',
      listWithRow({ markers: markersOf({ ...sparseCheckout, machineId: '' }, null, null) }),
      refused('rows.0.markers.local.0.latest', 'rows.0.markers.local.0.latestSuccessful'),
    ],
    [
      'a pull request observation its parser refuses',
      listWithRow({ markers: markersOf(null, { ...sparsePullRequest, number: 0 }, null) }),
      refused('rows.0.markers.pullRequests.0.latest'),
    ],
    [
      'a Jira observation its parser refuses',
      listWithRow({ markers: markersOf(null, null, { ...sparseJira, key: 'shop' }) }),
      refused('rows.0.markers.jiraIssues.0.latest'),
    ],
    [
      'an API value its parser refuses',
      listWithRow({
        volume: { ...row.volume, apiValue: { knownCost: -1, state: 'measured', unpricedFreshTokens: 0 } },
      }),
      refused('rows.0.volume.apiValue'),
    ],
    ['a row without its reading', listWith(withoutReading), refused('rows.0.reading')],
    [
      'a remainder of an unknown kind',
      listWithRow({ reading: { ...row.reading, situation: { ...row.reading.situation, remainders: [unknownKind] } } }),
      refused('rows.0.reading.situation.remainders.0.kind'),
    ],
    [
      'a remainder with a field of another kind',
      listWithRow({
        reading: {
          ...row.reading,
          situation: { ...row.reading.situation, remainders: [{ ...unknownKind, kind: 'open-pr', count: 1 }] },
        },
      }),
      refused('rows.0.reading.situation.remainders.0.count'),
    ],
    ['a non-canonical instant', { ...emptyList, generatedAt: sparseAt }, refused('generatedAt')],
    ['an infinite count', { ...emptyList, skippedEvents: Number.POSITIVE_INFINITY }, refused('')],
    ['a NaN deep inside a row', listWithRow({ volume: { ...row.volume, measuredSessions: Number.NaN } }), refused('')],
    ['two faulty fields', { ...emptyList, machineId: '', skippedEvents: -1 }, refused('machineId', 'skippedEvents')],
    // Effect Schema: the former schema read the array as an object, every required key missing and `0` extra.
    ['an array at the root', [emptyList], refused('')],
    [
      'an envelope',
      { data: emptyList, ok: true },
      // Effect Schema: the former schema answered every missing key, then `data` only.
      refused(
        'data',
        'ok',
        'combineSuggestions',
        'counts',
        'generatedAt',
        'jiraIntake',
        'machineId',
        'nextCursor',
        'projects',
        'rows',
        'skippedEvents',
        'sources',
      ),
    ],
  ];
  test.each(listCases)('list output: %s', (_name, value, expected) => {
    expect<unknown>(standardValidate(workThreadsListOutputSchema, value)).toEqual(expected);
  });

  const sparseEvent = { at, eventId: id, kind: 'created', threadId: id };
  const normalizedEvent = {
    ...sparseEvent,
    acknowledgedRemainders: [],
    fromState: null,
    linkKey: null,
    reason: null,
    toState: null,
  };
  const nested = { ...episode, children: [{ ...episode, activeMs: 12.5, children: [episode] }] };
  const treeOf = (leavesPerChild: number) => ({
    ...episode,
    children: Array.from({ length: 20 }, () => ({
      ...episode,
      children: Array.from({ length: leavesPerChild }, () => episode),
    })),
  });
  const { children: _children, ...childless } = episode;
  const detailOf = (patch: Record<string, unknown>) => ({ ...emptyDetail, ...patch });
  const detailCases: readonly (readonly [string, unknown, Expected])[] = [
    ['no task', null, accepted(null)],
    [
      'a full detail read through the frozen parsers',
      detailOf({
        combinedInto: { threadId: id, title: 'Synthetic analysis' },
        detachedLinks: [sparseLink],
        episodes: [nested],
        events: [sparseEvent],
        factEvents: [{ actor: null, at, key: 'k', kind: 'pull-request-opened', label: 'PR', title: null }],
        row: fullRowOf(sparseThread, sparseLink, markersOf(sparseCheckout, sparsePullRequest, sparseJira)),
      }),
      accepted(
        detailOf({
          combinedInto: { threadId: id, title: 'Synthetic analysis' },
          detachedLinks: [normalizedLink],
          episodes: [nested],
          events: [normalizedEvent],
          factEvents: [{ actor: null, at, key: 'k', kind: 'pull-request-opened', label: 'PR', title: null }],
          row: fullRowOf(
            normalizedThread,
            normalizedLink,
            markersOf(normalizedCheckout, normalizedPullRequest, normalizedJira),
          ),
        }),
      ),
    ],
    [
      'fractional durations',
      detailWith({ ...episode, activeMs: 12.5, spanMs: 0.25 }),
      accepted(detailWith({ ...episode, activeMs: 12.5, spanMs: 0.25 })),
    ],
    ['an episode tree at the bound', detailWith(treeOf(3)), accepted(detailWith(treeOf(3)))],
    ['an extra key at the root', { ...emptyDetail, zz: 1 }, refused('zz')],
    ['an extra key inside an episode', detailWith({ ...episode, zz: 1 }), refused('episodes.0')],
    [
      'an extra key inside a nested episode',
      detailWith({ ...episode, children: [{ ...episode, zz: 1 }] }),
      refused('episodes.0'),
    ],
    [
      'an extra key inside an episode resume',
      detailWith({ ...episode, resume: { ...episode.resume, zz: 1 } }),
      refused('episodes.0'),
    ],
    ['an episode without children', detailWith(childless), refused('episodes.0')],
    [
      'episode children one over the bound',
      detailWith({ ...episode, children: Array.from({ length: 21 }, () => episode) }),
      refused('episodes.0'),
    ],
    ['an episode tree past the bound', detailWith(treeOf(4)), refused('episodes.0')],
    [
      'episodes one over the bound',
      detailOf({ episodes: Array.from({ length: 101 }, () => episode) }),
      refused('episodes'),
    ],
    [
      'events one over the bound',
      detailOf({ events: Array.from({ length: 501 }, () => sparseEvent) }),
      refused('events'),
    ],
    ['an event its parser refuses', detailOf({ events: [{ ...sparseEvent, kind: 'zz' }] }), refused('events.0')],
    [
      'a detached link its parser refuses',
      detailOf({ detachedLinks: [{ ...sparseLink, zz: 1 }] }),
      refused('detachedLinks.0'),
    ],
    [
      'an extra key inside a fact event',
      detailOf({
        factEvents: [{ actor: null, at, key: 'k', kind: 'pull-request-opened', label: 'PR', title: null, zz: 1 }],
      }),
      refused('factEvents.0.zz'),
    ],
    ['a negative duration', detailWith({ ...episode, activeMs: -1 }), refused('episodes.0')],
    ['an unknown resume kind', detailWith({ ...episode, resume: { kind: 'zz' } }), refused('episodes.0')],
    [
      'a nested episode past its children bound',
      detailWith({ ...episode, children: [{ ...episode, children: Array.from({ length: 21 }, () => episode) }] }),
      refused('episodes.0'),
    ],
    ['an infinite duration', detailWith({ ...episode, activeMs: Number.POSITIVE_INFINITY }), refused('')],
    // Effect Schema: the former schema read the array as an object, every required key missing and `0` extra.
    ['an array at the root', [emptyDetail], refused('')],
    [
      'an envelope',
      { data: emptyDetail, ok: true },
      // Effect Schema: the former schema answered every missing key, then `data` only.
      refused(
        'data',
        'ok',
        'combinedInto',
        'detachedLinks',
        'episodes',
        'events',
        'factEvents',
        'generatedAt',
        'row',
        'skippedEvents',
        'sources',
      ),
    ],
  ];
  test.each(detailCases)('detail output: %s', (_name, value, expected) => {
    expect<unknown>(standardValidate(workThreadsDetailOutputSchema, value)).toEqual(expected);
  });

  const commandCases: readonly (readonly [string, unknown, Expected])[] = [
    [
      'a create command, normalized by its parser',
      { commandId: id, op: 'create', title: 'Synthetic analysis' },
      accepted(parseWorkThreadCommand({ commandId: id, op: 'create', title: 'Synthetic analysis' })),
    ],
    ['a follow-state command', base, accepted(parseWorkThreadCommand(base))],
    // Effect Schema: the command bridge answered one issue at the root; the schema names the key.
    ['an extra key', { ...base, zz: 1 }, refused('zz')],
    ['an array', [base], refused('')],
    ['null', null, refused('')],
    [
      'a wait whose instant has an offset, normalized like the parser',
      {
        ...base,
        to: 'waiting',
        waitingOn: { kind: 'jira-update', linkKey: 'jira:default/SHOP-1', since: '2026-10-24T12:00:00+02:00' },
      },
      accepted({
        ...parseWorkThreadCommand(base),
        to: 'waiting',
        waitingOn: { kind: 'jira-update', linkKey: 'jira:default/SHOP-1', since: '2026-10-24T10:00:00.000Z' },
      }),
    ],
    [
      'a link whose key names another kind',
      { commandId: id, key: 'jira:default/SHOP-1', kind: 'session', op: 'link', threadId: id },
      refused(''),
    ],
  ];
  test.each(commandCases)('command input: %s', (_name, value, expected) => {
    expect<unknown>(standardValidate(workThreadsCommandInputSchema, value)).toEqual(expected);
  });
  test('a create command is normalized whole', () => {
    expect<unknown>(
      standardValidate(workThreadsCommandInputSchema, { commandId: id, op: 'create', title: 'T' }),
    ).toEqual({
      ok: true,
      value: { commandId: id, intent: null, links: [], objective: null, op: 'create', projectLabel: null, title: 'T' },
    });
  });

  const applied = { applied: true, followRevision: 2, ok: true, threadId: id };
  const failed = { currentRevision: null, failure: 'not-found', message: 'Not found.', ok: false };
  const commandOutputCases: readonly (readonly [string, unknown, Expected])[] = [
    ['an applied command', applied, accepted(applied)],
    ['a failed command', failed, accepted(failed)],
    ['an extra key on an applied command', { ...applied, zz: 1 }, refused('zz')],
    ['an extra key on a failed command', { ...failed, zz: 1 }, refused('zz')],
    ['an unknown ok value', { ...applied, ok: 'yes' }, refused('ok')],
    ['no ok value', { applied: true, followRevision: 2, threadId: id }, refused('ok')],
    ['a string', 'applied', refused('')],
    ['a revision of zero', { ...applied, followRevision: 0 }, refused('followRevision')],
    ['a NaN revision', { ...applied, followRevision: Number.NaN }, refused('')],
    // Effect Schema: the former schema read the array as an object without `ok`.
    ['an array', [applied], refused('')],
  ];
  test.each(commandOutputCases)('command output: %s', (_name, value, expected) => {
    expect<unknown>(standardValidate(workThreadsCommandOutputSchema, value)).toEqual(expected);
  });

  const listInputCases: readonly (readonly [string, unknown, Expected])[] = [
    ['a first page', query, accepted(query)],
    [
      'every field',
      { cursor: 'c', limit: 100, project: 'p', search: '', tab: 'done' },
      accepted({ cursor: 'c', limit: 100, project: 'p', search: '', tab: 'done' }),
    ],
    ['an extra key', { ...query, zz: 1 }, refused('zz')],
    ['a limit one over the bound', { ...query, limit: 101 }, refused('limit')],
    ['an empty cursor', { ...query, cursor: '' }, refused('cursor')],
    ['a cursor one over the bound', { ...query, cursor: 'c'.repeat(4097) }, refused('cursor')],
    ['an unknown tab', { ...query, tab: 'waiting' }, refused('tab')],
    ['two faulty fields', { ...query, limit: 0, tab: 'zz' }, refused('limit', 'tab')],
    // Effect Schema: the former schema read the array as an object, every key missing.
    ['an array', [], refused('')],
  ];
  test.each(listInputCases)('list input: %s', (_name, value, expected) => {
    expect<unknown>(standardValidate(workThreadsListInputSchema, value)).toEqual(expected);
  });

  const detailInputCases: readonly (readonly [string, unknown, Expected])[] = [
    ['a task id', { threadId: id }, accepted({ threadId: id })],
    ['not a UUID', { threadId: 'x' }, refused('threadId')],
    ['an extra key', { threadId: id, zz: 1 }, refused('zz')],
    // Effect Schema: the former schema read the array as an object without `threadId`.
    ['an array', [], refused('')],
  ];
  test.each(detailInputCases)('detail input: %s', (_name, value, expected) => {
    expect<unknown>(standardValidate(workThreadsDetailInputSchema, value)).toEqual(expected);
  });

  // Every object of an accepted answer refuses a key it does not declare, at that key's path. The
  // values the frozen domain parsers and the episode walk own are read whole: their answer is pinned
  // per path (an observation drops an unknown key, a stored row and an episode refuse it whole).
  const nativeRequest = {
    answeredAt: null,
    askedAt: at,
    callId: null,
    detail: 'Asked in the session.',
    evidence: 'codex-request-user-input',
    harness: 'codex',
    key: 'request:test/codex/one/1',
    machineId: 'test',
    observedAt: at,
    questionId: null,
    sessionKey: 'session:test/codex/one',
    sourceSessionId: 'one',
    state: 'open',
    text: 'Keep the current branch?',
  };
  const walkedRow = {
    ...fullRowOf(
      normalizedThread,
      normalizedLink,
      markersOf(normalizedCheckout, normalizedPullRequest, normalizedJira),
    ),
    afterDone: { count: 1, latestAt: at },
    marks: [
      {
        at,
        fact: 'pull-request-opened',
        harness: null,
        kind: 'event',
        label: 'PR #12 opened',
        source: { key: 'github.com/acme/app#12', label: 'PR #12' },
      },
    ],
    nativeRequests: [nativeRequest],
    reading: {
      band: 'yours',
      situation: {
        action: 'resume-session',
        hint: 'to-resume',
        reason: 'native-request',
        remainders: [
          {
            key: nativeRequest.key,
            kind: 'native-request',
            observedAt: at,
            request: nativeRequest,
            source: 'sessions',
          },
          {
            key: 'session:test/codex/one',
            kind: 'local-files',
            modified: 1,
            observedAt: at,
            source: 'local',
            staged: null,
            untracked: 0,
          },
        ],
      },
      waitSince: { at, basis: 'asked' },
    },
  };
  const walkedList = { ...normalizedList, rows: [walkedRow] };
  const walkedDetail = {
    ...emptyDetail,
    combinedInto: { threadId: id, title: 'Synthetic analysis' },
    detachedLinks: [normalizedLink],
    episodes: [
      {
        ...episode,
        children: [episode],
        launchedBy: { harness: 'codex', title: null },
        nativeRequests: [nativeRequest],
      },
    ],
    events: [normalizedEvent],
    factEvents: [
      { actor: null, at, key: 'github.com/acme/app#12', kind: 'pull-request-opened', label: 'PR #12', title: null },
    ],
    row: walkedRow,
    sources: [{ lastRunAt: null, message: null, source: 'sessions', state: 'ok' }],
  };
  const walked: readonly (readonly [string, StandardSchemaLike, unknown])[] = [
    ['list output', workThreadsListOutputSchema, walkedList],
    ['detail output', workThreadsDetailOutputSchema, walkedDetail],
    ['applied command output', workThreadsCommandOutputSchema, applied],
    ['failed command output', workThreadsCommandOutputSchema, failed],
  ];
  test.each(walked)('%s: every object refuses an undeclared key at its path', (_name, schema, value) => {
    expect(standardValidate(schema, value).ok).toBe(true);
    const answers = objectPaths(value).map((path) => extraKeyAnswer(schema, value, path));
    expect(answers.length).toBeGreaterThan(0);
    expect(answers).toEqual(answers.map((answer) => expectedAnswer(answer.split(' ')[0] ?? '')));
  });
});

type ObjectPath = readonly (string | number)[];
/** `<path> refused at <paths>` or `<path> accepted`, for an undeclared key added at `path`. */
const extraKeyAnswer = (schema: StandardSchemaLike, value: unknown, path: ObjectPath): string => {
  const result = standardValidate(schema, withExtraKey(value, path));
  const where = path.length === 0 ? '<root>' : path.join('.');
  return result.ok ? `${where} accepted` : `${where} refused at ${result.paths.join(', ')}`;
};
const EPISODE_PATH = /^episodes\.\d+/;
const OBSERVATION_PATH = /(^|\.)(issue|latest|latestSuccessful)$/;
const STORED_ROW_PATH = /(^|\.)(thread|links\.\d+|detachedLinks\.\d+|events\.\d+|apiValue)$/;
/**
 * What an undeclared key at `where` answers: refused at its own path, except inside a value a domain
 * parser or the episode walk owns. An observation's parser drops the key; a stored row's parser and
 * the episode walk refuse the whole value.
 */
const expectedAnswer = (where: string): string => {
  const episodePath = EPISODE_PATH.exec(where)?.[0];
  if (episodePath !== undefined) {
    return `${where} refused at ${episodePath}`;
  }
  if (OBSERVATION_PATH.test(where)) {
    return `${where} accepted`;
  }
  if (STORED_ROW_PATH.test(where)) {
    return `${where} refused at ${where}`;
  }
  return `${where} refused at ${where === '<root>' ? 'zz' : `${where}.zz`}`;
};
/** Every plain-object path of a JSON value, the root included (`[]`). */
const objectPaths = (value: unknown, path: ObjectPath = []): ObjectPath[] => {
  if (typeof value !== 'object' || value === null) {
    return [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => objectPaths(item, [...path, index]));
  }
  return [path, ...Object.entries(value).flatMap(([key, item]) => objectPaths(item, [...path, key]))];
};
/** A copy of `value` whose object at `path` carries the undeclared key `zz`. */
const withExtraKey = (value: unknown, path: ObjectPath): unknown => {
  const [head, ...rest] = path;
  if (head === undefined) {
    return { ...(value as object), zz: 1 };
  }
  if (Array.isArray(value)) {
    return value.map((item: unknown, index) => (index === head ? withExtraKey(item, rest) : item));
  }
  const record = value as Record<string, unknown>;
  return { ...record, [head]: withExtraKey(record[head], rest) };
};

describe('workValue', () => {
  const throwing = (): never => {
    throw new Error('a schema step failed');
  };
  const steps = {
    'a filter': Schema.String.check(Schema.makeFilter(throwing)),
    'a normalization': normalizedBy(Schema.String, throwing, 'a normalized text'),
  };
  for (const [step, schema] of Object.entries(steps)) {
    test(`answers a throwing ${step} as the one refusal, at the server and in the browser`, () => {
      const answer = contractSchema(Schema.Struct({ value: workValue(schema) }));
      expect(standardOutcome(answer, { value: 'x' })).toStrictEqual({
        issues: [{ message: 'Invalid Work thread value.', path: 'value' }],
        ok: false,
      });
      expect(() => ownedParser(answer, 'Work value')({ value: 'x' })).toThrow(
        new Error('Work value: value Invalid Work thread value.'),
      );
    });
  }
});
