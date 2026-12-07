import { collectClaudeDesktopSessions } from '@ai-usage/local-collectors/claude-desktop-sessions';
import {
  LocalHistoryStorage,
  type LocalHistoryStorage as LocalHistoryStorageService,
} from '@ai-usage/local-machine/local-history';
import type { UsageMachine } from '@ai-usage/report-core/snapshot';
import type { SourceDetectionResult } from '@ai-usage/report-core/source-control';
import { importClaudeDesktopSessions } from '@ai-usage/usage-store/writer';
import { Effect } from 'effect';
import {
  abortIfRequested,
  collectionSource,
  reportProgress,
  type ScheduledSource,
  sourceFailure,
  sourceUnavailableResult,
} from './collection-source';
import { type DesktopWakeLedger, decideDesktopWake } from './desktop-work-fact-wake';
import { type SanitizableSourceWarning, sanitizeSourceWarnings } from './source-warnings';

/**
 * Claude Desktop's session registry (ADR 0050). The rows land in their own tables, outside the
 * served revision: this family's store never advances the generation for them, so nearly every run
 * reports no change (a publication per Desktop turn would re-assemble the report for no reader). The
 * one exception (ADR 0050, amended 2026-12-06): the report names id-titled Claude Sessions with their
 * Desktop title, so an import that changed the title some CLI session resolves to advances the
 * generation, and the run reports `changed: true`. Consumers of the rest of this family poll the
 * table on their own cadence (the Work view's collection-SWR policy).
 */
export const createClaudeDesktopSessionSource = (input: {
  dbPath: string;
  desktopWake: DesktopWakeLedger;
  detect: Effect.Effect<SourceDetectionResult>;
  machine: UsageMachine;
  now: () => Date;
  storage: LocalHistoryStorageService;
}): ScheduledSource =>
  collectionSource({
    dbPath: input.dbPath,
    detect: input.detect,
    id: 'claude.desktop-sessions',
    servedProjection: 'when-moved',
    run: (context) =>
      Effect.gen(function* () {
        // One sweep identity is shared by its observations and completeness record. A failed
        // detection/read/cancel must not leave an older successful sweep looking current.
        const collectedAt = input.now();
        yield* importClaudeDesktopSessions({
          collectedAt,
          dbPath: input.dbPath,
          machineId: input.machine.id,
          observations: [],
          completeness: { filesSeen: 0, filesParsed: 0, rejected: 0, unsupported: 0, truncated: true },
        }).pipe(Effect.mapError((cause) => sourceFailure('claude.desktop-sessions', cause)));
        yield* reportProgress(context, { phase: 'reading' });
        const availability = yield* input.detect;
        if (availability.availability !== 'detected') {
          return sourceUnavailableResult();
        }
        const collection = yield* collectClaudeDesktopSessions({
          machineId: input.machine.id,
          now: () => collectedAt,
        }).pipe(
          Effect.provideService(LocalHistoryStorage, input.storage),
          Effect.mapError((cause) => sourceFailure('claude.desktop-sessions', cause)),
        );
        yield* reportProgress(context, {
          completed: collection.observations.length,
          phase: 'normalizing',
          total: collection.observations.length,
        });
        yield* abortIfRequested(context.signal);
        yield* reportProgress(context, {
          completed: 0,
          phase: 'importing',
          total: collection.observations.length,
        });
        const imported = yield* importClaudeDesktopSessions({
          collectedAt,
          completeness: collection.completeness,
          dbPath: input.dbPath,
          machineId: input.machine.id,
          observations: collection.observations,
        }).pipe(Effect.mapError((cause) => sourceFailure('claude.desktop-sessions', cause)));
        // A candidate the store refused is a collector defect; it surfaces as a warning count rather
        // than disappearing between the sweep and the table.
        const storeWarnings: SanitizableSourceWarning[] =
          imported.skipped > 0
            ? [{ operation: 'claudeDesktopSessions.storeRefused', rejectedRecords: imported.skipped }]
            : [];
        // Changed rows can name a checkout, pull request, declaration or Jira key a fact producer has not
        // consumed: ask that producer to wake rather than wait for its cadence. A change naming nothing new (turn
        // count, activity time, turn summary) wakes none; no producer wakes anything, so this never chains.
        const { wake, warnings } = yield* decideDesktopWake({
          ...input,
          changedRows: imported.inserted + imported.updated,
          now: collectedAt,
        });
        return {
          inputCount: collection.completeness.filesSeen,
          outputCount: imported.inserted + imported.updated + imported.unchanged,
          ...(wake.length > 0 ? { wake } : {}),
          warnings: sanitizeSourceWarnings('Claude Desktop sessions', [
            ...warnings,
            ...collection.warnings,
            ...storeWarnings,
          ]),
        };
      }),
  });
