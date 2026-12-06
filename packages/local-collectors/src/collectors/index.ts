import {
  type LocalHistoryError,
  type LocalHistoryWarning,
  localHistoryWarningFromError,
} from '@ai-usage/local-machine/errors';
import type { LocalHistoryStorage as LocalHistoryStorageService } from '@ai-usage/local-machine/local-history';
import type { CodexWorkObservation } from '@ai-usage/report-core/codex-work-observation';
import {
  HARNESS_METADATA,
  type HarnessKey,
  type HarnessMetadata,
  harnessKeys,
} from '@ai-usage/report-core/harness-metadata';
import type { SessionLaunchEvidence } from '@ai-usage/report-core/session-lineage';
import {
  type SkillObservability,
  type SkillObservation,
  type SkillObservationCollectionCompleteness,
  skillObservabilityFor,
} from '@ai-usage/report-core/skill-observation';
import type { HeldSourceTurns, Row } from '@ai-usage/report-core/types';
import { Effect } from 'effect';
import { withPerfSpan } from '../perf';
import {
  type CollectorRow,
  enrichCollectorRowsWithRtkSavingsResult,
  stripCollectorMetadata,
  stripProjectPath,
} from '../rtk-enrichment';
import { collectClaude, collectClaudeResult, collectClaudeRetentionWarnings } from './claude';
import { collectCodex, collectCodexResult, createCodexIncrementalCollector } from './codex';
import { collectCursor, collectCursorResult } from './cursor';
import type { CursorCsvOptions } from './cursor-csv';
import { collectOpenCode, collectOpenCodeResult } from './opencode';

export { collectClaudeRetentionWarnings } from './claude';

export interface HarnessAdapterCollection {
  /**
   * The dated launches and messages each parsed parent session declared, one entry per session the pass
   * read (ADR 0111). Only Claude produces it today. Not report data: the engine stores it beside the rows,
   * never deletes an edge a later pass no longer shows, and never counts it as a change. Absent means none.
   */
  launchEvidence?: SessionLaunchEvidence[];
  observationCompleteness?: SkillObservationCollectionCompleteness;
  /**
   * Only an incremental collector sets this, and only on a pass that was not asked to be complete:
   * `observations` then lists those of the inputs read this pass, the others having been returned
   * by an earlier pass. Rows, work observations and retirements are never partial.
   */
  observationScope?: 'changed';
  observations?: SkillObservation[];
  /**
   * Source session ids this pass POSITIVELY OBSERVED in the source and deliberately classifies as
   * "not a usage row of this harness" (counted under another harness, an import of another tool's
   * session). Never an id that is merely absent, unreadable or transiently filtered: the store
   * retires only what is listed here, so absence never erases history (ADR 0089). Absent means none.
   */
  retiredSourceSessionIds?: readonly string[];
  rows: CollectorRow[];
  /**
   * Every source turn this pass read, grouped by the emitted row that holds it (ADR 0100): each turn
   * appears in exactly one holder, and a holder holds at least one turn. Set only when the source turns
   * were read and reconciled in full (Cursor: the export read succeeded and the database was absent or
   * read without failure). Absent means "record nothing, supersede nothing".
   */
  sourceTurns?: HeldSourceTurns<CollectorRow>;
  /**
   * Sessionless rows an earlier pass may have stored, rebuilt exactly from turns read in THIS pass,
   * each paired with the emitted row that now holds those turns. The store supersedes a stored row
   * only when its key and content equal `row` (ADR 0098). Absent means "supersede nothing".
   */
  supersededSessionlessRows?: readonly { readonly row: CollectorRow; readonly supersededBy: CollectorRow }[];
  warnings: LocalHistoryWarning[];
  workObservations?: CodexWorkObservation[];
}

export type IncrementalHarnessCollector = (request: {
  /**
   * True when the caller did not durably record everything the previous pass returned (its first
   * pass, or one after a failed or interrupted import): nothing may be left out as already returned.
   */
  readonly complete: boolean;
}) => Effect.Effect<HarnessAdapterCollection, LocalHistoryError, LocalHistoryStorageService>;

export interface HarnessAdapter {
  collect: Effect.Effect<CollectorRow[], LocalHistoryError, LocalHistoryStorageService>;
  collectResult?: Effect.Effect<HarnessAdapterCollection, LocalHistoryError, LocalHistoryStorageService>;
  /**
   * For a caller that collects repeatedly in one process: a collector that keeps state between
   * passes so a pass costs what changed. Each call returns a collector with its own state. A
   * harness without one is collected through `collectResult` on every pass.
   */
  createIncrementalCollector?: () => IncrementalHarnessCollector;
  metadata: HarnessMetadata;
}

export type HarnessCollectionStatus = 'ok' | 'warning' | 'failed';

export interface HarnessCollectionResult {
  durationMs: number;
  harness: HarnessKey;
  label: string;
  /**
   * Whether this harness can report skill observations at all. Read this
   * before reading `observations`: an empty list means "none observed" only
   * when this says `observable`. For a `not-observable` harness the list is
   * empty by construction and must never be rendered as a zero (ADR 0022).
   */
  observability: SkillObservability;
  /** Null when the harness cannot observe or the sweep itself failed. */
  observationCompleteness: SkillObservationCollectionCompleteness | null;
  /** Empty whenever `observability` is `not-observable`. */
  observations: SkillObservation[];
  /** Explicitly declared retirements; see `HarnessAdapterCollection`. Empty on failure or when none. */
  retiredSourceSessionIds: readonly string[];
  rows: Row[];
  status: HarnessCollectionStatus;
  warnings: LocalHistoryWarning[];
}

export interface SelectedHarnessCollectionResult {
  durationMs: number;
  harnesses: HarnessCollectionResult[];
  /** Flattened across observable harnesses only; see each harness's observability. */
  observations: SkillObservation[];
  rows: Row[];
  warnings: LocalHistoryWarning[];
}

export interface HarnessSelection {
  cursorCsv?: Partial<CursorCsvOptions> & { maxSessionSpanMs?: number; reconcileWindowMs?: number };
  harness: HarnessKey | null;
  includeCursor: boolean;
  keepSource?: boolean;
}

export const HARNESS_ADAPTERS: Record<HarnessKey, HarnessAdapter> = {
  claude: { metadata: HARNESS_METADATA.claude, collect: collectClaude, collectResult: collectClaudeResult },
  codex: {
    metadata: HARNESS_METADATA.codex,
    collect: collectCodex,
    collectResult: collectCodexResult,
    createIncrementalCollector: createCodexIncrementalCollector,
  },
  opencode: { metadata: HARNESS_METADATA.opencode, collect: collectOpenCode, collectResult: collectOpenCodeResult },
  cursor: { metadata: HARNESS_METADATA.cursor, collect: collectCursor, collectResult: collectCursorResult() },
};

const hasCursorCsvInput = (cursorCsv: HarnessSelection['cursorCsv']) =>
  Boolean(cursorCsv?.usageExportPaths?.length || cursorCsv?.usageExportDir);

export const selectedHarnessAdapters = (selection: HarnessSelection) => {
  const keys = selection.harness ? [selection.harness] : harnessKeys;
  return keys
    .filter((key) => selection.includeCursor || key !== 'cursor')
    .map((key): HarnessAdapter => {
      if (key === 'cursor' && hasCursorCsvInput(selection.cursorCsv)) {
        return {
          metadata: HARNESS_METADATA.cursor,
          collect: collectCursor,
          collectResult: collectCursorResult(selection.cursorCsv),
        };
      }
      return HARNESS_ADAPTERS[key];
    });
};

type HarnessAdapterOutcome =
  | {
      _tag: 'success';
      observationCompleteness?: SkillObservationCollectionCompleteness;
      observations: SkillObservation[];
      retiredSourceSessionIds: readonly string[];
      rows: CollectorRow[];
      warnings: LocalHistoryWarning[];
    }
  | { _tag: 'failure'; error: LocalHistoryError };

const collectAdapter = (
  adapter: HarnessAdapter,
): Effect.Effect<HarnessAdapterOutcome, never, LocalHistoryStorageService> => {
  const collection: Effect.Effect<HarnessAdapterCollection, LocalHistoryError, LocalHistoryStorageService> =
    adapter.collectResult ??
    adapter.collect.pipe(Effect.map((rows): HarnessAdapterCollection => ({ observations: [], rows, warnings: [] })));
  return collection.pipe(
    Effect.match({
      onFailure: (error) => ({ _tag: 'failure' as const, error }),
      onSuccess: (result) => ({
        _tag: 'success' as const,
        ...(result.observationCompleteness === undefined
          ? {}
          : { observationCompleteness: result.observationCompleteness }),
        observations: result.observations ?? [],
        retiredSourceSessionIds: result.retiredSourceSessionIds ?? [],
        rows: result.rows,
        warnings: result.warnings,
      }),
    }),
  );
};

interface RawHarnessCollectionResult extends Omit<HarnessCollectionResult, 'rows'> {
  rows: CollectorRow[];
}

const collectHarnessResult = (
  adapter: HarnessAdapter,
): Effect.Effect<RawHarnessCollectionResult, never, LocalHistoryStorageService> =>
  withPerfSpan(
    `aiUsage.collect.${adapter.metadata.key}`,
    Effect.gen(function* () {
      const startedAt = Date.now();
      const outcome = yield* collectAdapter(adapter);
      const durationMs = Date.now() - startedAt;
      const harness = adapter.metadata.key;
      // Derived from the harness, not from what was collected: a failed sweep
      // of an observable harness is still an observable harness.
      const observability = skillObservabilityFor(harness);
      if (outcome._tag === 'failure') {
        return {
          harness,
          label: adapter.metadata.label,
          observability,
          observationCompleteness: null,
          observations: [],
          retiredSourceSessionIds: [],
          rows: [],
          warnings: [
            localHistoryWarningFromError(outcome.error, {
              harness,
              message: `Failed to collect ${adapter.metadata.label} local history`,
            }),
          ],
          durationMs,
          status: 'failed',
        };
      }
      return {
        harness,
        label: adapter.metadata.label,
        observability,
        observationCompleteness: observability === 'observable' ? (outcome.observationCompleteness ?? null) : null,
        // A harness that cannot observe contributes nothing even if an adapter
        // somehow handed something back, so the two fields can never disagree.
        observations: observability === 'observable' ? outcome.observations : [],
        retiredSourceSessionIds: outcome.retiredSourceSessionIds,
        rows: outcome.rows,
        warnings: outcome.warnings,
        durationMs,
        status: outcome.warnings.length ? 'warning' : 'ok',
      };
    }),
    (result) => ({
      observability: result.observability,
      observations: result.observations.length,
      retiredSourceSessionIds: result.retiredSourceSessionIds.length,
      rows: result.rows.length,
      status: result.status,
      warnings: result.warnings.length,
    }),
  );

export const collectSelectedHarnessResults = (selection: HarnessSelection) =>
  withPerfSpan(
    'aiUsage.collect.selectedHarnesses',
    Effect.gen(function* () {
      const startedAt = Date.now();
      const harnessResults = yield* Effect.all(selectedHarnessAdapters(selection).map(collectHarnessResult), {
        concurrency: 1,
      });
      const harnessExtraWarnings = new Map<HarnessKey, LocalHistoryWarning[]>();
      const globalWarnings: LocalHistoryWarning[] = [];
      const addHarnessWarning = (harness: HarnessKey, warning: LocalHistoryWarning) => {
        const warnings = harnessExtraWarnings.getOrInsertComputed(harness, () => []);
        warnings.push(warning);
      };

      if (!selection.harness || selection.harness === 'claude') {
        for (const warning of yield* collectClaudeRetentionWarnings) {
          addHarnessWarning('claude', warning);
        }
      }

      let rows = harnessResults.flatMap((result) => result.rows);

      const enriched = yield* enrichCollectorRowsWithRtkSavingsResult(rows);
      rows = enriched.rows;
      globalWarnings.push(...enriched.warnings);

      const publicRows = rows.map(selection.keepSource ? stripProjectPath : stripCollectorMetadata);
      const publicHarnesses = harnessResults.map((result): HarnessCollectionResult => {
        const warnings = [...result.warnings, ...(harnessExtraWarnings.get(result.harness) ?? [])];
        return {
          ...result,
          rows: publicRows.filter((row) => row.harness === result.label),
          warnings,
          status: collectorStatus(result.status, warnings.length),
        };
      });
      return {
        rows: publicRows,
        harnesses: publicHarnesses,
        // Flattened for the writer, and still carried per harness above so a
        // consumer can tell "observed nothing" from "cannot observe".
        observations: publicHarnesses.flatMap((result) => result.observations),
        warnings: [...publicHarnesses.flatMap((result) => result.warnings), ...globalWarnings],
        durationMs: Date.now() - startedAt,
      };
    }),
    (result) => ({
      harnesses: result.harnesses.length,
      observations: result.observations.length,
      rows: result.rows.length,
      warnings: result.warnings.length,
    }),
  );

const collectorStatus = (status: HarnessCollectionStatus, warningCount: number) => {
  if (status === 'failed') {
    return 'failed';
  }
  return warningCount ? 'warning' : 'ok';
};

export const collectSelectedHarnessRows = (selection: HarnessSelection) =>
  collectSelectedHarnessResults(selection).pipe(Effect.map((result) => result.rows));
