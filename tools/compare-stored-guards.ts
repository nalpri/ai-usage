#!/usr/bin/env bun
/**
 * Prints, as JSON, what the stored-fact guards of this checkout accept in a usage store (plan 148 phase E):
 * run it on a copy of a store, once on a branch that changes a guard and once on its base with this same
 * file copied in, and compare the two outputs byte for byte. Any difference is a stored row newly accepted
 * or newly rejected.
 *
 * `bun tools/compare-stored-guards.ts --db <copy of usage.sqlite>`
 *
 * Read-only: the report read goes through `@ai-usage/usage-store/reader` (`query_only`), the census opens
 * the file `readonly` with `query_only` set. The output holds counts and sha256 digests only: no row
 * content, no row key, no title, no path. It uses only exports that existed before phase E, so the file
 * runs unchanged on the base commit.
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { isSerializedMergeRow, migrateLegacySerializedMergeRow } from '@ai-usage/report-core/merge-bundle';
import { parseUsageSnapshot } from '@ai-usage/report-core/snapshot';
import { queryReportRows } from '@ai-usage/usage-store/reader';
import { Effect } from 'effect';

export interface GuardCensus {
  readonly accepted: number;
  readonly rejected: number;
  /** sha256 of the rejected row keys, sorted and joined with `\n`; the digest of the empty text when none. */
  readonly rejectedRowKeysSha256: string;
}

export interface ReportRowsCount {
  readonly rows: number;
  /** sha256 of the returned rows as JSON, in the order the read returns them. */
  readonly rowsSha256: string;
  readonly skipped: number;
}

export interface StoredGuardComparison {
  readonly usageRows: {
    readonly census: {
      readonly legacyV2Migration: GuardCensus;
      readonly mergeRow: GuardCensus;
      /** Rows whose text is not JSON; they enter no guard below. */
      readonly notJson: number;
      readonly rows: number;
      /** The stored row without its four merge keys, as a one-row v3 snapshot. */
      readonly snapshotRow: GuardCensus;
    };
    readonly reportRows: ReportRowsCount;
    readonly reportRowsEveryStatus: ReportRowsCount;
  };
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const MERGE_KEYS = new Set(['contentHash', 'rowKey', 'sourceFingerprint', 'status']);
const CENSUS_MACHINE = { id: 'census', label: 'census' };

const nonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

/**
 * The snapshot-row guard is private to `snapshot.ts`; a one-row v3 snapshot reaches it through the public
 * parser. Its machine copies the row's own, so the machine checks pass whenever the row guard does.
 */
const snapshotRowAccepted = (parsed: unknown): boolean => {
  const row = isRecord(parsed)
    ? Object.fromEntries(Object.entries(parsed).filter(([key]) => !MERGE_KEYS.has(key)))
    : parsed;
  const source = isRecord(row) && isRecord(row.source) ? row.source : {};
  const machine =
    nonEmptyString(source.machineId) && typeof source.machineLabel === 'string'
      ? { id: source.machineId, label: source.machineLabel }
      : CENSUS_MACHINE;
  const snapshot = {
    generatedAt: '2026-01-01T00:00:00.000Z',
    machine,
    rows: [row],
    schemaVersion: 3,
    snapshotId: 'census',
    source: { appVersion: null, platform: 'linux' },
  };
  try {
    parseUsageSnapshot(JSON.stringify(snapshot));
    return true;
  } catch {
    return false;
  }
};

class CensusCounter {
  accepted = 0;
  readonly rejectedKeys: string[] = [];

  record(accepted: boolean, rowKey: string): void {
    if (accepted) {
      this.accepted += 1;
    } else {
      this.rejectedKeys.push(rowKey);
    }
  }

  result(): GuardCensus {
    return {
      accepted: this.accepted,
      rejected: this.rejectedKeys.length,
      rejectedRowKeysSha256: sha256([...this.rejectedKeys].sort().join('\n')),
    };
  }
}

const censusUsageRows = (dbPath: string): StoredGuardComparison['usageRows']['census'] => {
  const db = new Database(dbPath, { readonly: true, strict: true });
  try {
    db.run('PRAGMA query_only = ON');
    const merge = new CensusCounter();
    const legacy = new CensusCounter();
    const snapshot = new CensusCounter();
    let rows = 0;
    let notJson = 0;
    const records = db.query<{ row_json: unknown; row_key: string }, []>(
      'SELECT row_key, row_json FROM usage_rows ORDER BY row_key',
    );
    for (const record of records.iterate()) {
      rows += 1;
      let parsed: unknown;
      try {
        parsed = typeof record.row_json === 'string' ? (JSON.parse(record.row_json) as unknown) : undefined;
      } catch {
        parsed = undefined;
      }
      if (parsed === undefined) {
        notJson += 1;
        continue;
      }
      merge.record(isSerializedMergeRow(parsed), record.row_key);
      legacy.record(migrateLegacySerializedMergeRow(parsed) !== null, record.row_key);
      snapshot.record(snapshotRowAccepted(parsed), record.row_key);
    }
    return {
      legacyV2Migration: legacy.result(),
      mergeRow: merge.result(),
      notJson,
      rows,
      snapshotRow: snapshot.result(),
    };
  } finally {
    db.close();
  }
};

const countReportRows = async (
  dbPath: string,
  statuses?: ('active' | 'deleted' | 'superseded')[],
): Promise<ReportRowsCount> => {
  const result = await Effect.runPromise(queryReportRows(statuses === undefined ? { dbPath } : { dbPath, statuses }));
  return { rows: result.rows.length, rowsSha256: sha256(JSON.stringify(result.rows)), skipped: result.skipped };
};

export const compareStoredGuards = async (dbPath: string): Promise<StoredGuardComparison> => ({
  usageRows: {
    census: censusUsageRows(dbPath),
    reportRows: await countReportRows(dbPath),
    reportRowsEveryStatus: await countReportRows(dbPath, ['active', 'superseded', 'deleted']),
  },
});

const parseArguments = (argv: readonly string[]): string => {
  if (argv.length !== 2 || argv[0] !== '--db' || !nonEmptyString(argv[1])) {
    throw new Error('Usage: bun tools/compare-stored-guards.ts --db <copy of usage.sqlite>');
  }
  return argv[1];
};

if (import.meta.main) {
  try {
    const comparison = await compareStoredGuards(parseArguments(process.argv.slice(2)));
    process.stdout.write(`${JSON.stringify(comparison, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`compare-stored-guards: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
