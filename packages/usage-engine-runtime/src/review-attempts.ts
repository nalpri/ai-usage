import { randomUUID } from 'node:crypto';
import {
  type ClaudeReviewLaunch,
  ClaudeReviewLaunchError,
  type ClaudeReviewLaunchEvents,
  type ClaudeReviewLaunchOptions,
  type ClaudeReviewLaunchSpec,
  type ClaudeReviewOutcome,
  launchClaudeReview,
} from '@ai-usage/local-collectors/claude-review-launcher';
import {
  type CodexReviewLaunch,
  CodexReviewLaunchError,
  type CodexReviewLaunchOptions,
  type CodexReviewOutcome,
  launchCodexReview,
} from '@ai-usage/local-collectors/codex-review-launcher';
import { type ClaudeAccountProbe, probeClaudeAccount } from '@ai-usage/local-collectors/executor-observations';
import type { LocalHistoryStorage as LocalHistoryStorageService } from '@ai-usage/local-machine/local-history';
import { readLocalRoutingDeclarations } from '@ai-usage/local-machine/routing-config';
import { projectLatestProviderQuotaObservation } from '@ai-usage/report-core/provider-quota';
import type { UsageMachine } from '@ai-usage/report-core/snapshot';
import {
  decideReviewLaunch,
  describeUnresolvedReviewReservation,
  isLiveReviewAttemptState,
  REVIEW_ATTEMPT_ACTION,
  REVIEW_ATTEMPT_LIVE_STATES,
  type ReviewAttempt,
  type ReviewAttemptState,
  type ReviewAttemptTarget,
  type ReviewLaunchDecision,
  resolveReviewCheckoutPath,
  reviewAttemptIdempotencyKey,
  SUPPORTED_REVIEW_EXECUTOR,
  type UnreadableReviewAttempt,
  type UnresolvedReviewReservation,
} from '@ai-usage/report-core/work-attempts';
import type { ReviewTarget } from '@ai-usage/report-core/work-routing';
import { declarationForReviewCandidate } from '@ai-usage/report-core/work-routing';
import {
  boundUsageEngineReviewMessage,
  type UsageEngineCommand,
  type UsageEngineReviewReservationReleaseOutput,
} from '@ai-usage/usage-engine-control';
import {
  markReviewAttemptsLost,
  queryLatestExecutorObservations,
  queryLatestProviderQuotaObservations,
  queryReviewAttempts,
  queryReviewTargetResolution,
  type ReviewAttemptPatch,
  type ReviewTargetResolutionFacts,
  releaseReviewAttemptReservation,
  requestReviewAttempt,
  transitionReviewAttempt,
} from '@ai-usage/usage-store/writer';
import { Effect } from 'effect';
import type { ReviewAdmission, ReviewAdmissionPort } from './delegation';
import { createProcessTableScanner, type FindReviewProcesses } from './review-attempts-process';
import type { UsageEngineReviewAttemptPort } from './runtime';

/**
 * The engine side of a review attempt (ADR 0053, 0055). One command, `start-review-attempt`, does
 * in this order: read the facts (declarations and review targets from the home config, executor
 * observations and quota from the store, the target's checkout from the Desktop session or the
 * served Session), settle any reservation a lost attempt still holds on the target with process
 * evidence, decide with the pure policy, submit the launch to the common review policy (the
 * delegation service's admission, ADR 0077: canonical checkout, frozen revision, the home
 * `delegation` rules and the reservations of both review families), record the attempt with its
 * frozen revision, spawn the harness on exactly that revision, and return. The process then runs
 * in the background of the engine process; its heartbeats and its end are written to the same
 * row. Nothing here is decided by the browser, nothing is relaunched, and no process this engine
 * did not start is ever adopted or signalled. The session lookup stays here: the common policy
 * takes a checkout path, never a session.
 */
type StartReviewAttemptCommand = Extract<UsageEngineCommand, { readonly command: 'start-review-attempt' }>;

export type ReviewLauncher = (
  spec: ClaudeReviewLaunchSpec,
  events: ClaudeReviewLaunchEvents,
  options: ClaudeReviewLaunchOptions,
) => Promise<ClaudeReviewLaunch>;

export interface ReviewAttemptServiceOptions {
  /**
   * The common review policy (the delegation service's `admitReview`): every launch passes it
   * after the structural checks, so a rule that forbids a route for a delegation forbids it here.
   */
  readonly admission: ReviewAdmissionPort;
  readonly codexLauncher?: typeof launchCodexReview;
  readonly codexLaunchOptions?: CodexReviewLaunchOptions;
  readonly dbPath: string;
  /** Looks for the process a lost attempt started; defaults to the Linux process table. */
  readonly findProcesses?: FindReviewProcesses;
  /** Defaults to the Claude Code launcher; tests inject a fake. */
  readonly launcher?: ReviewLauncher;
  /** Launcher options forwarded as-is (executable override, source environment). */
  readonly launchOptions?: ClaudeReviewLaunchOptions;
  /** Resolved lazily: the engine knows its machine only after `validateConfig`. */
  readonly machine: () => UsageMachine;
  readonly now?: () => Date;
  /**
   * Reads the signed-in account now, with the launch's own executable and environment; a pinned
   * route is re-checked with it at start (ADR 0057). Defaults to `claude auth status`.
   */
  readonly probeAccount?: () => Promise<ClaudeAccountProbe>;
  /** Diagnostics for the operator log; never carries a transcript or a path the operator did not declare. */
  readonly report?: (line: string) => void;
  readonly runLimits?: Partial<
    Pick<ClaudeReviewLaunchSpec, 'heartbeatMs' | 'maxOutputBytes' | 'maxTurns' | 'timeoutMs'>
  >;
  /** The engine's writer gate; short store writes go through it. */
  readonly runWithWriter?: <Value>(operation: () => Promise<Value>, signal?: AbortSignal) => Promise<Value>;
  readonly storage: LocalHistoryStorageService;
}

export interface ReviewAttemptService extends UsageEngineReviewAttemptPort {
  /** Attempt ids whose process is still tracked by this engine. */
  readonly live: () => readonly string[];
  /**
   * Marks every attempt still recorded live for this machine as `lost`: after a restart the engine
   * holds no pipe to any of them. Each keeps its reservation unless the process table shows that no
   * process carries its launch session id. Writes directly, without the gate: it runs inside the
   * gated startup recovery.
   */
  readonly recoverLost: () => Promise<readonly string[]>;
  /** Waits for every tracked process to settle; tests use it. */
  readonly settle: () => Promise<void>;
  /**
   * Terminates the processes this engine started, waits for each exit and records it (a stop at
   * shutdown, partial output kept); rows still live without a tracked process become `lost` and
   * keep their reservation. Called before the store is quiesced.
   */
  readonly shutdown: () => Promise<void>;
}

interface TrackedRun {
  readonly launch: ClaudeReviewLaunch | CodexReviewLaunch;
  readonly settled: Promise<void>;
}

const SHUTDOWN_LOST_REASON =
  'engine stopped before this attempt had a tracked process; verify in the harness (the target stays reserved)';
const SHUTDOWN_STOP_REASON = 'stopped at engine shutdown: the engine terminated its process and saw it exit';

const reviewTargetFor = (
  machineId: string,
  command: StartReviewAttemptCommand,
  facts: ReviewTargetResolutionFacts,
): ReviewTarget => ({
  harness: command.target.harness,
  kind: 'session',
  machineId,
  projectLabel: facts.session?.projectLabel ?? null,
  sourceSessionId: command.target.sourceSessionId,
});

const bounded = (value: string | null | undefined, maximum: number): string | null =>
  value === null || value === undefined ? null : value.slice(0, maximum);

const outcomeFields = (
  outcome: ClaudeReviewOutcome | CodexReviewOutcome,
  endedAt: string,
): Omit<ReviewAttemptPatch, 'state'> => ({
  durationMs: outcome.durationMs,
  endedAt,
  exitCode: outcome.exitCode,
  failureReason: outcome.failureReason,
  nativeSessionId: outcome.nativeSessionId,
  ...('nativeTurnId' in outcome
    ? { nativeTurnId: outcome.nativeTurnId, stopConfirmedAt: outcome.stopConfirmed ? endedAt : null }
    : {}),
  numTurns: outcome.numTurns,
  resultExcerpt: outcome.resultExcerpt,
  resultKind: outcome.resultKind,
  // A read-only review runs no verification command; the empty list is the truth, not a default.
  validations: [],
});

/** What settling a reservation reads of an attempt, parsed or unreadable (its plain columns, already cleaned). */
type ReservationAttempt = Pick<ReviewAttempt, 'attemptId' | 'endedAt' | 'launchSessionId'> &
  Pick<UnreadableReviewAttempt, 'executorHarness'>;

/**
 * The key a process scan looks for, or `null` when the attempt can never be looked for: a Codex
 * attempt carries no independently verifiable process marker, and a row without a valid launch
 * session id has none. One rule for parsed and unreadable rows alike.
 */
const reviewScanKey = (attempt: Pick<ReservationAttempt, 'executorHarness' | 'launchSessionId'>): string | null =>
  attempt.executorHarness === 'codex' ? null : attempt.launchSessionId;

const launchFailureReason = (error: unknown): string => {
  if (error instanceof CodexReviewLaunchError) {
    return `${error.kind}: ${error.message}`;
  }
  if (error instanceof ClaudeReviewLaunchError) {
    return error.kind === 'scope-unavailable'
      ? `scope-unavailable: ${error.message}`
      : `executor-unavailable: ${error.message}`;
  }
  // An unexpected error is named by its class only: its message may quote the prompt.
  return `executor-unavailable: ${error instanceof Error ? error.name : 'unknown error'}`;
};

export const createReviewAttemptService = (options: ReviewAttemptServiceOptions): ReviewAttemptService => {
  const now = options.now ?? (() => new Date());
  const launcher = options.launcher ?? launchClaudeReview;
  const findProcesses = options.findProcesses ?? createProcessTableScanner();
  const probeAccount =
    options.probeAccount ??
    (async () =>
      await probeClaudeAccount({
        ...(options.launchOptions?.env === undefined ? {} : { env: options.launchOptions.env }),
        ...(options.launchOptions?.executable === undefined ? {} : { executable: options.launchOptions.executable }),
      }));
  const runWithWriter = options.runWithWriter ?? (async <Value>(operation: () => Promise<Value>) => await operation());
  const report = options.report ?? (() => undefined);
  const runs = new Map<string, TrackedRun>();
  const starts = new Set<Promise<unknown>>();
  let stopping = false;

  const gated = <Value>(operation: () => Promise<Value>, signal?: AbortSignal): Promise<Value> =>
    runWithWriter(operation, signal);

  /**
   * Applies a patch: with a target state, from the states the transition table lets reach it
   * (narrowed to `fromStates` when given); without one, from the live states. `false` when the row
   * was elsewhere.
   */
  const transition = async (
    attemptId: string,
    patch: ReviewAttemptPatch,
    at: string = now().toISOString(),
    fromStates?: readonly ReviewAttemptState[],
  ): Promise<boolean> =>
    (
      await gated(() =>
        Effect.runPromise(
          transitionReviewAttempt({
            at,
            attemptId,
            dbPath: options.dbPath,
            patch,
            ...(fromStates === undefined ? {} : { fromStates }),
          }),
        ),
      )
    ).applied;

  const readFacts = async (machineId: string, command: StartReviewAttemptCommand, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    const [routing, observations, quotas, facts] = await Promise.all([
      readLocalRoutingDeclarations(options.storage.home),
      Effect.runPromise(queryLatestExecutorObservations({ dbPath: options.dbPath, machineId })),
      Effect.runPromise(queryLatestProviderQuotaObservations({ dbPath: options.dbPath, machineId })),
      Effect.runPromise(
        queryReviewTargetResolution({
          dbPath: options.dbPath,
          desktopSessionId: command.target.desktopSessionId,
          harness: command.target.harness,
          machineId,
          sourceSessionId: command.target.sourceSessionId,
        }),
      ),
    ]);
    signal?.throwIfAborted();
    return {
      declarations: routing.declarations,
      executorObservations: observations.observations,
      facts,
      providers: quotas.observations.map(projectLatestProviderQuotaObservation),
      reviewTargets: routing.reviewTargets,
    };
  };

  /**
   * Looks for the process a lost attempt started. `null` once the reservation is released (no
   * process carries the launch session id); otherwise what keeps it held, for the refusal.
   */
  const settleLostReservation = async (
    attempt: ReservationAttempt,
    write: <Value>(operation: () => Promise<Value>) => Promise<Value>,
  ): Promise<UnresolvedReviewReservation | null> => {
    const scanKey = reviewScanKey(attempt);
    const unresolved = (
      evidence: UnresolvedReviewReservation['evidence'],
      pids: readonly number[] = [],
    ): UnresolvedReviewReservation => ({
      attemptId: attempt.attemptId,
      evidence,
      launchSessionId: scanKey,
      lostAt: attempt.endedAt,
      pids,
    });
    if (runs.has(attempt.attemptId)) {
      // This engine still holds the pipe; the process is its own and alive.
      return unresolved('process-running', [runs.get(attempt.attemptId)?.launch.pid ?? 0]);
    }
    if (scanKey === null) {
      return unresolved('process-evidence-unavailable');
    }
    const scan = await findProcesses(scanKey);
    if (scan.kind === 'found') {
      return unresolved('process-running', scan.pids);
    }
    if (scan.kind === 'unavailable') {
      return unresolved('process-evidence-unavailable');
    }
    await write(() =>
      Effect.runPromise(
        releaseReviewAttemptReservation({
          at: now().toISOString(),
          attemptId: attempt.attemptId,
          dbPath: options.dbPath,
          evidence: 'process-absent',
        }),
      ),
    );
    report(`usage-engine review-attempt=released attempt=${attempt.attemptId} evidence=process-absent`);
    return null;
  };

  const track = (attempt: ReviewAttempt, launch: ClaudeReviewLaunch | CodexReviewLaunch): void => {
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
    const settled = (async () => {
      try {
        const outcome = await launch.outcome;
        const endedAt = now().toISOString();
        const fields = outcomeFields(outcome, endedAt);
        // A process that finished before the stop took effect keeps its result; one the stop ended
        // says so, with whatever it produced until then.
        const stoppedAtShutdown = stopping && outcome.kind === 'failed';
        const applied = await transition(
          attempt.attemptId,
          stoppedAtShutdown
            ? {
                ...fields,
                failureReason: `${SHUTDOWN_STOP_REASON} (${outcome.failureReason ?? 'no reason'})`,
                resultKind: 'error',
                state: 'failed',
              }
            : { ...fields, state: outcome.kind },
          endedAt,
        );
        let late = false;
        if (!applied && outcome.kind !== 'lost') {
          // The row left the live states without this engine: contact was recorded lost while the
          // process ran. Its end is now known, so the outcome is recorded and the reservation released.
          late = (
            await gated(() =>
              Effect.runPromise(
                releaseReviewAttemptReservation({
                  at: endedAt,
                  attemptId: attempt.attemptId,
                  dbPath: options.dbPath,
                  evidence: 'outcome-recorded-late',
                  outcome: fields,
                }),
              ),
            )
          ).applied;
        }
        report(
          `usage-engine review-attempt=${stoppedAtShutdown ? 'stopped' : outcome.kind} attempt=${attempt.attemptId} exit=${outcome.exitCode ?? 'null'} turns=${outcome.numTurns ?? 'null'} applied=${applied} late=${late}`,
        );
      } catch (error) {
        report(
          `usage-engine review-attempt=write-failed attempt=${attempt.attemptId} reason=${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        runs.delete(attempt.attemptId);
      }
    })();
    runs.set(attempt.attemptId, { launch, settled });
  };

  const launchFor = async (
    attempt: ReviewAttempt,
    decision: Extract<ReviewLaunchDecision, { kind: 'allowed' }>,
    admission: Extract<ReviewAdmission, { kind: 'admitted' }>,
  ) => {
    if (attempt.launchSessionId === null) {
      throw new Error(`review attempt ${attempt.attemptId} has no launch session id`);
    }
    const spec: ClaudeReviewLaunchSpec = {
      // The canonical checkout the admission resolved, so the review runs where it is reserved.
      checkoutPath: admission.checkout.path,
      effort: decision.declaration.effort,
      launchSessionId: attempt.launchSessionId,
      // The launched model is the candidate's: an alternate-model candidate (ADR 0057) shares its
      // declaration but not its primary model. The launcher records it in the guarantee beside the
      // scope, so the result names the model that produced it.
      model: decision.candidate.model,
      sessionTitle: attempt.target.sessionTitle,
      ...options.runLimits,
    };
    const events: ClaudeReviewLaunchEvents = {
      onHeartbeat: async () => {
        if (!stopping) {
          await transition(attempt.attemptId, {});
        }
      },
      onInit: async (nativeSessionId) => {
        if (!stopping) {
          await transition(attempt.attemptId, { nativeSessionId, state: 'running' });
        }
      },
    };
    if (decision.candidate.harness === 'codex') {
      const pin = decision.declaration.accountFingerprint;
      if (pin === undefined) {
        throw new CodexReviewLaunchError('identity-changed', 'Codex requires a pinned account');
      }
      return await (options.codexLauncher ?? launchCodexReview)(
        { ...spec, accountFingerprint: pin },
        {
          ...events,
          onTurn: async (nativeTurnId) => {
            await transition(attempt.attemptId, { nativeTurnId });
          },
        },
        {
          ...options.codexLaunchOptions,
          scope: {
            ...options.codexLaunchOptions?.scope,
            revision: {
              baseSha: admission.scope.baseSha,
              headSha: admission.scope.headSha,
              kind: admission.scope.kind,
            },
          },
        },
      );
    }
    // The reserved revision is the reviewed one: the scope is prepared from the frozen SHAs the
    // admission recorded, never from a `HEAD` that may have moved since.
    const launchOptions = options.launchOptions ?? {};
    return await launcher(spec, events, {
      ...launchOptions,
      scope: {
        ...launchOptions.scope,
        revision: { baseSha: admission.scope.baseSha, headSha: admission.scope.headSha, kind: admission.scope.kind },
      },
    });
  };

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
  const startAttempt: ReviewAttemptService['start'] = async (command, signal) => {
    const machineId = options.machine().id;
    const requestedAt = now().toISOString();
    const read = await readFacts(machineId, command, signal);
    const checkout = resolveReviewCheckoutPath({
      desktop:
        read.facts.desktop === null
          ? null
          : { cwd: read.facts.desktop.cwd, worktreePath: read.facts.desktop.worktreePath },
      session: read.facts.session === null ? null : { sourcePath: read.facts.session.sourcePath },
    });
    const idempotencyKey = await reviewAttemptIdempotencyKey({
      action: REVIEW_ATTEMPT_ACTION,
      checkoutPath: checkout?.checkoutPath ?? null,
      harness: command.target.harness,
      machineId,
      sourceSessionId: command.target.sourceSessionId,
    });
    const reservingForTarget = await Effect.runPromise(
      queryReviewAttempts({
        dbPath: options.dbPath,
        machineId,
        reserving: true,
        target: { harness: command.target.harness, sourceSessionId: command.target.sourceSessionId },
      }),
    );
    signal?.throwIfAborted();
    const sameIdentity = reservingForTarget.attempts.find(
      (existing) => existing.idempotencyKey === idempotencyKey && isLiveReviewAttemptState(existing.state),
    );
    if (sameIdentity) {
      return {
        attempt: { attemptId: sameIdentity.attemptId, reused: true, state: sameIdentity.state },
        kind: 'review-attempt',
        refusal: null,
      };
    }
    // A lost attempt on this target keeps its reservation until the process it started is shown
    // gone; the first one still held is the refusal's subject. A row that no longer parses is
    // settled from its cleaned plain columns by the same rule.
    let unresolvedAttempt: UnresolvedReviewReservation | null = null;
    const lostForTarget = [...reservingForTarget.attempts, ...reservingForTarget.unreadable].filter(
      (entry) => entry.state === 'lost',
    );
    for (const lost of lostForTarget) {
      const held = await settleLostReservation(lost, (operation) => gated(operation, signal));
      unresolvedAttempt ??= held;
    }
    const otherLiveAttempt = reservingForTarget.attempts.find((entry) => isLiveReviewAttemptState(entry.state)) ?? null;
    const decision = decideReviewLaunch({
      candidateId: command.candidateId,
      checkout,
      declarations: read.declarations,
      executorObservations: read.executorObservations,
      now: requestedAt,
      otherLiveAttempt,
      providers: read.providers,
      reviewTargets: read.reviewTargets,
      target: reviewTargetFor(machineId, command, read.facts),
      unresolvedAttempt,
    });
    const target: ReviewAttemptTarget = {
      checkoutOrigin: checkout?.origin ?? null,
      checkoutPath: checkout?.checkoutPath ?? null,
      // The resolved row's id only: a named id that matched no row of this transcript is not recorded.
      desktopSessionId: read.facts.desktop?.desktopSessionId ?? null,
      harness: command.target.harness,
      projectLabel: bounded(read.facts.session?.projectLabel, 256),
      sessionTitle: bounded(read.facts.desktop?.title ?? read.facts.session?.name, 256),
      sourceSessionId: command.target.sourceSessionId,
    };
    const refuse = async (reason: Extract<ReviewLaunchDecision, { kind: 'refused' }>) => {
      const refused = await gated(
        () =>
          Effect.runPromise(
            requestReviewAttempt({
              attempt: {
                candidateId: command.candidateId,
                declaration: null,
                executorHarness:
                  declarationForReviewCandidate(read.declarations, command.candidateId)?.declaration.harness ??
                  SUPPORTED_REVIEW_EXECUTOR,
                failureReason: `${reason.reason}: ${reason.message}`,
                idempotencyKey,
                machineId,
                requestedAt,
                state: 'refused',
                target,
              },
              dbPath: options.dbPath,
            }),
          ),
        signal,
      );
      if (refused.kind !== 'inserted') {
        // A refusal row reserves nothing, so the store never answers it with a reservation refusal.
        throw new Error(`unexpected store answer ${refused.kind} for a refused review attempt row`);
      }
      report(`usage-engine review-attempt=refused attempt=${refused.attempt.attemptId} reason=${reason.reason}`);
      // The row keeps the reason under the store's bound; the answer is cut to the control plane's.
      return {
        attempt: { attemptId: refused.attempt.attemptId, reused: false, state: 'refused' as const },
        kind: 'review-attempt' as const,
        refusal: { message: boundUsageEngineReviewMessage(reason.message), reason: reason.reason },
      };
    };
    if (decision.kind === 'refused') {
      return await refuse(decision);
    }
    // The common review policy (ADR 0077), the same assessment a delegation start runs: canonical
    // checkout admission, frozen scope, the home `delegation` rules, identity evidence, reserve
    // and the reservations of both families. The candidate id is the delegation route id, so a
    // forced candidate is judged as that route and cannot bypass a rule.
    const admission = await options.admission({
      checkoutPath: decision.checkout.checkoutPath,
      routeId: command.candidateId,
      ...(signal === undefined ? {} : { signal }),
    });
    signal?.throwIfAborted();
    if (admission.kind === 'refused') {
      return await refuse({ kind: 'refused', message: admission.message, missing: [], reason: admission.reason });
    }
    // The stored observation can be up to two cadences old; a pinned route is confirmed again
    // now, with the launch's own CLI and CLAUDE_CONFIG_DIR, so a later sign-in to another account
    // never runs the review under it (ADR 0057).
    const pin = decision.declaration.accountFingerprint;
    if (pin !== undefined && decision.candidate.harness === 'claude-code') {
      const current = await probeAccount();
      signal?.throwIfAborted();
      if (current.accountFingerprint !== pin) {
        return await refuse({
          kind: 'refused',
          message:
            current.accountFingerprint === null
              ? `the signed-in account could not be confirmed against the pin ${pin} at start (${current.evidence}); qualify again`
              : `Claude Code is now signed in to another account (fingerprint ${current.accountFingerprint}) than the pin ${pin}: sign back in to that account, or re-declare accountFingerprint and declaredAt`,
          missing: [],
          reason: 'identity-changed',
        });
      }
    }
    const requested = await gated(
      () =>
        Effect.runPromise(
          requestReviewAttempt({
            attempt: {
              candidateId: command.candidateId,
              declaration: decision.declaration,
              executorHarness: decision.candidate.harness,
              idempotencyKey,
              launchSessionId: randomUUID(),
              machineId,
              requestedAt,
              // What the row reserves across both families, checked under the insert transaction.
              reservation: {
                baseSha: admission.scope.baseSha,
                headSha: admission.scope.headSha,
                maxConcurrent: admission.route.requirements.maxConcurrent,
                poolId: admission.route.poolId,
              },
              state: 'requested',
              // The canonical checkout the review runs in and reserves; the origin says how the session led to it.
              target: { ...target, checkoutPath: admission.checkout.path },
            },
            dbPath: options.dbPath,
          }),
        ),
      signal,
    );
    if (requested.kind === 'target-reserved' || requested.kind === 'pool-busy') {
      return await refuse({ kind: 'refused', message: requested.message, missing: [], reason: requested.kind });
    }
    if (requested.kind === 'reused') {
      if (requested.attempt.state === 'lost') {
        // Recorded lost between the read above and this write: still held, never twinned.
        const held = await settleLostReservation(requested.attempt, (operation) => gated(operation, signal));
        if (held !== null) {
          return await refuse({
            kind: 'refused',
            message: describeUnresolvedReviewReservation(held),
            missing: [],
            reason: 'attempt-unresolved',
          });
        }
      }
      return {
        attempt: { attemptId: requested.attempt.attemptId, reused: true, state: requested.attempt.state },
        kind: 'review-attempt',
        refusal: null,
      };
    }
    const attempt = requested.attempt;
    let launch: ClaudeReviewLaunch | CodexReviewLaunch;
    try {
      if (stopping) {
        throw new Error('the engine is stopping; the review was not launched');
      }
      launch = await launchFor(attempt, decision, admission);
    } catch (error) {
      const endedAt = now().toISOString();
      const message = launchFailureReason(error);
      await transition(
        attempt.attemptId,
        { endedAt, failureReason: message, resultKind: 'error', state: 'failed' },
        endedAt,
      );
      report(`usage-engine review-attempt=failed attempt=${attempt.attemptId} reason=${message.split(':')[0]}`);
      return {
        attempt: { attemptId: attempt.attemptId, reused: false, state: 'failed' },
        kind: 'review-attempt',
        refusal: null,
      };
    }
    const startedAt = now().toISOString();
    // `starting` is a step out of `requested` only. The harness may already have reported its
    // init (`running`) or ended before this write lands; then the process identity, the reviewed
    // scope and the harness guarantee are recorded from whatever live state the row is in, and
    // the state is never stepped back.
    const identity = { guarantee: launch.guarantee, pid: launch.pid, scope: launch.scope, startedAt };
    let starting = false;
    try {
      starting = await transition(attempt.attemptId, { ...identity, state: 'starting' }, startedAt, ['requested']);
      if (!starting) {
        await transition(attempt.attemptId, identity, startedAt);
      }
    } finally {
      // Tracked whatever the writes did: a process this engine started is always one it can stop.
      track(attempt, launch);
    }
    const state = starting ? 'starting' : await recordedState(machineId, attempt);
    report(`usage-engine review-attempt=${state} attempt=${attempt.attemptId} pid=${launch.pid}`);
    return {
      attempt: { attemptId: attempt.attemptId, reused: false, state },
      kind: 'review-attempt',
      refusal: null,
    };
  };

  const start: ReviewAttemptService['start'] = async (command, signal) => {
    if (stopping) {
      throw new Error('The engine is stopping; no review attempt can start.');
    }
    const pending = startAttempt(command, signal);
    starts.add(pending);
    try {
      return await pending;
    } finally {
      starts.delete(pending);
    }
  };

  /** The state the store holds for an attempt this command inserted; read when a write did not apply. */
  const recordedState = async (machineId: string, attempt: ReviewAttempt): Promise<ReviewAttemptState> => {
    const listed = await Effect.runPromise(
      queryReviewAttempts({
        dbPath: options.dbPath,
        machineId,
        target: { harness: attempt.target.harness, sourceSessionId: attempt.target.sourceSessionId },
      }),
    );
    const row = listed.attempts.find((candidate) => candidate.attemptId === attempt.attemptId);
    if (row === undefined) {
      throw new Error(`review attempt ${attempt.attemptId} is no longer readable after its launch`);
    }
    return row.state;
  };

  const recoverLost: ReviewAttemptService['recoverLost'] = async () => {
    const at = now().toISOString();
    const machineId = options.machine().id;
    const live = await Effect.runPromise(
      queryReviewAttempts({ dbPath: options.dbPath, machineId, states: REVIEW_ATTEMPT_LIVE_STATES }),
    );
    // Look for each process before recording the loss, so the reason says what was found. A live
    // row that no longer parses is looked for from its cleaned plain columns by the same rule.
    const scans = new Map<string, Awaited<ReturnType<FindReviewProcesses>>>();
    for (const attempt of [...live.attempts, ...live.unreadable]) {
      const scanKey = reviewScanKey(attempt);
      if (scanKey !== null) {
        scans.set(attempt.attemptId, await findProcesses(scanKey));
      }
    }
    const describe = (attemptId: string): string => {
      const scan = scans.get(attemptId);
      if (scan === undefined) {
        return 'no independently verifiable process marker is available for this harness; the target stays reserved';
      }
      if (scan.kind === 'found') {
        return `a process carrying its launch marker still runs (pid ${scan.pids.slice(0, 4).join(', ')}); it is not adopted or stopped, and the target stays reserved`;
      }
      if (scan.kind === 'unavailable') {
        return `the process table is not readable (${scan.reason}); the target stays reserved`;
      }
      return 'no process carries its launch marker, so the reservation is released';
    };
    const result = await Effect.runPromise(
      markReviewAttemptsLost({
        at,
        dbPath: options.dbPath,
        machineId,
        reason: ({ attemptId, state }) => `engine restarted while ${state}; ${describe(attemptId)}`,
      }),
    );
    for (const attemptId of result.lost) {
      if (scans.get(attemptId)?.kind === 'absent') {
        await Effect.runPromise(
          releaseReviewAttemptReservation({ at, attemptId, dbPath: options.dbPath, evidence: 'process-absent' }),
        );
      }
    }
    if (result.lost.length > 0) {
      const held = result.lost.filter((attemptId) => scans.get(attemptId)?.kind !== 'absent').length;
      report(`usage-engine review-attempt=lost count=${result.lost.length} held=${held} phase=startup`);
    }
    return result.lost;
  };

  const settle: ReviewAttemptService['settle'] = async () => {
    await Promise.all([...runs.values()].map((run) => run.settled));
  };

  const shutdown: ReviewAttemptService['shutdown'] = async () => {
    stopping = true;
    // A start in flight either launched (and is tracked once it returns) or recorded its failure.
    await Promise.allSettled([...starts]);
    const tracked = [...runs.values()];
    for (const run of tracked) {
      run.launch.terminate();
    }
    await Promise.all(tracked.map((run) => run.settled));
    const remaining = await Effect.runPromise(
      queryReviewAttempts({
        dbPath: options.dbPath,
        machineId: options.machine().id,
        states: REVIEW_ATTEMPT_LIVE_STATES,
      }),
    );
    if (remaining.attempts.length === 0) {
      if (tracked.length > 0) {
        report(`usage-engine review-attempt=stopped count=${tracked.length} phase=shutdown`);
      }
      return;
    }
    const at = now().toISOString();
    await gated(() =>
      Effect.runPromise(
        markReviewAttemptsLost({
          at,
          dbPath: options.dbPath,
          machineId: options.machine().id,
          reason: () => SHUTDOWN_LOST_REASON,
        }),
      ),
    );
    report(
      `usage-engine review-attempt=lost count=${remaining.attempts.length} stopped=${tracked.length} phase=shutdown`,
    );
  };

  /**
   * The operator's release of a held reservation (ADR 0055). The engine still looks first: this
   * engine's own live process, or a process carrying the marker, keeps the reservation held and is
   * named; a listing that shows the marker absent releases it as `process-absent`; only where the
   * engine cannot look (no marker, no readable listing) does the operator's declaration release it,
   * recorded as `operator-declared-ended` at this instant. Nothing is stopped or adopted.
   */
  const releaseReservation: ReviewAttemptService['releaseReservation'] = async (command, signal) => {
    const answer = (
      result: UsageEngineReviewReservationReleaseOutput['result'],
      fields: Partial<Pick<UsageEngineReviewReservationReleaseOutput, 'evidence' | 'pids' | 'releasedAt'>> = {},
    ): UsageEngineReviewReservationReleaseOutput => ({
      attemptId: command.attemptId,
      evidence: fields.evidence ?? null,
      kind: 'review-reservation-release',
      pids: fields.pids ?? [],
      releasedAt: fields.releasedAt ?? null,
      result,
    });
    const held = await Effect.runPromise(
      queryReviewAttempts({ dbPath: options.dbPath, machineId: options.machine().id, reserving: true }),
    );
    signal?.throwIfAborted();
    // A held row that no longer parses is found among its cleaned plain columns.
    const attempt = [...held.attempts, ...held.unreadable].find(
      (row) => row.attemptId === command.attemptId && row.state === 'lost',
    );
    if (attempt === undefined) {
      return answer('not-held');
    }
    const tracked = runs.get(attempt.attemptId);
    if (tracked !== undefined) {
      return answer('process-found', { pids: [tracked.launch.pid] });
    }
    let evidence: 'operator-declared-ended' | 'process-absent' = 'operator-declared-ended';
    const scanKey = reviewScanKey(attempt);
    if (scanKey !== null) {
      const scan = await findProcesses(scanKey);
      if (scan.kind === 'found') {
        return answer('process-found', { pids: scan.pids.slice(0, 16) });
      }
      if (scan.kind === 'absent') {
        evidence = 'process-absent';
      }
    }
    const at = now().toISOString();
    await gated(
      () =>
        Effect.runPromise(
          releaseReviewAttemptReservation({ at, attemptId: attempt.attemptId, dbPath: options.dbPath, evidence }),
        ),
      signal,
    );
    report(`usage-engine review-attempt=released attempt=${attempt.attemptId} evidence=${evidence}`);
    return answer('released', { evidence, releasedAt: at });
  };

  const stop: ReviewAttemptService['stop'] = async (command, signal) => {
    signal?.throwIfAborted();
    const run = runs.get(command.attemptId);
    if (run === undefined) {
      const rows = await Effect.runPromise(
        queryReviewAttempts({ dbPath: options.dbPath, machineId: options.machine().id }),
      );
      const row = rows.attempts.find((attempt) => attempt.attemptId === command.attemptId);
      return {
        kind: 'review-attempt-stop',
        attemptId: command.attemptId,
        result:
          row !== undefined && !isLiveReviewAttemptState(row.state) && row.state !== 'lost'
            ? 'already-ended'
            : 'not-owned',
      };
    }
    const at = now().toISOString();
    const applied = await transition(command.attemptId, { stopRequestedAt: at });
    if (!applied) {
      return { kind: 'review-attempt-stop', attemptId: command.attemptId, result: 'already-ended' };
    }
    run.launch.terminate();
    return { kind: 'review-attempt-stop', attemptId: command.attemptId, result: 'requested' };
  };

  return { live: () => [...runs.keys()], recoverLost, releaseReservation, settle, shutdown, start, stop };
};
