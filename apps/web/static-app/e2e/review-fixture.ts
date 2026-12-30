import {
  importClaudeDesktopSessions,
  recordDelegationEvaluation,
  requestDelegationJob,
  requestReviewAttempt,
  transitionDelegationJob,
  transitionReviewAttempt,
} from '@ai-usage/usage-store/testing';
import { runPromise } from 'effect/Effect';
import { LOCAL_MACHINE } from './report-fixture';

/** What waits for a person, and the reviews that clients made: one by a person, and two that a model handed over. */

const MINUTE_MS = 60 * 1000;
const CHECKOUT = '/fixture/atlas';
const ACTION = 'read-only-review';
const HARNESS = 'claude-code';
const ACCOUNT = 'work';
const CONTEXT = 'professional';
const MODEL = 'claude-opus-4-6';
const CLIENT = '2.1.306 (Claude Code)';

export const WAITING = { question: 'Which currency do the orders keep?', title: 'Choose the currency' } as const;
export const REVIEW = { answer: 'The parser keeps the last token twice.', of: 'Rebuild the parser' } as const;
export const DELEGATED = {
  finished: '20000000-0000-4000-8000-000000000001',
  refused: '30000000-0000-4000-8000-000000000001',
} as const;
export const FINDING = 'A comment at the end is read as code.';
/** The name that the settings give to the account that reviews. */
export const ROUTE = 'Claude at work';

/** The account that reviews, as its owner declares it. */
export const DECLARED = {
  accountScope: ACCOUNT,
  authorization: 'allowed',
  capabilities: [ACTION],
  declaredAt: '2026-07-01T08:00:00.000Z',
  effort: null,
  harness: HARNESS,
  machineId: LOCAL_MACHINE.id,
  model: MODEL,
  quality: 'review-capable',
  subscription: 'verified',
  targets: [{ kind: 'any-local-session' }],
} as const;

/** The settings of a person who lets one account review one checkout, and whose next entry is none. */
export const REVIEW_SETTINGS = {
  delegation: { routes: [{ accountScope: ACCOUNT, context: CONTEXT, harness: HARNESS, label: ROUTE }] },
  routing: { executors: [DECLARED, 7], reviewTargets: [{ checkoutPath: CHECKOUT, label: 'The atlas' }] },
};

const sha = (digit: string): string => digit.repeat(40);

type At = (minutesAgo: number) => string;

const storeWaiting = async (dbPath: string, at: At): Promise<void> => {
  const { inserted } = await runPromise(
    importClaudeDesktopSessions({
      collectedAt: new Date(at(1)),
      completeness: { filesParsed: 1, filesSeen: 1, rejected: 0, truncated: false, unsupported: 0 },
      dbPath,
      machineId: LOCAL_MACHINE.id,
      observations: [
        {
          accountDirectory: 'account',
          archived: false,
          cliSessionId: 'currency',
          createdAt: at(120),
          cwd: CHECKOUT,
          desktopSessionId: 'local_currency',
          fileModifiedAt: at(40),
          filePath: 'fixture/local_currency.json',
          format: 'claude-desktop-session-v1',
          lastActivityAt: at(40),
          machineId: LOCAL_MACHINE.id,
          observedAt: at(1),
          organizationDirectory: 'organization',
          title: WAITING.title,
          titleSource: 'auto',
          turnSummary: {
            detail: 'Two currencies are in the orders.',
            needsAction: WAITING.question,
            status: 'blocked',
            summarizesUuid: 'turn-one',
          },
        },
      ],
    }),
  );
  if (inserted !== 1) {
    throw new Error('The store took in no session of Claude Desktop.');
  }
};

const storeReview = async (dbPath: string, at: At): Promise<void> => {
  const attemptId = 'review-one';
  const asked = await runPromise(
    requestReviewAttempt({
      attempt: {
        attemptId,
        candidateId: `declared:${JSON.stringify([LOCAL_MACHINE.id, HARNESS, ACCOUNT])}`,
        declaration: DECLARED,
        executorHarness: HARNESS,
        idempotencyKey: attemptId,
        launchSessionId: '40000000-0000-4000-8000-000000000001',
        machineId: LOCAL_MACHINE.id,
        requestedAt: at(100),
        reservation: { baseSha: sha('a'), headSha: sha('b'), maxConcurrent: 1, poolId: ACCOUNT },
        state: 'requested',
        target: {
          checkoutOrigin: 'served-session',
          checkoutPath: CHECKOUT,
          desktopSessionId: null,
          harness: 'codex',
          projectLabel: 'atlas',
          sessionTitle: REVIEW.of,
          sourceSessionId: 'parser',
        },
      },
      dbPath,
    }),
  );
  const ended = await runPromise(
    transitionReviewAttempt({
      at: at(95),
      attemptId,
      dbPath,
      patch: {
        durationMs: 5 * MINUTE_MS,
        endedAt: at(95),
        exitCode: 0,
        guarantee: {
          cliVersion: CLIENT,
          effort: null,
          managedSettings: 'absent',
          model: MODEL,
          safeMode: true,
          settingSources: [],
          tools: ['Read', 'Grep', 'Glob'],
        },
        numTurns: 3,
        resultExcerpt: REVIEW.answer,
        resultKind: 'review',
        startedAt: at(100),
        state: 'finished',
      },
    }),
  );
  if (asked.kind !== 'inserted' || !ended.applied) {
    throw new Error(`The store took in no review: ${JSON.stringify(asked)}`);
  }
};

const storeDelegations = async (dbPath: string, at: At): Promise<void> => {
  const request = {
    accountScope: ACCOUNT,
    action: ACTION,
    checkoutPath: CHECKOUT,
    context: CONTEXT,
    effort: null,
    executorHarness: HARNESS,
    machineId: LOCAL_MACHINE.id,
    modelRequested: MODEL,
    poolId: ACCOUNT,
    qualification: null,
    qualificationId: null,
    request: {
      action: ACTION,
      checkout: { path: CHECKOUT },
      constraints: [],
      criteria: [],
      objective: 'Look at the parser once more.',
      schemaVersion: 1,
      scope: { commit: 'HEAD', kind: 'commit' },
      taskCategory: 'correctness',
    },
    requestDigest: 'd'.repeat(64),
    retryOf: null,
    routeId: DECLARED.accountScope,
    scope: {
      base: 'first-parent',
      baseRef: null,
      baseSha: sha('b'),
      commitCount: 1,
      headRef: 'HEAD',
      headSha: sha('c'),
      kind: 'commit',
    },
    selection: null,
    selectionDigest: null,
    taskCategory: 'correctness',
  } as const;
  const limits = { maxAttempts: 1, maxConcurrent: 1 };
  const asked = [
    await runPromise(
      requestDelegationJob({
        dbPath,
        job: {
          ...request,
          idempotencyKey: 'delegation-one',
          jobId: DELEGATED.finished,
          launchMarker: '50000000-0000-4000-8000-000000000001',
          requestedAt: at(80),
          state: 'requested',
        },
        limits,
      }),
    ),
    await runPromise(
      requestDelegationJob({
        dbPath,
        job: {
          ...request,
          failureReason: 'No account may review this now.',
          idempotencyKey: 'delegation-two',
          jobId: DELEGATED.refused,
          refusalReason: 'no-admissible-route',
          requestedAt: at(60),
          state: 'refused',
        },
        limits,
      }),
    ),
  ];
  const change = async (minutesAgo: number, patch: Parameters<typeof transitionDelegationJob>[0]['patch']) =>
    await runPromise(transitionDelegationJob({ at: at(minutesAgo), dbPath, jobId: DELEGATED.finished, patch }));
  const changes = [
    await change(79, { startedAt: at(79), state: 'running' }),
    await change(75, {
      endedAt: at(75),
      exitCode: 0,
      modelResolved: MODEL,
      result: {
        excerpt: null,
        kind: 'review',
        review: {
          checks: [],
          coverage: { notReviewed: [], reviewed: 'src/parser.ts' },
          findings: [
            {
              detail: 'The last line has no end.',
              evidence: [{ line: 7, path: 'src/parser.ts' }],
              severity: 'major',
              title: FINDING,
            },
          ],
          limits: [],
          summary: 'One finding.',
        },
      },
      state: 'finished',
    }),
  ];
  const judged = await runPromise(
    recordDelegationEvaluation({
      dbPath,
      evaluation: {
        author: 'operator',
        authorLabel: 'web',
        checks: [],
        jobId: DELEGATED.finished,
        kind: 'acceptance',
        note: null,
        recordedAt: at(70),
        verdict: 'rejected',
      },
    }),
  );
  if (
    asked.some(({ kind }) => kind !== 'inserted') ||
    changes.some(({ applied }) => !applied) ||
    judged.kind !== 'recorded'
  ) {
    throw new Error(`The store took in not all of the delegations: ${JSON.stringify({ asked, changes, judged })}`);
  }
};

export const storeReviews = async (dbPath: string, now: Date): Promise<void> => {
  const at: At = (minutesAgo) => new Date(now.getTime() - minutesAgo * MINUTE_MS).toISOString();
  await storeWaiting(dbPath, at);
  await storeReview(dbPath, at);
  await storeDelegations(dbPath, at);
};
