import type { ProviderQuotaObservation } from '@ai-usage/report-core/provider-quota';
import type { Effect } from 'effect';

export interface ProviderQuotaCollectRequest<CursorError = unknown> {
  accountScope?: string | null;
  cursors?: Record<string, unknown>;
  from?: Date;
  /** Read only the checkpoints for the current bounded group of history files. */
  loadCursors?: (keys: readonly string[]) => Effect.Effect<Record<string, unknown>, CursorError>;
  machineId: string;
  machineLabel?: string | null;
  observedAt?: Date;
  signal?: AbortSignal;
}

export interface ProviderQuotaBatchCheckpoint {
  key: string;
  value: unknown;
}

export interface ProviderQuotaSourceEvent {
  key: string;
  observationIndex: number;
}

export interface ProviderQuotaBatch {
  checkpoints: ProviderQuotaBatchCheckpoint[];
  hasMore: boolean;
  observations: ProviderQuotaObservation[];
  sourceEvents: ProviderQuotaSourceEvent[];
  /**
   * History files the source would have read that the listing budget left out of this batch and of
   * every later one (ADR 0095): one per history left out, never a copy the source would not have read
   * anyway. The history read is incomplete even when `hasMore` is false. A source that lists no files
   * omits it.
   */
  unlistedFiles?: number;
}

export interface ProviderQuotaBatchSource<Error = unknown> {
  collect: <CursorError = never>(
    request: ProviderQuotaCollectRequest<CursorError>,
  ) => Effect.Effect<ProviderQuotaBatch, Error | CursorError>;
}
