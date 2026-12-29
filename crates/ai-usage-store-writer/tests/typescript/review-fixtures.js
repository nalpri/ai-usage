/** A restart with corrupt and healthy rows in the same store. Only synthetic tests bypass the writers. */
import { Database } from 'bun:sqlite';

export function damage(dbPath, fixture) {
  const db = new Database(dbPath);
  try {
    if (fixture === 'stored-json') {
      db.run("UPDATE delegation_evaluations SET checks_json='null' WHERE evaluation_id='done'");
      db.run("UPDATE delegation_qualifications SET qualification_json='{' WHERE purpose='simulation'");
    } else {
      db.run('PRAGMA ignore_check_constraints=ON');
      for (const [table, key, column] of [
        ['review_attempts', 'attempt_id', 'validations_json'],
        ['delegation_jobs', 'job_id', 'request_json'],
      ]) {
        const update = (id, patch) => db.run(`UPDATE ${table} SET ${patch} WHERE ${key}=?`, [id]);
        update('float', 'pid=1.5');
        update('text', "pid='12a'");
        update('blob', "pid=X'0005'");
        update('unknown', "state='future'");
        update('lost', "state='lost'");
        update('partial', "state='lost',release_evidence='process-absent'");
        update('dated', "state='lost',released_at=requested_at");
        if (fixture === 'unparseable') {
          update('json', `${column}='{'`);
        }
      }
    }
    return null;
  } finally {
    db.close();
  }
}

export function* mixed({ at, later, attempt, job, limits, baseSha, headSha, poolId, below }) {
  const ids = ['live', 'lost', 'float', 'text', 'blob', 'unknown', 'other', 'partial', 'dated', 'json'];
  if (below) {
    for (let index = ids.length - 1; index > 0; index--) {
      const pick = below(index + 1);
      [ids[index], ids[pick]] = [ids[pick], ids[index]];
    }
  }
  const machineId = 'mixed';
  const request = (id, retry) => {
    const machine = id === 'other' && !retry ? 'remote' : machineId;
    const requestedAt = new Date(Date.parse(at) - (ids.indexOf(id) + 1) * 1000).toISOString();
    const key = retry ? `next-${id}` : id;
    const extra = { requestedAt, machineId: machine };
    const a = attempt(key, `/review/${id}`, { ...extra, reservation: { baseSha, headSha, maxConcurrent: 32, poolId } });
    a.declaration = { ...a.declaration, machineId: machine };
    return [
      ['requestReviewAttempt', { attempt: a }],
      ['requestDelegationJob', { job: job(key, `/job/${id}`, extra), limits: { ...limits, maxConcurrent: 32 } }],
    ];
  };
  for (const id of ids) {
    yield* request(id, false);
  }
  yield ['damage', { fixture: 'unreadable' }];
  yield ['queryReviewAttempts', { machineId }];
  yield ['queryDelegationJobs', { machineId }];
  yield ['damage', { fixture: 'unparseable' }];
  yield ['queryReviewAttempts', { machineId }];
  yield ['queryDelegationJobs', { machineId }];
  yield ['readDelegationJob', { jobId: 'json' }];
  const restart = { machineId, at, reason: 'restart', includePid: true };
  yield ['markReviewAttemptsLost', restart];
  yield ['markDelegationJobsLost', restart];
  yield ['queryReviewReservations', { machineId }];
  for (const id of ['live', 'json', 'float']) {
    yield* request(id, false);
  }
  for (const id of ids) {
    const input = { at: later, evidence: 'operator-declared-ended', outcome: id === 'live' ? null : { exitCode: 0 } };
    yield ['releaseReviewAttemptReservation', { attemptId: id, ...input }];
    yield ['releaseDelegationJobReservation', { jobId: id, ...input }];
  }
  for (const id of ids) {
    yield* request(id, true);
  }
  yield ['queryReviewReservations', { machineId }];
  yield ['queryReviewReservations', { machineId: 'remote' }];
  const [[, a], [, j]] = request('other', false);
  yield [
    'requestReviewAttempt',
    { attempt: { ...a.attempt, attemptId: 'remote-retry', idempotencyKey: 'remote-retry' } },
  ];
  yield ['requestDelegationJob', { ...j, job: { ...j.job, jobId: 'remote-retry', idempotencyKey: 'remote-retry' } }];
}

// Use distinct values on both writes so swapping any two assignments changes a readback.
export function* completeWrites({ attempt, job, limits, baseSha, headSha, at, later, result }) {
  const machineId = 'fields';
  const attemptId = 'complete-review';
  const jobId = 'complete-job';
  const instant = (seconds) => new Date(Date.parse(at) + seconds * 1000).toISOString();
  const review = (id, extra = {}) => {
    const a = attempt(id, `/fields/${id}`, { machineId, ...extra });
    return { ...a, declaration: a.declaration && { ...a.declaration, machineId } };
  };
  const launchSessionId = 'a3a1c0de-5e55-4f0a-9a52-0f0c9d11b0b0';
  const a = review(attemptId, { failureReason: 'review note', launchSessionId });
  a.target = {
    ...a.target,
    desktopSessionId: 'review desktop',
    projectLabel: 'Review project',
    sessionTitle: 'Review title',
    sourceSessionId: 'review source',
  };
  const scope = {
    base: 'first-parent',
    baseSha,
    headSha,
    kind: 'commit',
    parentCount: 1,
    fileCount: 1,
    files: [
      { path: 'review.rs', previousPath: null, additions: 3, deletions: 2, coverage: 'complete', status: 'modified' },
    ],
    includedBytes: 73,
    patchBytes: 73,
    includedLines: 9,
    patchLines: 9,
    patchSha256: 'c'.repeat(64),
    truncated: false,
    workingTreeDirty: false,
    repositoryPrefix: 'src/',
    subject: 'Review scope',
  };
  const outcome = {
    durationMs: 101,
    endedAt: instant(4),
    exitCode: 5,
    failureReason: 'review failure',
    nativeSessionId: 'review session',
    nativeTurnId: 'review turn',
    numTurns: 6,
    pid: 107,
    resultExcerpt: 'early review',
    resultKind: 'error',
    stopRequestedAt: instant(2),
    stopConfirmedAt: instant(3),
    validations: ['early validation'],
  };
  const reviewGuarantee = {
    cliVersion: 'review-cli',
    effort: null,
    managedSettings: 'absent',
    model: 'review-model',
    safeMode: true,
    settingSources: [],
    tools: ['Read'],
  };
  yield ['requestReviewAttempt', { attempt: a }];
  yield [
    'transitionReviewAttempt',
    {
      attemptId,
      at: instant(5),
      patch: {
        ...outcome,
        state: 'running',
        startedAt: instant(1),
        scope,
        guarantee: reviewGuarantee,
      },
    },
  ];
  yield ['queryReviewAttempts', { machineId }];
  yield ['markReviewAttemptsLost', { machineId, at: instant(6), reason: 'review restart' }];
  yield [
    'releaseReviewAttemptReservation',
    {
      attemptId,
      at: instant(10),
      evidence: 'outcome-recorded-late',
      outcome: {
        durationMs: 211,
        endedAt: instant(9),
        exitCode: 12,
        failureReason: 'late review failure',
        nativeSessionId: 'late session',
        nativeTurnId: 'late turn',
        numTurns: 13,
        pid: 214,
        resultExcerpt: 'late review',
        resultKind: 'timeout',
        stopRequestedAt: instant(7),
        stopConfirmedAt: instant(8),
        validations: ['late validation'],
      },
    },
  ];
  yield ['queryReviewAttempts', { machineId }];
  const executedScope = {
    fileCount: 1,
    files: [{ path: 'job.rs', coverage: 'complete' }],
    includedBytes: 81,
    patchBytes: 81,
    patchSha256: 'd'.repeat(64),
    truncated: false,
    workingTreeDirty: true,
  };
  const jobGuarantee = {
    cliVersion: 'job-cli',
    controls: ['read-only'],
    effort: 'low',
    harness: 'claude-code',
    limits: ['time'],
    model: 'job-model',
  };
  const usage = { inputTokens: 333, outputTokens: 34, cachedInputTokens: 35, source: 'harness-reported' };
  const complete = {
    machineId,
    accountScope: 'job account',
    effort: 'high',
    failureReason: 'job note',
    launchMarker: 'job marker',
  };
  yield ['requestDelegationJob', { job: job(jobId, '/fields/job', complete), limits }];
  yield [
    'transitionDelegationJob',
    {
      jobId,
      at: instant(23),
      patch: {
        state: 'running',
        startedAt: instant(21),
        endedAt: instant(22),
        executedScope,
        guarantee: jobGuarantee,
        exitCode: 31,
        failureReason: 'job failure',
        harnessVersion: 'job version',
        modelResolved: 'resolved job',
        nativeSessionId: 'job session',
        pid: 332,
        refusalReason: null,
        result,
        usage,
      },
    },
  ];
  yield ['readDelegationJob', { jobId }];
  yield ['markDelegationJobsLost', { machineId, at: instant(24), reason: 'job restart' }];
  yield [
    'releaseDelegationJobReservation',
    {
      jobId,
      at: later,
      evidence: 'outcome-recorded-late',
      outcome: {
        endedAt: instant(25),
        exitCode: 41,
        failureReason: 'late job failure',
        harnessVersion: 'late version',
        modelResolved: 'late resolved',
        nativeSessionId: 'late job session',
        pid: 442,
        result: { kind: 'error', excerpt: 'late job', review: null },
        usage: { inputTokens: 443, outputTokens: 44, cachedInputTokens: 45, source: 'harness-reported' },
      },
    },
  ];
  yield ['readDelegationJob', { jobId }];
  // Only a refused job can carry a non-null refusal reason.
  const refused = job('declined', '/fields/refused', { machineId, state: 'refused', refusalReason: 'policy-changed' });
  yield ['requestDelegationJob', { job: refused, limits }];
  yield [
    'transitionDelegationJob',
    { jobId: refused.jobId, at: later, fromStates: ['refused'], patch: { refusalReason: 'scope-changed' } },
  ];
  yield ['readDelegationJob', { jobId: refused.jobId }];
  // Nothing leaves this state. Without its reason the row cannot be read any more.
  yield [
    'transitionDelegationJob',
    { jobId: refused.jobId, at: later, fromStates: ['refused'], patch: { state: 'failed', refusalReason: null } },
  ];
  yield [
    'transitionDelegationJob',
    { jobId: refused.jobId, at: later, fromStates: ['refused'], patch: { refusalReason: null } },
  ];
  yield ['readDelegationJob', { jobId: refused.jobId }];
  // Its row was written before it is found unreadable, and must not stay.
  yield ['requestReviewAttempt', { attempt: review('unreadable-review', { launchSessionId: 'no id' }) }];
  // A refusal may know nothing of what it refused.
  const declined = { state: 'refused', reservation: undefined, declaration: null, failureReason: 'review refusal' };
  yield ['requestReviewAttempt', { attempt: review('declined-review', declined) }];
  const unscoped = {
    machineId,
    state: 'refused',
    refusalReason: 'scope-unavailable',
    failureReason: 'job refusal',
    qualification: null,
    qualificationId: null,
    scope: null,
    selection: null,
  };
  yield ['requestDelegationJob', { job: job('unscoped-job', '/fields/unscoped', unscoped), limits }];
  yield* emptiedWrites({ review, job, limits, machineId, instant, later, scope, executedScope, usage }, [
    reviewGuarantee,
    jobGuarantee,
  ]);
}

/** Every column that can be emptied, filled and emptied again: by a transition, and by an outcome that came late. */
function* emptiedWrites(given, [reviewGuarantee, jobGuarantee]) {
  const { review, job, limits, machineId, instant, later, scope, executedScope, usage } = given;
  const emptied = (patch) => Object.fromEntries(Object.keys(patch).map((name) => [name, null]));
  const attemptId = 'emptied-review';
  const reviewOutcome = {
    durationMs: 311,
    endedAt: instant(29),
    exitCode: 32,
    failureReason: 'emptied failure',
    nativeSessionId: 'emptied session',
    nativeTurnId: 'emptied turn',
    numTurns: 33,
    pid: 314,
    resultExcerpt: 'emptied review',
    resultKind: 'error',
    stopConfirmedAt: instant(28),
    stopRequestedAt: instant(27),
  };
  const reviewStart = { guarantee: reviewGuarantee, scope, startedAt: instant(26) };
  const move = (seconds, patch) => ['transitionReviewAttempt', { attemptId, at: instant(seconds), patch }];
  yield ['requestReviewAttempt', { attempt: review(attemptId) }];
  yield move(31, { state: 'running', ...reviewStart, ...reviewOutcome, validations: ['emptied validation'] });
  yield ['queryReviewAttempts', { machineId }];
  yield move(32, { ...emptied(reviewStart), ...emptied(reviewOutcome), validations: [] });
  yield ['queryReviewAttempts', { machineId }];
  yield move(33, { ...reviewOutcome, validations: ['emptied validation'] });
  yield ['queryReviewAttempts', { machineId }];
  yield ['markReviewAttemptsLost', { machineId, at: instant(34), reason: 'review restart' }];
  const reviewEnd = { ...emptied(reviewOutcome), validations: [] };
  yield ['releaseReviewAttemptReservation', { attemptId, at: later, evidence: 'process-absent', outcome: reviewEnd }];
  yield ['queryReviewAttempts', { machineId }];
  yield ['releaseReviewAttemptReservation', { attemptId, at: instant(59), evidence: 'process-absent', outcome: null }];

  const jobId = 'emptied-job';
  const jobOutcome = {
    endedAt: instant(39),
    exitCode: 51,
    failureReason: 'emptied job failure',
    harnessVersion: 'emptied version',
    modelResolved: 'emptied model',
    nativeSessionId: 'emptied job session',
    pid: 552,
    result: { kind: 'error', excerpt: 'emptied job', review: null },
    usage,
  };
  const jobStart = { executedScope, guarantee: jobGuarantee, startedAt: instant(38) };
  const change = (seconds, patch) => ['transitionDelegationJob', { jobId, at: instant(seconds), patch }];
  yield ['requestDelegationJob', { job: job(jobId, '/fields/emptied-job', { machineId }), limits }];
  yield change(42, { state: 'running', ...jobStart, ...jobOutcome });
  yield ['readDelegationJob', { jobId }];
  yield change(43, { ...emptied(jobStart), ...emptied(jobOutcome) });
  yield ['readDelegationJob', { jobId }];
  yield change(44, jobOutcome);
  yield ['readDelegationJob', { jobId }];
  yield ['markDelegationJobsLost', { machineId, at: instant(45), reason: 'job restart' }];
  const jobEnd = { jobId, at: later, evidence: 'outcome-recorded-late', outcome: emptied(jobOutcome) };
  yield ['releaseDelegationJobReservation', jobEnd];
  yield ['readDelegationJob', { jobId }];
}

export function* pruning({ machineId, qualification }) {
  const save = (qualificationId, qualifiedAt) => [
    'recordDelegationQualification',
    {
      machineId,
      requestDigest: 'age',
      purpose: 'delegation',
      qualification: {
        ...qualification,
        qualificationId,
        qualifiedAt,
        validUntil: new Date(Date.parse(qualifiedAt) + 60_000).toISOString(),
      },
    },
  ];
  const read = (qualificationId) => ['readDelegationQualification', { machineId, qualificationId }];
  yield save('uncited', qualification.qualifiedAt);
  yield save('cutoff', '2026-11-01T10:00:00.000Z');
  yield read('uncited');
  yield save('after-cutoff', '2026-11-01T10:00:00.001Z');
  yield read('uncited');
  yield read(qualification.qualificationId);
}
