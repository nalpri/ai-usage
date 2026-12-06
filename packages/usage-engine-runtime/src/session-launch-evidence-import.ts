import { withPerfSpan } from '@ai-usage/local-collectors/perf';
import type { HarnessKey } from '@ai-usage/report-core/harness-metadata';
import type { SessionLaunchEvidence } from '@ai-usage/report-core/session-lineage';
import {
  importSessionLaunchEvidence,
  MAX_SESSION_LAUNCH_EVIDENCE_BATCH,
  type UsageStoreError,
} from '@ai-usage/usage-store/writer';
import { Effect } from 'effect';
import type { SanitizableSourceWarning } from './source-warnings';

export interface SessionLaunchEvidenceImportInput {
  readonly dbPath: string;
  readonly harnessKey: HarnessKey;
  /** What the pass collected; undefined when the harness produces no launch evidence. */
  readonly launchEvidence: readonly SessionLaunchEvidence[] | undefined;
  readonly machineId: string;
  readonly observedAt: string;
  readonly signal?: AbortSignal;
  /** The session source, for the span name. */
  readonly sourceId: string;
}

export interface SessionLaunchEvidenceImportOutcome {
  readonly inserted: number;
  readonly rejected: number;
  readonly unchanged: number;
  readonly updated: number;
  /** One counted warning when the store refused evidence: the refusal stays visible, never silent. */
  readonly warnings: readonly SanitizableSourceWarning[];
}

/**
 * Store the launch evidence a session-source pass collected, in bounded transactions (ADR 0111). Launch
 * edges are not report data: the outcome must never feed the source's `changed` result, so importing
 * them never publishes a revision.
 */
export const importCollectedSessionLaunchEvidence = (
  input: SessionLaunchEvidenceImportInput,
): Effect.Effect<SessionLaunchEvidenceImportOutcome, UsageStoreError> =>
  Effect.gen(function* () {
    const totals = { inserted: 0, rejected: 0, unchanged: 0, updated: 0 };
    const evidence = input.launchEvidence ?? [];
    for (let offset = 0; offset < evidence.length; offset += MAX_SESSION_LAUNCH_EVIDENCE_BATCH) {
      if (input.signal?.aborted) {
        return yield* Effect.interrupt;
      }
      const batch = evidence.slice(offset, offset + MAX_SESSION_LAUNCH_EVIDENCE_BATCH);
      const result = yield* withPerfSpan(
        `aiUsage.engine.${input.sourceId}.importSessionLaunchEvidence`,
        importSessionLaunchEvidence({
          dbPath: input.dbPath,
          evidence: batch,
          harnessKey: input.harnessKey,
          machineId: input.machineId,
          observedAt: input.observedAt,
        }),
        (imported) => ({ sessions: batch.length, ...imported }),
      );
      totals.inserted += result.inserted;
      totals.rejected += result.rejected;
      totals.unchanged += result.unchanged;
      totals.updated += result.updated;
    }
    return {
      ...totals,
      warnings:
        totals.rejected > 0 ? [{ operation: 'launchEvidence.storeRefused', rejectedRecords: totals.rejected }] : [],
    };
  });
