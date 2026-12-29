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
  const ids = ['live', 'lost', 'float', 'text', 'unknown', 'other', 'partial', 'dated', 'json'];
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
  const a = attempt(attemptId, '/fields/review', { machineId });
  a.declaration = { ...a.declaration, machineId };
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
  const review = {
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
  yield ['requestReviewAttempt', { attempt: a }];
  yield [
    'transitionReviewAttempt',
    {
      attemptId,
      at: instant(5),
      patch: {
        ...review,
        state: 'running',
        startedAt: instant(1),
        scope,
        guarantee: {
          cliVersion: 'review-cli',
          effort: null,
          managedSettings: 'absent',
          model: 'review-model',
          safeMode: true,
          settingSources: [],
          tools: ['Read'],
        },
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
  yield ['requestDelegationJob', { job: job(jobId, '/fields/job', { machineId }), limits }];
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
        guarantee: {
          cliVersion: 'job-cli',
          controls: ['read-only'],
          effort: 'low',
          harness: 'claude-code',
          limits: ['time'],
          model: 'job-model',
        },
        exitCode: 31,
        failureReason: 'job failure',
        harnessVersion: 'job version',
        modelResolved: 'resolved job',
        nativeSessionId: 'job session',
        pid: 332,
        refusalReason: null,
        result,
        usage: { inputTokens: 333, outputTokens: 34, cachedInputTokens: 35, source: 'harness-reported' },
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
