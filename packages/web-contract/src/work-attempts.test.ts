import { describe, expect, test } from 'bun:test';
import { REVIEW_ATTEMPT_BOUNDS } from '@ai-usage/report-core/work-attempts';
import { parse } from 'valibot';
import {
  parseWorkAttemptsListOutput,
  parseWorkAttemptsReleaseOutput,
  parseWorkAttemptsStartOutput,
  parseWorkAttemptsStopOutput,
  type WorkAttemptsListData,
  type WorkAttemptWire,
  workAttemptsContract,
  workAttemptsListInputSchema,
  workAttemptsReleaseInputSchema,
  workAttemptsStartInputSchema,
  workAttemptsStopInputSchema,
} from './work-attempts';
import { parseWorkRoutingContext } from './work-routing';

const attempt: WorkAttemptWire = {
  acceptance: 'pending',
  attemptId: '0f2c2b0e-6b1a-4c3e-9f1d-2a7b8c9d0e1f',
  candidateId: 'declared:["machine-a","claude-code","personal"]',
  declared: { accountScope: 'personal', effort: null, model: 'opus' },
  durationMs: 12_000,
  endedAt: '2026-10-22T10:01:00.000Z',
  executorHarness: 'claude-code',
  exitCode: 0,
  failureReason: null,
  guarantee: {
    cliVersion: '2.1.306',
    effort: null,
    model: 'opus',
    managedSettings: 'absent',
    safeMode: true,
    settingSources: [],
    tools: ['Read', 'Grep', 'Glob'],
  },
  machineId: 'machine-a',
  nativeSessionId: 'native-1',
  nativeSessionRowId: 'row-1',
  numTurns: 3,
  requestedAt: '2026-10-22T10:00:00.000Z',
  reservation: { held: false, releaseEvidence: null, releasedAt: null },
  resultExcerpt: 'Finding 1: src/a.ts:12 (medium)\nA null path reaches the launcher.',
  resultKind: 'review',
  scope: {
    base: 'first-parent',
    baseSha: 'c'.repeat(40),
    fileCount: 1,
    files: [{ additions: 1, coverage: 'complete', deletions: 0, path: 'a.ts', previousPath: null, status: 'modified' }],
    headSha: 'b'.repeat(40),
    includedBytes: 90,
    includedLines: 7,
    kind: 'commit',
    parentCount: 1,
    patchBytes: 90,
    patchLines: 7,
    patchSha256: 'd'.repeat(64),
    repositoryPrefix: '',
    subject: 'fix: one',
    truncated: false,
    workingTreeDirty: false,
  },
  startedAt: '2026-10-22T10:00:01.000Z',
  state: 'finished',
  target: {
    checkoutOrigin: 'desktop-cwd',
    checkoutPath: '/home/operator/src/ai-usage',
    desktopSessionId: 'local_desk',
    harness: 'claude',
    projectLabel: 'ai-usage',
    sessionTitle: 'Investigate checkout 3',
    sourceSessionId: 'session-a',
  },
  updatedAt: '2026-10-22T10:01:00.000Z',
  validations: [],
};

const listData: WorkAttemptsListData = {
  attempts: [attempt],
  generatedAt: '2026-10-22T10:02:00.000Z',
  skipped: 0,
  target: {
    admitted: true,
    checkoutOrigin: 'desktop-cwd',
    checkoutPath: '/home/operator/src/ai-usage',
    harness: 'claude',
    sourceSessionId: 'session-a',
  },
  truncated: false,
  unreadable: [],
};

describe('Work attempts Web contract', () => {
  test('stop addresses one owned attempt and cannot assert confirmed termination', () => {
    expect(workAttemptsContract.stop['~orpc'].route).toMatchObject({ method: 'POST', path: '/work/attempts/stop' });
    expect(parse(workAttemptsStopInputSchema, { attemptId: 'a' })).toEqual({ attemptId: 'a' });
    expect(() => parse(workAttemptsStopInputSchema, { attemptId: 'a', pid: 12 })).toThrow();
    for (const result of ['requested', 'not-owned', 'already-ended']) {
      const output = { attemptId: 'a', result };
      expect(parseWorkAttemptsStopOutput(output)).toEqual(output as never);
    }
    expect(() => parseWorkAttemptsStopOutput({ attemptId: 'a', result: 'killed' })).toThrow();
    // An availability or demo failure is a declared error now, never an answer.
    for (const tag of ['ForbiddenDemo', 'Unavailable']) {
      expect(() => parseWorkAttemptsStopOutput({ error: { message: 'x', tag }, ok: false })).toThrow();
    }
    expect(() => parseWorkAttemptsStopOutput({ data: { attemptId: 'a', result: 'requested' }, ok: true })).toThrow();
  });
  test('exposes two POST procedures and parses both inputs strictly', () => {
    expect(workAttemptsContract.list['~orpc'].route).toMatchObject({ method: 'POST', path: '/work/attempts' });
    expect(workAttemptsContract.start['~orpc'].route).toMatchObject({ method: 'POST', path: '/work/attempts/start' });
    expect(parse(workAttemptsListInputSchema, {})).toEqual({});
    expect(
      parse(workAttemptsListInputSchema, { limit: 50, target: { harness: 'claude', sourceSessionId: 's' } }),
    ).toEqual({ limit: 50, target: { harness: 'claude', sourceSessionId: 's' } });
    expect(() => parse(workAttemptsListInputSchema, { limit: 51 })).toThrow();
    expect(() => parse(workAttemptsListInputSchema, { machineId: 'x' })).toThrow();
    const start = {
      action: 'read-only-review',
      candidateId: 'c',
      target: { harness: 'claude', sourceSessionId: 's' },
    } as const;
    expect(parse(workAttemptsStartInputSchema, start)).toEqual(start);
    expect(
      parse(workAttemptsStartInputSchema, { ...start, target: { ...start.target, desktopSessionId: null } }),
    ).toMatchObject({
      target: { desktopSessionId: null },
    });
    expect(() => parse(workAttemptsStartInputSchema, { ...start, action: 'write-review' })).toThrow();
    expect(() => parse(workAttemptsStartInputSchema, { ...start, force: true })).toThrow();
  });

  test('the operator release names one attempt and answers what the engine did (ADR 0055)', () => {
    expect(workAttemptsContract.release['~orpc'].route).toMatchObject({
      method: 'POST',
      path: '/work/attempts/release',
    });
    expect(parse(workAttemptsReleaseInputSchema, { attemptId: 'a' })).toEqual({ attemptId: 'a' });
    expect(() => parse(workAttemptsReleaseInputSchema, { attemptId: 'a', kill: true })).toThrow();
    const released = {
      attemptId: 'a',
      evidence: 'operator-declared-ended',
      pids: [],
      releasedAt: '2026-10-22T10:00:00.000Z',
      result: 'released',
    } as const;
    expect(parseWorkAttemptsReleaseOutput(released)).toEqual(released as never);
    expect(() => parseWorkAttemptsReleaseOutput({ ...released, evidence: 'age' })).toThrow();
    for (const tag of ['Refused', 'ForbiddenDemo', 'Unavailable']) {
      expect(() => parseWorkAttemptsReleaseOutput({ error: { message: 'x', tag }, ok: false })).toThrow();
    }
    expect(() => parseWorkAttemptsReleaseOutput({ data: released, ok: true })).toThrow();
  });

  test('accepts the list data and the start answer or refusal, and refuses drift, oversize excerpts and foreign tags', () => {
    expect(parseWorkAttemptsListOutput(listData)).toEqual(listData);
    // An availability or demo failure is a declared error now (plan 137 D2), never an answer.
    for (const tag of ['ForbiddenDemo', 'IncompatibleStore', 'Unavailable', 'Refused']) {
      expect(() => parseWorkAttemptsListOutput({ error: { message: 'x', tag }, ok: false })).toThrow();
    }
    expect(() => parseWorkAttemptsListOutput({ data: listData, ok: true })).toThrow();
    expect(() => parseWorkAttemptsListOutput({ ...listData, attempts: [{ ...attempt, pid: 42 }] })).toThrow();
    expect(() =>
      parseWorkAttemptsListOutput({ ...listData, attempts: [{ ...attempt, idempotencyKey: 'k' }] }),
    ).toThrow();
    expect(() =>
      parseWorkAttemptsListOutput({ ...listData, attempts: [{ ...attempt, resultExcerpt: 'x'.repeat(4001) }] }),
    ).toThrow();
    expect(() => parseWorkAttemptsListOutput({ ...listData, attempts: [{ ...attempt, state: 'done' }] })).toThrow();
    // The scope and guarantee are strict too: a launch session id, a pull-request scope or a write tool never pass.
    expect(() =>
      parseWorkAttemptsListOutput({ ...listData, attempts: [{ ...attempt, launchSessionId: 'x' }] }),
    ).toThrow();
    expect(() =>
      parseWorkAttemptsListOutput({
        ...listData,
        attempts: [{ ...attempt, scope: { ...attempt.scope, kind: 'pull-request' } }],
      }),
    ).toThrow();
    expect(() =>
      parseWorkAttemptsListOutput({
        ...listData,
        attempts: [{ ...attempt, guarantee: { ...attempt.guarantee, tools: ['Bash'] } }],
      }),
    ).toThrow();
    const held = {
      ...attempt,
      reservation: { held: true, releaseEvidence: null, releasedAt: null },
      state: 'lost' as const,
    };
    expect(parseWorkAttemptsListOutput({ ...listData, attempts: [held] })).toMatchObject({ attempts: [held] });
    expect(
      parseWorkAttemptsStartOutput({
        error: { message: 'attempt a lost contact', reason: 'attempt-unresolved', tag: 'Refused' },
        ok: false,
      }),
    ).toMatchObject({ error: { reason: 'attempt-unresolved' } });

    expect(
      parseWorkAttemptsStartOutput({ data: { attemptId: 'a', reused: true, state: 'running' }, ok: true }),
    ).toEqual({
      data: { attemptId: 'a', reused: true, state: 'running' },
      ok: true,
    });
    expect(
      parseWorkAttemptsStartOutput({
        error: { message: 'add routing.reviewTargets for /x', reason: 'target-not-allowed', tag: 'Refused' },
        ok: false,
      }),
    ).toMatchObject({ error: { reason: 'target-not-allowed' }, ok: false });
    // The common review policy's refusals (PR #73 F1) travel with their own typed reasons.
    for (const reason of ['policy-refused', 'scope-unavailable', 'target-reserved', 'pool-busy'] as const) {
      expect(
        parseWorkAttemptsStartOutput({
          error: { message: `the policy said ${reason}`, reason, tag: 'Refused' },
          ok: false,
        }),
      ).toMatchObject({ error: { reason }, ok: false });
    }
    expect(() =>
      parseWorkAttemptsStartOutput({ error: { message: 'x', reason: 'because', tag: 'Refused' }, ok: false }),
    ).toThrow();
    // A refusal is the engine's decision and always names its reason.
    expect(() =>
      parseWorkAttemptsStartOutput({ error: { message: 'x', reason: null, tag: 'Refused' }, ok: false }),
    ).toThrow();
    // Only the engine's refusal stays an answer: a demo or availability failure is a declared error.
    for (const tag of ['ForbiddenDemo', 'Unavailable', 'IncompatibleStore']) {
      expect(() => parseWorkAttemptsStartOutput({ error: { message: 'x', reason: null, tag }, ok: false })).toThrow();
    }
  });

  test('declares the same error families as before: failures travel as these codes', () => {
    const codes = (procedure: keyof typeof workAttemptsContract) =>
      Object.keys(workAttemptsContract[procedure]['~orpc'].errorMap ?? {}).sort();
    expect(codes('list')).toEqual(['ForbiddenDemo', 'IncompatibleStore', 'Unavailable']);
    for (const procedure of ['start', 'release', 'stop'] as const) {
      expect(codes(procedure)).toEqual(['EngineUnavailable', 'Forbidden', 'ForbiddenDemo', 'InvalidInput']);
    }
  });

  test('lists the attempts that no longer parse by id, state, end instant and held reservation, strictly', () => {
    const unreadable = {
      attemptId: 'attempt-unreadable',
      endedAt: '2026-10-22T10:01:00.000Z',
      reservationHeld: true,
      state: 'lost',
    } as const;
    const output = { ...listData, unreadable: [unreadable, { ...unreadable, endedAt: null }] };
    expect(parseWorkAttemptsListOutput(output)).toEqual(output as never);
    const refused = (data: unknown) => () => parseWorkAttemptsListOutput(data);
    const { unreadable: _omitted, ...withoutList } = listData;
    expect(refused(withoutList)).toThrow();
    expect(refused({ ...listData, unreadable: [{ ...unreadable, launchSessionId: 'x' }] })).toThrow();
    expect(refused({ ...listData, unreadable: [{ ...unreadable, endedAt: '2026-10-22T11:01:00+01:00' }] })).toThrow();
    expect(refused({ ...listData, unreadable: [{ ...unreadable, state: 'unknown' }] })).toThrow();
    expect(refused({ ...listData, unreadable: [{ ...unreadable, attemptId: '' }] })).toThrow();
    expect(
      refused({
        ...listData,
        unreadable: Array.from({ length: REVIEW_ATTEMPT_BOUNDS.maxListLimit + 1 }, () => unreadable),
      }),
    ).toThrow();
  });

  test('the routing context carries the declared review targets as optional bounded fields', () => {
    const context = {
      configPath: null,
      declarationErrors: [],
      declarations: [],
      executorObservations: [],
      generatedAt: '2026-10-22T10:02:00.000Z',
      machineId: null,
    };
    expect(parseWorkRoutingContext(context)).toEqual(context);
    const withTargets = {
      ...context,
      reviewTargetErrors: ['routing.reviewTargets[1].checkoutPath: must be an absolute path'],
      reviewTargets: [{ checkoutPath: '/home/operator/src', label: null }],
    };
    expect(parseWorkRoutingContext(withTargets)).toEqual(withTargets);
    expect(() => parseWorkRoutingContext({ ...context, reviewTargets: [{ checkoutPath: '' }] })).toThrow();
    expect(() => parseWorkRoutingContext({ ...context, reviewTargets: [{ checkoutPath: '/x', secret: 1 }] })).toThrow();
  });

  test('keeps Codex native identity and stop evidence separate from Claude guarantees', () => {
    const codex = {
      ...attempt,
      executorHarness: 'codex',
      nativeTurnId: 'turn-1',
      stopRequestedAt: '2026-10-22T10:00:20.000Z',
      stopConfirmedAt: null,
      guarantee: {
        kind: 'codex-app-server',
        cliVersion: '0.163.0',
        model: 'fixture-model',
        effort: 'high',
        sandbox: 'read-only',
        approvalPolicy: 'never',
        networkAccess: false,
        accountFingerprint: '0123456789abcdef',
        externalTools: 'disabled',
        managedPolicy: 'inherited',
      },
    };
    const output = { ...listData, attempts: [codex] };
    expect(parseWorkAttemptsListOutput(output)).toEqual(output as never);
    for (const guarantee of [
      { ...codex.guarantee, networkAccess: true },
      { ...codex.guarantee, safeMode: true },
      { ...codex.guarantee, accountFingerprint: 'raw-account-identity' },
    ]) {
      expect(() => parseWorkAttemptsListOutput({ ...output, attempts: [{ ...codex, guarantee }] })).toThrow();
    }
  });
});
