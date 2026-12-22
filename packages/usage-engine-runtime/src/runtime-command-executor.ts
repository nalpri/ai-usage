import type { LogValue } from '@ai-usage/effect-runtime';
import type {
  CollectionSourceId,
  SourceControlEntryView,
  SourceControlView,
} from '@ai-usage/report-core/source-control';
import { providerUsageSourceIds } from '@ai-usage/report-core/source-control';
import {
  type UsageEngineCollectionOutput,
  type UsageEngineCommand,
  type UsageEngineCommandId,
  type UsageEngineCursorImportOutput,
  type UsageEngineDelegationCancelOutput,
  type UsageEngineDelegationConfigOutput,
  type UsageEngineDelegationEvaluationOutput,
  type UsageEngineDelegationQualificationOutput,
  type UsageEngineDelegationStartOutput,
  type UsageEngineMachineOutput,
  type UsageEngineMergePreviewOutput,
  type UsageEnginePublicationOutput,
  type UsageEngineReviewAttemptOutput,
  type UsageEngineReviewAttemptStopOutput,
  type UsageEngineReviewReservationReleaseOutput,
  type UsageEngineRoutingQualificationOutput,
  type UsageEngineWorkThreadOutput,
  usageEngineReportSourceIdsFor,
} from '@ai-usage/usage-engine-control';
import type { UsageEngineMergeConfirmTrace, UsageEngineRuntimeDependencies } from './runtime';
import { UsageEngineSoftSourceError } from './runtime-errors';

export type UsageEngineCommandOutput =
  | UsageEngineCollectionOutput
  | UsageEngineCursorImportOutput
  | UsageEngineDelegationCancelOutput
  | UsageEngineDelegationConfigOutput
  | UsageEngineDelegationEvaluationOutput
  | UsageEngineDelegationQualificationOutput
  | UsageEngineDelegationStartOutput
  | UsageEngineMachineOutput
  | UsageEngineMergePreviewOutput
  | UsageEnginePublicationOutput
  | UsageEngineReviewAttemptOutput
  | UsageEngineReviewReservationReleaseOutput
  | UsageEngineReviewAttemptStopOutput
  | UsageEngineRoutingQualificationOutput
  | UsageEngineWorkThreadOutput
  | undefined;

interface RuntimeCommandExecutorDependencies
  extends Pick<
    UsageEngineRuntimeDependencies,
    'delegation' | 'now' | 'observeCommand' | 'reviewAttempts' | 'routingQualification' | 'workThreads'
  > {
  readonly mutation: Omit<UsageEngineRuntimeDependencies['mutation'], 'discardFileInput'>;
  readonly sourceControl: Pick<
    UsageEngineRuntimeDependencies['sourceControl'],
    'detectAll' | 'publish' | 'redetectAndRunSource' | 'runAllEnabled' | 'runSource' | 'setSourceEnabled'
  >;
}

interface RuntimeCommandExecutorState {
  readonly currentPublicationFor: (
    sourceControl: SourceControlView,
  ) => UsageEnginePublicationOutput['publication'] | null;
  readonly sourceControl: () => SourceControlView;
  readonly withCurrentPublication: (snapshot: SourceControlView) => SourceControlView;
}

type ConfirmMergeCommand = Extract<UsageEngineCommand, { readonly command: 'confirm-merge' }>;

export const createRuntimeCommandExecutor = (
  dependencies: RuntimeCommandExecutorDependencies,
  state: RuntimeCommandExecutorState,
): ((
  command: UsageEngineCommand,
  signal: AbortSignal,
  commandId: UsageEngineCommandId,
) => Promise<UsageEngineCommandOutput>) => {
  const confirmMerge = async (
    command: ConfirmMergeCommand,
    signal: AbortSignal,
  ): Promise<UsageEngineMergeConfirmTrace> => {
    const trace = await dependencies.mutation.confirmMerge(command, signal);
    try {
      await dependencies.sourceControl.publish(signal);
    } catch {
      // The durable merge succeeded. Publication demand remains durable and retries independently.
    }
    return trace;
  };
  const runWithoutObservation = async (
    command: UsageEngineCommand,
    signal: AbortSignal,
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
  ): Promise<UsageEngineCommandOutput> => {
    const runSourceSoftly = async (sourceId: CollectionSourceId): Promise<SourceControlView> => {
      try {
        return state.withCurrentPublication(await dependencies.sourceControl.runSource(sourceId, signal));
      } catch (error) {
        if (signal.aborted) {
          throw error;
        }
        if (error instanceof UsageEngineSoftSourceError && error.sourceId === sourceId) {
          return state.withCurrentPublication(error.snapshot);
        }
        throw error;
      }
    };
    const collectSources = async (sourceIds: readonly CollectionSourceId[]): Promise<UsageEngineCollectionOutput> => {
      const sources: SourceControlEntryView[] = [];
      let finalSnapshot = state.sourceControl();
      for (const sourceId of sourceIds) {
        const snapshot = await runSourceSoftly(sourceId);
        const source = snapshot.sources.find(({ id }) => id === sourceId);
        if (!source) {
          throw new Error(`Source-control snapshot omitted ${sourceId}.`);
        }
        sources.push(source);
        finalSnapshot = snapshot;
      }
      const publication = state.currentPublicationFor(finalSnapshot);
      if (!publication) {
        throw new Error('A fresh collection command completed without a durable publication.');
      }
      return { kind: 'collection', publication, sources };
    };

    switch (command.command) {
      case 'work-thread': {
        if (!dependencies.workThreads) {
          throw new Error('Work threads are not available in this engine composition.');
        }
        return await dependencies.workThreads.execute(command.input, signal);
      }
      case 'detect-all':
        await dependencies.sourceControl.detectAll(signal);
        return;
      case 'collect-fresh-report':
        return await collectSources(usageEngineReportSourceIdsFor(command));
      case 'run-all-enabled':
        await dependencies.sourceControl.runAllEnabled(signal);
        return;
      case 'run-source':
        await dependencies.sourceControl.runSource(command.sourceId, signal);
        return;
      case 'publish': {
        const publication = state.currentPublicationFor(await dependencies.sourceControl.publish(signal));
        if (!publication) {
          throw new Error('A publication command completed without a durable revision.');
        }
        return { kind: 'publication', publication };
      }
      case 'set-source-enabled':
        await dependencies.sourceControl.setSourceEnabled(command.sourceId, command.enabled, signal);
        return;
      case 'replace-project-groups':
        await dependencies.mutation.replaceProjectGroups(command, signal);
        await dependencies.sourceControl.publish(signal);
        return;
      case 'replace-project-groups-by-reference':
        await dependencies.mutation.replaceProjectGroupsByReference(command, signal);
        await dependencies.sourceControl.publish(signal);
        return;
      case 'replace-project-aliases':
        await dependencies.mutation.replaceProjectAliases(command, signal);
        await dependencies.sourceControl.publish(signal);
        return;
      case 'set-machine-label': {
        const machine = await dependencies.mutation.setMachineLabel(command.label, signal);
        await dependencies.sourceControl.publish(signal);
        return { kind: 'machine', machine };
      }
      case 'set-campaign-label-override':
        await dependencies.mutation.setCampaignLabelOverride(command, signal);
        return;
      case 'start-review-attempt': {
        if (!dependencies.reviewAttempts) {
          throw new Error('Review attempts are not available in this engine composition.');
        }
        return await dependencies.reviewAttempts.start(command, signal);
      }
      case 'release-review-reservation': {
        if (!dependencies.reviewAttempts) {
          throw new Error('Review attempts are not available in this engine composition.');
        }
        return await dependencies.reviewAttempts.releaseReservation(command, signal);
      }
      case 'stop-review-attempt': {
        if (!dependencies.reviewAttempts) {
          throw new Error('Review attempts are not available in this engine composition.');
        }
        return await dependencies.reviewAttempts.stop(command, signal);
      }
      case 'qualify-review-routing': {
        if (!dependencies.routingQualification) {
          throw new Error('Routing qualification is not available in this engine composition.');
        }
        // Fresh by construction (ADR 0057): the executors are observed now through their own
        // source, so its policy, run state and store write stay the source's; then the decision.
        const startedAt = (dependencies.now ?? (() => new Date()))().toISOString();
        const snapshot = await runSourceSoftly('executors.capabilities');
        const source = snapshot.sources.find(({ id }) => id === 'executors.capabilities') ?? null;
        return await dependencies.routingQualification.qualify(command, { source, startedAt }, signal);
      }
      case 'qualify-delegation': {
        if (!dependencies.delegation) {
          throw new Error('Delegation is not available in this engine composition.');
        }
        // Same discipline as the routing qualification (ADR 0077): the executors are observed now
        // through their own source before the decision reads the store.
        const startedAt = (dependencies.now ?? (() => new Date()))().toISOString();
        const snapshot = await runSourceSoftly('executors.capabilities');
        const source = snapshot.sources.find(({ id }) => id === 'executors.capabilities') ?? null;
        return await dependencies.delegation.qualify(command, { source, startedAt }, signal);
      }
      case 'start-delegation':
        if (!dependencies.delegation) {
          throw new Error('Delegation is not available in this engine composition.');
        }
        return await dependencies.delegation.start(command, signal);
      case 'cancel-delegation':
        if (!dependencies.delegation) {
          throw new Error('Delegation is not available in this engine composition.');
        }
        return await dependencies.delegation.cancel(command, signal);
      case 'record-delegation-evaluation':
        if (!dependencies.delegation) {
          throw new Error('Delegation is not available in this engine composition.');
        }
        return await dependencies.delegation.recordEvaluation(command, signal);
      case 'update-delegation-config':
        if (!dependencies.delegation) {
          throw new Error('Delegation is not available in this engine composition.');
        }
        return await dependencies.delegation.updateConfig(command, signal);
      case 'collect-fresh-quota':
        return await collectSources([...providerUsageSourceIds]);
      case 'import-cursor': {
        const output = await dependencies.mutation.importCursor(command, signal);
        try {
          await dependencies.sourceControl.redetectAndRunSource('cursor.sessions', signal);
        } catch (error) {
          if (signal.aborted) {
            throw error;
          }
        }
        return output;
      }
      case 'preview-merge':
        return await dependencies.mutation.previewMerge(command, signal);
      case 'confirm-merge':
        await confirmMerge(command, signal);
        return;
      default: {
        const unsupportedCommand: never = command;
        throw new Error(`Unsupported usage engine command: ${JSON.stringify(unsupportedCommand)}`);
      }
    }
  };

  // The command output crossing the control plane is unchanged (ADR 0009); a confirmed merge's
  // trace goes to the command's wide event only.
  const runWithAnnotations = async (
    command: UsageEngineCommand,
    signal: AbortSignal,
  ): Promise<{
    readonly annotations?: Readonly<Record<string, LogValue>>;
    readonly result: UsageEngineCommandOutput;
  }> =>
    command.command === 'confirm-merge'
      ? { annotations: await confirmMerge(command, signal), result: undefined }
      : { result: await runWithoutObservation(command, signal) };

  return async (command, signal, commandId) =>
    dependencies.observeCommand
      ? await dependencies.observeCommand(
          { command: command.command, commandId },
          async () => await runWithAnnotations(command, signal),
        )
      : await runWithoutObservation(command, signal);
};
