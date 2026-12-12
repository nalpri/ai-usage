import { createHash } from 'node:crypto';
import path from 'node:path';
import { LocalHistoryError, type LocalHistoryWarning } from '@ai-usage/local-machine/errors';
import {
  LocalHistoryStorage,
  type LocalHistoryStorage as LocalHistoryStorageService,
} from '@ai-usage/local-machine/local-history';
import { approxCost, priceFor } from '@ai-usage/report-core/pricing';
import { MAX_SOURCE_TURNS_PER_ROW } from '@ai-usage/report-core/report-budgets';
import type { HeldSourceTurns, SourceTurn, UsageModelSegment } from '@ai-usage/report-core/types';
import type { TokenCounts } from '@ai-usage/report-core/usage-row';
import { Effect } from 'effect';
import { CURSOR_CSV_MAX_BYTES } from '../history-budgets';
import {
  addNonNegativeSafeIntegers,
  metricValidationWarning,
  parseNonNegativeFiniteNumber,
} from '../metric-validation';

export interface CursorCsvOptions {
  clusterGapMs: number;
  usageExportDir?: string;
  usageExportPaths?: string[];
  user?: string;
}

export interface CursorCsvCluster {
  artifactPath: string;
  calls: number;
  costActual: number;
  costApprox: number;
  costKnown: boolean;
  costQuota: number;
  dominantModel: string;
  endDate: Date;
  modelSegments: UsageModelSegment[];
  models: string[];
  startDate: Date;
  tokens: TokenCounts;
}

export interface CursorCsvTurn {
  artifactPath: string;
  costActual: number;
  costApprox: number;
  costKnown: boolean;
  costQuota: number;
  date: Date;
  model: string;
  tokens: TokenCounts;
}

export interface CursorCsvTurnsResult {
  /** Configured export files or directories that do not exist; each one is also a warning. */
  missingInputs: string[];
  rejectedMetricRecords: number;
  turns: CursorCsvTurn[];
  /**
   * Per file read, in read order, the turns it yielded before the cross-file deduplication: what an
   * earlier pass that read only some of these files would have reconciled (ADR 0098).
   */
  turnsByFile: CursorCsvFileTurns[];
  warnings: LocalHistoryWarning[];
}

export interface CursorCsvFileTurns {
  readonly filePath: string;
  readonly turns: readonly CursorCsvTurn[];
}

/** Two exports that list one turn list it with these fields equal; the second listing is dropped. */
export const cursorCsvTurnKey = (turn: CursorCsvTurn): string =>
  `${turn.date.toISOString()}|${turn.model}|${tokenTotal(turn.tokens)}|${turn.costActual}|${turn.costQuota}`;

/** The turns a pass reading `files` in this order reconciles: deduplicated in read order, sorted by date. */
export const dedupeCursorCsvTurns = (files: readonly CursorCsvFileTurns[]): CursorCsvTurn[] => {
  const seen = new Set<string>();
  const turns: CursorCsvTurn[] = [];
  for (const file of files) {
    for (const turn of file.turns) {
      const key = cursorCsvTurnKey(turn);
      if (!seen.has(key)) {
        seen.add(key);
        turns.push(turn);
      }
    }
  }
  return turns.sort((a, b) => a.date.getTime() - b.date.getTime());
};

export const CURSOR_CSV_INPUT_OPERATION = 'cursorCsv.input';

/**
 * A configured export path that is absent is a misconfiguration the operator must see: a silent
 * empty import would look exactly like "no usage". An existing directory without CSV files is
 * the normal state before the first export and stays quiet.
 */
export const cursorCsvMissingInputWarning = (inputPath: string): LocalHistoryWarning => ({
  harness: 'cursor',
  operation: CURSOR_CSV_INPUT_OPERATION,
  path: inputPath,
  message: `Configured Cursor usage export path does not exist: ${inputPath}`,
});

const REQUIRED_HEADERS = [
  'Date',
  'User',
  'Kind',
  'Model',
  'Input (w/ Cache Write)',
  'Input (w/o Cache Write)',
  'Cache Read',
  'Output Tokens',
  'Cost',
];

const csvError = (operation: string, filePath: string, cause: unknown) =>
  new LocalHistoryError({ operation, path: filePath, cause });

const resolveExportPath = (exportPath: string) => path.resolve(exportPath);

const exportPathsFromDir = (
  storage: LocalHistoryStorageService,
  dirPath: string,
): Effect.Effect<{ missing: boolean; paths: string[] }, LocalHistoryError> =>
  Effect.gen(function* () {
    const resolvedDir = resolveExportPath(dirPath);
    if (!(yield* storage.exists(resolvedDir).pipe(Effect.catch(() => Effect.succeed(false))))) {
      return { missing: true, paths: [] };
    }
    const entries = yield* storage.readDir(resolvedDir);
    return {
      missing: false,
      paths: entries
        .filter((entry) => !entry.isDirectory && entry.name.toLowerCase().endsWith('.csv'))
        .map((entry) => path.join(resolvedDir, entry.name)),
    };
  });

const parseCsvLine = (line: string): string[] => {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (quoted && line[i + 1] === '"') {
        cell += '"';
        i++;
      } else {
        quoted = !quoted;
      }
    } else if (char === ',' && !quoted) {
      cells.push(cell);
      cell = '';
    } else {
      cell += char;
    }
  }
  cells.push(cell);
  return cells;
};

const visitCsvRows = (
  storage: LocalHistoryStorageService,
  filePath: string,
  visit: (row: Record<string, string>) => void,
): Effect.Effect<void, LocalHistoryError> =>
  Effect.gen(function* () {
    let headers: string[] | null = null;
    yield* storage.readLines(
      filePath,
      (line) => {
        if (line.length === 0) {
          return;
        }
        if (headers === null) {
          headers = parseCsvLine(line);
          const missing = REQUIRED_HEADERS.filter((header) => !headers?.includes(header));
          if (missing.length) {
            throw new Error(`Missing Cursor CSV columns: ${missing.join(', ')}`);
          }
          return;
        }
        const values = parseCsvLine(line);
        const row: Record<string, string> = {};
        for (const [index, header] of headers.entries()) {
          row[header] = values[index] ?? '';
        }
        visit({ ...row, __artifactPath: filePath });
      },
      { maxBytes: CURSOR_CSV_MAX_BYTES },
    );
  });

const INTEGER_FIELD_PATTERN = /^\s*(?:\d+|\d{1,3}(?:,\d{3})+)\s*$/;
const COST_FIELD_PATTERN = /^\s*\$?\d+(?:\.\d+)?\s*$/;

const parseInteger = (value: string): number | null => {
  if (!value.trim()) {
    return 0;
  }
  if (!INTEGER_FIELD_PATTERN.test(value)) {
    return null;
  }
  const normalized = value.trim().replaceAll(',', '');
  const parsed = Number(normalized);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
};

const parseCost = (value: string): number | null => {
  if (!value.trim()) {
    return 0;
  }
  if (!COST_FIELD_PATTERN.test(value)) {
    return null;
  }
  const parsed = Number(value.trim().replace('$', ''));
  const validated = parseNonNegativeFiniteNumber(parsed);
  return validated.ok ? validated.value : null;
};

const tokenTotal = (tokens: TokenCounts): number | null => {
  const input = addNonNegativeSafeIntegers(tokens.in, tokens.out);
  if (!input.ok) {
    return null;
  }
  const cache = addNonNegativeSafeIntegers(tokens.cr, tokens.cw);
  if (!cache.ok) {
    return null;
  }
  const total = addNonNegativeSafeIntegers(input.value, cache.value);
  return total.ok ? total.value : null;
};

type CursorCsvRowResult = { status: 'invalid' } | { status: 'skip' } | { status: 'valid'; turn: CursorCsvTurn };

const rowToTurn = (row: Record<string, string>, user?: string): CursorCsvRowResult => {
  if (user && row.User !== user) {
    return { status: 'skip' };
  }
  const date = new Date(row.Date ?? '');
  if (!Number.isFinite(date.getTime())) {
    return { status: 'invalid' };
  }
  const model = row.Model?.trim() || 'cursor';
  const parsedTokens = [
    parseInteger(row['Input (w/o Cache Write)'] ?? ''),
    parseInteger(row['Output Tokens'] ?? ''),
    parseInteger(row['Cache Read'] ?? ''),
    parseInteger(row['Input (w/ Cache Write)'] ?? ''),
  ];
  if (parsedTokens.some((value) => value === null)) {
    return { status: 'invalid' };
  }
  const [input = 0, output = 0, cacheRead = 0, cacheWrite = 0] = parsedTokens as number[];
  const tokens = { in: input, out: output, cr: cacheRead, cw: cacheWrite };
  const total = tokenTotal(tokens);
  if (total === null || total === 0) {
    return total === null ? { status: 'invalid' } : { status: 'skip' };
  }

  const cost = parseCost(row.Cost ?? '');
  if (cost === null) {
    return { status: 'invalid' };
  }
  const kind = row.Kind ?? '';
  const isOnDemand = kind === 'On-Demand';
  const isIncluded = kind === 'Included';
  const { rates, known } = priceFor(model, { at: date });
  return {
    status: 'valid',
    turn: {
      date,
      artifactPath: row.__artifactPath ?? '',
      model,
      tokens,
      costActual: isOnDemand ? cost : 0,
      costQuota: isIncluded ? cost : 0,
      costApprox: approxCost(rates, tokens),
      costKnown: known,
    },
  };
};

const addTokens = (left: TokenCounts, right: TokenCounts): TokenCounts => ({
  in: left.in + right.in,
  out: left.out + right.out,
  cr: left.cr + right.cr,
  cw: left.cw + right.cw,
});

export const clusterFromTurns = (turns: CursorCsvTurn[]): CursorCsvCluster => {
  const modelTokens = new Map<string, number>();
  const modelSegmentsByModel = new Map<string, UsageModelSegment>();
  const models: string[] = [];
  let tokens: TokenCounts = { in: 0, out: 0, cr: 0, cw: 0 };
  let costActual = 0;
  let costQuota = 0;
  let costApprox = 0;
  let costKnown = true;
  for (const turn of turns) {
    if (!modelTokens.has(turn.model)) {
      models.push(turn.model);
    }
    modelTokens.set(turn.model, (modelTokens.get(turn.model) ?? 0) + (tokenTotal(turn.tokens) ?? 0));
    const currentSegment = modelSegmentsByModel.get(turn.model) ?? {
      model: turn.model,
      tokIn: 0,
      tokOut: 0,
      tokCr: 0,
      tokCw: 0,
      costApprox: 0,
      costKnown: true,
    };
    modelSegmentsByModel.set(turn.model, {
      model: turn.model,
      tokIn: currentSegment.tokIn + turn.tokens.in,
      tokOut: currentSegment.tokOut + turn.tokens.out,
      tokCr: currentSegment.tokCr + turn.tokens.cr,
      tokCw: currentSegment.tokCw + turn.tokens.cw,
      costApprox: currentSegment.costApprox + turn.costApprox,
      costKnown: currentSegment.costKnown && turn.costKnown,
    });
    tokens = addTokens(tokens, turn.tokens);
    costActual += turn.costActual;
    costQuota += turn.costQuota;
    costApprox += turn.costApprox;
    costKnown = costKnown && turn.costKnown;
  }
  const dominantModel = [...modelTokens.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? turns[0]?.model ?? 'cursor';
  return {
    artifactPath: turns[0]?.artifactPath ?? '',
    startDate: turns[0]?.date ?? new Date(0),
    endDate: turns.at(-1)?.date ?? turns[0]?.date ?? new Date(0),
    models,
    modelSegments: [...modelSegmentsByModel.values()],
    dominantModel,
    tokens,
    calls: turns.length,
    costActual,
    costQuota,
    costApprox,
    costKnown,
  };
};

/** Turns sorted by date and split wherever two neighbours lie more than `clusterGapMs` apart. */
export const groupCursorCsvTurns = (turns: readonly CursorCsvTurn[], clusterGapMs: number): CursorCsvTurn[][] => {
  const sorted = [...turns].sort((a, b) => a.date.getTime() - b.date.getTime());
  const groups: CursorCsvTurn[][] = [];
  let current: CursorCsvTurn[] = [];
  for (const turn of sorted) {
    const previous = current.at(-1);
    if (previous && turn.date.getTime() - previous.date.getTime() > clusterGapMs) {
      groups.push(current);
      current = [];
    }
    current.push(turn);
  }
  if (current.length) {
    groups.push(current);
  }
  return groups;
};

export const clusterTurns = (turns: CursorCsvTurn[], clusterGapMs: number): CursorCsvCluster[] =>
  groupCursorCsvTurns(turns, clusterGapMs).map(clusterFromTurns);

/**
 * Version of the source turn key below (ADR 0100). Changing `cursorCsvTurnKey` changes every key, so it
 * must raise this version: a record of another version is treated as absent, never matched.
 */
export const CURSOR_SOURCE_TURN_KEY_VERSION = 1;
const CURSOR_SOURCE_TURNS_SKIPPED_OPERATION = 'cursorCsv.sourceTurnsSkipped';

/** One export turn as the store records it: its key is the first 128 bits of the SHA-256 of `cursorCsvTurnKey`. */
export const cursorSourceTurn = (turn: CursorCsvTurn): SourceTurn => ({
  atMs: turn.date.getTime(),
  costActual: turn.costActual,
  costQuota: turn.costQuota,
  key: createHash('sha256').update(cursorCsvTurnKey(turn)).digest('hex').slice(0, 32),
  model: turn.model,
  tokCr: turn.tokens.cr,
  tokCw: turn.tokens.cw,
  tokIn: turn.tokens.in,
  tokOut: turn.tokens.out,
});

/**
 * Which emitted row holds each export turn this pass read (ADR 0100): `heldTurns` runs parallel to `rows`.
 * A row no turn reached is no holder; a holder above `maxTurnsPerRow` is left out with a warning, so its
 * turns are held by nobody this pass and no row is superseded on their account.
 */
export const declareCursorSourceTurns = <Row>(
  rows: readonly Row[],
  heldTurns: readonly (readonly CursorCsvTurn[])[],
  sessionLeadMs: number,
  maxTurnsPerRow: number = MAX_SOURCE_TURNS_PER_ROW,
): { readonly sourceTurns: HeldSourceTurns<Row>; readonly warnings: LocalHistoryWarning[] } => {
  const holders: { row: Row; turns: SourceTurn[] }[] = [];
  let skipped = 0;
  for (const [index, row] of rows.entries()) {
    const turns = heldTurns[index] ?? [];
    if (turns.length > maxTurnsPerRow) {
      skipped++;
    } else if (turns.length > 0) {
      holders.push({ row, turns: turns.map(cursorSourceTurn) });
    }
  }
  const warnings: LocalHistoryWarning[] =
    skipped > 0
      ? [
          {
            harness: 'cursor',
            message: `Cursor source turns not declared for ${skipped} row(s) above ${maxTurnsPerRow} turns`,
            operation: CURSOR_SOURCE_TURNS_SKIPPED_OPERATION,
            // The rows left out, the unit the published sentence counts.
            rejectedRecords: skipped,
          },
        ]
      : [];
  return { sourceTurns: { holders, keyVersion: CURSOR_SOURCE_TURN_KEY_VERSION, sessionLeadMs }, warnings };
};

export const collectCursorCsvTurnsResult = (
  options: CursorCsvOptions,
): Effect.Effect<CursorCsvTurnsResult, LocalHistoryError, LocalHistoryStorageService> =>
  Effect.gen(function* () {
    const storage = yield* LocalHistoryStorage;
    const turnsByFile: CursorCsvFileTurns[] = [];
    const missingInputs: string[] = [];
    let rejectedMetricRecords = 0;
    const configuredPaths = (options.usageExportPaths ?? []).map(resolveExportPath);
    const directory = options.usageExportDir ? yield* exportPathsFromDir(storage, options.usageExportDir) : null;
    if (directory?.missing && options.usageExportDir) {
      missingInputs.push(resolveExportPath(options.usageExportDir));
    }
    for (const filePath of [...configuredPaths, ...(directory?.paths ?? [])]) {
      if (!(yield* storage.exists(filePath).pipe(Effect.catch(() => Effect.succeed(false))))) {
        missingInputs.push(filePath);
        continue;
      }
      const fileTurns: CursorCsvTurn[] = [];
      yield* visitCsvRows(storage, filePath, (row) => {
        const parsed = rowToTurn(row, options.user);
        if (parsed.status === 'invalid') {
          rejectedMetricRecords++;
          return;
        }
        if (parsed.status === 'skip') {
          return;
        }
        fileTurns.push(parsed.turn);
      }).pipe(Effect.mapError((error) => csvError('parseCursorCsv', filePath, error)));
      turnsByFile.push({ filePath, turns: fileTurns });
    }
    const warning = metricValidationWarning('cursor', rejectedMetricRecords);
    return {
      missingInputs,
      rejectedMetricRecords,
      turns: dedupeCursorCsvTurns(turnsByFile),
      turnsByFile,
      warnings: [...missingInputs.map(cursorCsvMissingInputWarning), ...(warning ? [warning] : [])],
    };
  });

export const collectCursorCsvTurns = (
  options: CursorCsvOptions,
): Effect.Effect<CursorCsvTurn[], LocalHistoryError, LocalHistoryStorageService> =>
  collectCursorCsvTurnsResult(options).pipe(Effect.map((result) => result.turns));
