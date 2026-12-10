// biome-ignore-all lint/style/noExcessiveLinesPerFile: legacy, plan 127
import { createHash, randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import {
  annotateWideEvent,
  classifyExit,
  type LogValue,
  runBoundaryEffect,
  WideEventResourceService,
  WideEventSink,
} from '@ai-usage/effect-runtime';
import { withPerfSpan, withPerfSpanPromise } from '@ai-usage/local-collectors/perf';
import {
  createLocalHistoryStorage,
  LocalHistoryStorage,
  type LocalHistoryStorage as LocalHistoryStorageService,
} from '@ai-usage/local-machine/local-history';
import {
  ensureMachineConfig,
  readAiUsageConfig,
  readMergedAiUsageConfigFrom,
  updateAiUsageConfig,
  writeMachineConfig,
} from '@ai-usage/local-machine/machine-config';
import { ensurePrivateDirectory } from '@ai-usage/local-machine/private-storage';
import { applyCampaignLabelOverrideMutation } from '@ai-usage/report-core/campaign-label';
import { MAX_PORTABLE_USAGE_BYTES } from '@ai-usage/report-core/portable-usage';
import type { AiUsageConfig } from '@ai-usage/report-core/project-alias';
import {
  type ProjectGroupConfig,
  type ProjectSourceSelector,
  parseProjectGroupConfigs,
  projectSourceSelectorFor,
  projectSourceSelectorKey,
} from '@ai-usage/report-core/project-group';
import type { UsageMachine } from '@ai-usage/report-core/snapshot';
import {
  type CollectionSourceId,
  type SourceControlView,
  updateSourcePolicyOverrides,
} from '@ai-usage/report-core/source-control';
import {
  createStoredReportCapture,
  readStoredReportSourceFingerprint,
  toStoredReportPublicationCapture,
} from '@ai-usage/report-data';
import {
  parseUsageEnginePublicationRevision,
  type UsageEngineProjectSourceReference,
} from '@ai-usage/usage-engine-control';
import {
  createUsageFileMergeService,
  type ManualMergeConfirmResult,
  type UsageFileMergeService,
  UsageMergeError,
} from '@ai-usage/usage-merge';
import {
  initializeUsageStore,
  type PublishServedRevisionValidationCache,
  publishServedReportRevision,
  queryServedReportRevisionSupport,
  quiesceUsageStoreForShutdown,
  type RetainServedReportRevisionsResult,
  retainProviderQuotaObservations,
  retainServedReportRevisions,
  retainSkillObservations,
  type UpdateUsageMachineLabelInput,
  type UsageStoreGenerations,
  updateUsageMachineLabel,
} from '@ai-usage/usage-store/writer';
import { Effect, Layer, ManagedRuntime, Stream } from 'effect';
import { createDelegationService } from './delegation';
import {
  discardUsageEngineHandoff,
  readUsageEngineInput,
  repairManagedCursorUsageExportModes,
  scavengeUsageEngineInbox,
  stageCursorUsageExport,
} from './input-file';
import { type LegacyArtifactScavengeResult, scavengeLegacyUsageEngineArtifacts } from './recovery';
import { createReviewAttemptService } from './review-attempts';
import { createRoutingQualificationService } from './routing-qualification';
import {
  createInitialUsageEngineSourceControlView,
  createUsageEngineRuntime,
  UsageEngineCommandError,
  UsageEngineFatalConsistencyError,
  type UsageEngineMergeConfirmTrace,
  type UsageEngineMutationPort,
  type UsageEngineRuntimeHost,
  UsageEngineSoftSourceError,
  type UsageEngineSourceControlPort,
  type UsageEngineWriterLease,
} from './runtime';
import { ENGINE_ERROR_POLICY, originMachineTrace } from './runtime-errors';
import { createScheduledSourceRegistry, type ScheduledSource, type SourceAdapterOptions } from './source-adapters';
import {
  createSourceControl,
  publicationSizeAnnotations,
  type ReportPublicationPort,
  SourceControl,
  SourceControlCommandError,
  type SourceControlService,
  type SourcePolicyStore,
  SourcePublicationError,
  type SourceRunOutcome,
} from './source-control';
import { createSourceSnapshotBroker } from './source-snapshot-broker';
import { reconcileWorkBranchesFromHome } from './work-branches';
import { createWorkThreadService } from './work-threads';
import { createUsageEngineWriterGate, type UsageEngineWriterGate } from './writer-gate';

const DEFAULT_SOURCE_CONTROL_STARTUP_DEADLINE_MS = 30_000;

export interface TerminalSourceControlOptions {
  readonly beforeInitialCollection?: Effect.Effect<void>;
  readonly initialDetection?: 'automatic' | 'deferred';
  readonly instanceId: string;
  readonly policyStore: SourcePolicyStore;
  readonly publication: ReportPublicationPort;
  readonly sourceControlService?: SourceControlService;
  readonly sources: ReadonlyMap<CollectionSourceId, ScheduledSource>;
  readonly startupDeadlineMs?: number;
  readonly wideEventSinkLayer: Layer.Layer<WideEventResourceService | WideEventSink>;
  readonly writerGate?: UsageEngineWriterGate;
}

const abortedOperation = (cause?: unknown): Error => {
  const error = new Error('The usage engine operation was aborted.', cause === undefined ? undefined : { cause });
  error.name = 'AbortError';
  return error;
};

const sourceEntry = (snapshot: SourceControlView, sourceId: CollectionSourceId) => {
  const source = snapshot.sources.find(({ id }) => id === sourceId);
  if (!source) {
    throw new Error('The source-control snapshot omitted a known source.');
  }
  return source;
};

/** The one failure a command reports for a publication that did not succeed; its code stays `command-failed`. */
const publicationFailure = (cause: SourcePublicationError): Error =>
  new Error('The usage engine publication failed.', { cause });

/** A finished run whose own outcome is a failure: the soft reason the command reports. */
const failedRunReason = (outcome: SourceRunOutcome): 'failed' | 'timed-out' | undefined => {
  if (outcome.kind !== 'completed') {
    return;
  }
  if (outcome.lastOutcome === 'failed' || outcome.lastOutcome === 'timed-out') {
    return outcome.lastOutcome;
  }
};

export const createTerminalSourceControlPort = (
  options: TerminalSourceControlOptions,
): UsageEngineSourceControlPort => {
  const controlLayer = options.sourceControlService
    ? Layer.succeed(SourceControl, options.sourceControlService)
    : Layer.effect(
        SourceControl,
        createSourceControl({
          autonomousCollection: options.initialDetection !== 'deferred',
          ...(options.beforeInitialCollection === undefined
            ? {}
            : { beforeInitialCollection: options.beforeInitialCollection }),
          initialDetection: options.initialDetection ?? 'automatic',
          initialPublicationOrder: 'externally-published',
          instanceId: options.instanceId,
          policyStore: options.policyStore,
          publication: options.publication,
          sources: options.sources,
          workerCount: 1,
          ...(options.writerGate === undefined ? {} : { writerGate: options.writerGate }),
        }),
      ).pipe(Layer.provideMerge(options.wideEventSinkLayer));
  const managedRuntime = ManagedRuntime.make(controlLayer);
  const snapshots = createSourceSnapshotBroker();
  let startPromise: Promise<SourceControlView> | undefined;
  let disposalPromise: Promise<void> | undefined;
  let streamSettlement: Promise<void> | undefined;

  const startupDeadlineMs = options.startupDeadlineMs ?? DEFAULT_SOURCE_CONTROL_STARTUP_DEADLINE_MS;
  if (!(Number.isSafeInteger(startupDeadlineMs) && startupDeadlineMs > 0)) {
    throw new Error('The source-control startup deadline must be a positive integer.');
  }

  const withControl = <Value, Error>(
    operation: (service: SourceControlService) => Effect.Effect<Value, Error>,
  ): Effect.Effect<Value, Error, SourceControl> => SourceControl.pipe(Effect.flatMap(operation));
  const run = async <Value, Error>(
    operation: (service: SourceControlService) => Effect.Effect<Value, Error>,
    signal?: AbortSignal,
  ): Promise<Value> => {
    throwIfAborted(signal);
    const outcome = await managedRuntime
      .runPromise(
        withControl(operation).pipe(
          Effect.match({
            onFailure: (error) => ({ error, ok: false as const }),
            onSuccess: (value) => ({ ok: true as const, value }),
          }),
        ),
        signal ? { signal } : undefined,
      )
      .catch((error: unknown) => {
        // A wait interrupted by this command's abort or by disposal (scope close) is an abort.
        if (signal?.aborted || disposalPromise !== undefined) {
          throw abortedOperation(error);
        }
        throw error;
      });
    if (!outcome.ok) {
      throw outcome.error instanceof SourcePublicationError ? publicationFailure(outcome.error) : outcome.error;
    }
    return outcome.value;
  };

  const startStream = (): void => {
    if (streamSettlement !== undefined) {
      return;
    }
    const streamFiber = managedRuntime.runFork(
      withControl((service) =>
        Stream.runForEach(service.changes, (next) => Effect.sync(() => snapshots.publish(next))),
      ),
    );
    streamSettlement = new Promise<void>((resolve) => {
      streamFiber.addObserver(() => {
        snapshots.failStream();
        resolve();
      });
    });
  };

  const start = (): Promise<SourceControlView> => {
    startPromise ??= (async () => {
      const startupAbort = new AbortController();
      let startupTimedOut = false;
      const deadline = setTimeout(() => {
        startupTimedOut = true;
        startupAbort.abort();
      }, startupDeadlineMs);
      try {
        const snapshot = await run((service) => service.getSnapshot, startupAbort.signal);
        snapshots.publish(snapshot);
        startStream();
        snapshots.publish(await run((service) => service.getSnapshot, startupAbort.signal));
        const initialPublicationTarget = snapshot.publication.requestedGeneration;
        let current = snapshots.latest() ?? snapshot;
        while (current.publication.acknowledgedRequestGeneration < initialPublicationTarget) {
          if (current.publication.lastOutcome === 'failed') {
            throw new Error('The usage engine initial source-control publication failed.');
          }
          await snapshots.waitForNext(current.generation, startupAbort.signal);
          current = snapshots.latest() ?? current;
        }
        return current;
      } catch (error) {
        if (startupTimedOut) {
          throw new Error('The usage engine initial source-control publication timed out.', { cause: error });
        }
        throw error;
      } finally {
        clearTimeout(deadline);
      }
    })();
    return startPromise;
  };

  const currentSnapshot = async (signal?: AbortSignal): Promise<SourceControlView> => {
    throwIfAborted(signal);
    await start();
    throwIfAborted(signal);
    const snapshot = await run((service) => service.getSnapshot, signal);
    snapshots.publish(snapshot);
    return snapshots.latest() ?? snapshot;
  };

  const ensureStarted = async (signal?: AbortSignal): Promise<void> => {
    throwIfAborted(signal);
    await start();
  };

  /** The latest snapshot after a run; a dropped job or a failed run is a soft source outcome. */
  const afterRun = async (
    sourceId: CollectionSourceId,
    outcome: SourceRunOutcome,
    signal?: AbortSignal,
  ): Promise<SourceControlView> => {
    const snapshot = await currentSnapshot(signal);
    const reason = outcome.kind === 'cancelled' ? 'not-admitted' : failedRunReason(outcome);
    if (reason) {
      throw new UsageEngineSoftSourceError({ reason, snapshot, sourceId });
    }
    return snapshot;
  };

  const runSource = async (sourceId: CollectionSourceId, signal?: AbortSignal): Promise<SourceControlView> => {
    if (options.initialDetection === 'deferred') {
      return await redetectAndRunSource(sourceId, signal);
    }
    await ensureStarted(signal);
    let outcome: SourceRunOutcome;
    try {
      outcome = await run((service) => service.runSource(sourceId), signal);
    } catch (error) {
      if (
        error instanceof SourceControlCommandError &&
        (error.reason === 'disabled' || error.reason === 'not-detected')
      ) {
        throw new UsageEngineSoftSourceError(
          {
            reason: error.reason,
            snapshot: await currentSnapshot(signal),
            sourceId,
          },
          { cause: error },
        );
      }
      throw error;
    }
    return await afterRun(sourceId, outcome, signal);
  };

  const redetectAndRunSource = async (
    sourceId: CollectionSourceId,
    signal?: AbortSignal,
  ): Promise<SourceControlView> => {
    await ensureStarted(signal);
    const outcome = await run((service) => service.detectSource(sourceId), signal);
    if (outcome === null) {
      throw new UsageEngineSoftSourceError({
        reason: 'not-admitted',
        snapshot: await currentSnapshot(signal),
        sourceId,
      });
    }
    return await afterRun(sourceId, outcome, signal);
  };

  const runAllEnabled = async (signal?: AbortSignal): Promise<void> => {
    await ensureStarted(signal);
    const outcomes = await run(
      (service) => (options.initialDetection === 'deferred' ? service.detectAll : service.runAllEnabled),
      signal,
    );
    if ([...outcomes.values()].some((outcome) => failedRunReason(outcome) !== undefined)) {
      throw new Error('A usage engine source run failed.');
    }
  };

  const detectAll = async (signal?: AbortSignal): Promise<void> => {
    await ensureStarted(signal);
    await run((service) => service.detectAll, signal);
  };

  const publish = async (signal?: AbortSignal): Promise<SourceControlView> => {
    await ensureStarted(signal);
    await run((service) => service.publish, signal);
    return await currentSnapshot(signal);
  };

  const stopAutonomousCollection = async (): Promise<void> => await run((service) => service.stopAutonomousCollection);

  const setSourceEnabled = async (
    sourceId: CollectionSourceId,
    enabled: boolean,
    signal?: AbortSignal,
  ): Promise<void> => {
    const before = await currentSnapshot(signal);
    if (enabled && options.initialDetection === 'deferred' && sourceEntry(before, sourceId).policy === 'disabled') {
      // Refreshes availability first. A disabled source admits no run, so this only waits for a job still active.
      await run((service) => service.detectSource(sourceId), signal);
    }
    const outcome = await run((service) => service.setEnabled(sourceId, enabled), signal);
    const reason = outcome === null ? undefined : failedRunReason(outcome);
    if (reason) {
      throw new UsageEngineSoftSourceError({ reason, snapshot: await currentSnapshot(signal), sourceId });
    }
  };

  const changes = (signal: AbortSignal): AsyncIterable<SourceControlView> => snapshots.changes(signal);

  const dispose = (): Promise<void> => {
    disposalPromise ??= (async () => {
      snapshots.beginDisposal();
      snapshots.close();
      await managedRuntime.dispose();
    })();
    return disposalPromise;
  };

  return {
    changes,
    detectAll,
    dispose,
    publish,
    redetectAndRunSource,
    runAllEnabled,
    runSource,
    setSourceEnabled,
    start,
    stopAutonomousCollection,
  };
};

/** A summary that throws records no annotations; it never fails the observed operation. */
const summarizeSafely = <Value>(
  summarize: (value: Value) => Readonly<Record<string, LogValue>>,
  value: Value,
): Readonly<Record<string, LogValue>> => {
  try {
    return summarize(value);
  } catch {
    return {};
  }
};

const mergeConfirmTrace = (
  confirmed: ManualMergeConfirmResult,
  documentDigest: string,
): UsageEngineMergeConfirmTrace => ({
  documentDigest,
  mergeDeleted: confirmed.result.deleted,
  mergeFleetChanged: confirmed.result.fleetChanged,
  mergeInserted: confirmed.result.inserted,
  mergeReactivated: confirmed.result.reactivated,
  mergeRows: confirmed.rows,
  mergeSuperseded: confirmed.result.superseded,
  mergeUnchanged: confirmed.result.unchanged,
  mergeUpdated: confirmed.result.updated,
  mergeWarnings: confirmed.warnings,
  ...originMachineTrace(confirmed.machine.id),
});

export interface DurableReportPublisher {
  readonly publish: () => Promise<{
    readonly changed: boolean;
    /** Claude Desktop rows this publication's capture refused; present only above zero. */
    readonly claudeDesktopTitlesSkipped?: number;
    /** The previous complete revision's counts, when there was one. */
    readonly previousRowCount?: number;
    readonly previousRowsBytes?: number;
    readonly publishedAt: string;
    readonly renewed: boolean;
    readonly revision: string;
    readonly rowCount: number;
    readonly rowsBytes: number;
  }>;
}

export interface DurableReportPublisherOptions {
  readonly configCwd: string;
  readonly dbPath: string;
  readonly machine: UsageMachine;
  readonly now?: () => Date;
  /** Branch evidence after a publication that changed the report (ADR 0081); failures are reported here. */
  readonly reconcileWorkBranches?: (input: { readonly config: AiUsageConfig; readonly now: Date }) => Promise<void>;
  readonly reportRetentionFailure?: (cause: unknown) => void;
  readonly retainRevisions?: (input: {
    readonly dbPath: string;
    readonly now: number;
  }) => Promise<RetainServedReportRevisionsResult>;
  readonly revision?: () => string;
  readonly storage: LocalHistoryStorageService;
  readonly writerGate?: UsageEngineWriterGate;
}

export interface LiveUsageEngineMutationOptions {
  readonly configCwd: string;
  readonly dbPath: string;
  readonly inboxDirectory: string;
  readonly machine: UsageMachine;
  readonly mergeService?: UsageFileMergeService;
  readonly now?: () => Date;
  readonly operatorCwd: string;
  readonly readInput?: typeof readUsageEngineInput;
  readonly reportCleanupFailure?: (operation: 'confirm-merge' | 'cursor-import' | 'preview-merge') => void;
  readonly storage: LocalHistoryStorageService;
  readonly updateMachineLabel?: (input: UpdateUsageMachineLabelInput) => Promise<void>;
  readonly writeMachine?: (machine: UsageMachine) => Promise<void>;
  readonly writerGate?: UsageEngineWriterGate;
}

export interface LiveUsageEngineRuntimeOptions {
  readonly acquireWriterLease: () => Promise<UsageEngineWriterLease>;
  readonly codexLiveAvailable?: () => boolean;
  readonly configCwd: string;
  readonly dbPath: string;
  /**
   * Engine-owned directory for the delegation workers' private files (ADR 0077), created 0700;
   * defaults to `delegation/` beside the inbox, inside the engine state directory.
   */
  readonly delegationPrivateRoot?: string;
  readonly inboxDirectory: string;
  readonly initialSourceDetection?: 'automatic' | 'deferred';
  readonly instanceId: string;
  readonly legacyArtifactGracePeriodMs?: number;
  readonly now?: () => Date;
  readonly operatorCwd: string;
  readonly readInput?: typeof readUsageEngineInput;
  readonly reportRecovery?: (result: UsageEngineRecoveryReport) => void;
  /** One operator-log line per review attempt or delegation transition (ADR 0053, 0077); never a transcript. */
  readonly reportReviewAttempt?: (line: string) => void;
  readonly retainRevisions?: (input: {
    readonly dbPath: string;
    readonly now: number;
  }) => Promise<RetainServedReportRevisionsResult>;
  /** Process seams forwarded to fact/executor sources; production uses their bounded default runners. */
  readonly sourceOptions?: Pick<
    SourceAdapterOptions,
    | 'acliAvailable'
    | 'claudeLiveAvailable'
    | 'executorObservation'
    | 'ghAvailable'
    | 'gitAvailable'
    | 'opencodeLiveAvailable'
    | 'workFactProcessRunner'
  >;
  readonly storage?: LocalHistoryStorageService;
  readonly temporaryRoot: string;
  readonly wideEventSinkLayer: Layer.Layer<WideEventResourceService | WideEventSink>;
  readonly writerGate?: UsageEngineWriterGate;
}

export interface UsageEngineRecoveryReport extends LegacyArtifactScavengeResult {
  readonly deletedInboxBytes: number;
  readonly deletedInboxFiles: number;
  readonly skippedSuspiciousInboxEntries: number;
}

const throwIfAborted = (signal?: AbortSignal): void => {
  if (signal?.aborted) {
    throw abortedOperation();
  }
};

const projectGroupsStale = (): UsageEngineCommandError =>
  new UsageEngineCommandError('project-groups-stale', 'The project groups changed after they were read.');

const sameProjectSourceSelector = (left: ProjectSourceSelector, right: ProjectSourceSelector | undefined): boolean =>
  right !== undefined &&
  left.gitRemote === right.gitRemote &&
  left.machineId === right.machineId &&
  left.project === right.project &&
  left.sourcePath === right.sourcePath;

/**
 * Whether two parsed project group lists are the same list: in order, field by field (id, name, each
 * source selector). A reorder only comes from a write, so it counts as a change (ADR 0116).
 */
const sameProjectGroups = (left: readonly ProjectGroupConfig[], right: readonly ProjectGroupConfig[]): boolean =>
  left.length === right.length &&
  left.every((group, index) => {
    const other = right[index];
    return (
      other !== undefined &&
      group.id === other.id &&
      group.name === other.name &&
      group.sources.length === other.sources.length &&
      group.sources.every((source, sourceIndex) => sameProjectSourceSelector(source, other.sources[sourceIndex]))
    );
  });

export const createLiveUsageEngineMutationPort = (options: LiveUsageEngineMutationOptions): UsageEngineMutationPort => {
  const runWithStorage = <Value, Error>(effect: Effect.Effect<Value, Error, LocalHistoryStorage>) =>
    Effect.runPromise(effect.pipe(Effect.provideService(LocalHistoryStorage, options.storage)));
  const runWithWriter = async <Value>(operation: () => Promise<Value>, signal?: AbortSignal): Promise<Value> => {
    if (!options.writerGate) {
      return await operation();
    }
    return await options.writerGate.run(async () => {
      try {
        return await operation();
      } catch (error) {
        if (error instanceof UsageEngineFatalConsistencyError) {
          options.writerGate?.close();
        }
        throw error;
      }
    }, signal);
  };
  const updateMachineLabel =
    options.updateMachineLabel ??
    (async (input: UpdateUsageMachineLabelInput): Promise<void> => {
      await Effect.runPromise(updateUsageMachineLabel(input));
    });
  const writeMachine =
    options.writeMachine ??
    (async (machineValue: UsageMachine): Promise<void> => {
      await runWithStorage(writeMachineConfig(machineValue));
    });
  const mergeService =
    options.mergeService ??
    createUsageFileMergeService({
      dbPath: options.dbPath,
      localMachine: options.machine,
      ...(options.now === undefined ? {} : { now: options.now }),
    });
  const readMergeInput = (input: Parameters<typeof readUsageEngineInput>[0]) =>
    (options.readInput ?? readUsageEngineInput)(input, {
      inboxDirectory: options.inboxDirectory,
      maximumBytes: MAX_PORTABLE_USAGE_BYTES,
      operatorCwd: options.operatorCwd,
    });
  const reportCleanupFailure = (operation: 'confirm-merge' | 'cursor-import' | 'preview-merge'): void => {
    try {
      options.reportCleanupFailure?.(operation);
    } catch {
      // Diagnostic callbacks cannot invalidate a durable mutation.
    }
  };
  const mergeCommandError = (error: unknown): unknown => {
    if (!(error instanceof UsageMergeError)) {
      return error;
    }
    switch (error.reason) {
      case 'invalid-input':
        return new UsageEngineCommandError('merge-invalid-input', 'The merge file is invalid.', { cause: error });
      case 'invalid-json':
        return new UsageEngineCommandError('merge-invalid-json', 'The merge file does not contain valid JSON.', {
          cause: error,
        });
      case 'preview-stale':
        return new UsageEngineCommandError('preview-stale', 'The merge file changed after it was previewed.', {
          cause: error,
        });
      case 'self-merge':
        return new UsageEngineCommandError('merge-self-merge', 'The merge file belongs to this machine.', {
          cause: error,
        });
      case 'store-failed':
        return new UsageEngineCommandError('merge-store-failed', 'The usage store could not apply the merge file.', {
          cause: error,
        });
      default: {
        const unsupportedReason: never = error.reason;
        return unsupportedReason;
      }
    }
  };
  const runMergeEffect = async <Value>(effect: Effect.Effect<Value, UsageMergeError>): Promise<Value> => {
    const outcome = await Effect.runPromise(
      effect.pipe(
        Effect.match({
          onFailure: (error) => ({ error, ok: false as const }),
          onSuccess: (value) => ({ ok: true as const, value }),
        }),
      ),
    );
    if (!outcome.ok) {
      throw mergeCommandError(outcome.error);
    }
    return outcome.value;
  };
  const removeMergeInput = async (
    input: Awaited<ReturnType<typeof readUsageEngineInput>>,
    operation: 'confirm-merge' | 'preview-merge',
  ): Promise<void> => {
    try {
      await input.remove?.();
    } catch {
      reportCleanupFailure(operation);
    }
  };
  const discardFileInput = async (
    command: Parameters<UsageEngineMutationPort['discardFileInput']>[0],
  ): Promise<void> => {
    try {
      await discardUsageEngineHandoff(command.input, options.inboxDirectory);
    } catch {
      reportCleanupFailure(command.command === 'import-cursor' ? 'cursor-import' : command.command);
    }
  };
  const runFileMutationWithWriter = async <Value>(
    command: Parameters<UsageEngineMutationPort['discardFileInput']>[0],
    operation: () => Promise<Value>,
    signal?: AbortSignal,
  ): Promise<Value> => {
    try {
      return await runWithWriter(operation, signal);
    } catch (error) {
      await discardFileInput(command);
      throw error;
    }
  };
  const projectSourceReferenceFor = (selector: ProjectSourceSelector): UsageEngineProjectSourceReference =>
    `project-source:${createHash('sha256').update(projectSourceSelectorKey(selector)).digest('hex')}` as UsageEngineProjectSourceReference;
  /**
   * Resolves the command's source references against the served revision it names: the selectors of
   * the groups that revision was published with, and the sources of its report projects. Returns those
   * groups too, which the replacement compares with the config's (ADR 0116). They are the support's
   * `projectGroupConfigs`, the list the editor shows, captured from the same config as the served
   * local context's. A reference that revision does not know is the same stale read, refused with the
   * same code.
   */
  const resolveReferencedProjectGroups = async (
    command: Parameters<UsageEngineMutationPort['replaceProjectGroupsByReference']>[0],
  ): Promise<{ readonly projectGroups: ProjectGroupConfig[]; readonly readGroups: readonly ProjectGroupConfig[] }> => {
    const served = await Effect.runPromise(
      queryServedReportRevisionSupport({
        dbPath: options.dbPath,
        ...(options.now === undefined ? {} : { now: options.now().getTime() }),
        revision: command.revision,
      }).pipe(
        // A revision past its TTL, or one the store no longer holds, leaves the groups that were read
        // uncheckable: the same stale read, which the view leaves by reading again (ADR 0116).
        Effect.mapError((error) =>
          error.reason === 'revision-expired' || error.reason === 'revision-unavailable' ? projectGroupsStale() : error,
        ),
      ),
    );
    const readGroups = parseProjectGroupConfigs(served.support.projectGroupConfigs ?? []);
    const selectorsByReference = new Map<UsageEngineProjectSourceReference, ProjectSourceSelector>();
    const remember = (selector: ProjectSourceSelector): void => {
      selectorsByReference.set(projectSourceReferenceFor(selector), { ...selector });
    };
    for (const group of readGroups) {
      for (const selector of group.sources) {
        remember(selector);
      }
    }
    for (const group of served.support.projectGroups ?? []) {
      for (const source of group.sources) {
        remember(projectSourceSelectorFor(source));
      }
    }
    const projectGroups = parseProjectGroupConfigs(
      command.projectGroups.map((group) => ({
        id: group.id,
        name: group.name,
        sources: group.sources.map((reference) => {
          const selector = selectorsByReference.get(reference);
          if (!selector) {
            throw projectGroupsStale();
          }
          return { ...selector };
        }),
      })),
    );
    return { projectGroups, readGroups };
  };

  return {
    confirmMerge: async (command, signal) =>
      await runFileMutationWithWriter(
        command,
        async () => {
          throwIfAborted(signal);
          const input = await readMergeInput(command.input);
          try {
            throwIfAborted(signal);
            const confirmed = await runMergeEffect(
              mergeService.confirmManualMergeBundle({
                bytes: input.bytes,
                confirmationToken: command.confirmationToken,
                documentDigest: command.documentDigest,
                text: input.text,
              }),
            );
            return mergeConfirmTrace(confirmed, command.documentDigest);
          } finally {
            await removeMergeInput(input, 'confirm-merge');
          }
        },
        signal,
      ),
    discardFileInput,
    importCursor: async (command, signal) =>
      await runFileMutationWithWriter(
        command,
        async () => {
          if (signal?.aborted) {
            await discardUsageEngineHandoff(command.input, options.inboxDirectory);
            throwIfAborted(signal);
          }
          const staged = await stageCursorUsageExport(command.input, {
            configCwd: options.configCwd,
            inboxDirectory: options.inboxDirectory,
            operatorCwd: options.operatorCwd,
            reportCleanupFailure: () => reportCleanupFailure('cursor-import'),
            ...(signal === undefined ? {} : { signal }),
          });
          throwIfAborted(signal);
          return {
            alreadyImported: staged.alreadyImported,
            artifactName: basename(staged.path),
            kind: 'cursor-import' as const,
          };
        },
        signal,
      ),
    previewMerge: async (command, signal) =>
      await runFileMutationWithWriter(
        command,
        async () => {
          throwIfAborted(signal);
          const input = await readMergeInput(command.input);
          try {
            throwIfAborted(signal);
            const preview = await runMergeEffect(
              mergeService.previewManualMergeBundle({ bytes: input.bytes, text: input.text }),
            );
            throwIfAborted(signal);
            return {
              bundle: {
                generatedAt: preview.generatedAt,
                machineId: preview.machine.id,
                machineLabel: preview.machine.label,
              },
              bytes: preview.bytes,
              confirmationToken: preview.confirmationToken,
              documentDigest: preview.documentDigest,
              kind: 'merge-preview' as const,
              result: {
                deleted: preview.deleted,
                fleetChanged: preview.fleetChanged,
                inserted: preview.inserted,
                reactivated: preview.reactivated,
                superseded: preview.superseded,
                unchanged: preview.unchanged,
                updated: preview.updated,
                warnings: preview.warnings,
              },
              rows: preview.rows,
              warningCount: preview.warningCount,
              warningItems: preview.warningItems,
            };
          } finally {
            await removeMergeInput(input, 'preview-merge');
          }
        },
        signal,
      ),
    replaceProjectAliases: async (command, signal) =>
      await runWithWriter(async () => {
        throwIfAborted(signal);
        await runWithStorage(
          updateAiUsageConfig((config) => ({ ...config, projectAliases: [...command.projectAliases] })),
        );
      }, signal),
    replaceProjectGroups: async (command, signal) =>
      await runWithWriter(async () => {
        throwIfAborted(signal);
        await runWithStorage(
          updateAiUsageConfig((config) => ({ ...config, projectGroups: [...command.projectGroups] })),
        );
      }, signal),
    replaceProjectGroupsByReference: async (command, signal) =>
      await runWithWriter(async () => {
        throwIfAborted(signal);
        const { projectGroups, readGroups } = await resolveReferencedProjectGroups(command);
        throwIfAborted(signal);
        // The comparison runs inside the locked config update, against the config the write replaces;
        // its refusal is carried out of the update through this holder (the delegation config model).
        const refused: { error: UsageEngineCommandError | null } = { error: null };
        try {
          await runWithStorage(
            updateAiUsageConfig((config) => {
              if (!sameProjectGroups(parseProjectGroupConfigs(config.projectGroups ?? []), readGroups)) {
                refused.error = projectGroupsStale();
                throw refused.error;
              }
              return { ...config, projectGroups };
            }),
          );
        } catch (error) {
          if (refused.error !== null) {
            throw refused.error;
          }
          throw error;
        }
      }, signal),
    setCampaignLabelOverride: async (command, signal) =>
      await runWithWriter(async () => {
        throwIfAborted(signal);
        await runWithStorage(
          updateAiUsageConfig((config) => {
            const mutation = { campaignKey: command.campaignKey, label: command.label };
            const campaignLabelOverrides = applyCampaignLabelOverrideMutation(
              config.campaignLabelOverrides ?? [],
              mutation,
            );
            if (campaignLabelOverrides.length === 0) {
              const { campaignLabelOverrides: _campaignLabelOverrides, ...rest } = config;
              return rest;
            }
            return { ...config, campaignLabelOverrides };
          }),
        );
      }, signal),
    setMachineLabel: async (label, signal) =>
      await runWithWriter(async () => {
        throwIfAborted(signal);
        const previousMachine = { ...options.machine };
        const nextMachine = { ...options.machine, label };
        await updateMachineLabel({
          dbPath: options.dbPath,
          machine: nextMachine,
          ...(options.now === undefined ? {} : { updatedAt: options.now() }),
        });
        try {
          await writeMachine(nextMachine);
        } catch (cause) {
          try {
            await updateMachineLabel({
              dbPath: options.dbPath,
              machine: previousMachine,
              ...(options.now === undefined ? {} : { updatedAt: options.now() }),
            });
          } catch (rollbackCause) {
            throw new UsageEngineFatalConsistencyError(
              [cause, rollbackCause],
              'Machine label config write and usage-store rollback both failed.',
            );
          }
          throw cause;
        }
        options.machine.label = label;
        return nextMachine;
      }, signal),
  };
};

export const createLiveUsageEngineRuntime = (options: LiveUsageEngineRuntimeOptions): UsageEngineRuntimeHost => {
  const now = options.now ?? (() => new Date());
  const storage = options.storage ?? createLocalHistoryStorage();
  const writerGate = options.writerGate ?? createUsageEngineWriterGate();
  const eventRuntime = ManagedRuntime.make(options.wideEventSinkLayer);
  const pendingDiagnostics = new Set<Promise<void>>();
  let sharedWideEventLayerPromise: Promise<Layer.Layer<WideEventResourceService | WideEventSink>> | undefined;
  let machine: UsageMachine | undefined;
  let storeInitialized = false;
  let publisher: DurableReportPublisher | undefined;
  let sourceControl: UsageEngineSourceControlPort | undefined;
  let mutation: UsageEngineMutationPort | undefined;

  const runWithStorage = <Value, Error>(effect: Effect.Effect<Value, Error, LocalHistoryStorage>) =>
    Effect.runPromise(effect.pipe(Effect.provideService(LocalHistoryStorage, storage)));
  const sharedWideEventLayer = (): Promise<Layer.Layer<WideEventResourceService | WideEventSink>> => {
    sharedWideEventLayerPromise ??= eventRuntime
      .runPromise(Effect.all([WideEventResourceService, WideEventSink] as const))
      .then(([resource, sink]) =>
        Layer.merge(Layer.succeed(WideEventResourceService, resource), Layer.succeed(WideEventSink, sink)),
      );
    return sharedWideEventLayerPromise;
  };
  const observe = async <Value>(
    boundary: string,
    operation: () => Promise<Value>,
    annotations?: Readonly<Record<string, boolean | number | string | null>>,
    summarize?: (value: Value) => Readonly<Record<string, LogValue>>,
  ): Promise<Value> => {
    const observed = Effect.tryPromise({ catch: (cause) => cause, try: operation });
    const outcome = await eventRuntime.runPromise(
      runBoundaryEffect(
        {
          boundary,
          classify: (exit) => classifyExit(exit, ENGINE_ERROR_POLICY),
          ...(annotations === undefined ? {} : { annotations }),
        },
        summarize === undefined
          ? observed
          : observed.pipe(Effect.tap((value) => annotateWideEvent(summarizeSafely(summarize, value)))),
      ).pipe(
        Effect.match({
          onFailure: (error) => ({ error, ok: false as const }),
          onSuccess: (value) => ({ ok: true as const, value }),
        }),
      ),
    );
    if (!outcome.ok) {
      throw outcome.error;
    }
    return outcome.value;
  };
  const reportCleanupFailure = (operation: 'confirm-merge' | 'cursor-import' | 'preview-merge'): void => {
    const diagnostic: Promise<void> = observe(
      'handoff.cleanup',
      () => Promise.reject(new Error('A committed usage-engine handoff could not be removed.')),
      { operation },
    )
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => pendingDiagnostics.delete(diagnostic));
    pendingDiagnostics.add(diagnostic);
  };
  const requireMachine = (): UsageMachine => {
    if (!machine) {
      throw new Error('Usage engine machine configuration is not initialized.');
    }
    return machine;
  };
  const requirePublisher = (): DurableReportPublisher => {
    publisher ??= createDurableReportPublisher({
      configCwd: options.configCwd,
      dbPath: options.dbPath,
      machine: requireMachine(),
      now,
      reconcileWorkBranches: async (input) => {
        await observe(
          'work.branches',
          () =>
            Effect.runPromise(
              reconcileWorkBranchesFromHome({
                config: input.config,
                dbPath: options.dbPath,
                home: storage.home,
                machineId: requireMachine().id,
                now: input.now,
              }),
            ),
          { phase: 'publication' },
          // The index rebuild reads the Desktop titles again; a row it refuses is written here too.
          ({ desktopTitlesSkipped }) =>
            desktopTitlesSkipped > 0 ? { claudeDesktopTitlesSkipped: desktopTitlesSkipped } : {},
        );
      },
      retainRevisions: async (input) =>
        await observe(
          'retention',
          async () =>
            options.retainRevisions
              ? await options.retainRevisions(input)
              : await Effect.runPromise(retainServedReportRevisions(input)),
          { phase: 'publication' },
          ({ deletedBytes, deletedRevisions, deletedRows, expiredRevisions }) => ({
            deletedBytes,
            deletedRevisions,
            deletedRows,
            expiredRevisions,
          }),
        ),
      storage,
    });
    return publisher;
  };
  const requireMutation = (): UsageEngineMutationPort => {
    mutation ??= createLiveUsageEngineMutationPort({
      configCwd: options.configCwd,
      dbPath: options.dbPath,
      inboxDirectory: options.inboxDirectory,
      machine: requireMachine(),
      now,
      operatorCwd: options.operatorCwd,
      ...(options.readInput === undefined ? {} : { readInput: options.readInput }),
      reportCleanupFailure,
      storage,
      writerGate,
    });
    return mutation;
  };

  const buildSourceControl = async (): Promise<UsageEngineSourceControlPort> => {
    if (sourceControl) {
      return sourceControl;
    }
    // The quota helpers (Claude Agent SDK, OpenCode) run from an empty owner-only directory the engine
    // owns, beside the inbox in the engine state directory; a failure to create it fails the start.
    const quotaHelperDirectory = join(dirname(options.inboxDirectory), 'quota-helpers');
    ensurePrivateDirectory(quotaHelperDirectory);
    const sources = await runWithStorage(
      createScheduledSourceRegistry({
        ...options.sourceOptions,
        ...(options.codexLiveAvailable === undefined ? {} : { codexLiveAvailable: options.codexLiveAvailable }),
        configCwd: options.configCwd,
        dbPath: options.dbPath,
        machine: requireMachine(),
        now,
        quotaHelperDirectory,
      }),
    );
    const policyStore: SourcePolicyStore = {
      load: readAiUsageConfig.pipe(
        Effect.map((config) => config.sourcePolicies ?? {}),
        Effect.provideService(LocalHistoryStorage, storage),
      ),
      setEnabled: (sourceId, enabled) =>
        updateAiUsageConfig((config) => {
          const sourcePolicies = updateSourcePolicyOverrides(config.sourcePolicies, sourceId, enabled);
          if (sourcePolicies === undefined) {
            const { sourcePolicies: _, ...rest } = config;
            return rest;
          }
          return { ...config, sourcePolicies };
        }).pipe(Effect.asVoid, Effect.provideService(LocalHistoryStorage, storage)),
    };
    sourceControl = createTerminalSourceControlPort({
      initialDetection: options.initialSourceDetection ?? 'automatic',
      instanceId: options.instanceId,
      policyStore,
      publication: {
        publish: Effect.tryPromise({
          try: () => requirePublisher().publish(),
          catch: (cause) => cause,
        }),
      },
      sources,
      wideEventSinkLayer: await sharedWideEventLayer(),
      writerGate,
    });
    return sourceControl;
  };

  const sourcePort: UsageEngineSourceControlPort = {
    changes: (signal) => ({
      async *[Symbol.asyncIterator]() {
        const live = await buildSourceControl();
        yield* live.changes(signal);
      },
    }),
    detectAll: async (signal) => await (await buildSourceControl()).detectAll(signal),
    dispose: async () => await sourceControl?.dispose(),
    publish: async (signal) => await (await buildSourceControl()).publish(signal),
    redetectAndRunSource: async (sourceId, signal) =>
      await (await buildSourceControl()).redetectAndRunSource(sourceId, signal),
    runAllEnabled: async (signal) => await (await buildSourceControl()).runAllEnabled(signal),
    runSource: async (sourceId, signal) => await (await buildSourceControl()).runSource(sourceId, signal),
    setSourceEnabled: async (sourceId, enabled, signal) =>
      await (await buildSourceControl()).setSourceEnabled(sourceId, enabled, signal),
    start: async () => await (await buildSourceControl()).start(),
    stopAutonomousCollection: async () => await (await buildSourceControl()).stopAutonomousCollection(),
  };
  const mutationPort: UsageEngineMutationPort = {
    confirmMerge: async (command, signal) => await requireMutation().confirmMerge(command, signal),
    discardFileInput: async (command) => await requireMutation().discardFileInput(command),
    importCursor: async (command, signal) => await requireMutation().importCursor(command, signal),
    previewMerge: async (command, signal) => await requireMutation().previewMerge(command, signal),
    replaceProjectAliases: async (command, signal) => await requireMutation().replaceProjectAliases(command, signal),
    replaceProjectGroups: async (command, signal) => await requireMutation().replaceProjectGroups(command, signal),
    replaceProjectGroupsByReference: async (command, signal) =>
      await requireMutation().replaceProjectGroupsByReference(command, signal),
    setCampaignLabelOverride: async (command, signal) =>
      await requireMutation().setCampaignLabelOverride(command, signal),
    setMachineLabel: async (label, signal) => await requireMutation().setMachineLabel(label, signal),
  };

  const workThreads = createWorkThreadService({
    dbPath: options.dbPath,
    machine: requireMachine,
    now,
    runWithWriter: (operation, signal) => writerGate.run(operation, signal),
  });

  // Delegation (ADR 0077): gated short writes, workers run outside the gate, startup recovery inside
  // the gated `recover`, with the adapters' private files under an engine-owned directory in the
  // engine state directory. It also owns the common review policy every launch passes through.
  const delegation = createDelegationService({
    dbPath: options.dbPath,
    machine: requireMachine,
    now,
    privateRoot: options.delegationPrivateRoot ?? join(dirname(options.inboxDirectory), 'delegation'),
    ...(options.reportReviewAttempt === undefined ? {} : { report: options.reportReviewAttempt }),
    runWithWriter: (operation, signal) => writerGate.run(operation, signal),
    storage,
  });
  // The legacy review launcher (the Work view's command) follows the same discipline and submits
  // every launch to the delegation service's admission before it records or spawns anything.
  const reviewAttempts = createReviewAttemptService({
    admission: delegation.admitReview,
    dbPath: options.dbPath,
    machine: requireMachine,
    now,
    ...(options.reportReviewAttempt === undefined ? {} : { report: options.reportReviewAttempt }),
    runWithWriter: (operation, signal) => writerGate.run(operation, signal),
    storage,
  });
  // On-demand qualification (ADR 0057): reads only; its fresh observation is the source's own run.
  const routingQualification = createRoutingQualificationService({
    dbPath: options.dbPath,
    machine: requireMachine,
    now,
    storage,
  });

  return createUsageEngineRuntime({
    acquireWriterLease: options.acquireWriterLease,
    initialSourceControl: createInitialUsageEngineSourceControlView(options.instanceId, now()),
    initializeStore: async () =>
      await writerGate.run(async () => {
        const initialized = await observe(
          'migration',
          async () => await Effect.runPromise(initializeUsageStore({ dbPath: options.dbPath })),
          { phase: 'startup' },
        );
        storeInitialized = true;
        return initialized;
      }),
    instanceId: options.instanceId,
    mutation: mutationPort,
    now,
    observeCommand: async ({ command, commandId }, operation) =>
      (
        await observe(
          'engine.command',
          async () => await operation(),
          { command, commandId },
          ({ annotations }) => annotations ?? {},
        )
      ).result,
    publishInitialRevision: async () =>
      await writerGate.run(async () => {
        const publication = await observe(
          'publication',
          async () => await requirePublisher().publish(),
          { phase: 'startup' },
          (published) => ({
            changed: published.changed,
            revision: published.revision,
            ...publicationSizeAnnotations(published),
          }),
        );
        return {
          publishedAt: publication.publishedAt,
          revision: parseUsageEnginePublicationRevision(publication.revision),
        };
      }),
    quiesceStore: async () => {
      try {
        // Running reviews and delegation workers are terminated and recorded before the store is
        // quiesced, so no background write can reopen the writer afterwards. Workers start only once
        // config validation set the machine, so a start that failed before has none to stop.
        if (machine) {
          await reviewAttempts.shutdown();
          await delegation.shutdown();
        }
        // Quiescing opens the writer, which migrates: a start whose store initialization failed leaves
        // the store as it found it.
        if (storeInitialized) {
          await writerGate.run(async () => {
            await Effect.runPromise(quiesceUsageStoreForShutdown({ dbPath: options.dbPath }));
          });
        }
      } finally {
        await Promise.all([...pendingDiagnostics]);
        await eventRuntime.dispose();
      }
    },
    delegation,
    reviewAttempts,
    routingQualification,
    workThreads,
    recover: async () =>
      await writerGate.run(async () => {
        await observe(
          'retention',
          async () => {
            const served = await Effect.runPromise(
              retainServedReportRevisions({ dbPath: options.dbPath, now: now().getTime() }),
            );
            const quota = await Effect.runPromise(
              retainProviderQuotaObservations({ dbPath: options.dbPath, now: now().getTime() }),
            );
            // Skill observations share the auxiliary-fact retention discipline:
            // without a caller here they accumulate for the life of the store.
            const skills = await Effect.runPromise(
              retainSkillObservations({ dbPath: options.dbPath, now: now().getTime() }),
            );
            return { quota, served, skills };
          },
          { phase: 'startup' },
          ({ quota, served, skills }) => ({
            quotaObservationsDeleted: quota.deleted,
            servedBytesDeleted: served.deletedBytes,
            servedRevisionsDeleted: served.deletedRevisions,
            servedRowsDeleted: served.deletedRows,
            skillObservationsDeleted: skills.deleted,
          }),
        );
        // A restart holds no pipe to any review or delegation worker the previous engine started:
        // those rows become `lost` (to verify in the harness), never relaunched.
        await reviewAttempts.recoverLost();
        await delegation.recoverLost();
        const gracePeriodMs = options.legacyArtifactGracePeriodMs ?? 5 * 60 * 1000;
        const recoveryTime = now().getTime();
        await repairManagedCursorUsageExportModes(options.configCwd);
        const [legacy, inbox] = await Promise.all([
          scavengeLegacyUsageEngineArtifacts({
            gracePeriodMs,
            now: recoveryTime,
            temporaryRoot: options.temporaryRoot,
          }),
          scavengeUsageEngineInbox({
            gracePeriodMs,
            inboxDirectory: options.inboxDirectory,
            now: recoveryTime,
          }),
        ]);
        options.reportRecovery?.({
          ...legacy,
          deletedInboxBytes: inbox.deletedBytes,
          deletedInboxFiles: inbox.deletedFiles,
          skippedSuspiciousInboxEntries: inbox.skippedSuspicious,
        });
      }),
    sourceControl: sourcePort,
    validateConfig: async () =>
      await writerGate.run(async () => {
        const configuredMachine = await runWithStorage(ensureMachineConfig);
        await runWithStorage(readMergedAiUsageConfigFrom(options.configCwd));
        await Effect.runPromise(
          updateUsageMachineLabel({
            dbPath: options.dbPath,
            machine: configuredMachine,
            updatedAt: now(),
          }),
        );
        machine = configuredMachine;
      }),
  });
};

const sameGenerations = (left: UsageStoreGenerations, right: UsageStoreGenerations): boolean =>
  left.machineFleetGeneration === right.machineFleetGeneration &&
  left.usageStoreGeneration === right.usageStoreGeneration;

export const createDurableReportPublisher = (options: DurableReportPublisherOptions): DurableReportPublisher => {
  const currentTime = options.now ?? (() => new Date());
  const nextRevision = options.revision ?? randomUUID;
  const retainRevisions =
    options.retainRevisions ??
    (async (input: { readonly dbPath: string; readonly now: number }): Promise<RetainServedReportRevisionsResult> =>
      await Effect.runPromise(retainServedReportRevisions(input)));
  const runWithStorage = <Value, Error>(effect: Effect.Effect<Value, Error, LocalHistoryStorage>) =>
    Effect.runPromise(effect.pipe(Effect.provideService(LocalHistoryStorage, options.storage)));
  const validationCache: PublishServedRevisionValidationCache = { revision: null };

  const publish = async () => {
    const publicationTime = currentTime();
    const publishConfig = await runWithStorage(readMergedAiUsageConfigFrom(options.configCwd));
    const publishFingerprint = await Effect.runPromise(
      readStoredReportSourceFingerprint({ config: publishConfig, dbPath: options.dbPath }),
    );
    // Set only when this publication assembled a capture; a renewal reads no Desktop row.
    let claudeDesktopTitlesSkipped = 0;
    const assemble = async ({ generations }: { readonly generations: UsageStoreGenerations }) => {
      const beforeConfig = await runWithStorage(readMergedAiUsageConfigFrom(options.configCwd));
      const before = await Effect.runPromise(
        readStoredReportSourceFingerprint({ config: beforeConfig, dbPath: options.dbPath }),
      );
      if (!sameGenerations(before, generations)) {
        throw new Error('Stored report generations changed before publication assembly.');
      }
      const capture = await Effect.runPromise(
        createStoredReportCapture({
          config: beforeConfig,
          dbPath: options.dbPath,
          generatedAt: publicationTime,
          harness: null,
          includeCursor: true,
          includeFacets: true,
          machine: options.machine,
          options: {
            limit: null,
            minTokens: 1,
            project: null,
            since: null,
            sort: 'date',
          },
        }),
      );
      const afterConfig = await runWithStorage(readMergedAiUsageConfigFrom(options.configCwd));
      const after = await Effect.runPromise(
        readStoredReportSourceFingerprint({ config: afterConfig, dbPath: options.dbPath }),
      );
      if (!(sameGenerations(after, generations) && before.configFingerprint === after.configFingerprint)) {
        throw new Error('Stored report sources changed during publication assembly.');
      }
      claudeDesktopTitlesSkipped = capture.claudeDesktopTitlesSkipped;
      return toStoredReportPublicationCapture(capture, after.configFingerprint);
    };
    // The revision span contains the assemble span; their difference is the store-side work
    // (fingerprints, projection write and validation) inside the publication transaction.
    const result = await Effect.runPromise(
      withPerfSpan(
        'aiUsage.engine.publication.revision',
        publishServedReportRevision({
          assemble: async (input) =>
            await withPerfSpanPromise(
              'aiUsage.engine.publication.assemble',
              async () => await assemble(input),
              (capture) => ({ rows: capture.rows.length }),
            ),
          dbPath: options.dbPath,
          now: publicationTime.getTime(),
          revision: nextRevision(),
          revisionValidationCache: validationCache,
          unchangedConfigFingerprint: publishFingerprint.configFingerprint,
        }),
        (published) => ({ changed: published.changed, renewed: published.renewed }),
      ),
    );
    try {
      await withPerfSpanPromise(
        'aiUsage.engine.publication.retainRevisions',
        async () => await retainRevisions({ dbPath: options.dbPath, now: publicationTime.getTime() }),
      );
    } catch (cause) {
      try {
        options.reportRetentionFailure?.(cause);
      } catch {
        // A diagnostic sink must not turn a committed publication into a failed command.
      }
    }
    if (result.changed && options.reconcileWorkBranches) {
      try {
        const reconcileWorkBranches = options.reconcileWorkBranches;
        await withPerfSpanPromise(
          'aiUsage.engine.publication.reconcileWorkBranches',
          async () => await reconcileWorkBranches({ config: publishConfig, now: publicationTime }),
        );
      } catch {
        // Its own observed boundary records the failure; the publication stays committed.
      }
    }
    return {
      changed: result.changed,
      ...(claudeDesktopTitlesSkipped > 0 ? { claudeDesktopTitlesSkipped } : {}),
      ...(result.previous === null
        ? {}
        : { previousRowCount: result.previous.rowCount, previousRowsBytes: result.previous.rowsBytes }),
      publishedAt: new Date(result.manifest.publishedAt).toISOString(),
      renewed: result.renewed,
      revision: result.manifest.revision,
      rowCount: result.manifest.rowCount,
      rowsBytes: result.manifest.rowsBytes,
    };
  };

  return {
    publish: async () => (options.writerGate ? await options.writerGate.run(publish) : await publish()),
  };
};
