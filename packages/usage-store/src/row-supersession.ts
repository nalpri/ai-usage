import {
  isSerializedMergeRow,
  type SerializedMergeRow,
  toSerializedMergeRow,
  usageContentHash,
} from '@ai-usage/report-core/merge-bundle';
import type { UsageMachine } from '@ai-usage/report-core/snapshot';
import type { UsageRowWithOptionalSource } from '@ai-usage/report-core/types';
import { Effect } from 'effect';
import { withUsageStoreWriter } from './connections';
import { UsageStoreError, usageStoreError } from './errors';
import { prepareMergeRow } from './local-rows';
import { rebuildUsageMachineFleetOrder, usageMachineFleetOrderChanged } from './machine-fleet-order';
import type { SqliteDatabase, SqliteStatement } from './sqlite-database';
import { anyJsonValue, decodeStoredJson } from './stored-json';

/** One row a collector rebuilt from turns read this pass, with the emitted row now holding those turns. */
export interface ReproducedRowPair {
  readonly row: UsageRowWithOptionalSource;
  readonly supersededBy: UsageRowWithOptionalSource;
}

/**
 * Supersession of sessionless rows a collector reproduced exactly (ADR 0098). The store re-checks
 * every condition itself and never changes a row key.
 */
export interface SupersedeReproducedLocalRowsInput {
  readonly dbPath: string;
  readonly harnessKey: string;
  readonly machine: UsageMachine;
  /** Rows the collector rebuilt from turns read this pass, each with the emitted row holding those turns. */
  readonly pairs: readonly ReproducedRowPair[];
  /**
   * The source turn key version the same collection declared (ADR 0100). When set, a stored row with a
   * record of this version for its exact content is left to the record: the pair counts as `unmatched`.
   */
  readonly sourceTurnKeyVersion?: number;
  readonly supersededAt?: Date;
}

export interface SupersedeReproducedLocalRowsResult {
  /** Matched rows whose stored JSON failed strict validation; left active. */
  readonly skipped: number;
  /** Active local-observed rows of this machine and harness marked `superseded` by this call. */
  readonly superseded: number;
  /** Pairs with no stored active row of the same key and content, or no stored active superseding row. */
  readonly unmatched: number;
}

/** The statements of a forward status rewrite (`rewriteActiveRowAsSuperseded`). */
export interface SupersedeStatements {
  readonly supersede: SqliteStatement;
  readonly validateFleetMetadata: SqliteStatement;
}

interface SupersessionStatements extends SupersedeStatements {
  readonly candidate: SqliteStatement;
  readonly recorded: SqliteStatement;
  readonly target: SqliteStatement;
}

/** The forward status rewrite and its fleet re-validation, shared by ADR 0098 and ADR 0100. */
export const prepareSupersedeStatements = (db: SqliteDatabase): SupersedeStatements => ({
  supersede: db.query(`
    UPDATE usage_rows
    SET content_hash = ?, row_json = ?, status = 'superseded', superseded_by = ?, updated_at = ?
    WHERE row_key = ? AND status = 'active' AND source_authority = 'local-observed'
  `),
  // The update trigger clears fleet metadata on every row rewrite; re-validate it like the import does.
  validateFleetMetadata: db.query(`
    UPDATE usage_rows
    SET machine_label = ?, fleet_metadata_valid = 1
    WHERE row_key = ?
  `),
});

const prepareSupersessionStatements = (db: SqliteDatabase): SupersessionStatements => ({
  ...prepareSupersedeStatements(db),
  // Only an active, local-observed, sessionless row of this machine and harness can be superseded.
  candidate: db.query(`
    SELECT content_hash, row_json
    FROM usage_rows
    WHERE row_key = ? AND origin_machine_id = ? AND harness_key = ? AND source_authority = 'local-observed'
      AND status = 'active' AND source_session_id IS NULL
  `),
  // A source turn record of the declared version for this exact active content (ADR 0100, decision 4).
  recorded: db.query(`
    SELECT 1 AS present
    FROM usage_row_source_turns
    WHERE row_key = ? AND turn_key_version = ? AND row_content_hash = ?
  `),
  target: db.query(`
    SELECT 1 AS present
    FROM usage_rows
    WHERE row_key = ? AND origin_machine_id = ? AND harness_key = ? AND source_authority = 'local-observed'
      AND status = 'active'
  `),
});

const isSessionlessRowOf = (row: UsageRowWithOptionalSource, harnessKey: string): boolean =>
  row.source?.harnessKey === harnessKey && row.source.sourceSessionId == null;

/** The serialized row an import of `row` would store: same key and content hash. */
export const storedFormOf = (row: UsageRowWithOptionalSource, machine: UsageMachine): SerializedMergeRow =>
  prepareMergeRow(toSerializedMergeRow(row, machine)).row;

/**
 * Rewrites one stored active row as `superseded` (ADR 0098, ADR 0100): its JSON gets `status: 'superseded'`
 * and a recomputed content hash, `superseded_by` names the holding row, `last_seen_at` is left alone and the
 * fleet metadata the update trigger cleared is re-validated. `skipped` when the stored JSON is not a valid
 * active merge row of this machine and harness, or, with `requireSessionless`, not a sessionless row.
 */
export const rewriteActiveRowAsSuperseded = (
  statements: SupersedeStatements,
  rowKey: string,
  storedJson: unknown,
  supersededByKey: string,
  supersededAt: string,
  scope: readonly [machineId: string, harnessKey: string],
  options: { readonly requireSessionless: boolean },
): 'superseded' | 'skipped' => {
  const decoded = decodeStoredJson('usage_rows.row_json', storedJson, anyJsonValue);
  const parsed = decoded.ok ? decoded.value : null;
  if (
    !(
      isSerializedMergeRow(parsed) &&
      parsed.status === 'active' &&
      parsed.source.machineId === scope[0] &&
      parsed.source.harnessKey === scope[1] &&
      (!options.requireSessionless || parsed.source.sourceSessionId === null)
    )
  ) {
    return 'skipped';
  }
  const { contentHash: _contentHash, ...content } = parsed;
  const supersededContent = { ...content, status: 'superseded' as const };
  const superseded = { ...supersededContent, contentHash: usageContentHash(supersededContent) };
  if (!isSerializedMergeRow(superseded)) {
    throw new Error('Superseded usage row failed strict validation.');
  }
  statements.supersede.run(superseded.contentHash, JSON.stringify(superseded), supersededByKey, supersededAt, rowKey);
  statements.validateFleetMetadata.run(superseded.source.machineLabel || superseded.source.machineId, rowKey);
  return 'superseded';
};

const supersedeOnePair = (
  statements: SupersessionStatements,
  input: SupersedeReproducedLocalRowsInput,
  pair: ReproducedRowPair,
  supersededAt: string,
): keyof SupersedeReproducedLocalRowsResult => {
  if (!(isSessionlessRowOf(pair.row, input.harnessKey) && isSessionlessRowOf(pair.supersededBy, input.harnessKey))) {
    return 'unmatched';
  }
  const reproduced = storedFormOf(pair.row, input.machine);
  const supersededBy = storedFormOf(pair.supersededBy, input.machine);
  if (reproduced.rowKey === supersededBy.rowKey) {
    return 'unmatched';
  }
  const scope = [input.machine.id, input.harnessKey] as const;
  const candidate = statements.candidate.get(reproduced.rowKey, ...scope) as {
    content_hash: string;
    row_json: string;
  } | null;
  if (candidate?.content_hash !== reproduced.contentHash || !statements.target.get(supersededBy.rowKey, ...scope)) {
    return 'unmatched';
  }
  // A row with a source turn record of the declared version is decided by its record alone (ADR 0100).
  if (
    input.sourceTurnKeyVersion !== undefined &&
    statements.recorded.get(reproduced.rowKey, input.sourceTurnKeyVersion, candidate.content_hash)
  ) {
    return 'unmatched';
  }
  return rewriteActiveRowAsSuperseded(
    statements,
    reproduced.rowKey,
    candidate.row_json,
    supersededBy.rowKey,
    supersededAt,
    scope,
    { requireSessionless: true },
  );
};

/**
 * Marks `superseded` every stored sessionless row a collector rebuilt exactly from the turns it read
 * this pass (ADR 0098): the stored row must be active, local-observed, of this machine and harness,
 * with the same key and content hash as the rebuilt row, and the row now holding its turns must be
 * stored active. One IMMEDIATE transaction; idempotent; the stored JSON is rewritten with
 * `status: 'superseded'` and a recomputed content hash, `superseded_by` names the holding row, and
 * `last_seen_at` is left alone (the row was not observed). A later pass that emits the row again
 * reactivates it through the ordinary import.
 */
export const supersedeReproducedLocalRows = (
  input: SupersedeReproducedLocalRowsInput,
): Effect.Effect<SupersedeReproducedLocalRowsResult, UsageStoreError> => {
  if (input.machine.id.length === 0 || input.harnessKey.length === 0) {
    return Effect.fail(
      usageStoreError(
        'supersedeReproducedLocalRows',
        input.dbPath,
        'Machine identity and harness key must be non-empty.',
        'invalid-input',
      ),
    );
  }
  if (input.pairs.length === 0) {
    return Effect.succeed({ skipped: 0, superseded: 0, unmatched: 0 });
  }
  return withUsageStoreWriter(input.dbPath, (db) =>
    Effect.try({
      try: () => {
        const supersededAt = (input.supersededAt ?? new Date()).toISOString();
        const statements = prepareSupersessionStatements(db);
        const result = { skipped: 0, superseded: 0, unmatched: 0 };
        db.exec('BEGIN IMMEDIATE');
        try {
          for (const pair of input.pairs) {
            result[supersedeOnePair(statements, input, pair, supersededAt)]++;
          }
          if (result.superseded > 0) {
            if (usageMachineFleetOrderChanged(db, [input.machine.id])) {
              rebuildUsageMachineFleetOrder(db);
            }
            db.query("UPDATE usage_store_metadata SET value = value + 1 WHERE key = 'generation'").run();
            db.query("UPDATE usage_store_metadata SET value = value + 1 WHERE key = 'machine_fleet_generation'").run();
          }
          db.exec('COMMIT');
        } catch (cause) {
          db.exec('ROLLBACK');
          throw cause;
        }
        return result;
      },
      catch: (cause) =>
        cause instanceof UsageStoreError
          ? cause
          : usageStoreError('supersedeReproducedLocalRows', input.dbPath, cause, 'storage-failure'),
    }),
  );
};
