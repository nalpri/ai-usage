import { createHash } from 'node:crypto';
import { isSerializedMergeRow, type SerializedMergeRow, usageContentHash } from '@ai-usage/report-core/merge-bundle';
import { IMPORT_EXISTING_ROW_LOOKUP_BATCH_SIZE, MAX_SOURCE_TURNS_PER_ROW } from '@ai-usage/report-core/report-budgets';
import type { UsageMachine } from '@ai-usage/report-core/snapshot';
import type { HeldSourceTurns, SourceTurn, UsageRowWithOptionalSource } from '@ai-usage/report-core/types';
import { Effect } from 'effect';
import { withUsageStoreWriter } from './connections';
import { UsageStoreError, usageStoreError } from './errors';
import {
  chunkRows,
  prepareSupersedeStatements,
  rewriteActiveRowAsSuperseded,
  type SupersedeStatements,
  storedFormOf,
} from './local-rows';
import { rebuildUsageMachineFleetOrder, usageMachineFleetOrderChanged } from './machine-fleet-order';
import type { SqliteDatabase, SqliteStatement } from './sqlite-database';
import { anyJsonValue, decodeStoredJson } from './stored-json';

/**
 * One pass's declaration of which emitted row holds each source turn it read (ADR 0100). The store re-checks
 * every holder against what the same pass imported, and never changes a row key.
 */
export interface SupersedeHeldSourceTurnRowsInput {
  readonly dbPath: string;
  /** Every row this pass emitted (and imported): none of them is a candidate. */
  readonly emittedRows: readonly UsageRowWithOptionalSource[];
  readonly harnessKey: string;
  readonly heldTurns: HeldSourceTurns<UsageRowWithOptionalSource>;
  readonly machine: UsageMachine;
  readonly supersededAt?: Date;
}

export interface SupersedeHeldSourceTurnRowsResult {
  /** Recorded candidates some, but not all, of whose turns a verified holder holds; left active. */
  readonly partiallyHeld: number;
  /** Superseded rows made active again because one of their recorded turns is counted in no active row. */
  readonly reactivated: number;
  /**
   * Records written for verified holders and for rows the legacy rule superseded, and records of emitted
   * turnless rows moved, coverage-only, to the row's current content.
   */
  readonly recordsWritten: number;
  /** Rows whose record is corrupt or whose stored JSON failed strict validation; status unchanged. */
  readonly skipped: number;
  /** Rows marked `superseded` by this call, by their record or by the legacy rule. */
  readonly superseded: number;
  /** The part of `superseded` the legacy interval rule proved (rows stored without a record). */
  readonly supersededLegacy: number;
  /** Candidates none of whose recorded turns is held, or that the legacy rule could not prove; left active. */
  readonly unmatched: number;
  /** Declared holders not stored active, local-observed, of this machine and harness with the same content. */
  readonly unverifiedHolders: number;
}

type MutableResult = { -readonly [Key in keyof SupersedeHeldSourceTurnRowsResult]: number };

const emptyResult = (): MutableResult => ({
  partiallyHeld: 0,
  reactivated: 0,
  recordsWritten: 0,
  skipped: 0,
  superseded: 0,
  supersededLegacy: 0,
  unmatched: 0,
  unverifiedHolders: 0,
});

const OPERATION = 'supersedeHeldSourceTurnRows';
const COVERAGE_OPERATION = 'keepSourceTurnCoverage';
const SOURCE_TURN_KEY = /^[0-9a-f]{32}$/;
const COST_TOLERANCE = 1e-9;

// ---------------------------------------------------------------------------------------------------------
// Records: sorted, distinct keys joined by `\n`, with their count and SHA-256 digest.

interface EncodedTurnKeys {
  readonly count: number;
  readonly digest: string;
  readonly text: string;
}

const encodeTurnKeys = (keys: Iterable<string>): EncodedTurnKeys => {
  const sorted = [...new Set(keys)].sort();
  const text = sorted.join('\n');
  return { count: sorted.length, digest: createHash('sha256').update(text).digest('hex'), text };
};

interface StoredRecord {
  readonly coverage_only: number | null;
  readonly row_content_hash: string | null;
  readonly turn_count: number | null;
  readonly turn_digest: string | null;
  readonly turn_key_version: number | null;
  readonly turn_keys: string | null;
}

/** The keys of a record whose text parses and matches its count and digest; `null` when it is corrupt. */
const parseRecordKeys = (record: StoredRecord): readonly string[] | null => {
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

type DecodedRecord =
  | { readonly kind: 'absent' }
  | { readonly kind: 'corrupt' }
  | { readonly coverageOnly: boolean; readonly keys: readonly string[]; readonly kind: 'valid' };

/**
 * A record describes `activeContentHash` under `keyVersion` or is treated as absent; a record that does and
 * fails its parse or digest is corrupt (ADR 0100, decision 1). A valid coverage-only record keeps its turns
 * counted and never decides its row (decision 3).
 */
const decodeRecord = (record: StoredRecord | null, activeContentHash: string, keyVersion: number): DecodedRecord => {
  if (
    record === null ||
    record.turn_keys === null ||
    record.turn_key_version !== keyVersion ||
    record.row_content_hash !== activeContentHash
  ) {
    return { kind: 'absent' };
  }
  const keys = parseRecordKeys(record);
  return keys === null ? { kind: 'corrupt' } : { coverageOnly: record.coverage_only === 1, keys, kind: 'valid' };
};

// ---------------------------------------------------------------------------------------------------------
// The declaration, validated before anything is written.

interface DeclaredHolder {
  readonly rowKey: string;
  readonly sessionless: boolean;
  readonly stored: SerializedMergeRow;
  readonly turns: readonly SourceTurn[];
}

const isFiniteTurn = (turn: SourceTurn): boolean =>
  [turn.atMs, turn.tokIn, turn.tokOut, turn.tokCr, turn.tokCw, turn.costActual, turn.costQuota].every((value) =>
    Number.isFinite(value),
  ) && typeof turn.model === 'string';

/** A collector bug when not null: a duplicated key or holder, a malformed turn, an empty or oversized holder. */
const declarationError = (holders: readonly DeclaredHolder[], keyVersion: number, sessionLeadMs: number) => {
  if (!(Number.isSafeInteger(keyVersion) && keyVersion > 0 && Number.isFinite(sessionLeadMs) && sessionLeadMs >= 0)) {
    return 'The source turn key version must be a positive integer and the session lead a non-negative duration.';
  }
  const rowKeys = new Set<string>();
  const turnKeys = new Set<string>();
  for (const holder of holders) {
    if (rowKeys.has(holder.rowKey)) {
      return 'A row is declared as more than one holder.';
    }
    rowKeys.add(holder.rowKey);
    if (holder.turns.length === 0 || holder.turns.length > MAX_SOURCE_TURNS_PER_ROW) {
      return `A holder must hold between 1 and ${MAX_SOURCE_TURNS_PER_ROW} source turns.`;
    }
    for (const turn of holder.turns) {
      if (!(SOURCE_TURN_KEY.test(turn.key) && isFiniteTurn(turn)) || turnKeys.has(turn.key)) {
        return 'A source turn is malformed or declared under more than one holder.';
      }
      turnKeys.add(turn.key);
    }
  }
  return null;
};

// ---------------------------------------------------------------------------------------------------------
// Holders: verified against what the same pass imported.

interface HeldTurn {
  readonly holderKey: string;
  readonly holderSessionless: boolean;
  readonly turn: SourceTurn;
}

interface StoredHolderState {
  readonly content_hash: string;
  readonly harness_key: string;
  readonly origin_machine_id: string;
  readonly row_key: string;
  readonly source_authority: string;
  readonly status: string;
}

const verifyHolders = (
  db: SqliteDatabase,
  input: SupersedeHeldSourceTurnRowsInput,
  holders: readonly DeclaredHolder[],
  emittedKeys: ReadonlySet<string>,
): readonly DeclaredHolder[] => {
  const stored = new Map<string, StoredHolderState>();
  for (const batch of chunkRows([...holders], IMPORT_EXISTING_ROW_LOOKUP_BATCH_SIZE)) {
    const placeholders = batch.map(() => '?').join(', ');
    const states = db
      .query(`
        SELECT row_key, content_hash, status, source_authority, origin_machine_id, harness_key
        FROM usage_rows
        WHERE row_key IN (${placeholders})
      `)
      .all(...batch.map((holder) => holder.rowKey)) as StoredHolderState[];
    for (const state of states) {
      stored.set(state.row_key, state);
    }
  }
  return holders.filter((holder) => {
    const state = stored.get(holder.rowKey);
    return (
      emittedKeys.has(holder.rowKey) &&
      state?.content_hash === holder.stored.contentHash &&
      state.status === 'active' &&
      state.source_authority === 'local-observed' &&
      state.origin_machine_id === input.machine.id &&
      state.harness_key === input.harnessKey
    );
  });
};

const heldTurnsOf = (holders: readonly DeclaredHolder[]): readonly HeldTurn[] =>
  holders
    .flatMap((holder) =>
      holder.turns.map((turn) => ({ holderKey: holder.rowKey, holderSessionless: holder.sessionless, turn })),
    )
    .sort((left, right) => left.turn.atMs - right.turn.atMs || (left.turn.key < right.turn.key ? -1 : 1));

interface RecordStatements {
  readonly existing: SqliteStatement;
  readonly upsert: SqliteStatement;
}

const prepareRecordStatements = (db: SqliteDatabase): RecordStatements => ({
  existing: db.query(`
    SELECT turn_key_version, row_content_hash, turn_count, turn_digest, turn_keys, coverage_only
    FROM usage_row_source_turns
    WHERE row_key = ?
  `),
  upsert: db.query(`
    INSERT INTO usage_row_source_turns (
      row_key, harness_key, turn_key_version, row_content_hash, turn_count, turn_digest, turn_keys, coverage_only,
      recorded_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
    ON CONFLICT (row_key) DO UPDATE SET
      harness_key = excluded.harness_key,
      turn_key_version = excluded.turn_key_version,
      row_content_hash = excluded.row_content_hash,
      turn_count = excluded.turn_count,
      turn_digest = excluded.turn_digest,
      turn_keys = excluded.turn_keys,
      coverage_only = 0,
      recorded_at = excluded.recorded_at
  `),
});

interface RecordWrite {
  readonly contentHash: string;
  readonly keys: Iterable<string>;
  readonly rowKey: string;
}

/**
 * Writes a record that decides its row, unless an identical one (version, content hash, digest, not
 * coverage-only) is stored; `true` when written.
 */
const writeRecord = (
  statements: RecordStatements,
  input: SupersedeHeldSourceTurnRowsInput,
  write: RecordWrite,
  recordedAt: string,
): boolean => {
  const encoded = encodeTurnKeys(write.keys);
  const existing = statements.existing.get(write.rowKey) as StoredRecord | null;
  if (
    existing?.turn_key_version === input.heldTurns.keyVersion &&
    existing.row_content_hash === write.contentHash &&
    existing.turn_digest === encoded.digest &&
    existing.coverage_only === 0
  ) {
    return false;
  }
  statements.upsert.run(
    write.rowKey,
    input.harnessKey,
    input.heldTurns.keyVersion,
    write.contentHash,
    encoded.count,
    encoded.digest,
    encoded.text,
    recordedAt,
  );
  return true;
};

// ---------------------------------------------------------------------------------------------------------
// The legacy interval rule (ADR 0100, decision 3): equal aggregates, for rows stored without a record.

type LegacyKind = 'session' | 'sessionless';

const withinTolerance = (sum: number, value: number): boolean =>
  Math.abs(sum - value) <= COST_TOLERANCE * Math.max(1, Math.abs(value));

interface TurnTotals {
  costActual: number;
  costQuota: number;
  tokCr: number;
  tokCw: number;
  tokIn: number;
  tokOut: number;
}

const zeroTotals = (): TurnTotals => ({ costActual: 0, costQuota: 0, tokCr: 0, tokCw: 0, tokIn: 0, tokOut: 0 });

const addTurn = (totals: TurnTotals, turn: SourceTurn): void => {
  totals.costActual += turn.costActual;
  totals.costQuota += turn.costQuota;
  totals.tokCr += turn.tokCr;
  totals.tokCw += turn.tokCw;
  totals.tokIn += turn.tokIn;
  totals.tokOut += turn.tokOut;
};

const sameTokens = (
  totals: Pick<TurnTotals, 'tokCr' | 'tokCw' | 'tokIn' | 'tokOut'>,
  row: Pick<TurnTotals, 'tokCr' | 'tokCw' | 'tokIn' | 'tokOut'>,
): boolean =>
  totals.tokIn === row.tokIn &&
  totals.tokOut === row.tokOut &&
  totals.tokCr === row.tokCr &&
  totals.tokCw === row.tokCw;

const sameModelSet = (left: ReadonlySet<string>, right: readonly string[]): boolean => {
  const other = new Set(right);
  return left.size === other.size && [...other].every((model) => left.has(model));
};

/** The turn models equal the row's models; with segments, each model's token sums equal its segment's. */
const modelsMatch = (row: SerializedMergeRow, turns: readonly HeldTurn[]): boolean => {
  const byModel = new Map<string, TurnTotals>();
  for (const { turn } of turns) {
    const totals = byModel.get(turn.model) ?? zeroTotals();
    addTurn(totals, turn);
    byModel.set(turn.model, totals);
  }
  const models = new Set(byModel.keys());
  const segments = row.modelSegments ?? [];
  if (segments.length === 0) {
    return sameModelSet(models, row.models ?? [row.model]);
  }
  return (
    sameModelSet(
      models,
      segments.map((segment) => segment.model),
    ) &&
    segments.length === models.size &&
    segments.every((segment) => {
      const totals = byModel.get(segment.model);
      return totals !== undefined && sameTokens(totals, segment);
    })
  );
};

/** Turns `U`, sorted by instant then key, prove `row` when its calls, instants, tokens, costs and models match. */
const provenByInterval = (row: SerializedMergeRow, turns: readonly HeldTurn[], kind: LegacyKind): boolean => {
  const first = turns[0];
  const last = turns.at(-1);
  if (first === undefined || last === undefined || turns.length !== row.calls || typeof row.costActual !== 'number') {
    return false;
  }
  const start = Date.parse(row.date ?? '');
  const end = Date.parse(row.endDate ?? row.date ?? '');
  if (last.turn.atMs !== end || (kind === 'sessionless' && first.turn.atMs !== start)) {
    return false;
  }
  const totals = zeroTotals();
  for (const { turn } of turns) {
    addTurn(totals, turn);
  }
  return (
    sameTokens(totals, row) &&
    withinTolerance(totals.costActual, row.costActual) &&
    (typeof row.costQuota !== 'number' || withinTolerance(totals.costQuota, row.costQuota)) &&
    modelsMatch(row, turns)
  );
};

const legacyKindOf = (row: SerializedMergeRow): LegacyKind | null => {
  if (row.source.sourceSessionId === null) {
    return 'sessionless';
  }
  return typeof row.source.artifactPath === 'string' && row.source.artifactPath.length > 0 ? 'session' : null;
};

/** The held turns that prove a row stored without a record, or `null` (ADR 0100, decision 3). */
const legacyProof = (
  row: SerializedMergeRow,
  held: readonly HeldTurn[],
  sessionLeadMs: number,
): readonly HeldTurn[] | null => {
  const kind = legacyKindOf(row);
  const start = Date.parse(row.date ?? '');
  const end = Date.parse(row.endDate ?? row.date ?? '');
  if (kind === null || Number.isNaN(start) || Number.isNaN(end)) {
    return null;
  }
  const from = kind === 'session' ? start - sessionLeadMs : start;
  const all = held.filter(({ turn }) => turn.atMs >= from && turn.atMs <= end);
  if (provenByInterval(row, all, kind)) {
    return all;
  }
  if (kind === 'session') {
    return null;
  }
  const orphans = all.filter((turn) => turn.holderSessionless);
  return orphans.length < all.length && provenByInterval(row, orphans, kind) ? orphans : null;
};

/** The holder of most of `keys`, ties broken by the smallest row key. */
const pickHolder = (keys: readonly string[], heldByKey: ReadonlyMap<string, HeldTurn>): string => {
  const counts = new Map<string, number>();
  for (const key of keys) {
    const holderKey = heldByKey.get(key)?.holderKey;
    if (holderKey !== undefined) {
      counts.set(holderKey, (counts.get(holderKey) ?? 0) + 1);
    }
  }
  const ranked = [...counts].sort((left, right) => right[1] - left[1] || (left[0] < right[0] ? -1 : 1));
  return ranked[0]?.[0] ?? '';
};

// ---------------------------------------------------------------------------------------------------------
// Active candidates: active local-observed rows of this machine and harness that this pass did not emit.

interface CandidateRow extends StoredRecord {
  readonly content_hash: string;
  readonly row_json: string;
  readonly row_key: string;
}

const loadCandidates = (
  db: SqliteDatabase,
  input: SupersedeHeldSourceTurnRowsInput,
  emittedKeys: ReadonlySet<string>,
): readonly CandidateRow[] => {
  const keys = (
    db
      .query(`
        SELECT row_key
        FROM usage_rows
        WHERE origin_machine_id = ? AND harness_key = ? AND source_authority = 'local-observed' AND status = 'active'
        ORDER BY row_key
      `)
      .all(input.machine.id, input.harnessKey) as { row_key: string }[]
  )
    .map((row) => row.row_key)
    .filter((key) => !emittedKeys.has(key));
  const candidates: CandidateRow[] = [];
  for (const batch of chunkRows(keys, IMPORT_EXISTING_ROW_LOOKUP_BATCH_SIZE)) {
    const placeholders = batch.map(() => '?').join(', ');
    candidates.push(
      ...(db
        .query(`
          SELECT u.row_key, u.content_hash, u.row_json,
            t.turn_key_version, t.row_content_hash, t.turn_count, t.turn_digest, t.turn_keys, t.coverage_only
          FROM usage_rows u
          LEFT JOIN usage_row_source_turns t ON t.row_key = u.row_key
          WHERE u.row_key IN (${placeholders}) AND u.status = 'active'
          ORDER BY u.row_key
        `)
        .all(...batch) as CandidateRow[]),
    );
  }
  return candidates;
};

type CandidateDecision =
  | { readonly kind: 'partiallyHeld' | 'skipped' | 'unmatched' }
  | { readonly holderKey: string; readonly kind: 'superseded'; readonly legacyKeys?: readonly string[] };

interface HeldIndex {
  readonly byKey: ReadonlyMap<string, HeldTurn>;
  readonly sorted: readonly HeldTurn[];
}

const decideByRecord = (keys: readonly string[], held: HeldIndex): CandidateDecision => {
  const heldCount = keys.filter((key) => held.byKey.has(key)).length;
  if (heldCount === keys.length) {
    return { holderKey: pickHolder(keys, held.byKey), kind: 'superseded' };
  }
  return { kind: heldCount > 0 ? 'partiallyHeld' : 'unmatched' };
};

const decideCandidate = (candidate: CandidateRow, held: HeldIndex, heldTurns: HeldSourceTurns<unknown>) => {
  const record = decodeRecord(candidate, candidate.content_hash, heldTurns.keyVersion);
  if (record.kind === 'corrupt') {
    return { kind: 'skipped' } as const;
  }
  if (record.kind === 'valid' && !record.coverageOnly) {
    return decideByRecord(record.keys, held);
  }
  const decoded = decodeStoredJson('usage_rows.row_json', candidate.row_json, anyJsonValue);
  if (!(decoded.ok && isSerializedMergeRow(decoded.value))) {
    return { kind: 'skipped' } as const;
  }
  const proof = held.sorted.length === 0 ? null : legacyProof(decoded.value, held.sorted, heldTurns.sessionLeadMs);
  if (proof === null) {
    return { kind: 'unmatched' } as const;
  }
  const legacyKeys = proof.map(({ turn }) => turn.key);
  return { holderKey: pickHolder(legacyKeys, held.byKey), kind: 'superseded', legacyKeys } as const;
};

interface PassContext {
  readonly db: SqliteDatabase;
  readonly emittedKeys: ReadonlySet<string>;
  readonly held: HeldIndex;
  readonly holderKeys: ReadonlySet<string>;
  readonly input: SupersedeHeldSourceTurnRowsInput;
  readonly now: string;
  readonly records: RecordStatements;
  readonly result: MutableResult;
  readonly scope: readonly [machineId: string, harnessKey: string];
  readonly supersede: SupersedeStatements;
}

const supersedeCandidates = (context: PassContext): void => {
  const { input, result } = context;
  for (const candidate of loadCandidates(context.db, input, context.emittedKeys)) {
    const decision: CandidateDecision = decideCandidate(candidate, context.held, input.heldTurns);
    if (decision.kind !== 'superseded') {
      result[decision.kind]++;
      continue;
    }
    const outcome = rewriteActiveRowAsSuperseded(
      context.supersede,
      candidate.row_key,
      candidate.row_json,
      decision.holderKey,
      context.now,
      context.scope,
      { requireSessionless: false },
    );
    result[outcome]++;
    if (outcome === 'superseded' && decision.legacyKeys !== undefined) {
      result.supersededLegacy++;
      const write = { contentHash: candidate.content_hash, keys: decision.legacyKeys, rowKey: candidate.row_key };
      result.recordsWritten += writeRecord(context.records, input, write, context.now) ? 1 : 0;
    }
  }
};

// ---------------------------------------------------------------------------------------------------------
// Reactivation (ADR 0100, decision 2): a supersession lasts only while every recorded turn stays counted.

interface ReactivationRow extends StoredRecord {
  readonly row_json: string;
  readonly row_key: string;
}

/**
 * Superseded recorded rows, the emitted ones included: an emitted row is still superseded when the import
 * kept its stored form (an incoming usage-unavailable row never replaces stored usage, ADR 0089).
 */
const loadReactivationCandidates = (context: PassContext): readonly ReactivationRow[] =>
  context.db
    .query(`
      SELECT u.row_key, u.row_json,
        t.turn_key_version, t.row_content_hash, t.turn_count, t.turn_digest, t.turn_keys, t.coverage_only
      FROM usage_rows u
      JOIN usage_row_source_turns t ON t.row_key = u.row_key
      WHERE u.origin_machine_id = ? AND u.harness_key = ? AND u.source_authority = 'local-observed'
        AND u.status = 'superseded' AND t.turn_key_version = ?
      ORDER BY u.row_key
    `)
    .all(...context.scope, context.input.heldTurns.keyVersion) as ReactivationRow[];

/**
 * Keeps the turns of rows the collector rebuilt without them counted (ADR 0100, decision 3). The record of
 * each given row that is stored active with other content than the record names moves to the row's current
 * content and becomes coverage-only: Cursor never retires a composer row, and a composer whose turns left the
 * input still counts them in its database measure. A corrupt record is left as it is. Returns the records
 * moved; decides no row.
 */
const keepCoverage = (db: SqliteDatabase, rowKeys: readonly string[], harnessKey: string, now: string): number => {
  const move = db.query(`
    UPDATE usage_row_source_turns SET row_content_hash = ?, coverage_only = 1, recorded_at = ? WHERE row_key = ?
  `);
  let moved = 0;
  for (const batch of chunkRows([...rowKeys], IMPORT_EXISTING_ROW_LOOKUP_BATCH_SIZE)) {
    const placeholders = batch.map(() => '?').join(', ');
    const records = db
      .query(`
        SELECT t.row_key, u.content_hash,
          t.turn_key_version, t.row_content_hash, t.turn_count, t.turn_digest, t.turn_keys, t.coverage_only
        FROM usage_row_source_turns t
        JOIN usage_rows u ON u.row_key = t.row_key
        WHERE t.row_key IN (${placeholders}) AND t.harness_key = ? AND u.status = 'active'
          AND u.source_authority = 'local-observed'
      `)
      .all(...batch, harnessKey) as (StoredRecord & { content_hash: string; row_key: string })[];
    for (const record of records) {
      if (record.row_content_hash !== record.content_hash && parseRecordKeys(record) !== null) {
        move.run(record.content_hash, now, record.row_key);
        moved++;
      }
    }
  }
  return moved;
};

/** Keys counted elsewhere: held by a verified holder, or recorded validly by a row active after this pass. */
const countedKeys = (context: PassContext): Set<string> => {
  const counted = new Set(context.held.byKey.keys());
  const activeRecords = context.db
    .query(`
      SELECT u.content_hash,
        t.turn_key_version, t.row_content_hash, t.turn_count, t.turn_digest, t.turn_keys, t.coverage_only
      FROM usage_row_source_turns t
      JOIN usage_rows u ON u.row_key = t.row_key
      WHERE u.origin_machine_id = ? AND u.harness_key = ? AND u.source_authority = 'local-observed'
        AND u.status = 'active' AND t.turn_key_version = ?
    `)
    .all(...context.scope, context.input.heldTurns.keyVersion) as (StoredRecord & { content_hash: string })[];
  for (const record of activeRecords) {
    const decoded = decodeRecord(record, record.content_hash, context.input.heldTurns.keyVersion);
    for (const key of decoded.kind === 'valid' ? decoded.keys : []) {
      counted.add(key);
    }
  }
  return counted;
};

/** The active form of a stored superseded row of this machine and harness, or `null` when it fails validation. */
const activeFormOf = (row: ReactivationRow, scope: PassContext['scope']): SerializedMergeRow | null => {
  const decoded = decodeStoredJson('usage_rows.row_json', row.row_json, anyJsonValue);
  const parsed = decoded.ok ? decoded.value : null;
  if (
    !(
      isSerializedMergeRow(parsed) &&
      parsed.status === 'superseded' &&
      parsed.source.machineId === scope[0] &&
      parsed.source.harnessKey === scope[1]
    )
  ) {
    return null;
  }
  const { contentHash: _contentHash, ...content } = parsed;
  const activeContent = { ...content, status: 'active' as const };
  const active = { ...activeContent, contentHash: usageContentHash(activeContent) };
  return isSerializedMergeRow(active) ? active : null;
};

/** The reverse of `rewriteActiveRowAsSuperseded`: status, JSON and hash back to the active form. */
const rewriteSupersededRowAsActive = (context: PassContext, active: SerializedMergeRow): void => {
  context.db
    .query(`
      UPDATE usage_rows
      SET content_hash = ?, row_json = ?, status = 'active', superseded_by = NULL, updated_at = ?
      WHERE row_key = ? AND status = 'superseded' AND source_authority = 'local-observed'
    `)
    .run(active.contentHash, JSON.stringify(active), context.now, active.rowKey);
  context.supersede.validateFleetMetadata.run(active.source.machineLabel || active.source.machineId, active.rowKey);
};

const reactivateUncountedRows = (context: PassContext): void => {
  const candidates = loadReactivationCandidates(context);
  if (candidates.length === 0) {
    return;
  }
  const counted = countedKeys(context);
  for (const candidate of candidates) {
    const active = activeFormOf(candidate, context.scope);
    if (active === null) {
      context.result.skipped++;
      continue;
    }
    const record = decodeRecord(candidate, active.contentHash, context.input.heldTurns.keyVersion);
    if (record.kind !== 'valid') {
      context.result.skipped += record.kind === 'corrupt' ? 1 : 0;
      continue;
    }
    if (record.keys.every((key) => counted.has(key))) {
      continue;
    }
    rewriteSupersededRowAsActive(context, active);
    context.result.reactivated++;
    for (const key of record.keys) {
      counted.add(key);
    }
  }
};

// ---------------------------------------------------------------------------------------------------------
// The pass.

const inImmediateTransaction = <A>(dbPath: string, operation: string, run: (db: SqliteDatabase) => A) =>
  withUsageStoreWriter(dbPath, (db) =>
    Effect.try({
      try: () => {
        db.exec('BEGIN IMMEDIATE');
        try {
          const result = run(db);
          db.exec('COMMIT');
          return result;
        } catch (cause) {
          db.exec('ROLLBACK');
          throw cause;
        }
      },
      catch: (cause) =>
        cause instanceof UsageStoreError ? cause : usageStoreError(operation, dbPath, cause, 'storage-failure'),
    }),
  );

const runPass = (db: SqliteDatabase, input: SupersedeHeldSourceTurnRowsInput, holders: readonly DeclaredHolder[]) => {
  const now = (input.supersededAt ?? new Date()).toISOString();
  const result = emptyResult();
  const emittedKeys = new Set(input.emittedRows.map((row) => storedFormOf(row, input.machine).rowKey));
  const verified = verifyHolders(db, input, holders, emittedKeys);
  result.unverifiedHolders = holders.length - verified.length;
  const sorted = heldTurnsOf(verified);
  const context: PassContext = {
    db,
    emittedKeys,
    held: { byKey: new Map(sorted.map((held) => [held.turn.key, held])), sorted },
    holderKeys: new Set(holders.map((holder) => holder.rowKey)),
    input,
    now,
    records: prepareRecordStatements(db),
    result,
    scope: [input.machine.id, input.harnessKey],
    supersede: prepareSupersedeStatements(db),
  };
  for (const holder of verified) {
    const write = {
      contentHash: holder.stored.contentHash,
      keys: holder.turns.map((turn) => turn.key),
      rowKey: holder.rowKey,
    };
    result.recordsWritten += writeRecord(context.records, input, write, now) ? 1 : 0;
  }
  result.recordsWritten += keepCoverage(
    db,
    [...emittedKeys].filter((key) => !context.holderKeys.has(key)),
    input.harnessKey,
    now,
  );
  supersedeCandidates(context);
  reactivateUncountedRows(context);
  if (result.superseded + result.reactivated > 0) {
    if (usageMachineFleetOrderChanged(db, [input.machine.id])) {
      rebuildUsageMachineFleetOrder(db);
    }
    db.query("UPDATE usage_store_metadata SET value = value + 1 WHERE key = 'generation'").run();
    db.query("UPDATE usage_store_metadata SET value = value + 1 WHERE key = 'machine_fleet_generation'").run();
  }
  return result;
};

/**
 * Records which source turns each verified holder of this pass holds and makes the records of the other
 * emitted rows the import rebuilt coverage-only. Then marks `superseded` every stored active row of this
 * machine and harness that this pass did not emit and whose turns are all proved held: by its record, or for
 * a row stored without one (or with a coverage-only one) by the legacy interval rule. Then makes active
 * again any recorded superseded row one of whose turns is counted in no active row (ADR 0100). One IMMEDIATE
 * transaction; records never advance a generation; `last_seen_at` is never touched; no key changes.
 */
export const supersedeHeldSourceTurnRows = (
  input: SupersedeHeldSourceTurnRowsInput,
): Effect.Effect<SupersedeHeldSourceTurnRowsResult, UsageStoreError> => {
  if (input.machine.id.length === 0 || input.harnessKey.length === 0) {
    return Effect.fail(
      usageStoreError(OPERATION, input.dbPath, 'Machine identity and harness key must be non-empty.', 'invalid-input'),
    );
  }
  const holders: DeclaredHolder[] = input.heldTurns.holders.map(({ row, turns }) => {
    const stored = storedFormOf(row, input.machine);
    return { rowKey: stored.rowKey, sessionless: stored.source.sourceSessionId === null, stored, turns };
  });
  const invalid = declarationError(holders, input.heldTurns.keyVersion, input.heldTurns.sessionLeadMs);
  if (invalid !== null) {
    return Effect.fail(usageStoreError(OPERATION, input.dbPath, invalid, 'invalid-input'));
  }
  return inImmediateTransaction(input.dbPath, OPERATION, (db) => runPass(db, input, holders));
};

export interface KeepSourceTurnCoverageInput {
  readonly dbPath: string;
  /** Every row a pass without a declaration emitted (and imported). */
  readonly emittedRows: readonly UsageRowWithOptionalSource[];
  readonly harnessKey: string;
  readonly machine: UsageMachine;
  readonly recordedAt?: Date;
}

/**
 * For a pass that read no source turns (no declaration): the records of the emitted rows the import rebuilt
 * become coverage-only on their new content, as in a declared pass (ADR 0100, decision 3). Nothing is
 * superseded or reactivated, and no generation moves. Returns the number of records moved.
 */
export const keepSourceTurnCoverage = (input: KeepSourceTurnCoverageInput): Effect.Effect<number, UsageStoreError> => {
  if (input.machine.id.length === 0 || input.harnessKey.length === 0) {
    return Effect.fail(
      usageStoreError(
        COVERAGE_OPERATION,
        input.dbPath,
        'Machine identity and harness key must be non-empty.',
        'invalid-input',
      ),
    );
  }
  const rowKeys = input.emittedRows.map((row) => storedFormOf(row, input.machine).rowKey);
  const now = (input.recordedAt ?? new Date()).toISOString();
  return inImmediateTransaction(input.dbPath, COVERAGE_OPERATION, (db) =>
    keepCoverage(db, rowKeys, input.harnessKey, now),
  );
};
