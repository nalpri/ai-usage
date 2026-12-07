import type { LocalHistoryError, LocalHistoryWarning } from '@ai-usage/local-machine/errors';
import type { LocalHistoryStorage as LocalHistoryStorageService } from '@ai-usage/local-machine/local-history';
import type { CodexWorkObservation } from '@ai-usage/report-core/codex-work-observation';
import {
  HARNESS_METADATA,
  type HarnessKey,
  type HarnessMetadata,
  harnessKeys,
} from '@ai-usage/report-core/harness-metadata';
import type { SessionLaunchEvidence } from '@ai-usage/report-core/session-lineage';
import type { SkillObservation, SkillObservationCollectionCompleteness } from '@ai-usage/report-core/skill-observation';
import type { HeldSourceTurns } from '@ai-usage/report-core/types';
import type { Effect } from 'effect';
import type { CollectorRow } from '../rtk-enrichment';
import { collectClaudeResult } from './claude';
import { collectCodexResult, createCodexIncrementalCollector } from './codex';
import { collectCursorResult } from './cursor';
import type { CursorCsvOptions } from './cursor-csv';
import { collectOpenCodeResult } from './opencode';

/** Everything one collection pass of one harness returned; the only result a pass has. */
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
  /** One complete collection pass: rows, warnings, observations and retirements together. */
  collectResult: Effect.Effect<HarnessAdapterCollection, LocalHistoryError, LocalHistoryStorageService>;
  /**
   * For a caller that collects repeatedly in one process: a collector that keeps state between
   * passes so a pass costs what changed. Each call returns a collector with its own state. A
   * harness without one is collected through `collectResult` on every pass.
   */
  createIncrementalCollector?: () => IncrementalHarnessCollector;
  metadata: HarnessMetadata;
}

export interface HarnessSelection {
  cursorCsv?: Partial<CursorCsvOptions> & { maxSessionSpanMs?: number; reconcileWindowMs?: number };
  harness: HarnessKey | null;
  includeCursor: boolean;
}

export const HARNESS_ADAPTERS: Record<HarnessKey, HarnessAdapter> = {
  claude: { metadata: HARNESS_METADATA.claude, collectResult: collectClaudeResult },
  codex: {
    metadata: HARNESS_METADATA.codex,
    collectResult: collectCodexResult,
    createIncrementalCollector: createCodexIncrementalCollector,
  },
  opencode: { metadata: HARNESS_METADATA.opencode, collectResult: collectOpenCodeResult },
  cursor: { metadata: HARNESS_METADATA.cursor, collectResult: collectCursorResult() },
};

const hasCursorCsvInput = (cursorCsv: HarnessSelection['cursorCsv']) =>
  Boolean(cursorCsv?.usageExportPaths?.length || cursorCsv?.usageExportDir);

export const selectedHarnessAdapters = (selection: HarnessSelection) => {
  const keys = selection.harness ? [selection.harness] : harnessKeys;
  return keys
    .filter((key) => selection.includeCursor || key !== 'cursor')
    .map((key): HarnessAdapter => {
      if (key === 'cursor' && hasCursorCsvInput(selection.cursorCsv)) {
        return { metadata: HARNESS_METADATA.cursor, collectResult: collectCursorResult(selection.cursorCsv) };
      }
      return HARNESS_ADAPTERS[key];
    });
};
