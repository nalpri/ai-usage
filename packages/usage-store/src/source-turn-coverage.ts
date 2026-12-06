// How a source turn record is read, and how it keeps its turns counted when the import rewrites its row
// (ADR 0100, decisions 1 and 3). Its own module because both the import (`local-rows.ts`) and the pass
// (`source-turn-records.ts`, which imports `local-rows.ts`) use it.
import { createHash } from 'node:crypto';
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

/**
 * Keeps the turns of composer rows that fell back to their database measure counted (ADR 0100, decision 3).
 * The record of each given session row that is stored active and local-observed, whose current content
 * carries no export artifact (it measures no export turn), and that names other content moves to the row's
 * current content and becomes coverage-only: Cursor never retires a composer row. A row rebuilt from export
 * turns keeps its stale record, which counts as absent until its pass records the turns it now holds: those
 * turns may be fewer than the record names, and coverage-only turns it no longer holds would hide a
 * superseded row whose turns then count nowhere. A sessionless row (an export row) holds only what its
 * export holds, so its record stays as it is and its row is decided as a row without a valid record. Called
 * inside the transaction that rewrote the rows, so no interrupted pass leaves a fallen-back composer's record
 * naming content its row no longer has. A corrupt record, or a row whose JSON does not parse, is left as it
 * is. Returns the records moved; decides no row.
 */
export const keepSourceTurnCoverage = (db: SqliteDatabase, rowKeys: readonly string[], now: string): number => {
  const move = db.query(`
    UPDATE usage_row_source_turns SET row_content_hash = ?, coverage_only = 1, recorded_at = ? WHERE row_key = ?
  `);
  let moved = 0;
  for (let offset = 0; offset < rowKeys.length; offset += IMPORT_EXISTING_ROW_LOOKUP_BATCH_SIZE) {
    const batch = rowKeys.slice(offset, offset + IMPORT_EXISTING_ROW_LOOKUP_BATCH_SIZE);
    const placeholders = batch.map(() => '?').join(', ');
    const records = db
      .query(`
        SELECT t.row_key, u.content_hash,
          t.turn_key_version, t.row_content_hash, t.turn_count, t.turn_digest, t.turn_keys, t.coverage_only
        FROM usage_row_source_turns t
        JOIN usage_rows u ON u.row_key = t.row_key AND u.harness_key = t.harness_key
        WHERE t.row_key IN (${placeholders}) AND u.status = 'active' AND u.source_authority = 'local-observed'
          AND u.source_session_id IS NOT NULL
          AND (CASE WHEN json_valid(u.row_json) THEN COALESCE(json_extract(u.row_json, '$.source.artifactPath'), '') END) = ''
      `)
      .all(...batch) as (StoredRecord & { content_hash: string; row_key: string })[];
    for (const record of records) {
      if (record.row_content_hash !== record.content_hash && parseRecordKeys(record) !== null) {
        move.run(record.content_hash, now, record.row_key);
        moved++;
      }
    }
  }
  return moved;
};
