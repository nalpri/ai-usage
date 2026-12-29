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
