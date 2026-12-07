import type { ClaudeAgentSdkSourceOptions } from '@ai-usage/local-collectors';
import type { BoundedRun } from '@ai-usage/local-collectors/executor-observations';
import type { PullRequestLink } from '@ai-usage/local-collectors/github-pull-requests';
import type { BoundedProcessRunner } from '@ai-usage/local-machine/bounded-process';
import { LocalHistoryError } from '@ai-usage/local-machine/errors';
import {
  LocalHistoryStorage,
  type LocalHistoryStorage as LocalHistoryStorageService,
} from '@ai-usage/local-machine/local-history';
import { readMergedAiUsageConfigFrom } from '@ai-usage/local-machine/machine-config';
import type { AiUsageConfig } from '@ai-usage/report-core/project-alias';
import type { UsageMachine } from '@ai-usage/report-core/snapshot';
import type {
  CollectionSourceId,
  SourceDetectionResult,
  SourceProgress,
  SourceRunResult,
} from '@ai-usage/report-core/source-control';
import { getCollectionSourceDefinition, sourceControlBounds } from '@ai-usage/report-core/source-control';
import { queryUsageStoreGenerations, type UsageStoreGenerations } from '@ai-usage/usage-store/writer';
import { Data, Duration, Effect } from 'effect';
import type { ProviderQuotaRuntimeOptions } from './provider-quota';

export interface SourceRunContext {
  readonly reportProgress: (progress: SourceProgress) => Effect.Effect<void>;
  readonly signal?: AbortSignal;
}

export interface ScheduledSource {
  readonly cadence: Duration.Duration;
  readonly detect: Effect.Effect<SourceDetectionResult>;
  readonly id: CollectionSourceId;
  readonly run: (context: SourceRunContext) => Effect.Effect<SourceRunResult, SourceRunError>;
}

export class SourceRunError extends Data.TaggedError('SourceRunError')<{
  readonly cause: unknown;
  /** `config-invalid`: the run could not use the ai-usage config, so the source state says so (`configFailure`). */
  readonly kind?: 'config-invalid';
  readonly message: string;
  readonly sourceId: CollectionSourceId;
}> {}

/**
 * Seams for the Work view's fact producers (ADR 0051). The served local Project sources and the
 * pull requests local Sessions recorded are always consulted; these add candidates from inputs
 * this package does not read itself (Claude Desktop session metadata, for one).
 */
export interface WorkFactInputs {
  /** Extra absolute checkout paths to observe beside the served local Project sources. */
  readonly candidateCheckoutPaths?: () => Effect.Effect<readonly string[]>;
  /** Extra explicitly linked pull requests beside those local Sessions recorded. */
  readonly linkedPullRequests?: () => Effect.Effect<readonly PullRequestLink[]>;
}

export interface SourceAdapterOptions {
  /** Defaults to `acli` being on PATH; the Jira issue source is not detected without it. */
  readonly acliAvailable?: () => boolean;
  readonly claudeLiveAvailable?: () => boolean;
  readonly codexLiveAvailable?: () => boolean;
  readonly configCwd?: string;
  readonly dbPath?: string;
  /** Seams for the executor capabilities source: binary lookup and bounded process execution. */
  readonly executorObservation?: {
    readonly run?: BoundedRun;
    readonly which?: (command: string) => string | null;
  };
  /** Defaults to `gh` being on PATH; the pull request source is not detected without it. */
  readonly ghAvailable?: () => boolean;
  /** Defaults to `git` being on PATH; the checkout status source is not detected without it. */
  readonly gitAvailable?: () => boolean;
  readonly machine?: UsageMachine;
  readonly now?: () => Date;
  /** Defaults to `opencode` being on PATH; the OpenCode usage-limits source is not detected without it. */
  readonly opencodeLiveAvailable?: () => boolean;
  readonly providerQuotaOptions?: ProviderQuotaRuntimeOptions;
  /**
   * The empty, owner-only directory the Claude and OpenCode quota helpers run from. The engine
   * creates it at start; without it both quota sources fail their live read as `unsupported`.
   */
  readonly quotaHelperDirectory?: string;
  /** The Claude session opener and OpenCode runner of the quota helpers; tests inject fakes. */
  readonly quotaHelperProcesses?: {
    readonly openClaudeQuery?: ClaudeAgentSdkSourceOptions['openQuery'];
    readonly runOpenCode?: BoundedProcessRunner;
  };
  readonly workFactInputs?: WorkFactInputs;
  /** The bounded runner for `git` and `gh`; tests inject a fake. */
  readonly workFactProcessRunner?: BoundedProcessRunner;
}

export const detected = (): SourceDetectionResult => ({
  availability: 'detected',
  reason: { code: 'none' },
});

export const notDetected = (message = 'No supported local input was found.'): SourceDetectionResult => ({
  availability: 'not-detected',
  reason: { code: 'input-missing', message },
});

export const misconfigured = (): SourceDetectionResult => ({
  availability: 'misconfigured',
  reason: { code: 'misconfigured', message: 'The source configuration is invalid.' },
});

export const sourceUnavailableResult = (): SourceCollectionResult => ({
  inputCount: 0,
  outputCount: 0,
  unavailable: { code: 'run-unavailable', message: 'The supported local input is no longer available.' },
  warnings: [],
});

export const sourceFailure = (sourceId: CollectionSourceId, cause: unknown): SourceRunError =>
  new SourceRunError({
    cause,
    message: 'The source failed while reading or persisting local data.',
    sourceId,
  });

/**
 * The failure of a run's ai-usage config read. A config read fails as a `LocalHistoryError` naming the
 * config file: that is a config failure the operator fixes in the file. Anything else is `sourceFailure`.
 */
export const configFailure = (sourceId: CollectionSourceId, cause: unknown): SourceRunError =>
  cause instanceof LocalHistoryError && cause.path !== undefined
    ? new SourceRunError({
        cause,
        kind: 'config-invalid',
        message: `The ai-usage config is invalid: ${cause.path}`,
        sourceId,
      })
    : sourceFailure(sourceId, cause);

/** A run's read of the merged ai-usage config; a config it cannot use fails as `configFailure`. */
export const readAiUsageConfigForRun = (
  sourceId: CollectionSourceId,
  storage: LocalHistoryStorageService,
  configCwd: string | undefined,
): Effect.Effect<AiUsageConfig, SourceRunError> =>
  readMergedAiUsageConfigFrom(configCwd).pipe(
    Effect.provideService(LocalHistoryStorage, storage),
    Effect.catchDefect((cause: unknown) => Effect.fail(cause)),
    Effect.mapError((cause) => configFailure(sourceId, cause)),
  );

/** What a Collection source's run supplies: everything but the change answer, which the store gives. */
export type SourceCollectionResult = Omit<SourceRunResult, 'changed' | 'servedProjectionChanged'>;

type CollectionRun = Effect.Effect<SourceCollectionResult, SourceRunError>;

interface CollectionSourceCommon {
  readonly dbPath: string;
  readonly detect: Effect.Effect<SourceDetectionResult>;
  readonly id: CollectionSourceId;
  /**
   * The read whose failure makes `detect` report `misconfigured` (the ai-usage config, for one), failing with
   * its cause. A run whose detection reports `misconfigured` reads it again (`detectForRun`), so the run fails
   * with that cause instead of reading as a missing input.
   */
  readonly misconfiguredRead?: Effect.Effect<unknown, SourceRunError>;
  /** The progress phase a run reports before its detection. */
  readonly phase: 'reading' | 'discovering';
  /**
   * The Session family states `servedProjectionChanged` on every result, as its row import always
   * did; the other families carry it only on a run whose store writes moved the machine fleet.
   */
  readonly servedProjection: 'always' | 'when-moved';
  /** The answer of a run whose detection no longer finds the input: `sourceUnavailableResult()` unless given. */
  readonly unavailable?: (availability: SourceDetectionResult) => CollectionRun;
}

/**
 * `run` collects once detection answers `detected`. A source whose every run writes before its
 * detection (and uses what that write decided) supplies the write as `beforeDetection`.
 */
type CollectionSourceInput<Prepared> = CollectionSourceCommon &
  (
    | {
        readonly beforeDetection: (context: SourceRunContext) => Effect.Effect<Prepared, SourceRunError>;
        readonly run: (context: SourceRunContext, prepared: Prepared) => CollectionRun;
      }
    | {
        readonly beforeDetection?: undefined;
        readonly run: (context: SourceRunContext) => CollectionRun;
      }
  );

/** Runs the source's write before detection, if any, and hands back its collection, not yet started. */
const prepareCollection = <Prepared>(
  input: CollectionSourceInput<Prepared>,
  context: SourceRunContext,
): Effect.Effect<() => CollectionRun, SourceRunError> => {
  if (input.beforeDetection === undefined) {
    return Effect.succeed(() => input.run(context));
  }
  const { beforeDetection, run } = input;
  return Effect.map(beforeDetection(context), (prepared) => () => run(context, prepared));
};

/**
 * The detection a run repeats before it collects. When it reports `misconfigured` and the source names
 * the read behind it, the run reads that again and fails with its cause. When it reads, it was repaired
 * since: detect again. When that detection finds it broken again, the run fails with the cause of the
 * next read, or as a source failure when that read succeeds: it changed while the run read it.
 */
const detectForRun = (input: CollectionSourceCommon): Effect.Effect<SourceDetectionResult, SourceRunError> =>
  Effect.gen(function* () {
    const availability = yield* input.detect;
    const read = input.misconfiguredRead;
    if (availability.availability !== 'misconfigured' || read === undefined) {
      return availability;
    }
    yield* read;
    const again = yield* input.detect;
    if (again.availability !== 'misconfigured') {
      return again;
    }
    yield* read;
    return yield* Effect.fail(
      sourceFailure(input.id, new Error('The source configuration changed while the run read it.')),
    );
  });

/**
 * One run of a source between its two generation reads: the write before detection, the phase,
 * the detection again (the input may have gone since the scheduler's), then the unavailable answer
 * or the collection.
 */
const collectOnce = <Prepared>(input: CollectionSourceInput<Prepared>, context: SourceRunContext): CollectionRun =>
  Effect.gen(function* () {
    const collect = yield* prepareCollection(input, context);
    yield* reportProgress(context, { phase: input.phase });
    const availability = yield* detectForRun(input);
    if (availability.availability !== 'detected') {
      return yield* input.unavailable?.(availability) ?? Effect.succeed(sourceUnavailableResult());
    }
    return yield* collect();
  });

/** The generations of a store that does not exist yet: the zeros its first migration inserts. */
const NO_STORE_GENERATIONS: UsageStoreGenerations = { machineFleetGeneration: 0, usageStoreGeneration: 0 };

const readStoreGenerations = (
  sourceId: CollectionSourceId,
  dbPath: string,
  missingStore: 'none-yet' | 'failure',
): Effect.Effect<UsageStoreGenerations, SourceRunError> =>
  queryUsageStoreGenerations({ dbPath }).pipe(
    Effect.catch((error) =>
      error.reason === 'store-missing' && missingStore === 'none-yet'
        ? Effect.succeed(NO_STORE_GENERATIONS)
        : Effect.fail(sourceFailure(sourceId, error)),
    ),
  );

/**
 * Builds every Collection source. Whether a run changed the report's inputs is the store's answer,
 * not the source's: `changed` is the advance of the store `generation` and `servedProjectionChanged`
 * the advance of `machine_fleet_generation` between the first step of the run and its end, the
 * counters a Source publication compares before it assembles. A source job holds the writer permit
 * for its whole run, so no other engine write moves them in between. A failed run reads no "after".
 * A failed or interrupted run may still have committed writes that advanced a generation (a batch
 * before the failing one): the source's next run then measures from that run's "before", so the
 * advance reaches a publication. At worst it reports one change another source already published,
 * a wake the publication skips. A store that does not exist yet has advanced nothing; it may be
 * missing after the run only if it was missing before it (the run wrote nothing). It also owns what
 * every run does before collecting (`collectOnce`): a source supplies only its phase and, where it
 * differs, its write before detection, its detection or its unavailable answer.
 */
export const collectionSource = <Prepared>(input: CollectionSourceInput<Prepared>): ScheduledSource => {
  // The "before" of the earliest run since the last one that ended cleanly; runs of one source never overlap.
  let unreported: UsageStoreGenerations | undefined;
  return {
    cadence: Duration.millis(getCollectionSourceDefinition(input.id).cadenceMs),
    detect: input.detect,
    id: input.id,
    run: (context) =>
      Effect.gen(function* () {
        const read = yield* readStoreGenerations(input.id, input.dbPath, 'none-yet');
        // The constant is only ever the answer for a missing store; a store at zero reads a new object.
        const storeExisted = read !== NO_STORE_GENERATIONS;
        const before = unreported ?? read;
        unreported = before;
        const collected = yield* collectOnce(input, context);
        const after = yield* readStoreGenerations(input.id, input.dbPath, storeExisted ? 'failure' : 'none-yet');
        unreported = undefined;
        const fleetMoved = after.machineFleetGeneration !== before.machineFleetGeneration;
        return {
          ...collected,
          changed: after.usageStoreGeneration !== before.usageStoreGeneration,
          ...(fleetMoved || input.servedProjection === 'always' ? { servedProjectionChanged: fleetMoved } : {}),
        };
      }),
  };
};

export const reportProgress = (context: SourceRunContext, progress: SourceProgress): Effect.Effect<void> =>
  context.reportProgress({
    ...progress,
    ...(progress.message === undefined
      ? {}
      : { message: progress.message.slice(0, sourceControlBounds.maxMessageLength) }),
  });

export const abortIfRequested = (signal: AbortSignal | undefined): Effect.Effect<void, never> =>
  signal?.aborted ? Effect.interrupt : Effect.void;
