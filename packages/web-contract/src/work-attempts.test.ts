import { describe, expect, test } from 'bun:test';
import { REVIEW_ATTEMPT_BOUNDS } from '@ai-usage/report-core/work-attempts';
import { standardValidate } from './test-fixtures/standard-schema';
import {
  parseWorkAttemptsListOutput,
  parseWorkAttemptsReleaseOutput,
  parseWorkAttemptsStartOutput,
  parseWorkAttemptsStopOutput,
  type WorkAttemptsListData,
  type WorkAttemptWire,
  workAttemptsContract,
  workAttemptsListInputSchema,
  workAttemptsListOutputSchema,
  workAttemptsReleaseInputSchema,
  workAttemptsReleaseOutputSchema,
  workAttemptsStartInputSchema,
  workAttemptsStartOutputSchema,
  workAttemptsStopInputSchema,
  workAttemptsStopOutputSchema,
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
    expect(standardValidate(workAttemptsStopInputSchema, { attemptId: 'a' })).toEqual({
      ok: true,
      value: { attemptId: 'a' },
    });
    expect(standardValidate(workAttemptsStopInputSchema, { attemptId: 'a', pid: 12 }).ok).toBe(false);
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
    expect(standardValidate(workAttemptsListInputSchema, {})).toEqual({ ok: true, value: {} });
    expect(
      standardValidate(workAttemptsListInputSchema, {
        limit: 50,
        target: { harness: 'claude', sourceSessionId: 's' },
      }),
    ).toEqual({ ok: true, value: { limit: 50, target: { harness: 'claude', sourceSessionId: 's' } } });
    expect(standardValidate(workAttemptsListInputSchema, { limit: 51 }).ok).toBe(false);
    expect(standardValidate(workAttemptsListInputSchema, { machineId: 'x' }).ok).toBe(false);
    const start = {
      action: 'read-only-review',
      candidateId: 'c',
      target: { harness: 'claude', sourceSessionId: 's' },
    } as const;
    expect(standardValidate(workAttemptsStartInputSchema, start)).toEqual({ ok: true, value: start });
    expect(
      standardValidate(workAttemptsStartInputSchema, {
        ...start,
        target: { ...start.target, desktopSessionId: null },
      }),
    ).toMatchObject({ ok: true, value: { target: { desktopSessionId: null } } });
    expect(standardValidate(workAttemptsStartInputSchema, { ...start, action: 'write-review' }).ok).toBe(false);
    expect(standardValidate(workAttemptsStartInputSchema, { ...start, force: true }).ok).toBe(false);
  });

  test('the operator release names one attempt and answers what the engine did (ADR 0055)', () => {
    expect(workAttemptsContract.release['~orpc'].route).toMatchObject({
      method: 'POST',
      path: '/work/attempts/release',
    });
    expect(standardValidate(workAttemptsReleaseInputSchema, { attemptId: 'a' })).toEqual({
      ok: true,
      value: { attemptId: 'a' },
    });
    expect(standardValidate(workAttemptsReleaseInputSchema, { attemptId: 'a', kill: true }).ok).toBe(false);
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

// Plan 148 packet B4: recorded on the schemas before the Effect Schema conversion. An accepted case
// pins the whole decoded value; a refused one pins the faulty paths. The cases marked "Effect Schema"
// changed with the conversion, each a malformed value still refused: unknown keys are all reported
// (the former schemas stopped at the first), an array is refused at the root (the former schemas read
// it as an object, and the list input accepted `[]` as `{}`), and a guarantee that fits neither
// member reports the issues of each member it was tried against (the former union reported the
// guarantee itself unless one member had read it).
describe('Work attempts contract characterization', () => {
  type Expected =
    | { readonly ok: true; readonly value: unknown }
    | { readonly ok: false; readonly paths: readonly string[] };
  type Case = readonly [string, unknown, Expected];
  const same = (value: unknown): Expected => ({ ok: true, value });
  const refused = (...paths: string[]): Expected => ({ ok: false, paths });
  const { maxExcerpt, maxFailureReason, maxId, maxListLimit, maxPath, maxScopeFiles, maxScopePath, maxText } =
    REVIEW_ATTEMPT_BOUNDS;
  const { maxValidations, maxValidationText } = REVIEW_ATTEMPT_BOUNDS;
  const scope = attempt.scope;
  const claudeGuarantee = attempt.guarantee;
  if (scope === null || claudeGuarantee === null || scope.files[0] === undefined) {
    throw new Error('fixture attempt must carry a scope, a file and a guarantee');
  }
  const file = scope.files[0];
  const codexGuarantee = {
    accountFingerprint: '0123456789abcdef',
    approvalPolicy: 'never',
    cliVersion: '0.163.0',
    effort: 'high',
    externalTools: 'disabled',
    kind: 'codex-app-server',
    managedPolicy: 'inherited',
    model: 'fixture-model',
    networkAccess: false,
    sandbox: 'read-only',
  } as const;
  const unreadable = {
    attemptId: 'attempt-unreadable',
    endedAt: '2026-10-22T10:01:00.000Z',
    reservationHeld: true,
    state: 'lost',
  } as const;
  const withAttempt = (patch: Record<string, unknown>) => ({ ...listData, attempts: [{ ...attempt, ...patch }] });
  const withScope = (patch: Record<string, unknown>) => withAttempt({ scope: { ...scope, ...patch } });
  const withGuarantee = (guarantee: Record<string, unknown>) => withAttempt({ guarantee });
  const over = (length: number, item: unknown) => Array.from({ length: length + 1 }, () => item);
  const text = (length: number) => 'x'.repeat(length);
  const atGuarantee = (...keys: string[]) => refused(...keys.map((key) => `attempts.0.guarantee.${key}`));
  /** The keys only the Codex member declares, then the ones only the Claude member declares. */
  const codexOnly = [
    'accountFingerprint',
    'approvalPolicy',
    'externalTools',
    'kind',
    'managedPolicy',
    'networkAccess',
    'sandbox',
  ] as const;
  const claudeOnly = ['managedSettings', 'safeMode', 'settingSources', 'tools'] as const;

  const listOutputCases: readonly Case[] = [
    ['the whole list data', listData, same(listData)],
    [
      'a Codex attempt with its native turn and stop evidence',
      withAttempt({
        executorHarness: 'codex',
        guarantee: codexGuarantee,
        nativeTurnId: 'turn-1',
        stopConfirmedAt: null,
        stopRequestedAt: '2026-10-22T10:00:20.000Z',
      }),
      same(
        withAttempt({
          executorHarness: 'codex',
          guarantee: codexGuarantee,
          nativeTurnId: 'turn-1',
          stopConfirmedAt: null,
          stopRequestedAt: '2026-10-22T10:00:20.000Z',
        }),
      ),
    ],
    [
      'a refusal row without scope, guarantee or declaration',
      withAttempt({ declared: null, guarantee: null, scope: null, state: 'refused' }),
      same(withAttempt({ declared: null, guarantee: null, scope: null, state: 'refused' })),
    ],
    [
      'unreadable attempts',
      { ...listData, unreadable: [unreadable, { ...unreadable, endedAt: null }] },
      same({ ...listData, unreadable: [unreadable, { ...unreadable, endedAt: null }] }),
    ],
    ['no resolved target', { ...listData, target: null }, same({ ...listData, target: null })],
    ['an extra key at the root', { ...listData, zz: 1 }, refused('zz')],
    // Effect Schema: the former schema answered `zy` only.
    ['two extra keys at the root', { ...listData, zy: 1, zz: 1 }, refused('zy', 'zz')],
    ['an extra key inside an attempt', withAttempt({ zz: 1 }), refused('attempts.0.zz')],
    [
      'an extra key inside the declaration',
      withAttempt({ declared: { ...attempt.declared, zz: 1 } }),
      refused('attempts.0.declared.zz'),
    ],
    [
      'an extra key inside the reservation',
      withAttempt({ reservation: { ...attempt.reservation, zz: 1 } }),
      refused('attempts.0.reservation.zz'),
    ],
    ['an extra key inside the scope', withScope({ zz: 1 }), refused('attempts.0.scope.zz')],
    [
      'an extra key inside a scope file',
      withScope({ files: [{ ...file, zz: 1 }] }),
      refused('attempts.0.scope.files.0.zz'),
    ],
    [
      'an extra key inside a Claude guarantee',
      withGuarantee({ ...claudeGuarantee, zz: 1 }),
      // Effect Schema: the former union answered `attempts.0.guarantee`.
      atGuarantee('zz'),
    ],
    [
      'an extra key inside a Codex guarantee',
      withGuarantee({ ...codexGuarantee, zz: 1 }),
      // Effect Schema: the former union answered `attempts.0.guarantee`.
      atGuarantee(...codexOnly, 'zz', ...claudeOnly, 'zz'),
    ],
    [
      'an extra key inside the attempt target',
      withAttempt({ target: { ...attempt.target, zz: 1 } }),
      refused('attempts.0.target.zz'),
    ],
    [
      'an extra key inside the resolved target',
      { ...listData, target: { ...listData.target, zz: 1 } },
      refused('target.zz'),
    ],
    [
      'an extra key inside an unreadable attempt',
      { ...listData, unreadable: [{ ...unreadable, zz: 1 }] },
      refused('unreadable.0.zz'),
    ],
    ['attempts one over the bound', { ...listData, attempts: over(maxListLimit, attempt) }, refused('attempts')],
    [
      'unreadable attempts one over the bound',
      { ...listData, unreadable: over(maxListLimit, unreadable) },
      refused('unreadable'),
    ],
    [
      'scope files one over the bound',
      withScope({ files: over(maxScopeFiles, file) }),
      refused('attempts.0.scope.files'),
    ],
    [
      'validations one over the bound',
      withAttempt({ validations: over(maxValidations, 'bun test') }),
      refused('attempts.0.validations'),
    ],
    [
      'a validation one over the text bound',
      withAttempt({ validations: [text(maxValidationText + 1)] }),
      refused('attempts.0.validations.0'),
    ],
    [
      'a validation at the text bound',
      withAttempt({ validations: [text(maxValidationText)] }),
      same(withAttempt({ validations: [text(maxValidationText)] })),
    ],
    [
      'an excerpt one over the bound',
      withAttempt({ resultExcerpt: text(maxExcerpt + 1) }),
      refused('attempts.0.resultExcerpt'),
    ],
    [
      'a failure reason one over the bound',
      withAttempt({ failureReason: text(maxFailureReason + 1) }),
      refused('attempts.0.failureReason'),
    ],
    ['an attempt id one over the bound', withAttempt({ attemptId: text(maxId + 1) }), refused('attempts.0.attemptId')],
    ['an empty attempt id', withAttempt({ attemptId: '' }), refused('attempts.0.attemptId')],
    [
      'a checkout path one over the bound',
      withAttempt({ target: { ...attempt.target, checkoutPath: text(maxPath + 1) } }),
      refused('attempts.0.target.checkoutPath'),
    ],
    [
      'a session title one over the bound',
      withAttempt({ target: { ...attempt.target, sessionTitle: text(maxText + 1) } }),
      refused('attempts.0.target.sessionTitle'),
    ],
    [
      'a scope path one over the bound',
      withScope({ files: [{ ...file, path: text(maxScopePath + 1) }] }),
      refused('attempts.0.scope.files.0.path'),
    ],
    ['a short object id', withScope({ headSha: 'b'.repeat(39) }), refused('attempts.0.scope.headSha')],
    [
      'a SHA-1 base and a SHA-256 head',
      withScope({ headSha: 'e'.repeat(64) }),
      same(withScope({ headSha: 'e'.repeat(64) })),
    ],
    ['a fractional count', withScope({ fileCount: 1.5 }), refused('attempts.0.scope.fileCount')],
    ['a negative count', withScope({ patchBytes: -1 }), refused('attempts.0.scope.patchBytes')],
    ['an unsafe integer count', withAttempt({ numTurns: 2 ** 53 }), refused('attempts.0.numTurns')],
    ['a negative exit code', withAttempt({ exitCode: -1 }), same(withAttempt({ exitCode: -1 }))],
    ['a fractional exit code', withAttempt({ exitCode: 0.5 }), refused('attempts.0.exitCode')],
    ['an infinite duration', withAttempt({ durationMs: Number.POSITIVE_INFINITY }), refused('')],
    ['a non-canonical instant', withAttempt({ updatedAt: '2026-10-22T10:01:00Z' }), refused('attempts.0.updatedAt')],
    [
      'a non-canonical unreadable end instant',
      { ...listData, unreadable: [{ ...unreadable, endedAt: '2026-10-22T11:01:00+01:00' }] },
      refused('unreadable.0.endedAt'),
    ],
    [
      'an unknown unreadable state',
      { ...listData, unreadable: [{ ...unreadable, state: 'zz' }] },
      refused('unreadable.0.state'),
    ],
    [
      'an unreadable attempt without its held flag',
      { ...listData, unreadable: [{ attemptId: 'x', endedAt: null, state: 'lost' }] },
      refused('unreadable.0.reservationHeld'),
    ],
    ['an unknown state', withAttempt({ state: 'done' }), refused('attempts.0.state')],
    [
      'a Codex guarantee with network access',
      withGuarantee({ ...codexGuarantee, networkAccess: true }),
      // Effect Schema: the former union answered `attempts.0.guarantee`.
      atGuarantee(...codexOnly, ...claudeOnly),
    ],
    [
      'a Claude guarantee with a write tool',
      withGuarantee({ ...claudeGuarantee, tools: ['Bash'] }),
      // Effect Schema: the former union answered `attempts.0.guarantee`.
      atGuarantee('tools.0'),
    ],
    [
      'a Claude guarantee without tools',
      withGuarantee({ ...claudeGuarantee, tools: [] }),
      refused('attempts.0.guarantee.tools'),
    ],
    [
      'a Claude guarantee with one setting source too many',
      withGuarantee({ ...claudeGuarantee, settingSources: ['user', 'project', 'local', 'user'] }),
      refused('attempts.0.guarantee.settingSources'),
    ],
    ['a native turn id of undefined', withAttempt({ nativeTurnId: undefined }), refused('')],
    ['a pull-request scope', withScope({ kind: 'pull-request' }), refused('attempts.0.scope.kind')],
    ['two faulty fields', { ...listData, skipped: -1, truncated: 'no' }, refused('skipped', 'truncated')],
    ['the unreadable list missing', { ...listData, unreadable: undefined }, refused('')],
    // Effect Schema: the former schema read the array as an object, every key missing and `0` extra.
    ['an array at the root', [listData], refused('')],
    ['null', null, refused('')],
    [
      'an answer envelope',
      { data: listData, ok: true },
      // Effect Schema: the former schema answered every missing key, then `data` only.
      refused('data', 'ok', 'attempts', 'generatedAt', 'skipped', 'target', 'truncated', 'unreadable'),
    ],
    [
      'a declared error as an answer',
      { error: { message: 'x', tag: 'Unavailable' }, ok: false },
      // Effect Schema: the former schema answered every missing key, then `error` only.
      refused('error', 'ok', 'attempts', 'generatedAt', 'skipped', 'target', 'truncated', 'unreadable'),
    ],
  ];
  test.each(listOutputCases)('list output: %s', (_name, value, expected) => {
    expect<unknown>(standardValidate(workAttemptsListOutputSchema, value)).toEqual(expected);
  });

  const selector = { harness: 'claude', sourceSessionId: 's' } as const;
  const listInputCases: readonly Case[] = [
    ['an empty input', {}, same({})],
    ['every field', { limit: maxListLimit, target: selector }, same({ limit: maxListLimit, target: selector })],
    ['an undefined limit', { limit: undefined }, same({ limit: undefined })],
    ['an extra key at the root', { zz: 1 }, refused('zz')],
    ['an extra key inside the target', { target: { ...selector, zz: 1 } }, refused('target.zz')],
    ['limit one over the bound', { limit: maxListLimit + 1 }, refused('limit')],
    ['a zero limit', { limit: 0 }, refused('limit')],
    ['a fractional limit', { limit: 1.5 }, refused('limit')],
    ['an empty source session id', { target: { ...selector, sourceSessionId: '' } }, refused('target.sourceSessionId')],
    [
      'a harness one over the bound',
      { target: { ...selector, harness: text(maxText + 1) } },
      refused('target.harness'),
    ],
    // Effect Schema: the former schema read the empty array as an empty object and accepted it as `{}`.
    ['an array at the root', [], refused('')],
  ];
  test.each(listInputCases)('list input: %s', (_name, value, expected) => {
    expect<unknown>(standardValidate(workAttemptsListInputSchema, value)).toEqual(expected);
  });

  const start = { action: 'read-only-review', candidateId: 'c', target: selector } as const;
  const startInputCases: readonly Case[] = [
    ['a start', start, same(start)],
    [
      'a desktop session id',
      { ...start, target: { ...selector, desktopSessionId: 'local_desk' } },
      same({ ...start, target: { ...selector, desktopSessionId: 'local_desk' } }),
    ],
    [
      'an undefined desktop session id',
      { ...start, target: { ...selector, desktopSessionId: undefined } },
      same({ ...start, target: { ...selector, desktopSessionId: undefined } }),
    ],
    ['an extra key at the root', { ...start, zz: 1 }, refused('zz')],
    ['an extra key inside the target', { ...start, target: { ...selector, zz: 1 } }, refused('target.zz')],
    ['another action', { ...start, action: 'write-review' }, refused('action')],
    ['a candidate id one over the bound', { ...start, candidateId: text(maxId + 1) }, refused('candidateId')],
    ['no target', { action: start.action, candidateId: 'c' }, refused('target')],
    // Effect Schema: the former schema read the array as an object, every key missing.
    ['an array at the root', [], refused('')],
  ];
  test.each(startInputCases)('start input: %s', (_name, value, expected) => {
    expect<unknown>(standardValidate(workAttemptsStartInputSchema, value)).toEqual(expected);
  });

  const started = { data: { attemptId: 'a', reused: false, state: 'starting' }, ok: true } as const;
  const refusal = { error: { message: 'pool busy', reason: 'pool-busy', tag: 'Refused' }, ok: false } as const;
  const startOutputCases: readonly Case[] = [
    ['a started attempt', started, same(started)],
    ['a refusal', refusal, same(refusal)],
    ['an extra key at the root', { ...started, zz: 1 }, refused('zz')],
    ['an extra key inside the data', { ...started, data: { ...started.data, zz: 1 } }, refused('data.zz')],
    ['an extra key inside the refusal', { ...refusal, error: { ...refusal.error, zz: 1 } }, refused('error.zz')],
    [
      'an unknown refusal reason',
      { ...refusal, error: { ...refusal.error, reason: 'because' } },
      refused('error.reason'),
    ],
    ['an empty refusal message', { ...refusal, error: { ...refusal.error, message: '' } }, refused('error.message')],
    [
      'a refusal message one over the bound',
      { ...refusal, error: { ...refusal.error, message: text(513) } },
      refused('error.message'),
    ],
    [
      'a declared error as an answer',
      { error: { message: 'x', tag: 'ForbiddenDemo' }, ok: false },
      refused('error.reason', 'error.tag'),
    ],
    ['an unknown ok', { ...started, ok: 'yes' }, refused('ok')],
    ['no ok', { data: started.data }, refused('ok')],
    // Effect Schema: the former schema read the array as an object without `ok`.
    ['an array at the root', [started], refused('')],
  ];
  test.each(startOutputCases)('start output: %s', (_name, value, expected) => {
    expect<unknown>(standardValidate(workAttemptsStartOutputSchema, value)).toEqual(expected);
  });

  const released = {
    attemptId: 'a',
    evidence: 'process-absent',
    pids: [],
    releasedAt: '2026-10-22T10:00:00.000Z',
    result: 'released',
  } as const;
  const releaseCases: readonly Case[] = [
    ['a release', released, same(released)],
    [
      'a process found',
      { ...released, evidence: null, pids: [4242], releasedAt: null, result: 'process-found' },
      same({ ...released, evidence: null, pids: [4242], releasedAt: null, result: 'process-found' }),
    ],
    ['an extra key', { ...released, zz: 1 }, refused('zz')],
    ['pids one over the bound', { ...released, pids: over(16, 4242) }, refused('pids')],
    ['a zero pid', { ...released, pids: [0] }, refused('pids.0')],
    ['an evidence by age', { ...released, evidence: 'age' }, refused('evidence')],
    // Effect Schema: the former schema read the array as an object, every key missing and `0` extra.
    ['an array at the root', [released], refused('')],
  ];
  test.each(releaseCases)('release output: %s', (_name, value, expected) => {
    expect<unknown>(standardValidate(workAttemptsReleaseOutputSchema, value)).toEqual(expected);
  });

  const stopCases: readonly Case[] = [
    ['a stop', { attemptId: 'a', result: 'requested' }, same({ attemptId: 'a', result: 'requested' })],
    ['an extra key', { attemptId: 'a', result: 'requested', zz: 1 }, refused('zz')],
    ['an unknown result', { attemptId: 'a', result: 'killed' }, refused('result')],
    // Effect Schema: the former schema read the array as an object, every key missing.
    ['an array at the root', [], refused('')],
  ];
  test.each(stopCases)('stop output: %s', (_name, value, expected) => {
    expect<unknown>(standardValidate(workAttemptsStopOutputSchema, value)).toEqual(expected);
  });

  const idInputCases: readonly Case[] = [
    ['an attempt id', { attemptId: 'a' }, same({ attemptId: 'a' })],
    ['an extra key', { attemptId: 'a', zz: 1 }, refused('zz')],
    ['an attempt id one over the bound', { attemptId: text(maxId + 1) }, refused('attemptId')],
    // Effect Schema: the former schema read the array as an object without `attemptId`.
    ['an array at the root', [], refused('')],
  ];
  test.each(idInputCases)('release and stop input: %s', (_name, value, expected) => {
    expect<unknown>(standardValidate(workAttemptsReleaseInputSchema, value)).toEqual(expected);
    expect<unknown>(standardValidate(workAttemptsStopInputSchema, value)).toEqual(expected);
  });

  test('each declared error carries at most a stable reason', () => {
    for (const procedure of ['list', 'start', 'release', 'stop'] as const) {
      for (const [code, entry] of Object.entries(workAttemptsContract[procedure]['~orpc'].errorMap)) {
        const data = entry?.data;
        if (data === undefined) {
          throw new Error(`${procedure}.${code} declares no data schema`);
        }
        expect<unknown>(standardValidate(data, {})).toEqual(same({}));
        expect<unknown>(standardValidate(data, { reason: 'pool-busy' })).toEqual(same({ reason: 'pool-busy' }));
        expect<unknown>(standardValidate(data, { zz: 1 })).toEqual(refused('zz'));
        expect<unknown>(standardValidate(data, { reason: '/private/path' })).toEqual(refused('reason'));
      }
    }
  });
});
