/** Synthetic operations and the four tables after the last operation. Run with Bun and a numeric seed.
 * With "golden" instead, refresh the fixed sequence that cargo test runs without Bun.
 */
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { load, runPromise } from './steps.js';

const { initializeUsageStore } = await load('packages/usage-store/src/testing.ts');
const api = {
  ...(await load('packages/usage-store/src/review-attempt-store.ts')),
  ...(await load('packages/usage-store/src/delegation-store.ts')),
  ...(await load('packages/usage-store/src/delegation-job-tally.ts')),
};
const machineId = 'desk';
const at = '2026-10-25T10:00:00.000Z';
const later = '2026-10-25T10:01:00.000Z';
const executorHarness = 'claude-code';
const poolId = 'declared:["desk","claude-code","personal"]';
const action = 'read-only-review';
const baseSha = 'a'.repeat(40);
const headSha = 'b'.repeat(40);
const declaration = {
  accountScope: 'personal',
  authorization: 'allowed',
  capabilities: [action],
  declaredAt: at,
  effort: null,
  harness: executorHarness,
  machineId,
  model: null,
  quality: 'review-capable',
  subscription: 'verified',
  targets: [{ kind: 'any-local-session' }],
};
const qualificationId = '243edee4-677b-42aa-828d-12d740773ca7';
const qualification = {
  schemaVersion: 1,
  qualificationId,
  qualifiedAt: at,
  validUntil: later,
  versions: { policyRevision: 'v1' },
};
const attempt = (attemptId, checkoutPath = '/fixture/a', extra = {}) => ({
  attemptId,
  candidateId: 'candidate',
  declaration,
  executorHarness,
  idempotencyKey: `review-${attemptId}`,
  machineId,
  requestedAt: at,
  reservation: { baseSha, headSha, maxConcurrent: 1, poolId },
  state: 'requested',
  target: {
    checkoutOrigin: 'desktop-cwd',
    checkoutPath,
    desktopSessionId: null,
    harness: 'claude',
    projectLabel: null,
    sessionTitle: 'Example',
    sourceSessionId: 'one',
  },
  ...extra,
});
const job = (jobId, checkoutPath = '/fixture/a', extra = {}) => ({
  accountScope: 'personal',
  action,
  checkoutPath,
  context: 'personal',
  effort: null,
  executorHarness,
  idempotencyKey: `delegated-${jobId}`,
  jobId,
  machineId,
  modelRequested: 'model',
  poolId,
  qualification,
  qualificationId,
  request: {
    action,
    checkout: { path: checkoutPath },
    constraints: [],
    criteria: [],
    objective: 'Check the patch',
    schemaVersion: 1,
    scope: { kind: 'commit', commit: 'HEAD' },
    taskCategory: 'tests',
  },
  requestDigest: 'request',
  requestedAt: at,
  retryOf: null,
  routeId: 'route',
  scope: { base: 'first-parent', baseRef: null, baseSha, commitCount: 1, headRef: 'HEAD', headSha, kind: 'commit' },
  selection: { kind: 'choice', qualificationId, routeId: 'route', selectorVersion: 'v1' },
  selectionDigest: 'selection',
  state: 'requested',
  taskCategory: 'tests',
  ...extra,
});
const limits = { maxAttempts: 2, maxConcurrent: 1 };
const evaluation = (jobId, evaluationId) => ({
  jobId,
  evaluationId,
  recordedAt: later,
  author: 'calling-model',
  authorLabel: null,
  checks: ['check'],
  kind: 'verification',
  verdict: 'confirmed',
  note: null,
});
const result = {
  kind: 'review',
  excerpt: 'ok',
  review: {
    checks: [],
    coverage: { reviewed: 'patch', notReviewed: [] },
    findings: [],
    limits: [],
    summary: 'Reviewed',
  },
};
const steps = [
  ['requestReviewAttempt', { attempt: attempt('a') }],
  ['requestReviewAttempt', { attempt: attempt('b') }],
  ['requestReviewAttempt', { attempt: attempt('c', '/fixture/b') }],
  [
    'transitionReviewAttempt',
    { attemptId: 'a', at, patch: { state: 'running', pid: 42, startedAt: at, nativeTurnId: 'turn' } },
  ],
  ['transitionReviewAttempt', { attemptId: 'a', at: later, patch: {} }],
  ['markReviewAttemptsLost', { machineId, at: later, reason: 'restart' }],
  ['requestReviewAttempt', { attempt: attempt('a') }],
  ['requestDelegationJob', { job: job('a'), limits }],
  ['queryReviewReservations', { machineId }],
  ['releaseReviewAttemptReservation', { attemptId: 'a', at: later, evidence: 'process-absent' }],
  [
    'releaseReviewAttemptReservation',
    {
      attemptId: 'a',
      at: later,
      evidence: 'outcome-recorded-late',
      outcome: { exitCode: 0, resultKind: 'review', validations: ['read'] },
    },
  ],
  ['queryReviewAttempts', {}],
  ['recordDelegationQualification', { machineId, requestDigest: 'request', purpose: 'delegation', qualification }],
  ['readDelegationQualification', { machineId, qualificationId }],
  ['requestDelegationJob', { job: job('a'), limits }],
  ['requestReviewAttempt', { attempt: attempt('b') }],
  ['requestReviewAttempt', { attempt: attempt('b', '/fixture/b') }],
  ['transitionDelegationJob', { jobId: 'a', at, patch: { state: 'running', startedAt: at, pid: 44 } }],
  ['recordDelegationEvaluation', { evaluation: evaluation('a', 'early') }],
  ['requestDelegationCancel', { jobId: 'a', at }],
  [
    'transitionDelegationJob',
    { jobId: 'a', at: later, patch: { state: 'finished', endedAt: later, result, modelResolved: 'resolved' } },
  ],
  ['recordDelegationEvaluation', { evaluation: evaluation('a', 'done') }],
  ['queryDelegationEvaluations', { jobIds: ['a'] }],
  ['requestDelegationJob', { job: job('a', '/fixture/a', { requestDigest: 'other' }), limits }],
  ['requestDelegationJob', { job: job('b', '/fixture/a', { retryOf: 'a' }), limits }],
  ['countDelegationRetryChain', { retryOf: 'b' }],
  ['markDelegationJobsLost', { machineId, at: later, reason: 'restart' }],
  ['requestDelegationJob', { job: job('b'), limits }],
  ['releaseDelegationJobReservation', { jobId: 'b', at: later, evidence: 'operator-declared-ended' }],
  ['requestDelegationJob', { job: job('c', '/fixture/a', { retryOf: 'b' }), limits }],
  ['queryDelegationModelTally', {}],
  ['queryDelegationCatalogTally', { entries: [{ alias: 'model', nativeId: 'm', harnesses: [executorHarness] }] }],
  ['readDelegationJob', { jobId: 'a' }],
  ['readDelegationJobs', { limit: 1 }],
  ['queryDelegationJobs', { limit: 201 }],
  ['queryReviewAttempts', { limit: 0 }],
  ['requestReviewAttempt', { attempt: attempt('bad', '/fixture/a', { reservation: null }) }],
  ['requestDelegationJob', { job: job('invalid'), limits: { ...limits, maxConcurrent: 0 } }],
  ['transitionDelegationJob', { jobId: 'a', at: later, fromStates: ['finished'], patch: { state: 'running' } }],
  ['transitionReviewAttempt', { attemptId: 'a', at: later, fromStates: ['lost'], patch: { state: 'running' } }],
];

const golden = process.argv[2] === 'golden';
let state = Number(process.argv[2]);
const below = (n) => {
  state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
  return Math.floor((n * state) / 4_294_967_296);
};
const attempts = ['a'];
const jobs = ['a', 'b'];
const randomStep = (i) => {
  const attemptId = attempts[below(attempts.length)];
  const jobId = jobs[below(jobs.length)];
  const id = `id${below(12)}`;
  const checkout = `/fixture/${below(5)}`;
  const patch =
    below(4) === 0
      ? {}
      : { state: ['starting', 'running', 'finished', 'failed', 'lost', 'cancelled'][below(6)], pid: i };
  const evidence = ['process-absent', 'operator-declared-ended', 'outcome-recorded-late'][below(3)];
  const now = new Date(Date.parse(later) + i * 1000).toISOString();
  const choices = [
    [
      'requestReviewAttempt',
      {
        attempt: attempt(`r${i}`, checkout, {
          idempotencyKey: `key-${id}`,
          requestedAt: now,
          declaration: below(3) ? declaration : null,
          reservation: { baseSha, headSha, maxConcurrent: 1 + below(5), poolId },
        }),
      },
    ],
    [
      'requestDelegationJob',
      {
        job: job(id, checkout, { requestedAt: now, requestDigest: below(5) ? 'request' : 'other' }),
        limits: { ...limits, maxConcurrent: 2 },
      },
    ],
    [
      'requestDelegationJob',
      { job: job(`refused${i}`, checkout, { state: 'refused', refusalReason: 'policy-changed' }), limits },
    ],
    ['transitionReviewAttempt', { attemptId, at: now, patch }],
    ['transitionDelegationJob', { jobId, at: now, patch }],
    ['requestDelegationCancel', { jobId, at: now }],
    ['releaseDelegationJobReservation', { jobId, at: now, evidence }],
    ['releaseReviewAttemptReservation', { attemptId, at: now, evidence }],
    ['markReviewAttemptsLost', { machineId, at: now, reason: 'gone' }],
    ['markDelegationJobsLost', { machineId, at: now, reason: 'gone' }],
    ['queryReviewReservations', { machineId }],
    ['queryReviewAttempts', { limit: 1 + below(4) }],
    ['queryDelegationJobs', { limit: 1 + below(4), reserving: below(2) === 0 }],
    ['recordDelegationEvaluation', { evaluation: evaluation(jobId, `ev${i}`) }],
  ];
  return choices[below(choices.length)];
};
function* operations() {
  yield* steps;
  if (!golden) {
    for (let i = 0; i < 180; i++) {
      yield randomStep(i);
    }
  }
}

const directory = mkdtempSync(path.join(tmpdir(), 'review-reference-'));
try {
  const dbPath = path.join(directory, 'store.sqlite');
  await runPromise(initializeUsageStore({ dbPath }));
  const trace = [];
  for (const [operation, input] of operations()) {
    const args = { ...input, dbPath };
    if (input.reason) {
      args.reason = () => input.reason;
    }
    let answer;
    try {
      answer = await runPromise(api[operation](args));
    } catch (error) {
      if (!error.reason) {
        throw error;
      }
      answer = { error: error.reason };
    }
    if (answer.kind === 'inserted' && !golden) {
      if (answer.attempt) {
        attempts.push(answer.attempt.attemptId);
      }
      if (answer.job) {
        jobs.push(answer.job.jobId);
      }
    }
    trace.push({ operation, input, answer });
  }
  const database = new Database(dbPath, { readonly: true });
  const rows = {};
  for (const table of ['review_attempts', 'delegation_jobs', 'delegation_evaluations', 'delegation_qualifications']) {
    rows[table] = database.query(`SELECT * FROM ${table} ORDER BY rowid LIMIT 1000`).all();
  }
  database.close();
  const output = `${JSON.stringify({ trace, rows })}\n`;
  if (golden) {
    writeFileSync(path.join(import.meta.dir, '../golden/reviews.json'), output);
  } else {
    process.stdout.write(output);
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
