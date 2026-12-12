import type { LogValue } from '@ai-usage/effect-runtime';
import type { UsageMachine } from '@ai-usage/report-core/snapshot';
import {
  type CollectionSourceId,
  collectionSourceDefinitions,
  parseSourceControlSnapshot,
  type SourceControlEntryView,
  type SourceControlView,
} from '@ai-usage/report-core/source-control';
import type { WorkThreadCommand } from '@ai-usage/report-core/work-thread';
import {
  parseUsageEngineInstanceId,
  parseUsageEnginePublicationRevision,
  parseUsageEngineStatus,
  USAGE_ENGINE_PROTOCOL_VERSION,
  type UsageEngineCommand,
  type UsageEngineCommandCancellationResult,
  type UsageEngineCommandCompletion,
  type UsageEngineCommandId,
  type UsageEngineCommandName,
  type UsageEngineCommandResult,
  type UsageEngineCursorImportOutput,
  type UsageEngineDelegationCancelOutput,
  type UsageEngineDelegationConfigOutput,
  type UsageEngineDelegationEvaluationOutput,
  type UsageEngineDelegationQualificationOutput,
  type UsageEngineDelegationStartOutput,
  type UsageEngineEvent,
  type UsageEngineInstanceId,
  type UsageEngineMergePreviewOutput,
  type UsageEngineReviewAttemptOutput,
  type UsageEngineReviewAttemptStopOutput,
  type UsageEngineReviewReservationReleaseOutput,
  type UsageEngineRoutingQualificationOutput,
  type UsageEngineStatus,
  type UsageEngineWorkThreadOutput,
} from '@ai-usage/usage-engine-control';
import { createRuntimeCommandCoordinator, type RuntimeCommandCoordinator } from './runtime-command-coordinator';
import { createRuntimeCommandExecutor } from './runtime-command-executor';
import type { UsageEngineMergeOriginTrace } from './runtime-errors';
import { createRuntimeEventHub } from './runtime-event-hub';
import { createRuntimeLifecycle, type RuntimeLifecycle } from './runtime-lifecycle';

export {
  UsageEngineCommandError,
  type UsageEngineCommandErrorCode,
  UsageEngineFatalConsistencyError,
  UsageEngineSoftSourceError,
  type UsageEngineSoftSourceErrorReason,
  UsageEngineStartupError,
  type UsageEngineStartupPhase,
} from './runtime-errors';

export interface UsageEngineRuntime {
  readonly changes: () => AsyncIterable<UsageEngineEvent>;
  readonly dispose: () => Promise<void>;
  readonly execute: (command: UsageEngineCommand) => Promise<UsageEngineCommandResult>;
  readonly start: () => Promise<void>;
  readonly status: () => Promise<UsageEngineStatus>;
}

export interface UsageEngineRuntimeHost extends UsageEngineRuntime {
  readonly cancelCommand: (commandId: string) => Promise<UsageEngineCommandCancellationResult>;
  readonly disposeRetainingWriterLease: () => Promise<void>;
  readonly executeCommand: (command: UsageEngineCommand, commandId: string) => Promise<UsageEngineCommandResult>;
  readonly waitForCommand: (commandId: string) => Promise<UsageEngineCommandCompletion>;
  readonly waitForIdle: () => Promise<void>;
}

export type UsageEngineRuntimeFactory = () => Promise<UsageEngineRuntime>;

export const defineUsageEngineRuntimeFactory = (factory: UsageEngineRuntimeFactory): UsageEngineRuntimeFactory =>
  factory;

export interface UsageEngineWriterLease {
  readonly release: () => Promise<void>;
}

export interface UsageEngineSourceControlPort {
  readonly changes: (signal: AbortSignal) => AsyncIterable<SourceControlView>;
  readonly detectAll: (signal?: AbortSignal) => Promise<void>;
  readonly dispose: () => Promise<void>;
  /** Resolves only after the requested publication is terminal. */
  readonly publish: (signal?: AbortSignal) => Promise<SourceControlView>;
  /** Redetects only this source, admits or joins one run, and awaits its dependent publication. */
  readonly redetectAndRunSource: (sourceId: CollectionSourceId, signal?: AbortSignal) => Promise<SourceControlView>;
  /** Resolves after every source admitted by this command and its dependent publication are terminal. */
  readonly runAllEnabled: (signal?: AbortSignal) => Promise<void>;
  /** Resolves after this source and its dependent publication are terminal. */
  readonly runSource: (sourceId: CollectionSourceId, signal?: AbortSignal) => Promise<SourceControlView>;
  readonly setSourceEnabled: (sourceId: CollectionSourceId, enabled: boolean, signal?: AbortSignal) => Promise<void>;
  readonly start: () => Promise<SourceControlView>;
  readonly stopAutonomousCollection: () => Promise<void>;
}

type RunSourceCommand = Extract<UsageEngineCommand, { readonly command: 'run-source' }>;
type SetSourceEnabledCommand = Extract<UsageEngineCommand, { readonly command: 'set-source-enabled' }>;
type SetCampaignLabelOverrideCommand = Extract<UsageEngineCommand, { readonly command: 'set-campaign-label-override' }>;
type ReplaceProjectAliasesCommand = Extract<UsageEngineCommand, { readonly command: 'replace-project-aliases' }>;
type ReplaceProjectGroupsCommand = Extract<UsageEngineCommand, { readonly command: 'replace-project-groups' }>;
type ReplaceProjectGroupsByReferenceCommand = Extract<
  UsageEngineCommand,
  { readonly command: 'replace-project-groups-by-reference' }
>;
type ImportCursorCommand = Extract<UsageEngineCommand, { readonly command: 'import-cursor' }>;
type PreviewMergeCommand = Extract<UsageEngineCommand, { readonly command: 'preview-merge' }>;
type ConfirmMergeCommand = Extract<UsageEngineCommand, { readonly command: 'confirm-merge' }>;
type FileInputCommand = ConfirmMergeCommand | ImportCursorCommand | PreviewMergeCommand;

/**
 * The diagnostic trace of one confirmed merge, recorded on its `engine.command` wide event (a
 * bounded, lossy diagnostic, not an audit log): counters, the document digest and the origin.
 */
export type UsageEngineMergeConfirmTrace = {
  readonly documentDigest: string;
  readonly mergeDeleted: number;
  readonly mergeFleetChanged: boolean;
  readonly mergeInserted: number;
  readonly mergeReactivated: number;
  readonly mergeRows: number;
  readonly mergeSuperseded: number;
  readonly mergeUnchanged: number;
  readonly mergeUpdated: number;
  readonly mergeWarnings: number;
} & UsageEngineMergeOriginTrace;

export interface UsageEngineMutationPort {
  readonly confirmMerge: (command: ConfirmMergeCommand, signal?: AbortSignal) => Promise<UsageEngineMergeConfirmTrace>;
  readonly discardFileInput: (command: FileInputCommand) => Promise<void>;
  readonly importCursor: (command: ImportCursorCommand, signal?: AbortSignal) => Promise<UsageEngineCursorImportOutput>;
  readonly previewMerge: (command: PreviewMergeCommand, signal?: AbortSignal) => Promise<UsageEngineMergePreviewOutput>;
  readonly replaceProjectAliases: (command: ReplaceProjectAliasesCommand, signal?: AbortSignal) => Promise<void>;
  readonly replaceProjectGroups: (command: ReplaceProjectGroupsCommand, signal?: AbortSignal) => Promise<void>;
  readonly replaceProjectGroupsByReference: (
    command: ReplaceProjectGroupsByReferenceCommand,
    signal?: AbortSignal,
  ) => Promise<void>;
  readonly setCampaignLabelOverride: (command: SetCampaignLabelOverrideCommand, signal?: AbortSignal) => Promise<void>;
  readonly setMachineLabel: (label: string, signal?: AbortSignal) => Promise<UsageMachine>;
}

type StartReviewAttemptCommand = Extract<UsageEngineCommand, { readonly command: 'start-review-attempt' }>;
type QualifyReviewRoutingCommand = Extract<UsageEngineCommand, { readonly command: 'qualify-review-routing' }>;
type ReleaseReviewReservationCommand = Extract<UsageEngineCommand, { readonly command: 'release-review-reservation' }>;
type StopReviewAttemptCommand = Extract<UsageEngineCommand, { readonly command: 'stop-review-attempt' }>;

/** The executor observation the engine ran for one qualification, as the source reported it. */
export interface RoutingQualificationExecutorRun {
  /** `null` when the source is absent from this composition. */
  readonly source: SourceControlEntryView | null;
  /** When the qualification started; a run that finished earlier is not fresh. */
  readonly startedAt: string;
}

export interface UsageEngineRoutingQualificationPort {
  /** Re-reads the declarations and stored facts, then decides; starts nothing and writes nothing. */
  readonly qualify: (
    command: QualifyReviewRoutingCommand,
    executorRun: RoutingQualificationExecutorRun,
    signal?: AbortSignal,
  ) => Promise<UsageEngineRoutingQualificationOutput>;
}

export interface UsageEngineReviewAttemptPort {
  /**
   * Releases a lost attempt's held reservation on the operator's declaration that its review no
   * longer runs (ADR 0055); a process still carrying the marker keeps it held. Never stops anything.
   */
  readonly releaseReservation: (
    command: ReleaseReviewReservationCommand,
    signal?: AbortSignal,
  ) => Promise<UsageEngineReviewReservationReleaseOutput>;
  /**
   * Decides, records and spawns; resolves once the attempt row exists (reused, refused, or spawned).
   * The signal bounds the decision and the spawn only: an abort never kills a started review.
   */
  readonly start: (command: StartReviewAttemptCommand, signal?: AbortSignal) => Promise<UsageEngineReviewAttemptOutput>;
  /** Requests interruption only for an execution still owned by this engine. */
  readonly stop: (
    command: StopReviewAttemptCommand,
    signal?: AbortSignal,
  ) => Promise<UsageEngineReviewAttemptStopOutput>;
}

export interface UsageEngineWorkThreadPort {
  readonly execute: (command: WorkThreadCommand, signal?: AbortSignal) => Promise<UsageEngineWorkThreadOutput>;
}

type QualifyDelegationCommand = Extract<UsageEngineCommand, { readonly command: 'qualify-delegation' }>;
type StartDelegationCommand = Extract<UsageEngineCommand, { readonly command: 'start-delegation' }>;
type CancelDelegationCommand = Extract<UsageEngineCommand, { readonly command: 'cancel-delegation' }>;
type RecordDelegationEvaluationCommand = Extract<
  UsageEngineCommand,
  { readonly command: 'record-delegation-evaluation' }
>;
type UpdateDelegationConfigCommand = Extract<UsageEngineCommand, { readonly command: 'update-delegation-config' }>;

/**
 * The engine side of a delegation (ADR 0077): qualification, launch, cancellation, evaluation and
 * configuration. Every answer is data; a caller's invalid request or selection is a typed refusal,
 * never a thrown error. Reads of jobs and results go through the store reader, not this port.
 */
export interface UsageEngineDelegationPort {
  /**
   * Cancels a job this engine tracks (its process is terminated; the outcome is `cancelled`);
   * answers for ended, unknown and lost jobs without signalling any process this engine did not start.
   */
  readonly cancel: (
    command: CancelDelegationCommand,
    signal?: AbortSignal,
  ) => Promise<UsageEngineDelegationCancelOutput>;
  /** Qualifies after the executors were observed now (the executor switch runs the source first); records the qualification. */
  readonly qualify: (
    command: QualifyDelegationCommand,
    executorRun: RoutingQualificationExecutorRun,
    signal?: AbortSignal,
  ) => Promise<UsageEngineDelegationQualificationOutput>;
  /** Records a verification or an acceptance under the author the edge names; the ended-state rules are the store's. */
  readonly recordEvaluation: (
    command: RecordDelegationEvaluationCommand,
    signal?: AbortSignal,
  ) => Promise<UsageEngineDelegationEvaluationOutput>;
  /**
   * Re-qualifies, decides, records and spawns; resolves once the job row exists (reused, refused,
   * abstained or spawned). The signal bounds the decision and the spawn only: an abort never kills a
   * started worker.
   */
  readonly start: (command: StartDelegationCommand, signal?: AbortSignal) => Promise<UsageEngineDelegationStartOutput>;
  /** Writes the named config sections under the expected policy revision, through the writer gate. */
  readonly updateConfig: (
    command: UpdateDelegationConfigCommand,
    signal?: AbortSignal,
  ) => Promise<UsageEngineDelegationConfigOutput>;
}

export interface UsageEngineRuntimeDependencies {
  readonly acquireWriterLease: () => Promise<UsageEngineWriterLease>;
  /** Delegation (ADR 0077); absent in compositions that cannot execute anything. */
  readonly delegation?: UsageEngineDelegationPort;
  readonly initializeStore: () => Promise<number>;
  readonly initialSourceControl: SourceControlView;
  readonly instanceId: UsageEngineInstanceId | string;
  readonly mutation: UsageEngineMutationPort;
  readonly now?: () => Date;
  /** Wraps one command run; the operation's annotations land on the command's own event. */
  readonly observeCommand?: <Result>(
    input: { readonly command: UsageEngineCommandName; readonly commandId: UsageEngineCommandId },
    operation: () => Promise<{
      readonly annotations?: Readonly<Record<string, LogValue>>;
      readonly result: Result;
    }>,
  ) => Promise<Result>;
  readonly publishInitialRevision: () => Promise<NonNullable<UsageEngineStatus['currentPublication']>>;
  readonly quiesceStore: () => Promise<void>;
  readonly recover: () => Promise<void>;
  /** The review launcher (ADR 0053); absent in compositions that cannot execute anything. */
  readonly reviewAttempts?: UsageEngineReviewAttemptPort;
  /** The on-demand routing qualification (ADR 0057); absent in compositions without routing. */
  readonly routingQualification?: UsageEngineRoutingQualificationPort;
  readonly sourceControl: Omit<UsageEngineSourceControlPort, 'runSource' | 'setSourceEnabled'> & {
    readonly runSource: (sourceId: RunSourceCommand['sourceId'], signal?: AbortSignal) => Promise<SourceControlView>;
    readonly setSourceEnabled: (
      sourceId: SetSourceEnabledCommand['sourceId'],
      enabled: boolean,
      signal?: AbortSignal,
    ) => Promise<void>;
  };
  readonly validateConfig: () => Promise<void>;
  readonly workThreads?: UsageEngineWorkThreadPort;
}

type RuntimeReadiness = UsageEngineStatus['readiness'];

const currentPublicationFor = (sourceControl: SourceControlView): UsageEngineStatus['currentPublication'] => {
  const { lastPublishedAt, revision } = sourceControl.publication;
  if (!(lastPublishedAt && revision)) {
    return null;
  }
  return { publishedAt: lastPublishedAt, revision: parseUsageEnginePublicationRevision(revision) };
};

export const createInitialUsageEngineSourceControlView = (
  instanceIdValue: string,
  generatedAt = new Date(),
): SourceControlView => {
  const instanceId = parseUsageEngineInstanceId(instanceIdValue);
  return parseSourceControlSnapshot({
    generatedAt: generatedAt.toISOString(),
    generation: 0,
    instanceId,
    publication: {
      acknowledgedRequestGeneration: 0,
      dirty: false,
      dirtyGeneration: 0,
      lastOutcome: 'not-run',
      pendingDemand: false,
      publishedGeneration: 0,
      queued: false,
      requestedGeneration: 0,
      rtkCompletedGeneration: 0,
      rtkRequiredGeneration: 0,
      running: false,
    },
    queueDepth: 0,
    runningCount: 0,
    sources: collectionSourceDefinitions.map((definition) => ({
      availability: 'not-detected',
      cadenceMs: definition.cadenceMs,
      id: definition.id,
      label: definition.label,
      lastOutcome: 'not-run',
      lifecycle: 'dormant',
      policy: definition.defaultEnabled ? 'enabled' : 'disabled',
      reason: { code: definition.defaultEnabled ? 'input-missing' : 'policy-disabled' },
      warnings: [],
    })),
  });
};

export const createUsageEngineRuntime = (dependencies: UsageEngineRuntimeDependencies): UsageEngineRuntimeHost => {
  const instanceId = parseUsageEngineInstanceId(dependencies.instanceId);
  const now = dependencies.now ?? (() => new Date());
  let sourceControl = parseSourceControlSnapshot(dependencies.initialSourceControl);
  if (sourceControl.instanceId !== instanceId) {
    throw new Error('Usage engine runtime and source-control instance identities differ.');
  }

  let readiness: RuntimeReadiness = 'starting';
  let currentPublication = currentPublicationFor(sourceControl);
  let degradedReason: UsageEngineStatus['degradedReason'] = null;
  let storeSchemaVersion: number | null = null;
  let statusGeneration = 0;
  let commandCoordinator: RuntimeCommandCoordinator;
  let lifecycle: RuntimeLifecycle;
  const eventHub = createRuntimeEventHub(instanceId);

  const currentStatus = (): UsageEngineStatus =>
    parseUsageEngineStatus({
      currentPublication,
      degradedReason,
      generatedAt: now().toISOString(),
      generation: statusGeneration,
      instanceId,
      protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
      readiness,
      sourceControl,
      storeSchemaVersion,
    });

  const status = async (): Promise<UsageEngineStatus> => currentStatus();

  const publishEvent = eventHub.publish;

  const withCurrentPublication = (snapshotValue: SourceControlView): SourceControlView => {
    const snapshot = parseSourceControlSnapshot(snapshotValue);
    if (!currentPublication || snapshot.publication.revision) {
      return snapshot;
    }
    return parseSourceControlSnapshot({
      ...snapshot,
      publication: {
        ...snapshot.publication,
        lastPublishedAt: currentPublication.publishedAt,
        revision: currentPublication.revision,
      },
    });
  };

  const publishSourceControl = (next: SourceControlView): void => {
    const parsed = withCurrentPublication(next);
    if (parsed.instanceId !== instanceId) {
      throw new Error('Usage engine received a source-control snapshot for another instance.');
    }
    if (parsed.generation <= sourceControl.generation) {
      return;
    }
    const previousRevision = currentPublication?.revision;
    sourceControl = parsed;
    currentPublication = currentPublicationFor(parsed) ?? currentPublication;
    statusGeneration += 1;
    publishEvent({ event: 'source-control', snapshot: parsed });
    const { lastPublishedAt, revision } = parsed.publication;
    if (revision && lastPublishedAt && revision !== previousRevision) {
      publishEvent({
        event: 'report-published',
        publication: {
          instanceId,
          publishedAt: lastPublishedAt,
          revision,
          sourceControlGeneration: parsed.generation,
        },
      });
    }
  };

  const runCommand = createRuntimeCommandExecutor(dependencies, {
    currentPublicationFor,
    sourceControl: () => sourceControl,
    withCurrentPublication,
  });

  const enterFatalConsistencyState = (): void => {
    if (readiness !== 'degraded') {
      readiness = 'degraded';
      degradedReason = {
        code: 'mutation-consistency-unknown',
        message: 'A usage mutation could not be reconciled; restart recovery is required.',
      };
      statusGeneration += 1;
      publishEvent({ event: 'status', status: currentStatus() });
    }
    lifecycle.closeAutonomousSourceAdmission();
  };

  const markSourceControlUnavailable = (signal: AbortSignal): void => {
    if (signal.aborted || readiness !== 'ready') {
      return;
    }
    readiness = 'degraded';
    degradedReason = {
      code: 'source-control-unavailable',
      message: 'Usage source status updates are unavailable.',
    };
    statusGeneration += 1;
    publishEvent({ event: 'status', status: currentStatus() });
    lifecycle.closeAutonomousSourceAdmission();
  };

  const watchSourceChanges = async (signal: AbortSignal): Promise<void> => {
    try {
      for await (const snapshot of dependencies.sourceControl.changes(signal)) {
        if (signal.aborted) {
          break;
        }
        publishSourceControl(snapshot);
      }
      markSourceControlUnavailable(signal);
    } catch {
      markSourceControlUnavailable(signal);
    }
  };

  lifecycle = createRuntimeLifecycle({
    acquireWriterLease: async () => await dependencies.acquireWriterLease(),
    closeEvents: eventHub.close,
    disposeSourceControl: async () => await dependencies.sourceControl.dispose(),
    initializeStore: async () => await dependencies.initializeStore(),
    onBeginShutdown: () => {
      readiness = 'stopping';
      degradedReason = null;
      statusGeneration += 1;
      publishEvent({ event: 'status', status: currentStatus() });
      commandCoordinator.beginShutdown();
    },
    onInitialPublication: (publication) => {
      currentPublication = publication;
      sourceControl = withCurrentPublication(sourceControl);
    },
    onReady: () => {
      readiness = 'ready';
      degradedReason = null;
      statusGeneration += 1;
      publishEvent({ event: 'status', status: currentStatus() });
    },
    onSourceStarted: (snapshot) => {
      const startedSourceControl = withCurrentPublication(snapshot);
      if (startedSourceControl.instanceId !== instanceId) {
        throw new Error('Usage engine source-control startup returned another instance identity.');
      }
      sourceControl = startedSourceControl;
    },
    onStoreInitialized: (schemaVersion) => {
      storeSchemaVersion = schemaVersion;
    },
    publishInitialRevision: async () => await dependencies.publishInitialRevision(),
    quiesceStore: async () => await dependencies.quiesceStore(),
    recover: async () => await dependencies.recover(),
    settleCommands: async () => await commandCoordinator.settle(),
    startSourceControl: async () => await dependencies.sourceControl.start(),
    stopAutonomousCollection: async () => await dependencies.sourceControl.stopAutonomousCollection(),
    validateConfig: async () => await dependencies.validateConfig(),
    watchSourceChanges,
  });

  commandCoordinator = createRuntimeCommandCoordinator({
    canAcceptCommands: () => readiness === 'ready',
    discardFileInput: async (command) => await dependencies.mutation.discardFileInput(command),
    instanceId,
    lifecycleSignal: lifecycle.signal,
    now,
    onCompletion: (completion) => publishEvent({ completion, event: 'command-completed' }),
    onFatalConsistency: enterFatalConsistencyState,
    runCommand,
  });

  return {
    cancelCommand: commandCoordinator.cancelCommand,
    changes: eventHub.changes,
    dispose: lifecycle.dispose,
    disposeRetainingWriterLease: lifecycle.disposeRetainingWriterLease,
    execute: commandCoordinator.execute,
    executeCommand: commandCoordinator.executeCommand,
    start: lifecycle.start,
    status,
    waitForCommand: commandCoordinator.waitForCommand,
    waitForIdle: commandCoordinator.waitForIdle,
  };
};
