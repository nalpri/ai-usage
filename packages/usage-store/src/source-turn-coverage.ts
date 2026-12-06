// How a source turn record is read, and how it keeps its turns counted when the import rewrites its row
// (ADR 0100, decisions 1 and 3). Its own module because both the import (`local-rows.ts`) and the pass
// (`source-turn-records.ts`, which imports `local-rows.ts`) use it.
import { createHash } from 'node:crypto';
import type { SerializedMergeRow } from '@ai-usage/report-core/merge-bundle';
import { IMPORT_EXISTING_ROW_LOOKUP_BATCH_SIZE } from '@ai-usage/report-core/report-budgets';
import type { SqliteDatabase } from './sqlite-database';

export const SOURCE_TURN_KEY = /^[0-9a-f]{32}$/;

export interface StoredRecord {
  readonly coverage_only: number | null;
  readonly row_content_hash: string | null;
  readonly turn_count: number | null;
  readonly turn_digest: string | null;
  readonly turn_key_version: number | null;
  readonly turn_keys: string | null;
}

/** The keys of a record whose text parses and matches its count and digest; `null` when it is corrupt. */
export const parseRecordKeys = (record: StoredRecord): readonly string[] | null => {
  if (typeof record.turn_keys !== 'string') {
    return null;
  }
  const keys = record.turn_keys.split('\n');
  if (keys.length !== record.turn_count) {
    return null;
  }
  for (const [index, key] of keys.entries()) {
    if (!SOURCE_TURN_KEY.test(key) || (index > 0 && (keys[index - 1] ?? '') >= key)) {
      return null;
    }
  }
  return createHash('sha256').update(record.turn_keys).digest('hex') === record.turn_digest ? keys : null;
};

/** A row the import rewrote, with the content hash stored under its key just before it. */
export interface RewrittenRow {
  readonly replacedContentHash: string;
  readonly row: SerializedMergeRow;
}

/** A composer row that fell back to its database measure: an active session row with no export artifact. */
const keepsCoverage = (row: SerializedMergeRow): boolean =>
  row.status === 'active' && row.source.sourceSessionId !== null && (row.source.artifactPath ?? '') === '';

/**
 * Called by the import, in its transaction, for the rows it rewrote, in import order (ADR 0100, decision 3).
 * A composer row that fell back to its database measure (a session row, stored active and local-observed,
 * whose content carries no export artifact) keeps its turns counted: its record moves to the row's new
 * content and becomes coverage-only, when it named the content the import replaced. Any other record is left
 * as it is. Several rewrites of one key are applied in order, so one import does what importing its rows one
 * at a time does. Returns the records moved; decides no row.
 */
export const keepSourceTurnCoverage = (db: SqliteDatabase, rows: readonly RewrittenRow[], now: string): number => {
  const move = db.query(`
    UPDATE usage_row_source_turns SET row_content_hash = ?, coverage_only = 1, recorded_at = ? WHERE row_key = ?
  `);
  const rewritesByKey = new Map<string, RewrittenRow[]>();
  for (const rewrite of rows) {
    const rewrites = rewritesByKey.get(rewrite.row.rowKey) ?? [];
    rewrites.push(rewrite);
    rewritesByKey.set(rewrite.row.rowKey, rewrites);
  }
  const rowKeys = [...rewritesByKey.keys()];
  let moved = 0;
  for (let offset = 0; offset < rowKeys.length; offset += IMPORT_EXISTING_ROW_LOOKUP_BATCH_SIZE) {
    const batch = rowKeys.slice(offset, offset + IMPORT_EXISTING_ROW_LOOKUP_BATCH_SIZE);
    const placeholders = batch.map(() => '?').join(', ');
    const records = db
      .query(`
        SELECT row_key, harness_key,
          turn_key_version, row_content_hash, turn_count, turn_digest, turn_keys, coverage_only
        FROM usage_row_source_turns
        WHERE row_key IN (${placeholders})
      `)
      .all(...batch) as (StoredRecord & { harness_key: string; row_key: string })[];
    for (const record of records) {
      if (parseRecordKeys(record) === null) {
        continue;
      }
      let named = record.row_content_hash;
      // A rewrite moves the record even when a later one brings it back to the content it named first: it is
      // then coverage-only, as it would be after importing the rows one at a time.
      let movedByRewrite = false;
      for (const { replacedContentHash, row } of rewritesByKey.get(record.row_key) ?? []) {
        if (
          keepsCoverage(row) &&
          row.source.harnessKey === record.harness_key &&
          named === replacedContentHash &&
          named !== row.contentHash
        ) {
          named = row.contentHash;
          movedByRewrite = true;
        }
      }
      if (movedByRewrite) {
        move.run(named, now, record.row_key);
        moved++;
      }
    }
  }
  return moved;
};
