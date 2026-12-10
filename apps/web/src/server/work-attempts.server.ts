import { readLocalRoutingDeclarations } from '@ai-usage/local-machine/routing-config';
import {
  holdsReviewReservation,
  isCheckoutPathAdmitted,
  REVIEW_ATTEMPT_BOUNDS,
  type ReviewAttempt,
  type ReviewTargetDeclaration,
  resolveReviewCheckoutPath,
  type UnreadableReviewAttempt,
} from '@ai-usage/report-core/work-attempts';
import { declarationForReviewCandidate } from '@ai-usage/report-core/work-routing';
import {
  parseWebUsageEngineCommand,
  type UsageEngineCommandCompletion,
  UsageEngineContractError,
  type WebUsageEngineCommand,
} from '@ai-usage/usage-engine-control';
import {
  queryReviewAttempts,
  queryReviewTargetResolution,
  type ReviewTargetResolutionFacts,
  usageStoreErrorReasonFrom,
} from '@ai-usage/usage-store/reader';
import {
  parseWorkAttemptsListOutput,
  parseWorkAttemptsReleaseOutput,
  parseWorkAttemptsStartOutput,
  parseWorkAttemptsStopOutput,
  type WorkAttemptsListData,
  type WorkAttemptsListErrorTag,
  type WorkAttemptsListInput,
  type WorkAttemptsListOutput,
  type WorkAttemptsReleaseInput,
  type WorkAttemptsReleaseOutput,
  type WorkAttemptsResolvedTarget,
  type WorkAttemptsStartInput,
  type WorkAttemptsStartOutput,
  type WorkAttemptsStopInput,
  type WorkAttemptsStopOutput,
  type WorkAttemptWire,
} from '@ai-usage/web-contract/work-attempts';
import { Effect } from 'effect';
import type { RuntimeMode } from '../lib/foundation/runtime-mode';
import {
  WorkAttemptsReadError,
  WorkEngineCommandError,
  type WorkEngineCommandErrorTag,
} from '../lib/server/rpc/work-attempts';
import { validateTrustedLocalRequest } from './local-request-trust.server';
import {
  createResolveSessionRows,
  type ResolveSessionRows,
  resolveNativeSessionRowIds,
} from './native-session-rows.server';
import { getServerRuntimeMode } from './runtime-mode.server';
import {
  type ExecuteUsageEngineCommandOptions,
  executeUsageEngineCommandToCompletion,
} from './usage-engine-command.server';
import { resolveUsageEngineControlClientForServer } from './usage-engine-control-resolver.server';
import { resolveUsageWebRuntimePaths } from './usage-runtime-paths.server';

/**
 * The server side of `workAttempts` (ADR 0053). `list` reads the store read-only (ADR 0009) and
 * says what it could resolve about the target; `start` forwards one `start-review-attempt`
 * command to the engine and relays its answer. The Web process decides nothing: whether a review
 * may run is the engine's decision at launch time, and `target.admitted` here is only the reason
 * the page shows before the click. Demo exposes nothing; the synthetic e2e runtime has no engine.
 * A read or command that cannot run throws its typed failure (`WorkAttemptsReadError`,
 * `WorkEngineCommandError`) carrying the declared code and the public message; a refusal the engine
 * decided is the start command's answer.
 */
type StartReviewAttemptCommand = Extract<WebUsageEngineCommand, { readonly command: 'start-review-attempt' }>;

export type ExecuteStartReviewAttemptCommand = (
  command: StartReviewAttemptCommand,
  options?: ExecuteUsageEngineCommandOptions,
) => Promise<UsageEngineCommandCompletion>;

type ReleaseReviewReservationCommand = Extract<
  WebUsageEngineCommand,
  { readonly command: 'release-review-reservation' }
>;

export type ExecuteReleaseReviewReservationCommand = (
  command: ReleaseReviewReservationCommand,
  options?: ExecuteUsageEngineCommandOptions,
) => Promise<UsageEngineCommandCompletion>;

export interface WorkAttemptsServerReaders {
  readonly now?: () => Date;
  readonly readAttempts: (input: {
    readonly limit: number;
    readonly machineId: string | null;
    readonly target: { readonly harness: string; readonly sourceSessionId: string } | null;
  }) => Promise<{
    readonly attempts: readonly ReviewAttempt[];
    readonly skipped: number;
    readonly truncated: boolean;
    /** The skipped rows, already cleaned by the store read (ADR 0055 release from the Work view). */
    readonly unreadable: readonly UnreadableReviewAttempt[];
  }>;
  readonly readRouting: () => Promise<{
    readonly machineId: string | null;
    readonly reviewTargets: readonly ReviewTargetDeclaration[];
  }>;
  /** Native session ids → served Session row ids at the current revision, for the "Open session detail" link. */
  readonly resolveSessionRows: ResolveSessionRows;
  readonly resolveTarget: (input: {
    readonly harness: string;
    readonly machineId: string;
    readonly sourceSessionId: string;
  }) => Promise<ReviewTargetResolutionFacts>;
}

export interface WorkAttemptsServerOptions {
  readonly mode?: RuntimeMode;
  readonly readers?: WorkAttemptsServerReaders;
  readonly signal?: AbortSignal;
}

const DEFAULT_LIST_LIMIT = 20;
const INCOMPATIBLE_STORE_REASONS = new Set(['corrupt', 'schema-too-new', 'schema-too-old']);
/** A store older than this version: the query-only reader cannot upgrade it, the engine does at its start. */
export const STORE_NOT_UPGRADED_MESSAGE =
  'The usage store has not been upgraded for this version yet; the engine upgrades it when it next starts.';
const EMPTY_READ = { attempts: [], skipped: 0, truncated: false, unreadable: [] } as const;

export const createWorkAttemptsServerReaders = (
  paths: ReturnType<typeof resolveUsageWebRuntimePaths> = resolveUsageWebRuntimePaths(),
): WorkAttemptsServerReaders => ({
  readAttempts: async ({ limit, machineId, target }) => {
    const outcome = await Effect.runPromise(
      Effect.result(
        queryReviewAttempts({
          dbPath: paths.databasePath,
          limit,
          ...(machineId === null ? {} : { machineId }),
          ...(target === null ? {} : { target }),
        }),
      ),
    );
    if (outcome._tag === 'Success') {
      return outcome.success;
    }
    // No store yet means no attempt yet; every other reason stays a failure the caller classifies.
    if (usageStoreErrorReasonFrom(outcome.failure) === 'store-missing') {
      return EMPTY_READ;
    }
    throw outcome.failure;
  },
  readRouting: async () => {
    const routing = await readLocalRoutingDeclarations(paths.homeDirectory);
    return { machineId: routing.machineId, reviewTargets: routing.reviewTargets };
  },
  resolveSessionRows: createResolveSessionRows(paths.databasePath),
  resolveTarget: async (input) => {
    const outcome = await Effect.runPromise(
      Effect.result(queryReviewTargetResolution({ dbPath: paths.databasePath, ...input })),
    );
    if (outcome._tag === 'Success') {
      return outcome.success;
    }
    if (usageStoreErrorReasonFrom(outcome.failure) === 'store-missing') {
      return { desktop: null, session: null };
    }
    throw outcome.failure;
  },
});

const guaranteeToWire = (guarantee: ReviewAttempt['guarantee']): WorkAttemptWire['guarantee'] => {
  if (guarantee === null) {
    return null;
  }
  if ('kind' in guarantee) {
    return { ...guarantee };
  }
  return { ...guarantee, settingSources: [...guarantee.settingSources], tools: [...guarantee.tools] };
};

/**
 * The wire shape: no pid, no idempotency key, no launch session id, no declaration snapshot; the
 * declared account and effort and the launched candidate's model stay, with the reviewed scope,
 * the harness guarantee and whether the attempt still holds its identity's reservation.
 */
export const toWorkAttemptWire = (
  attempt: ReviewAttempt,
  nativeSessionRowId: string | null = null,
): WorkAttemptWire => ({
  acceptance: attempt.acceptance,
  attemptId: attempt.attemptId,
  candidateId: attempt.candidateId,
  declared:
    attempt.declaration === null
      ? null
      : {
          accountScope: attempt.declaration.accountScope,
          effort: attempt.declaration.effort,
          // The candidate's model, not the declaration's primary one: an alternate-model candidate
          // (ADR 0057) shares its declaration. A candidate id the snapshot does not produce names none.
          model: declarationForReviewCandidate([attempt.declaration], attempt.candidateId)?.model ?? null,
        },
  durationMs: attempt.durationMs,
  endedAt: attempt.endedAt,
  executorHarness: attempt.executorHarness,
  exitCode: attempt.exitCode,
  failureReason: attempt.failureReason,
  guarantee: guaranteeToWire(attempt.guarantee),
  machineId: attempt.machineId,
  nativeSessionId: attempt.nativeSessionId,
  nativeSessionRowId,
  nativeTurnId: attempt.nativeTurnId,
  stopRequestedAt: attempt.stopRequestedAt,
  stopConfirmedAt: attempt.stopConfirmedAt,
  numTurns: attempt.numTurns,
  requestedAt: attempt.requestedAt,
  reservation: {
    held: holdsReviewReservation(attempt),
    releaseEvidence: attempt.releaseEvidence,
    releasedAt: attempt.releasedAt,
  },
  resultExcerpt: attempt.resultExcerpt,
  resultKind: attempt.resultKind,
  scope: attempt.scope === null ? null : { ...attempt.scope, files: attempt.scope.files.map((file) => ({ ...file })) },
  startedAt: attempt.startedAt,
  state: attempt.state,
  target: attempt.target,
  updatedAt: attempt.updatedAt,
  validations: [...attempt.validations],
});

const listFailure = (tag: WorkAttemptsListErrorTag, message: string, cause?: unknown): WorkAttemptsReadError =>
  new WorkAttemptsReadError(tag, message, cause === undefined ? undefined : { cause });

const commandFailure = (tag: WorkEngineCommandErrorTag, message: string, cause?: unknown): WorkEngineCommandError =>
  new WorkEngineCommandError(tag, message, cause === undefined ? undefined : { cause });

/** The synthetic e2e runtime has no engine: every engine command is unavailable there. */
const NO_ENGINE_MESSAGE = 'Execution is not available in this runtime.';
const DEMO_MESSAGE = 'Execution is not available in the demo.';

/**
 * Whether the engine's release command can carry this attempt id: its bound counts UTF-8 bytes,
 * where the store's id check counts characters. Asked of the command parser itself, never a copy
 * of its bound; any other failure of the parser is not an answer and propagates.
 */
const isReleasableAttemptId = (attemptId: string): boolean => {
  try {
    parseWebUsageEngineCommand({ attemptId, command: 'release-review-reservation' });
    return true;
  } catch (error) {
    if (error instanceof UsageEngineContractError) {
      return false;
    }
    throw error;
  }
};

/**
 * The unreadable rows the Work view can offer to release, as the store read cleaned them: each
 * field already passed the parser's own check, so none is checked again here. A row whose id the
 * release command would refuse is left out (it stays counted in `skipped`).
 */
const toUnreadableWire = (rows: readonly UnreadableReviewAttempt[]): WorkAttemptsListData['unreadable'] =>
  rows
    .filter((row) => isReleasableAttemptId(row.attemptId))
    .map((row) => ({
      attemptId: row.attemptId,
      endedAt: row.endedAt,
      reservationHeld: holdsReviewReservation(row),
      state: row.state,
    }));

type CommandOptions = Omit<WorkAttemptsServerOptions, 'readers'>;

// ---------------------------------------------------------------------------------------------
// Live operations
// ---------------------------------------------------------------------------------------------

/** The list's `generatedAt`: the injected clock when the caller gives one. */
const listNow = (options: WorkAttemptsServerOptions): string =>
  (options.readers?.now ?? (() => new Date()))().toISOString();

/** What the store says about the target's checkout, and whether a declared review target admits it. */
const resolveListTarget = async (
  target: NonNullable<WorkAttemptsListInput['target']>,
  routing: Awaited<ReturnType<WorkAttemptsServerReaders['readRouting']>>,
  machineId: string,
  readers: WorkAttemptsServerReaders,
  signal: AbortSignal | undefined,
): Promise<WorkAttemptsResolvedTarget> => {
  const facts = await readers.resolveTarget({ ...target, machineId });
  signal?.throwIfAborted();
  const checkout = resolveReviewCheckoutPath({
    desktop: facts.desktop === null ? null : { cwd: facts.desktop.cwd, worktreePath: facts.desktop.worktreePath },
    session: facts.session === null ? null : { sourcePath: facts.session.sourcePath },
  });
  return {
    admitted: checkout !== null && isCheckoutPathAdmitted(checkout.checkoutPath, routing.reviewTargets),
    checkoutOrigin: checkout?.origin ?? null,
    checkoutPath: checkout?.checkoutPath ?? null,
    harness: target.harness,
    sourceSessionId: target.sourceSessionId,
  };
};

const readLiveWorkAttempts = async (
  input: WorkAttemptsListInput,
  readers: WorkAttemptsServerReaders,
  now: string,
  signal: AbortSignal | undefined,
): Promise<WorkAttemptsListOutput> => {
  const target = input.target ?? null;
  const routing = await readers.readRouting();
  signal?.throwIfAborted();
  const read = await readers.readAttempts({
    limit: Math.min(input.limit ?? DEFAULT_LIST_LIMIT, REVIEW_ATTEMPT_BOUNDS.maxListLimit),
    machineId: routing.machineId,
    target,
  });
  signal?.throwIfAborted();
  let sessionRowIds: readonly (string | null)[] = [];
  if (routing.machineId !== null) {
    const machineId = routing.machineId;
    sessionRowIds = await resolveNativeSessionRowIds(
      read.attempts.map((attempt) => ({
        executorHarness: attempt.executorHarness,
        machineId,
        nativeSessionId: attempt.nativeSessionId,
      })),
      readers.resolveSessionRows,
    );
    signal?.throwIfAborted();
  }
  const resolved =
    target !== null && routing.machineId !== null
      ? await resolveListTarget(target, routing, routing.machineId, readers, signal)
      : null;
  return parseWorkAttemptsListOutput({
    attempts: read.attempts.map((attempt, index) => toWorkAttemptWire(attempt, sessionRowIds[index] ?? null)),
    generatedAt: now,
    skipped: read.skipped,
    target: resolved,
    truncated: read.truncated,
    unreadable: toUnreadableWire(read.unreadable),
  });
};

/** The typed read failure for an error the live read met, its cause kept. */
const classifyListFailure = (error: unknown): WorkAttemptsReadError => {
  const reason = usageStoreErrorReasonFrom(error);
  if (reason === 'schema-too-old') {
    return listFailure('IncompatibleStore', STORE_NOT_UPGRADED_MESSAGE, error);
  }
  if (reason !== undefined && INCOMPATIBLE_STORE_REASONS.has(reason)) {
    return listFailure(
      'IncompatibleStore',
      'The usage store is not compatible with this version of the application.',
      error,
    );
  }
  return listFailure('Unavailable', 'Review attempts could not be read from the usage store.', error);
};

const liveList: ReadPort<WorkAttemptsListInput, WorkAttemptsListOutput> = async (input, options) => {
  const now = listNow(options);
  const readers = options.readers ?? createWorkAttemptsServerReaders();
  try {
    return await readLiveWorkAttempts(input, readers, now, options.signal);
  } catch (error) {
    options.signal?.throwIfAborted();
    throw classifyListFailure(error);
  }
};

const executeStartCommand: ExecuteStartReviewAttemptCommand = async (command, options) => {
  const control = await resolveUsageEngineControlClientForServer();
  return await executeUsageEngineCommandToCompletion(control, command, options);
};

const liveStart: CommandPort<
  WorkAttemptsStartInput,
  ExecuteStartReviewAttemptCommand,
  WorkAttemptsStartOutput
> = async (input, execute, options) => {
  const command = parseWebUsageEngineCommand({
    action: input.action,
    candidateId: input.candidateId,
    command: 'start-review-attempt',
    target: {
      desktopSessionId: input.target.desktopSessionId ?? null,
      harness: input.target.harness,
      sourceSessionId: input.target.sourceSessionId,
    },
  });
  if (command.command !== 'start-review-attempt') {
    throw new Error('Expected a review attempt command.');
  }
  let completion: UsageEngineCommandCompletion;
  try {
    completion = await execute(command, options.signal === undefined ? {} : { signal: options.signal });
  } catch (error) {
    options.signal?.throwIfAborted();
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    throw commandFailure(
      'EngineUnavailable',
      'The engine could not start the review; it may be stopped or busy.',
      error,
    );
  }
  if (completion.state !== 'succeeded' || completion.command !== 'start-review-attempt') {
    throw commandFailure('EngineUnavailable', 'The engine did not complete the review command.');
  }
  const { attempt, refusal } = completion.output;
  if (refusal !== null) {
    return parseWorkAttemptsStartOutput({
      error: { message: refusal.message, reason: refusal.reason, tag: 'Refused' },
      ok: false,
    });
  }
  return parseWorkAttemptsStartOutput({
    data: { attemptId: attempt.attemptId, reused: attempt.reused, state: attempt.state },
    ok: true,
  });
};

const executeReleaseCommand: ExecuteReleaseReviewReservationCommand = async (command, options) => {
  const control = await resolveUsageEngineControlClientForServer();
  return await executeUsageEngineCommandToCompletion(control, command, options);
};

const liveRelease: CommandPort<
  WorkAttemptsReleaseInput,
  ExecuteReleaseReviewReservationCommand,
  WorkAttemptsReleaseOutput
> = async (input, execute, options) => {
  const command = parseWebUsageEngineCommand({ attemptId: input.attemptId, command: 'release-review-reservation' });
  if (command.command !== 'release-review-reservation') {
    throw new Error('Expected a review reservation release command.');
  }
  let completion: UsageEngineCommandCompletion;
  try {
    completion = await execute(command, options.signal === undefined ? {} : { signal: options.signal });
  } catch (error) {
    options.signal?.throwIfAborted();
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    throw commandFailure(
      'EngineUnavailable',
      'The engine could not record the release; it may be stopped or busy.',
      error,
    );
  }
  if (completion.state !== 'succeeded' || completion.command !== 'release-review-reservation') {
    throw commandFailure('EngineUnavailable', 'The engine did not complete the release command.');
  }
  const { attemptId, evidence, pids, releasedAt, result } = completion.output;
  return parseWorkAttemptsReleaseOutput({ attemptId, evidence, pids: [...pids], releasedAt, result });
};

type StopReviewAttemptCommand = Extract<WebUsageEngineCommand, { readonly command: 'stop-review-attempt' }>;
export type ExecuteStopReviewAttemptCommand = (
  command: StopReviewAttemptCommand,
  options?: ExecuteUsageEngineCommandOptions,
) => Promise<UsageEngineCommandCompletion>;

const executeStopCommand: ExecuteStopReviewAttemptCommand = async (command, options) => {
  const control = await resolveUsageEngineControlClientForServer();
  return await executeUsageEngineCommandToCompletion(control, command, options);
};

const liveStop: CommandPort<WorkAttemptsStopInput, ExecuteStopReviewAttemptCommand, WorkAttemptsStopOutput> = async (
  input,
  execute,
  options,
) => {
  const command = parseWebUsageEngineCommand({ attemptId: input.attemptId, command: 'stop-review-attempt' });
  if (command.command !== 'stop-review-attempt') {
    throw new Error('Expected a review stop command.');
  }
  let completion: UsageEngineCommandCompletion;
  try {
    completion = await execute(command, options.signal === undefined ? {} : { signal: options.signal });
  } catch (error) {
    options.signal?.throwIfAborted();
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    throw commandFailure(
      'EngineUnavailable',
      'The stop request did not complete; check the attempt before trying again.',
      error,
    );
  }
  if (completion.state !== 'succeeded' || completion.command !== 'stop-review-attempt') {
    throw commandFailure('EngineUnavailable', 'The engine did not complete the stop request.');
  }
  const { attemptId, result } = completion.output;
  return parseWorkAttemptsStopOutput({ attemptId, result });
};

// ---------------------------------------------------------------------------------------------
// Ports (demo, e2e or live, chosen once per call)
// ---------------------------------------------------------------------------------------------

type ReadPort<I, T> = (input: I, options: WorkAttemptsServerOptions) => Promise<T>;
type CommandPort<I, E, T> = (input: I, execute: E, options: CommandOptions) => Promise<T>;

/** One method per operation: a new operation cannot skip the demo refusal or reach live code in e2e. */
interface WorkAttemptsServerPorts {
  readonly list: ReadPort<WorkAttemptsListInput, WorkAttemptsListOutput>;
  readonly release: CommandPort<
    WorkAttemptsReleaseInput,
    ExecuteReleaseReviewReservationCommand,
    WorkAttemptsReleaseOutput
  >;
  readonly start: CommandPort<WorkAttemptsStartInput, ExecuteStartReviewAttemptCommand, WorkAttemptsStartOutput>;
  readonly stop: CommandPort<WorkAttemptsStopInput, ExecuteStopReviewAttemptCommand, WorkAttemptsStopOutput>;
}

const refuseCommandInDemo = (): Promise<never> => Promise.reject(commandFailure('ForbiddenDemo', DEMO_MESSAGE));
const refuseWithoutEngine = (): Promise<never> =>
  Promise.reject(commandFailure('EngineUnavailable', NO_ENGINE_MESSAGE));

const demoPorts: WorkAttemptsServerPorts = {
  list: () => Promise.reject(listFailure('ForbiddenDemo', DEMO_MESSAGE)),
  release: refuseCommandInDemo,
  start: refuseCommandInDemo,
  stop: refuseCommandInDemo,
};

/** The synthetic runtime has no engine and no attempt: the list answers empty, every command is unavailable. */
const e2ePorts: WorkAttemptsServerPorts = {
  list: (_input, options) =>
    Promise.resolve({
      attempts: [],
      generatedAt: listNow(options),
      skipped: 0,
      target: null,
      truncated: false,
      unreadable: [],
    }),
  release: refuseWithoutEngine,
  start: refuseWithoutEngine,
  stop: refuseWithoutEngine,
};

const livePorts: WorkAttemptsServerPorts = {
  list: liveList,
  release: liveRelease,
  start: liveStart,
  stop: liveStop,
};

/** Resolves the mode, throws an aborted request, then picks the bundle. */
const workAttemptsPortsFor = (options: CommandOptions): WorkAttemptsServerPorts => {
  const mode = options.mode ?? getServerRuntimeMode();
  options.signal?.throwIfAborted();
  if (mode === 'demo') {
    return demoPorts;
  }
  if (mode === 'e2e') {
    return e2ePorts;
  }
  return livePorts;
};

export const listWorkAttemptsForServer = async (
  input: WorkAttemptsListInput,
  options: WorkAttemptsServerOptions = {},
): Promise<WorkAttemptsListOutput> => await workAttemptsPortsFor(options).list(input, options);

export const startWorkAttemptForServer = async (
  input: WorkAttemptsStartInput,
  execute: ExecuteStartReviewAttemptCommand = executeStartCommand,
  options: CommandOptions = {},
): Promise<WorkAttemptsStartOutput> => await workAttemptsPortsFor(options).start(input, execute, options);

/**
 * Forwards the operator's declaration that a lost attempt's review no longer runs (ADR 0055) and
 * relays what the engine did: released (with its evidence), kept held because a process still
 * carries the marker, or nothing held. The Web process decides nothing and stops nothing.
 */
export const releaseWorkAttemptReservationForServer = async (
  input: WorkAttemptsReleaseInput,
  execute: ExecuteReleaseReviewReservationCommand = executeReleaseCommand,
  options: CommandOptions = {},
): Promise<WorkAttemptsReleaseOutput> => await workAttemptsPortsFor(options).release(input, execute, options);

/** Requests interruption only of an attempt the engine owns. Acknowledgement is not confirmed termination. */
export const stopWorkAttemptForServer = async (
  input: WorkAttemptsStopInput,
  execute: ExecuteStopReviewAttemptCommand = executeStopCommand,
  options: CommandOptions = {},
): Promise<WorkAttemptsStopOutput> => await workAttemptsPortsFor(options).stop(input, execute, options);

// ---------------------------------------------------------------------------------------------
// Request-bound entry points (commands validate the trusted local request first)
// ---------------------------------------------------------------------------------------------

export const startWorkAttemptFromRequestForServer = async (
  request: Request,
  input: WorkAttemptsStartInput,
  execute?: ExecuteStartReviewAttemptCommand,
  mode?: RuntimeMode,
): Promise<WorkAttemptsStartOutput> => {
  const trustFailure = validateTrustedLocalRequest(request);
  if (trustFailure) {
    throw trustFailure;
  }
  return await startWorkAttemptForServer(input, execute, {
    ...(mode === undefined ? {} : { mode }),
    signal: request.signal,
  });
};

export const releaseWorkAttemptReservationFromRequestForServer = async (
  request: Request,
  input: WorkAttemptsReleaseInput,
  execute?: ExecuteReleaseReviewReservationCommand,
  mode?: RuntimeMode,
): Promise<WorkAttemptsReleaseOutput> => {
  const trustFailure = validateTrustedLocalRequest(request);
  if (trustFailure) {
    throw trustFailure;
  }
  return await releaseWorkAttemptReservationForServer(input, execute, {
    ...(mode === undefined ? {} : { mode }),
    signal: request.signal,
  });
};

export const stopWorkAttemptFromRequestForServer = async (
  request: Request,
  input: WorkAttemptsStopInput,
  execute?: ExecuteStopReviewAttemptCommand,
  mode?: RuntimeMode,
): Promise<WorkAttemptsStopOutput> => {
  const trustFailure = validateTrustedLocalRequest(request);
  if (trustFailure) {
    throw trustFailure;
  }
  return await stopWorkAttemptForServer(input, execute, {
    ...(mode === undefined ? {} : { mode }),
    signal: request.signal,
  });
};
