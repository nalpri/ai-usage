import { type BoundaryClassification, classifyExit, type LogValue } from '@ai-usage/effect-runtime';
import { sanitizeSourceWarningCodes, sourceControlBounds } from '@ai-usage/report-core/source-control';
import { Exit } from 'effect';
import { ENGINE_ERROR_POLICY } from './runtime-errors';
import { outcomeAfterRun, type SourceExecutionCompletion } from './source-control-state';

/**
 * How a source run and a queued job appear on their wide-event boundaries: the
 * run's outcome classification and annotations, and the bounded queue delay.
 * A separate module because `source-control-state.ts` holds pure state
 * transitions and `source-control-requests.ts` request bookkeeping, neither of
 * which this is, and `source-control.ts` would pass the file-size cap.
 */

export const sourceRunAnnotations = (
  completion: SourceExecutionCompletion,
  changed: boolean,
  servedProjectionChanged: boolean,
): Readonly<Record<string, LogValue>> => {
  const result = completion._tag === 'success' ? completion.result : undefined;
  const domainOutcome = outcomeAfterRun(completion, result?.unavailable, result?.warnings.length ?? 0);
  const warningCodes = sanitizeSourceWarningCodes(result?.warnings ?? []);
  return {
    changed,
    domainOutcome,
    servedProjectionChanged,
    ...(completion._tag === 'success' && completion.result.unavailable
      ? { unavailableCode: completion.result.unavailable.code }
      : {}),
    ...(completion._tag === 'success'
      ? {
          inputCount: completion.result.inputCount,
          outputCount: completion.result.outputCount,
          warningsCount: completion.result.warnings.length,
          ...(warningCodes.length === 0 ? {} : { warningCodes }),
        }
      : { failureKind: completion.failureKind }),
  };
};

export const boundedQueueDelayMs = (queuedAt: number, startedAt: number): number => {
  const elapsed = startedAt - queuedAt;
  return Number.isSafeInteger(elapsed) && elapsed >= 0 ? Math.min(elapsed, sourceControlBounds.maxQueueDelayMs) : 0;
};

export const classifySourceRunOutcome = (exit: Exit.Exit<SourceExecutionCompletion, never>): BoundaryClassification => {
  if (Exit.isFailure(exit)) {
    return classifyExit(exit, ENGINE_ERROR_POLICY);
  }
  const completion = exit.value;
  if (completion._tag === 'timed-out') {
    return { outcome: 'timed-out', annotations: { failureKind: completion.failureKind } };
  }
  if (completion._tag === 'failed') {
    return { outcome: 'failure', error: completion.cause, annotations: { failureKind: completion.failureKind } };
  }
  const { unavailable, warnings } = completion.result;
  return { outcome: unavailable || warnings.length > 0 ? 'degraded' : 'success' };
};
