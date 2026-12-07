import { observeExecutors } from '@ai-usage/local-collectors/executor-observations';
import type { UsageMachine } from '@ai-usage/report-core/snapshot';
import { type SourceDetectionResult, sourceControlBounds } from '@ai-usage/report-core/source-control';
import { importExecutorObservations } from '@ai-usage/usage-store/writer';
import { Effect } from 'effect';
import {
  abortIfRequested,
  collectionSource,
  reportProgress,
  type ScheduledSource,
  type SourceAdapterOptions,
  sourceFailure,
  sourceUnavailableResult,
} from './collection-source';

export const createExecutorCapabilitiesSource = (input: {
  dbPath: string;
  detect: Effect.Effect<SourceDetectionResult>;
  machine: UsageMachine;
  now: () => Date;
  observation: SourceAdapterOptions['executorObservation'];
}): ScheduledSource =>
  collectionSource({
    dbPath: input.dbPath,
    detect: input.detect,
    id: 'executors.capabilities',
    servedProjection: 'when-moved',
    run: (context) =>
      Effect.gen(function* () {
        yield* reportProgress(context, { phase: 'reading' });
        const availability = yield* input.detect;
        if (availability.availability !== 'detected') {
          return sourceUnavailableResult();
        }
        const observations = yield* Effect.tryPromise({
          catch: (cause) => sourceFailure('executors.capabilities', cause),
          try: () =>
            observeExecutors({
              machineId: input.machine.id,
              now: input.now,
              ...(input.observation?.run === undefined ? {} : { run: input.observation.run }),
              ...(input.observation?.which === undefined ? {} : { which: input.observation.which }),
            }),
        });
        yield* abortIfRequested(context.signal);
        yield* reportProgress(context, { completed: 0, phase: 'importing', total: observations.length });
        const imported = yield* importExecutorObservations({ dbPath: input.dbPath, observations }).pipe(
          Effect.mapError((cause) => sourceFailure('executors.capabilities', cause)),
        );
        // Observations qualify review routing; they are not report data: this family's store never
        // advances the generation, so a new row never asks for a served-revision publication. An absent
        // binary is an observed fact, not a warning; only a probe that could not conclude (timeout,
        // unreadable output) is worth surfacing.
        return {
          inputCount: observations.length,
          outputCount: imported.inserted,
          warnings: observations
            .filter((observation) => observation.outcome === 'timeout' || observation.outcome === 'invalid')
            .map((observation) => ({
              code: `executor-${observation.harness}-${observation.outcome}`,
              message: `${observation.harness}: ${observation.authEvidence}`.slice(
                0,
                sourceControlBounds.maxMessageLength,
              ),
            })),
        };
      }),
  });
