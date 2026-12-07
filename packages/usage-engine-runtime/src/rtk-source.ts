import { withPerfSpan } from '@ai-usage/local-collectors/perf';
import { matchRtkSavingsWindows, type RtkRowWindow, rtkRowWindow } from '@ai-usage/local-collectors/rtk-enrichment';
import {
  LocalHistoryStorage,
  type LocalHistoryStorage as LocalHistoryStorageService,
} from '@ai-usage/local-machine/local-history';
import type { UsageMachine } from '@ai-usage/report-core/snapshot';
import type { SourceDetectionResult } from '@ai-usage/report-core/source-control';
import { queryEnrichableUsageRowChanges, upsertRtkSavingsContributions } from '@ai-usage/usage-store/writer';
import { Effect } from 'effect';
import {
  abortIfRequested,
  collectionSource,
  reportProgress,
  type ScheduledSource,
  sourceFailure,
  sourceUnavailableResult,
} from './collection-source';
import { sanitizeSourceWarnings } from './source-warnings';

/** What the RTK source keeps of a stored row: the window the match reads, under its content hash. */
interface RtkKnownRow {
  readonly contentHash: string;
  /** False for a stored row that no longer validates; it is never a candidate. */
  readonly valid: boolean;
  readonly window: RtkRowWindow | null;
}

export const createRtkSource = (input: {
  dbPath: string;
  detect: Effect.Effect<SourceDetectionResult>;
  machine: UsageMachine;
  storage: LocalHistoryStorageService;
}): ScheduledSource => {
  // The match needs every active row's window on each run, but a window only changes with its
  // row. Keeping them by content hash means a run reads and validates the stored JSON of the rows
  // that changed since the previous run, not of the whole history.
  let known = new Map<string, RtkKnownRow>();
  return collectionSource({
    dbPath: input.dbPath,
    detect: input.detect,
    id: 'rtk.savings',
    servedProjection: 'when-moved',
    run: (context) =>
      // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
      Effect.gen(function* () {
        yield* reportProgress(context, { phase: 'reading' });
        const availability = yield* input.detect;
        if (availability.availability !== 'detected') {
          return sourceUnavailableResult();
        }
        const changes = yield* withPerfSpan(
          'aiUsage.engine.rtk.savings.queryEnrichableUsageRows',
          queryEnrichableUsageRowChanges({
            dbPath: input.dbPath,
            knownContentHashes: new Map([...known].map(([rowKey, row]) => [rowKey, row.contentHash])),
            originMachineIds: [input.machine.id],
            sourceAuthorities: ['local-observed'],
          }),
          (result) => ({
            read: result.entries.filter((entry) => entry.state !== 'known').length,
            rows: result.entries.length,
          }),
        ).pipe(Effect.mapError((cause) => sourceFailure('rtk.savings', cause)));
        const next = new Map<string, RtkKnownRow>();
        const rowKeys: string[] = [];
        const windows: (RtkRowWindow | null)[] = [];
        for (const entry of changes.entries) {
          let row: RtkKnownRow | undefined;
          if (entry.state === 'known') {
            row = known.get(entry.rowKey);
          } else if (entry.state === 'invalid') {
            row = { contentHash: entry.contentHash, valid: false, window: null };
          } else {
            row = {
              contentHash: entry.contentHash,
              valid: true,
              window: rtkRowWindow({
                date: entry.row.date,
                endDate: entry.row.endDate,
                ...(entry.row.source?.sourcePath ? { projectPath: entry.row.source.sourcePath } : {}),
              }),
            };
          }
          if (row === undefined) {
            continue;
          }
          next.set(entry.rowKey, row);
          if (row.valid) {
            rowKeys.push(entry.rowKey);
            windows.push(row.window);
          }
        }
        known = next;
        yield* reportProgress(context, {
          completed: rowKeys.length,
          phase: 'normalizing',
          total: rowKeys.length,
        });
        const enriched = yield* withPerfSpan('aiUsage.enrich.rtk', matchRtkSavingsWindows(windows), (result) => ({
          matchedRows: result.totals.size,
          rows: windows.length,
          warnings: result.warnings.length,
        })).pipe(Effect.provideService(LocalHistoryStorage, input.storage));
        yield* abortIfRequested(context.signal);
        yield* reportProgress(context, {
          completed: 0,
          phase: 'importing',
          total: rowKeys.length,
        });
        const contributions = rowKeys.flatMap((rowKey, index) => {
          const total = enriched.totals.get(index);
          return total && total.saved > 0
            ? [
                {
                  contribution: {
                    rtkCommandCount: total.commands,
                    rtkInputTokens: total.input,
                    rtkOutputTokens: total.output,
                    rtkSavedTokens: total.saved,
                  },
                  rowKey,
                },
              ]
            : [];
        });
        const imported = yield* withPerfSpan(
          'aiUsage.engine.rtk.savings.upsertContributions',
          upsertRtkSavingsContributions({ contributions, dbPath: input.dbPath }),
          (result) => ({
            contributions: contributions.length,
            inserted: result.inserted,
            unchanged: result.unchanged,
            updated: result.updated,
          }),
        ).pipe(Effect.mapError((cause) => sourceFailure('rtk.savings', cause)));
        return {
          inputCount: rowKeys.length,
          outputCount: imported.inserted + imported.updated + imported.unchanged,
          warnings: sanitizeSourceWarnings('RTK savings', enriched.warnings),
        };
      }),
  });
};
