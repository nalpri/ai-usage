// biome-ignore-all lint/style/noExcessiveLinesPerFile: legacy, plan 127
import path from 'node:path';
import type { CodexWorkObservation } from '@ai-usage/report-core/codex-work-observation';
import { isRecord } from '@ai-usage/report-core/datasets';
import { approxCost, priceFor } from '@ai-usage/report-core/pricing';
import type {
  LocalSessionAnalysis,
  SessionDetail,
  SessionDetailChildLink,
  SessionDetailCoverageFact,
  SessionDetailPhase,
  SessionDetailPrompt,
  SessionDetailTokenCounts,
  SessionDetailTurn,
  SessionProjectionFacts,
} from '@ai-usage/report-core/session-detail';
import {
  compactSessionVcsBranchObservations,
  normalizeSessionVcsRepository,
  parseSessionVcsContext,
  type SessionVcsCommit,
  type SessionVcsContext,
  type SessionVcsRepository,
  sessionVcsCommitUrl,
} from '@ai-usage/report-core/session-vcs';
import {
  completeSkillObservationCollection,
  type SkillObservation,
  type SkillObservationCollectionCompleteness,
} from '@ai-usage/report-core/skill-observation';
import type { UsageModelSegment } from '@ai-usage/report-core/types';
import { UNSEGMENTED_MULTI_MODEL_LABEL } from '@ai-usage/report-core/usage-row';
import { Effect, Result } from 'effect';
import {
  CODEX_AVAILABLE_SKILLS_HEADING,
  type CodexSkillCatalogueEntry,
  codexSkillCatalogueObservations,
  codexSkillExecObservations,
  codexSkillObservationCeiling,
  extractCodexSkillCatalogue,
  matchCodexSkillDocuments,
} from '../codex-skill-observation';
import { isMissingHistoryFileError, LocalHistoryError } from '../errors';
import {
  historyPath,
  LocalHistoryStorage,
  type LocalHistoryStorage as LocalHistoryStorageService,
  walkNewestFiles,
} from '../local-history';
import { parseNonNegativeSafeInteger } from '../metric-validation';
import { resolvePaths } from '../platform-paths';
import { deriveSessionLabelFromPrompt } from '../session-label';
import { safeJSON, usablePrompt } from '../text';
import { createCodexWorkObserver } from './codex-work-evidence';

type CodexSubagent =
  | { kind: 'guardian' }
  | { kind: 'review' }
  | { kind: 'thread-spawn'; threadSpawn: Record<string, unknown> };

export type CodexSubagentKind = CodexSubagent['kind'];

/** A finished session's skill evidence bounds, read-only like the session that carries them. */
type ReadonlySkillObservationCompleteness = {
  readonly [Channel in keyof SkillObservationCollectionCompleteness]: Readonly<
    SkillObservationCollectionCompleteness[Channel]
  >;
};

/**
 * A finished Codex session: a value nothing writes after the parser finished, so a cache entry, a
 * resident index entry and an emitted session may share it. Its dates are never mutated either.
 */
export interface CodexSession {
  readonly activeDurationMs: number | null;
  readonly agentNickname: string | null;
  readonly classifierParent: string | null;
  readonly cwd: string | null;
  readonly durationPartial: boolean;
  readonly end: Date | null;
  readonly firstUser: string | null;
  readonly hasTokenUsage: boolean;
  readonly id: string | null;
  /**
   * Tasks Codex materialized from another harness's transcript
   * (`external-import-turn-N`). They carry that harness's conversation, never
   * Codex usage, so they open no turn and attribute no tokens; a rollout made
   * only of them is not a Codex session (`isCodexExternalImport`).
   */
  readonly importedTasks: number;
  readonly lastRejectedMetricAt?: string;
  /** `session_meta.source` when it is a plain string: `exec` for `codex exec`, `cli`, `vscode`… */
  readonly launchSource: string | null;
  /**
   * Lines the prefix gate admitted that the parser then dropped: not valid
   * JSON (a half-written last record) or without a readable timestamp. What
   * they carried is unknown, so a session with any is read as a lower bound
   * and is never classified on what remained (`isCodexExternalImport`).
   */
  readonly malformedLines: number;
  readonly maxTotal: number;
  readonly model: string;
  readonly models: readonly string[];
  readonly observedPriorTokenUsage: boolean;
  /**
   * Records the reader dropped for exceeding the per-line byte bound, set from
   * the read result rather than by the parser, which never sees them. Carried
   * on the session so a cache hit keeps reporting the read as partial.
   */
  readonly oversizedLines: number;
  readonly parent: string | null;
  readonly phases: readonly CodexSessionPhase[];
  readonly rejectedMetricRecords: number;
  /** Distinct rejected skill-observation inputs; shared JSONL failures count once. */
  readonly rejectedSkillObservationRecords: number;
  readonly reportPartial: boolean;
  /** Producer completeness stays split between exposure and invocation evidence. */
  readonly skillObservationCompleteness: ReadonlySkillObservationCompleteness;
  /**
   * Codex declares no skill invocations. These are the `exposed` catalogue and
   * the `inferred` exec reads, kept as separate tiers on one list (ADR 0022).
   */
  readonly skillObservations: readonly SkillObservation[];
  readonly start: Date | null;
  readonly subagentKind: CodexSubagentKind | null;
  readonly subscription: boolean;
  readonly tcr: number;
  readonly threadSource: string | null;
  readonly tin: number;
  readonly tools: number;
  readonly tout: number;
  readonly turns: number;
  /**
   * Lines the prefix gate dropped that this reader cannot place: a declared type outside
   * `CODEX_KNOWN_RECORD_TYPES`, or a prefix that does not follow Codex's line layout. Nothing
   * collected depended on them; the count makes a Codex format change visible (plan 159 packet D).
   */
  readonly unrecognizedRecords: number;
  /** Their type names, at most `MAX_UNRECOGNIZED_CODEX_TYPES`, in order of first sight; a line of another layout has none. */
  readonly unrecognizedTypes: readonly string[];
  readonly vcs?: SessionVcsContext;
  readonly workObservation: CodexWorkObservation | null;
}

export interface CodexSessionPhase {
  readonly effort: string | null;
  readonly end: Date;
  readonly model: string;
  readonly start: Date;
  readonly tcr: number;
  readonly tin: number;
  readonly tout: number;
}

/** The session the parser accumulates while it reads; it leaves the parser as a `CodexSession`. */
type ParsingCodexSession = Omit<
  { -readonly [Field in keyof CodexSession]: CodexSession[Field] },
  'models' | 'phases' | 'skillObservationCompleteness' | 'unrecognizedTypes'
> & {
  models: string[];
  phases: ParsingCodexSessionPhase[];
  skillObservationCompleteness: SkillObservationCollectionCompleteness;
  unrecognizedTypes: string[];
};

type ParsingCodexSessionPhase = { -readonly [Field in keyof CodexSessionPhase]: CodexSessionPhase[Field] };

interface CodexTaskInterval {
  endMs: number;
  startMs: number;
}

export interface CodexThreadMetadata {
  agentNickname: string | null;
  cwd: string | null;
  end: Date | null;
  firstUser: string | null;
  id: string;
  model: string | null;
  parent: string | null;
  start: Date | null;
  subagentKind: CodexSubagentKind | null;
  threadSource: string | null;
}

interface CodexSessionParseResult {
  lines: number;
  parsedLines: number;
  parseMs: number;
  rejectedMetricRecords: number;
  session: CodexSession;
  skippedLines: number;
}

export const CODEX_LINEAGE_MAX_DEPTH = 32;
export const CODEX_DETAIL_MAX_PHASES = 256;
// Prompt identities share the turn budget; bodies stay bounded by bytes.
const CODEX_DETAIL_MAX_PROMPTS = 1024;
const CODEX_DETAIL_MAX_PROMPT_BYTES = 32 * 1024;
const CODEX_DETAIL_MAX_PROMPT_TOTAL_BYTES = 1024 * 1024;
const CODEX_DETAIL_MAX_TURNS = 1024;
const CODEX_DETAIL_DUPLICATE_PROMPT_WINDOW_MS = 1000;

// Forked rollouts stamp copied task events at replay time while preserving the
// task's original second-resolution `started_at`. Genuine task events observed
// in the rollout may also be delivered late. Only an event whose recorded start
// predates the observed rollout can be replayed history; tolerate two seconds of
// timestamp rounding around that boundary.
const CODEX_REPLAYED_TASK_EVENT_LAG_MS = 2000;
const CODEX_SYNTHETIC_TASK_ID = /^rollout-\d+$/u;
// Codex Desktop materializes another harness's transcript (a Claude Code
// session under `~/.claude/projects`) as a rollout whose tasks carry this id
// and whose single token_count reports no usage. On the real corpus
// (2026-11-10) the 309 rollouts with such a task are exactly the entries of
// `~/.codex/external_agent_session_imports.json`, and no other rollout has one.
const CODEX_EXTERNAL_IMPORT_TASK_ID = /^external-import-turn-\d+$/u;

const TRAILING_REPLACEMENT_CHARACTER = /\uFFFD$/u;

export const codexSessionsDir = (storage: LocalHistoryStorageService) => {
  const paths = resolvePaths(storage);
  return paths.codex.sessionsDir;
};

export const hasCodexHistory: Effect.Effect<boolean, LocalHistoryError, LocalHistoryStorageService> = Effect.gen(
  function* () {
    const storage = yield* LocalHistoryStorage;
    return yield* storage.exists(codexSessionsDir(storage));
  },
);

export const codexArchivedSessionsDir = (storage: LocalHistoryStorageService) =>
  resolvePaths(storage).codex.archivedSessionsDir;

const CODEX_ROLLOUT_SUFFIX = '.jsonl';
const CODEX_ARCHIVE_SUFFIX = '.zst';

/** Codex compresses finished rollouts in place: `<stem>.jsonl` becomes `<stem>.jsonl.zst`. */
export const isCodexRolloutFileName = (fileName: string): boolean =>
  fileName.endsWith(CODEX_ROLLOUT_SUFFIX) || fileName.endsWith(`${CODEX_ROLLOUT_SUFFIX}${CODEX_ARCHIVE_SUFFIX}`);

/** The rollout name without its `.jsonl` or `.jsonl.zst` suffix. */
export const codexRolloutStem = (fileName: string): string => {
  const plain = fileName.endsWith(CODEX_ARCHIVE_SUFFIX) ? fileName.slice(0, -CODEX_ARCHIVE_SUFFIX.length) : fileName;
  return plain.endsWith(CODEX_ROLLOUT_SUFFIX) ? plain.slice(0, -CODEX_ROLLOUT_SUFFIX.length) : plain;
};

/**
 * Keep exactly one file per rollout stem. Codex compresses a rollout by
 * writing `<stem>.jsonl.zst` beside `<stem>.jsonl` and removing the source
 * last, skipping any rollout that changes meanwhile, so a plain file is the
 * writer's authoritative form: identical to its archive with the removal
 * pending, or newer when it was rehydrated for a resume, while the archive
 * beside a plain file may still be mid-write. Archiving a thread moves its
 * file into the flat `archived_sessions` directory, so the copy under the
 * active sessions directory is the live one. Remaining ties fall to path
 * order, and the kept paths are returned sorted.
 */
export const resolveCodexRolloutFiles = (files: readonly string[], sessionsDir: string): string[] => {
  const activePrefix = sessionsDir.endsWith(path.sep) ? sessionsDir : `${sessionsDir}${path.sep}`;
  const rank = (filePath: string): number =>
    (filePath.endsWith(CODEX_ARCHIVE_SUFFIX) ? 2 : 0) + (filePath.startsWith(activePrefix) ? 0 : 1);
  const keptByStem = new Map<string, string>();
  for (const filePath of [...files].sort()) {
    const stem = codexRolloutStem(path.basename(filePath));
    const kept = keptByStem.get(stem);
    if (kept === undefined || rank(filePath) < rank(kept)) {
      keptByStem.set(stem, filePath);
    }
  }
  return [...keptByStem.values()].sort();
};

/** One rate-limit snapshot a rollout line recorded, with the time the line was written. */
export interface CodexRecordedRateLimits {
  readonly observedAt: Date;
  readonly rateLimits: Record<string, unknown>;
}

/**
 * The instants an RFC 3339 timestamp spells with a four-digit year. Past them `toISOString` writes an
 * extended year (`+275760-…`) outside the quota observation format.
 */
const EARLIEST_RECORDED_MS = Date.parse('0000-01-01T00:00:00.000Z');
const LATEST_RECORDED_MS = Date.parse('9999-12-31T23:59:59.999Z');

const recordedTimestamp = (value: unknown): Date | null => {
  if (typeof value !== 'string' && typeof value !== 'number') {
    return null;
  }
  const date = new Date(value);
  const time = date.getTime();
  return time >= EARLIEST_RECORDED_MS && time <= LATEST_RECORDED_MS ? date : null;
};

/**
 * The rate-limit snapshot one parsed rollout line carries, or `null`: the
 * line's `payload.rate_limits`, else its `payload.info.rate_limits`, when that
 * is an object, and a `timestamp` (string or number) that reads as a date in years 0000 to 9999.
 * The payload type is not checked. Pure and total; `normalizeCodexRateLimitStatus`
 * (report-core) stays the validation of the windows inside.
 */
export const decodeCodexRateLimitRecord = (record: unknown): CodexRecordedRateLimits | null => {
  if (!(isRecord(record) && isRecord(record.payload))) {
    return null;
  }
  const observedAt = recordedTimestamp(record.timestamp);
  if (!observedAt) {
    return null;
  }
  const { payload } = record;
  const info = isRecord(payload.info) ? payload.info : null;
  let rateLimits: Record<string, unknown> | null = null;
  if (isRecord(payload.rate_limits)) {
    rateLimits = payload.rate_limits;
  } else if (isRecord(info?.rate_limits)) {
    rateLimits = info.rate_limits;
  }
  return rateLimits ? { observedAt, rateLimits } : null;
};

/** A JSON `\u` escape of one of the characters of `rate_limits`, in either hex case. */
const ESCAPED_RATE_LIMITS_CHARACTER = /[\x5c]u00(?:5f|6[159cd]|7[234])/i;

/**
 * Whether a raw rollout line may hold a record `decodeCodexRateLimitRecord`
 * accepts: such a record has a `rate_limits` key, which the line spells either
 * literally or with at least one of its characters as a `\u` escape. Never
 * false for a line the decoder accepts; true for some lines it refuses, which
 * then cost one parse each (a line that names the field in a string, or
 * escapes one of those characters elsewhere).
 */
const mayHoldCodexRateLimitRecord = (line: string): boolean =>
  line.includes('rate_limits') || ESCAPED_RATE_LIMITS_CHARACTER.test(line);

/**
 * `decodeCodexRateLimitRecord` of one raw rollout line, parsing only a line
 * that may hold one. The quota backfill uses this for plain and archived rollouts.
 * Malformed JSON is `null`.
 */
export const decodeCodexRateLimitLine = (line: string): CodexRecordedRateLimits | null =>
  mayHoldCodexRateLimitRecord(line) ? decodeCodexRateLimitRecord(safeJSON(line)) : null;

export interface CodexRolloutFileList {
  /**
   * Why `archived_sessions` contributed no files: its walk failed (a symlink,
   * not a directory, unreadable, removed mid-walk, or over a scan budget).
   * The archived directory is secondary, so this costs its rollouts rather than
   * the source; a failed walk of the active directory still fails the list.
   */
  readonly archivedWalkFailure: LocalHistoryError | null;
  /** One file per rollout stem, as `resolveCodexRolloutFiles` keeps them. */
  readonly files: string[];
  /**
   * Rollout files past the file budget that the walks of both directories left out; the most
   * recently changed ones were kept (ADR 0095). An omitted file is indistinguishable from a pruned
   * one, so a list with omitted files is incomplete the way one without `archived_sessions` is.
   */
  readonly omittedFiles: number;
  /** The rollout stems of the omitted files. */
  readonly omittedStems: ReadonlySet<string>;
}

/**
 * Why the list may lack a rollout, as a typed failure for a reader that must not answer "absent":
 * the failed archived walk, or a `walkFiles.completenessLimit` failure when the file budget left
 * rollouts out. `null` when every rollout was listed.
 */
export const codexRolloutListFailure = (
  list: Pick<CodexRolloutFileList, 'archivedWalkFailure' | 'omittedFiles'>,
): LocalHistoryError | null => {
  if (list.archivedWalkFailure) {
    return list.archivedWalkFailure;
  }
  return list.omittedFiles > 0
    ? new LocalHistoryError({
        operation: 'walkFiles.completenessLimit',
        cause: new Error(`${list.omittedFiles} Codex rollout file(s) past the file budget were not listed.`),
      })
    : null;
};

/** Whether the list may lack a rollout: `archived_sessions` was not listed or the file budget left rollouts out. */
export const codexRolloutListIncomplete = (
  list: Pick<CodexRolloutFileList, 'archivedWalkFailure' | 'omittedFiles'>,
): boolean => list.archivedWalkFailure !== null || list.omittedFiles > 0;

/** `listCodexRolloutFiles` under another file budget per directory; the collector's tests use it. */
export const listCodexRolloutFilesWith = (budgets: {
  maxFiles?: number;
}): Effect.Effect<CodexRolloutFileList, LocalHistoryError, LocalHistoryStorageService> =>
  Effect.gen(function* () {
    const storage = yield* LocalHistoryStorage;
    const sessionsDir = codexSessionsDir(storage);
    const active = yield* walkNewestFiles(storage, sessionsDir, isCodexRolloutFileName, codexRolloutStem, budgets);
    const archived = yield* Effect.result(
      walkNewestFiles(storage, codexArchivedSessionsDir(storage), isCodexRolloutFileName, codexRolloutStem, budgets),
    );
    const walks = Result.isSuccess(archived) ? [active, archived.success] : [active];
    return {
      archivedWalkFailure: Result.isFailure(archived) ? archived.failure : null,
      files: resolveCodexRolloutFiles(
        walks.flatMap((walk) => walk.files),
        sessionsDir,
      ),
      omittedFiles: walks.reduce((total, walk) => total + walk.omittedFiles, 0),
      omittedStems: new Set(walks.flatMap((walk) => [...walk.omittedKeys])),
    };
  });

export const listCodexRolloutFiles: Effect.Effect<CodexRolloutFileList, LocalHistoryError, LocalHistoryStorageService> =
  listCodexRolloutFilesWith({});

/**
 * Where a listed rollout can have gone before it was read: Codex compresses a
 * plain rollout to `<path>.zst` and then removes the plain file, and archiving
 * a thread moves its file, plain or compressed, into `archived_sessions`.
 */
export const codexRolloutFallbackPaths = (filePath: string, archivedSessionsDir: string): string[] => {
  const fileName = path.basename(filePath);
  const plainName = `${codexRolloutStem(fileName)}${CODEX_ROLLOUT_SUFFIX}`;
  const fallbacks = fileName.endsWith(CODEX_ARCHIVE_SUFFIX) ? [] : [`${filePath}${CODEX_ARCHIVE_SUFFIX}`];
  if (path.dirname(filePath) !== archivedSessionsDir) {
    fallbacks.push(
      path.join(archivedSessionsDir, plainName),
      path.join(archivedSessionsDir, `${plainName}${CODEX_ARCHIVE_SUFFIX}`),
    );
  }
  return fallbacks;
};

/**
 * Read a listed rollout, following it to its next form when it vanished
 * between the listing and the read (`ENOENT`, including after its lines were
 * visited). `read` runs once per attempt and must start fresh state each time,
 * since an attempt that failed may already have visited lines. Any other
 * failure, or the rollout missing in every form, fails with the first error.
 */
export const readCodexRolloutWithFallback = <A>(
  storage: LocalHistoryStorageService,
  filePath: string,
  read: (candidatePath: string) => Effect.Effect<A, LocalHistoryError>,
): Effect.Effect<{ readonly path: string; readonly value: A }, LocalHistoryError> =>
  Effect.gen(function* () {
    const fallbacks = codexRolloutFallbackPaths(filePath, codexArchivedSessionsDir(storage));
    const first = yield* Effect.result(read(filePath));
    if (Result.isSuccess(first)) {
      return { path: filePath, value: first.success };
    }
    if (!isMissingHistoryFileError(first.failure)) {
      return yield* Effect.fail(first.failure);
    }
    for (const candidatePath of fallbacks) {
      const attempt = yield* Effect.result(read(candidatePath));
      if (Result.isSuccess(attempt)) {
        return { path: candidatePath, value: attempt.success };
      }
      if (!isMissingHistoryFileError(attempt.failure)) {
        return yield* Effect.fail(attempt.failure);
      }
    }
    return yield* Effect.fail(first.failure);
  });

/**
 * Session ids a rollout file name can carry: the whole stem, then every suffix
 * after a `-` (`rollout-<timestamp>-<id>` names the id last), most specific
 * first.
 */
export const codexRolloutSessionIdCandidates = (fileName: string): string[] => {
  const stem = codexRolloutStem(fileName);
  const candidates = [stem];
  for (let separator = stem.indexOf('-'); separator >= 0; separator = stem.indexOf('-', separator + 1)) {
    candidates.push(stem.slice(separator + 1));
  }
  return candidates;
};

export const codexStateDbCandidates = (storage: LocalHistoryStorageService) => [
  historyPath(storage, '.codex', 'state_5.sqlite'),
  historyPath(storage, '.codex', 'sqlite', 'state_5.sqlite'),
];

export const THREAD_METADATA_SQL = `
select
  id,
  cwd,
  first_user_message as firstUser,
  source,
  thread_source as threadSource,
  model,
  created_at as createdAt,
  updated_at as updatedAt
from threads
`;

export interface CodexThreadMetadataRow {
  createdAt?: number | null;
  cwd?: string | null;
  firstUser?: string | null;
  id: string;
  model?: string | null;
  source?: string | null;
  threadSource?: string | null;
  updatedAt?: number | null;
}

export interface CodexThreadSpawnEdgeRow {
  child?: string | null;
  parent?: string | null;
}

/**
 * Child threads of one session as the detail contract states them. A spawn
 * edge proves parentage, not the task that launched the child, so every link
 * leaves its spawning turn unknown and the coverage fact says why.
 */
export interface CodexChildLinks {
  childDiscovery: SessionDetailCoverageFact;
  children: SessionDetailChildLink[];
}

export const codexChildLinksWithoutDatabase = (): CodexChildLinks => ({
  childDiscovery: { omittedCount: null, reasons: ['harness-no-child-evidence'], status: 'unavailable' },
  children: [],
});

export const codexChildLinksFromEdges = (
  parentSessionId: string,
  edges: readonly CodexThreadSpawnEdgeRow[],
  nicknames: ReadonlyMap<string, string | null>,
  maximumChildren: number,
): CodexChildLinks => {
  const childIds = new Set<string>();
  for (const edge of edges) {
    const child = nonEmpty(edge.child);
    if (child && nonEmpty(edge.parent) === parentSessionId && child !== parentSessionId) {
      childIds.add(child);
    }
  }
  const ordered = [...childIds].sort((left, right) => left.localeCompare(right));
  const children: SessionDetailChildLink[] = ordered.slice(0, maximumChildren).map((child) => ({
    agentType: null,
    evidence: 'codex-thread-edge',
    label: nicknames.get(child) ?? null,
    sourceSessionId: child,
    spawnTurnIndex: null,
  }));
  const omitted = ordered.length - children.length;
  if (children.length === 0 && omitted === 0) {
    return { childDiscovery: { omittedCount: 0, reasons: [], status: 'complete' }, children };
  }
  return {
    childDiscovery: {
      omittedCount: omitted,
      reasons: omitted > 0 ? ['harness-no-spawn-evidence', 'child-budget'] : ['harness-no-spawn-evidence'],
      status: 'partial',
    },
    children,
  };
};

export const codexParentsFromEdges = (edges: readonly CodexThreadSpawnEdgeRow[]): Map<string, string> => {
  const candidates = new Map<string, Set<string>>();
  for (const edge of edges) {
    const child = nonEmpty(edge.child);
    const parent = nonEmpty(edge.parent);
    if (!(child && parent)) {
      continue;
    }
    const parents = candidates.getOrInsertComputed(child, () => new Set<string>());
    parents.add(parent);
  }

  const parents = new Map<string, string>();
  for (const [child, parentCandidates] of candidates) {
    if (parentCandidates.size === 1) {
      const parent = parentCandidates.values().next().value;
      if (parent) {
        parents.set(child, parent);
      }
    }
  }
  return parents;
};

const unixDate = (seconds: unknown): Date | null => {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) {
    return null;
  }
  const date = new Date(seconds * 1000);
  return Number.isFinite(date.getTime()) ? date : null;
};

export const nonEmpty = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
};

const agentNicknameFromSource = (source: string | null | undefined): string | null => {
  if (!source) {
    return null;
  }
  const spawn = threadSpawnFromSource(safeJSON(source));
  return nonEmpty(spawn?.agent_nickname) ?? nonEmpty(spawn?.agent_role);
};

export const codexThreadMetadataFromRow = (
  row: CodexThreadMetadataRow,
  parent: string | null,
): CodexThreadMetadata | null => {
  const id = nonEmpty(row.id);
  if (!id) {
    return null;
  }
  const subagent = codexSubagentFromSource(row.source);
  return {
    id,
    parent,
    cwd: nonEmpty(row.cwd),
    firstUser: nonEmpty(row.firstUser),
    threadSource: nonEmpty(row.threadSource),
    agentNickname: agentNicknameFromSource(row.source),
    subagentKind: subagent?.kind ?? null,
    model: nonEmpty(row.model),
    start: unixDate(row.createdAt),
    end: unixDate(row.updatedAt),
  };
};

const emptySession = (): ParsingCodexSession => ({
  workObservation: null,
  activeDurationMs: null,
  classifierParent: null,
  id: null,
  parent: null,
  durationPartial: false,
  reportPartial: false,
  observedPriorTokenUsage: false,
  malformedLines: 0,
  oversizedLines: 0,
  rejectedMetricRecords: 0,
  rejectedSkillObservationRecords: 0,
  start: null,
  end: null,
  cwd: null,
  model: 'codex',
  models: [],
  phases: [],
  skillObservations: [],
  skillObservationCompleteness: completeSkillObservationCollection(),
  subagentKind: null,
  launchSource: null,
  threadSource: null,
  agentNickname: null,
  subscription: false,
  firstUser: null,
  turns: 0,
  tools: 0,
  maxTotal: 0,
  tin: 0,
  tcr: 0,
  tout: 0,
  hasTokenUsage: false,
  importedTasks: 0,
  unrecognizedRecords: 0,
  unrecognizedTypes: [],
});

const emptyDetailTokens = (): SessionDetailTokenCounts => ({
  cacheRead: 0,
  cacheWrite: 0,
  input: 0,
  output: 0,
  total: 0,
});

const addDetailTokens = (target: SessionDetailTokenCounts, delta: SessionDetailTokenCounts): void => {
  target.cacheRead += delta.cacheRead;
  target.cacheWrite += delta.cacheWrite;
  target.input += delta.input;
  target.output += delta.output;
  target.total += delta.total;
};

const phaseTokenTotal = (phase: CodexSessionPhase): number => phase.tin + phase.tcr + phase.tout;

const dominantCodexModel = (session: CodexSession): string => {
  const totals = new Map<string, number>();
  for (const phase of session.phases) {
    totals.set(phase.model, (totals.get(phase.model) ?? 0) + phaseTokenTotal(phase));
  }
  let dominantModel = session.models[0] ?? session.model;
  let dominantTokens = -1;
  for (const model of session.models) {
    const tokens = totals.get(model) ?? 0;
    if (tokens > dominantTokens) {
      dominantModel = model;
      dominantTokens = tokens;
    }
  }
  return dominantModel;
};

const mergedIntervalDurationMs = (intervals: CodexTaskInterval[]): number => {
  const sortedIntervals = [...intervals].sort((left, right) => left.startMs - right.startMs);
  let mergedEndMs: number | null = null;
  let mergedStartMs: number | null = null;
  let totalMs = 0;
  for (const interval of sortedIntervals) {
    if (mergedStartMs === null || mergedEndMs === null) {
      mergedStartMs = interval.startMs;
      mergedEndMs = interval.endMs;
      continue;
    }
    if (interval.startMs <= mergedEndMs) {
      mergedEndMs = Math.max(mergedEndMs, interval.endMs);
      continue;
    }
    totalMs += mergedEndMs - mergedStartMs;
    mergedStartMs = interval.startMs;
    mergedEndMs = interval.endMs;
  }
  if (mergedStartMs !== null && mergedEndMs !== null) {
    totalMs += mergedEndMs - mergedStartMs;
  }
  return totalMs;
};

const textFromContent = (content: unknown): string | null => {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return null;
  }
  for (const item of content) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const record = item as Record<string, unknown>;
    const text = nonEmpty(record.text) ?? nonEmpty(record.input_text);
    if (text) {
      return text;
    }
  }
  return null;
};

const userTextFromPayload = (payload: Record<string, unknown>): string | null => {
  if (payload.type === 'message' && payload.role === 'user') {
    return textFromContent(payload.content);
  }
  if (payload.type === 'user_message') {
    return nonEmpty(payload.message) ?? nonEmpty(payload.text) ?? textFromContent(payload.content);
  }
  return null;
};

const codexLinePrefix = (line: string) => (line.length > 300 ? line.slice(0, 300) : line);

/**
 * Every top-level record `type` this reader knows, the most frequent first (the known-prefix test tries
 * them in this order). A line the prefix gate drops with another type, or of another layout, is
 * counted and named as unrecognized; a line the gate admits never is.
 */
const CODEX_KNOWN_RECORD_TYPES: readonly string[] = [
  // Consulted by this parser.
  'response_item',
  'event_msg',
  'turn_context',
  // Ordinary responses repeat token_count. Only a matching compacted record identifies a separate call.
  'token_usage_record',
  // Not read: agent-to-agent message metadata, without model usage or cost.
  'inter_agent_communication_metadata',
  // Not read: a snapshot of the session's state, without model usage or cost.
  'world_state',
  // Consulted by this parser.
  'session_meta',
  'compacted',
];

/** Distinct unrecognized type names kept per session and per collection pass. */
export const MAX_UNRECOGNIZED_CODEX_TYPES = 8;

/**
 * The record type of a Codex line, read from the prefix without a parse (plan 159 design decision
 * 3): Codex writes `{"timestamp":"…",`, an `"ordinal":N,` in most rollouts, then `"type":"<t>"`. A
 * line of another layout, or a type outside this name shape, has no readable type.
 */
const CODEX_RECORD_PREFIX = /^\{"timestamp":"[^"]*",(?:"ordinal":[0-9]{1,16},)?"type":"([A-Za-z0-9._-]{1,64})"/;

/**
 * The same layout with one of the known types: one anchored test answers nearly every dropped line,
 * and only a line it rejects pays for reading the type name. The names hold no pattern character.
 */
const CODEX_KNOWN_RECORD_PREFIX = new RegExp(
  `^\\{"timestamp":"[^"]*",(?:"ordinal":[0-9]{1,16},)?"type":"(?:${CODEX_KNOWN_RECORD_TYPES.join('|')})"`,
);

/** What the prefix of a line the gate dropped says: a type this reader knows, or not (with the type's name when readable). */
type CodexDroppedLine = { readonly kind: 'known' } | { readonly kind: 'unrecognized'; readonly name: string | null };

const KNOWN_DROPPED_LINE: CodexDroppedLine = { kind: 'known' };

const classifyCodexDroppedLine = (prefix: string): CodexDroppedLine =>
  CODEX_KNOWN_RECORD_PREFIX.test(prefix)
    ? KNOWN_DROPPED_LINE
    : { kind: 'unrecognized', name: CODEX_RECORD_PREFIX.exec(prefix)?.[1] ?? null };

const isCodexToolCallPrefix = (prefix: string) =>
  prefix.includes('"type":"function_call"') ||
  prefix.includes('"type":"custom_tool_call"') ||
  prefix.includes('"type":"web_search_call"') ||
  prefix.includes('"type":"tool_search_call"');

/**
 * Codex injects its skill catalogue into a developer message, which the normal
 * event gate deliberately skips: those lines run to tens of kilobytes and
 * extracting every one of them across a full history sweep is not free. A line
 * that reaches this gate and then fails to parse is counted as unreadable
 * exposure evidence, so a partial write of the catalogue cannot certify the
 * exposure channel as complete.
 *
 * So the catalogue is admitted in two stages. The cheap prefix test below runs
 * on the first 300 bytes like every other gate; only a line that already looks
 * like a developer message pays for a full-line substring scan, and only a line
 * that actually contains the catalogue heading is inspected for entries.
 */
const isCodexDeveloperMessagePrefix = (prefix: string) =>
  prefix.includes('"role":"developer"') || prefix.includes('"role": "developer"');

const isCodexSkillCatalogueLine = (prefix: string, line: string) =>
  isCodexDeveloperMessagePrefix(prefix) && line.includes(CODEX_AVAILABLE_SKILLS_HEADING);

const shouldParseCodexPrefix = (prefix: string) =>
  prefix.includes('token_count') ||
  prefix.includes('session_meta') ||
  prefix.includes('turn_context') ||
  prefix.includes('task_started') ||
  prefix.includes('task_complete') ||
  prefix.includes('turn_aborted') ||
  prefix.includes('user_message') ||
  prefix.includes('"role":"user"') ||
  prefix.includes('"role": "user"');

/** What tokens are attributed to until a context or a response names a model. */
const UNNAMED_CODEX_MODEL = 'codex';

/** A confirmed compaction recorded before the context that attributes its task. */
interface EarlyCodexCompaction {
  at: Date;
  delta: SessionDetailTokenCounts;
  /** Null when the response names no model: the context of the task then does. */
  model: string | null;
}

interface MutableCodexTask {
  canonicalPromptSeen: boolean;
  /** Held until the context, the end of the task or the end of the file; a replayed task holds none. */
  earlyCompactions: EarlyCodexCompaction[];
  effort: string | null;
  /** The task counts as a turn: its context was recorded, or it ended with only a compaction to show. */
  hasContext: boolean;
  lastPromptAt: Date | null;
  lastPromptNormalized: string | null;
  model: string;
  /** Tokens per model in effect when they were recorded, so a task that switched models is priced like its phases. */
  modelTokens: Map<string, SessionDetailTokenCounts>;
  observedEnd: Date;
  pendingResponsePrompt: { at: Date; text: string } | null;
  promptIds: string[];
  replayed: boolean;
  start: Date;
  /** Whether the task recorded its own start, the only evidence that tells a live task from a copied one. */
  startRecorded: boolean;
  tokens: SessionDetailTokenCounts;
  tools: number;
  turnId: string;
}

/** A turn that recorded compactions and no context. */
interface CodexCompactionTurn {
  end: Date;
  task: MutableCodexTask;
}

interface CodexTokenSnapshot {
  cacheRead: number;
  input: number;
  output: number;
  total: number;
}

/** Only confirmed compactions need replay protection. Bound both their count and retained identifiers. */
const MAX_COMPACTION_RESPONSES = 4096;
const MAX_RESPONSE_ID_LENGTH = 512;
// A single usage record contains identifiers and three counter groups. Never pin a full history line.
const MAX_PENDING_RESPONSE_LENGTH = 16 * 1024;
const OVERSIZED_RESPONSE = Symbol('oversized Codex usage record');

interface CodexTokenContext {
  readonly effort: string | null;
  readonly model: string;
}

export type CodexUsageOwnership = 'root' | 'session' | 'unknown';

const truncatePrompt = (text: string, maximumBytes: number): { text: string; truncated: boolean } => {
  const encoded = Buffer.from(text, 'utf8');
  if (encoded.byteLength <= maximumBytes) {
    return { text, truncated: false };
  }
  return {
    text: encoded.subarray(0, maximumBytes).toString('utf8').replace(TRAILING_REPLACEMENT_CHARACTER, ''),
    truncated: true,
  };
};

const CODEX_COMMIT_HASH = /^[0-9a-fA-F]{1,64}$/;

const codexVcsFromSessionMeta = (payload: Record<string, unknown>, at: Date): SessionVcsContext | undefined => {
  if (!isRecord(payload.git)) {
    return;
  }
  const git = payload.git;
  let partial = false;
  let repository: SessionVcsRepository | null = null;
  if (typeof git.repository_url === 'string') {
    repository = normalizeSessionVcsRepository(git.repository_url, 'harness-recorded');
    partial = repository === null;
  } else if (git.repository_url !== undefined) {
    partial = true;
  }
  const branchObservations = typeof git.branch === 'string' ? [{ name: git.branch, observedAt: at.toISOString() }] : [];
  if (git.branch !== undefined && typeof git.branch !== 'string') {
    partial = true;
  }
  const branches = compactSessionVcsBranchObservations(branchObservations, 'harness-recorded', repository);
  partial ||= branches.partial;
  let headCommit: SessionVcsCommit | null = null;
  if (typeof git.commit_hash === 'string' && CODEX_COMMIT_HASH.test(git.commit_hash)) {
    const hash = git.commit_hash.toLowerCase();
    headCommit = {
      hash,
      observedAt: at.toISOString(),
      provenance: 'harness-recorded' as const,
      webUrl: repository ? sessionVcsCommitUrl(repository, hash) : null,
    };
  } else if (git.commit_hash !== undefined) {
    partial = true;
  }
  return parseSessionVcsContext({
    branches: branches.spans,
    headCommit,
    partial,
    pullRequests: [],
    repository,
  });
};

/** Concatenate a developer message's text blocks, so the catalogue can be found in them. */
const codexDeveloperMessageText = (payload: Record<string, unknown>): string => {
  const { content } = payload;
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return '';
  }
  const texts: string[] = [];
  for (const block of content) {
    if (isRecord(block) && typeof block.text === 'string') {
      texts.push(block.text);
    }
  }
  return texts.join('\n');
};

/** The identity Codex gives a tool call, used so a re-scan re-imports idempotently. */
const codexToolCallId = (payload: Record<string, unknown>, fallbackIndex: number): string =>
  nonEmpty(payload.call_id) ?? nonEmpty(payload.id) ?? `record-${fallbackIndex}`;

/**
 * The raw command blob a Codex tool call carries, whichever record shape it
 * uses. It is handed on unparsed: `matchCodexSkillDocuments` owns decoding,
 * because the blob is JSON or a JavaScript snippet rather than a shell string
 * and matching it raw captures command text.
 */
const codexToolCallCommandBlob = (payload: Record<string, unknown>): string | null => {
  if (typeof payload.input === 'string') {
    return payload.input;
  }
  if (typeof payload.arguments === 'string') {
    return payload.arguments;
  }
  const action = isRecord(payload.action) ? payload.action : null;
  return action && Array.isArray(action.command) ? JSON.stringify({ command: action.command }) : null;
};

/**
 * The tool calls that can run a shell command, as an **allowlist**.
 *
 * A denylist was wrong in kind, not just in membership: any tool it had not
 * heard of — and a census of the real corpus turns up `wait`, `wait_agent`,
 * `send_message`, `list_agents`, `followup_task`, `spawn_agent`,
 * `interrupt_agent` — had its raw argument fed to the matcher, so an agent
 * prompt or a patch body quoting a path became an inferred invocation. Only
 * these names run commands; an unknown tool contributes nothing.
 *
 * Grounded in the corpus: every `SKILL.md`-bearing tool call is
 * `custom_tool_call`/`exec`, and `exec_command` is the only other exec-shaped
 * name present. The shell variants are included for forward tolerance.
 */
const CODEX_EXEC_TOOL_NAMES: ReadonlySet<string> = new Set(['exec', 'exec_command', 'local_shell', 'shell']);

/** `local_shell_call` carries its command in `action` and may name no tool. */
const CODEX_EXEC_TOOL_TYPES: ReadonlySet<string> = new Set(['local_shell_call']);

const isCodexExecToolCall = (payload: Record<string, unknown>): boolean => {
  if (typeof payload.type === 'string' && CODEX_EXEC_TOOL_TYPES.has(payload.type)) {
    return true;
  }
  return typeof payload.name === 'string' && CODEX_EXEC_TOOL_NAMES.has(payload.name);
};

interface PendingCodexExecSignal {
  at: Date;
  callId: string;
  entries: CodexSkillCatalogueEntry[];
}

interface PendingCodexCatalogueSignal {
  at: Date;
  entries: CodexSkillCatalogueEntry[];
}

export const createCodexSessionParser = (captureDetail = false, evidenceOnly = false) => {
  const workObserver = createCodexWorkObserver();
  const session = emptySession();
  const completedTasks: (MutableCodexTask & { durationMs: number; end: Date })[] = [];
  const observedTaskIntervals: CodexTaskInterval[] = [];
  const openTasks = new Map<string, MutableCodexTask>();
  const prompts: SessionDetailPrompt[] = [];
  // Buffered rather than projected inline: the session id and cwd arrive with
  // session_meta, and only matched names and paths are retained — never the
  // command string, which is unbounded and carries whatever the model typed.
  const pendingExecSignals: PendingCodexExecSignal[] = [];
  let pendingCatalogue: PendingCodexCatalogueSignal | null = null;
  let skillSignalIndex = 0;
  let invocationSignalsTruncated = false;
  let unplacedExposureSignals = 0;
  let unplacedInvocationSignals = 0;
  // Counted per channel, never shared: an unreadable line is lost skill
  // evidence only for the channel it could have carried.
  let unreadableExposureLines = 0;
  let unreadableInvocationLines = 0;
  let lines = 0;
  let parsedLines = 0;
  let skippedLines = 0;
  let currentEffort: string | null = null;
  let currentModel = UNNAMED_CODEX_MODEL;
  let hasContextualTokenSnapshot = false;
  let childRollout = false;
  let inheritedHistory = false;
  let childBirth: Date | null = null;
  let childTokenTurnId: string | null = null;
  // Paginated rollouts may omit the first native task_started and wrap its
  // context in a synthetic rollout-N task. Keep bounded token buckets until
  // the matching completion supplies the original start, never the replay time.
  let unanchoredTokens: {
    turnId: string;
    buckets: { model: string; effort: string | null; tokens: SessionDetailTokenCounts }[];
  } | null = null;
  let legacyMaxTokens: { at: Date; snapshot: CodexTokenSnapshot } | null = null;
  let previousTokens: CodexTokenSnapshot | null = null;
  let compactionPhase: CodexSessionPhase | null = null;
  let pendingResponseLine: string | typeof OVERSIZED_RESPONSE | null = null;
  const compactionResponses = new Set<string>();
  /** Compaction turns recorded before any model was named, held until the session names one. */
  const unnamedCompactionTurns: CodexCompactionTurn[] = [];
  let promptBytes = 0;
  let promptIdentitiesOmitted = 0;
  let promptBodiesOmitted = 0;
  let anchoredTaskCount = 0;
  let promptsTruncated = false;
  let taskObservedEnd: Date | null = null;
  let taskObservedStart: Date | null = null;
  let finalized = false;
  let timingPartial = false;
  const parseStartedAt = Date.now();

  const latestOpenTask = (): MutableCodexTask | null => {
    let latest: MutableCodexTask | null = null;
    for (const task of openTasks.values()) {
      if (!task.replayed) {
        latest = task;
      }
    }
    return latest;
  };

  const observeTask = (task: MutableCodexTask, at: Date): void => {
    if (at > task.observedEnd) {
      task.observedEnd = at;
    }
  };

  const addModel = (model: string): void => {
    if (!(session.models.includes(model) || session.models.length >= CODEX_DETAIL_MAX_PHASES)) {
      session.models.push(model);
    }
  };

  const ensurePhase = (at: Date, start?: Date, context?: CodexTokenContext): ParsingCodexSessionPhase | null => {
    const { model, effort } = context ?? { model: currentModel, effort: currentEffort };
    const last = session.phases.at(-1);
    if (last?.model === model && last.effort === effort) {
      if (at > last.end) {
        last.end = at;
      }
      return last;
    }
    if (session.phases.length >= CODEX_DETAIL_MAX_PHASES) {
      return last ?? null;
    }
    if (last && at > last.end) {
      last.end = at;
    }
    // Returning from a distinct compaction model is a transition within the original task.
    const phaseStart = start ?? (last === compactionPhase ? last.end : latestOpenTask()?.start) ?? at;
    const phase = {
      effort,
      end: at < phaseStart ? phaseStart : at,
      model,
      start: phaseStart,
      tcr: 0,
      tin: 0,
      tout: 0,
    };
    session.phases.push(phase);
    compactionPhase = context ? phase : null;
    return phase;
  };

  const appendPrompt = (task: MutableCodexTask, text: string, at: Date): void => {
    const normalized = usablePrompt(text);
    if (!normalized) {
      return;
    }
    if (!session.firstUser) {
      session.firstUser = deriveSessionLabelFromPrompt(text);
    }
    if (!captureDetail) {
      return;
    }
    const adjacentDuplicate =
      normalized === task.lastPromptNormalized &&
      task.lastPromptAt !== null &&
      Math.abs(at.getTime() - task.lastPromptAt.getTime()) <= CODEX_DETAIL_DUPLICATE_PROMPT_WINDOW_MS;
    if (adjacentDuplicate) {
      task.lastPromptAt = at;
      return;
    }
    task.lastPromptAt = at;
    task.lastPromptNormalized = normalized;
    if (prompts.length >= CODEX_DETAIL_MAX_PROMPTS) {
      promptsTruncated = true;
      promptIdentitiesOmitted += 1;
      return;
    }
    // The identity is kept past the body budget so the task still groups as
    // a prompt-led round; only the body is dropped, and the drop is counted.
    const remainingBytes = CODEX_DETAIL_MAX_PROMPT_TOTAL_BYTES - promptBytes;
    const maximumBytes = Math.min(CODEX_DETAIL_MAX_PROMPT_BYTES, Math.max(0, remainingBytes));
    const bounded = remainingBytes > 0 ? truncatePrompt(text.trim(), maximumBytes) : { text: '', truncated: true };
    if (!bounded.text) {
      promptsTruncated = true;
      promptBodiesOmitted += 1;
    } else if (Buffer.byteLength(text.trim(), 'utf8') > remainingBytes) {
      promptsTruncated = true;
    }
    const prompt = {
      id: `prompt-${prompts.length + 1}`,
      text: bounded.text,
      timestamp: at.toISOString(),
      truncated: bounded.text ? bounded.truncated : true,
    };
    prompts.push(prompt);
    promptBytes += Buffer.byteLength(prompt.text, 'utf8');
    task.promptIds.push(prompt.id);
  };

  const recordPrompt = (task: MutableCodexTask | null, text: string, at: Date, canonical: boolean): void => {
    if (!task?.hasContext) {
      return;
    }
    observeTask(task, at);
    if (!canonical) {
      task.pendingResponsePrompt = { at, text };
      return;
    }
    task.canonicalPromptSeen = true;
    task.pendingResponsePrompt = null;
    appendPrompt(task, text, at);
  };

  const flushResponsePrompt = (task: MutableCodexTask): void => {
    if (!(task.canonicalPromptSeen || !task.pendingResponsePrompt)) {
      const pendingPrompt = task.pendingResponsePrompt;
      task.pendingResponsePrompt = null;
      appendPrompt(task, pendingPrompt.text, pendingPrompt.at);
    }
  };

  const tokenSnapshotFrom = (value: unknown): CodexTokenSnapshot | null => {
    if (!isRecord(value)) {
      return null;
    }
    const total = parseNonNegativeSafeInteger(value.total_tokens);
    const input = parseNonNegativeSafeInteger(value.input_tokens);
    const cacheRead = parseNonNegativeSafeInteger(value.cached_input_tokens);
    const output = parseNonNegativeSafeInteger(value.output_tokens);
    if (!(total.ok && input.ok && cacheRead.ok && output.ok) || cacheRead.value > input.value) {
      return null;
    }
    return { cacheRead: cacheRead.value, input: input.value, output: output.value, total: total.value };
  };

  const detailDelta = (current: CodexTokenSnapshot, baseline: CodexTokenSnapshot): SessionDetailTokenCounts => ({
    cacheRead: current.cacheRead - baseline.cacheRead,
    cacheWrite: 0,
    input: current.input - current.cacheRead - (baseline.input - baseline.cacheRead),
    output: current.output - baseline.output,
    total: current.input - baseline.input + (current.output - baseline.output),
  });

  const rejectMetric = (at: Date): void => {
    session.rejectedMetricRecords++;
    const timestamp = at.toISOString();
    if (!session.lastRejectedMetricAt || timestamp > session.lastRejectedMetricAt) {
      session.lastRejectedMetricAt = timestamp;
    }
  };

  const addSessionTokens = (delta: SessionDetailTokenCounts, at: Date): boolean => {
    if (delta.input < 0 || delta.cacheRead < 0 || delta.output < 0 || delta.total < 0) {
      rejectMetric(at);
      return false;
    }
    if (delta.total !== delta.input + delta.cacheRead + delta.output) {
      rejectMetric(at);
      return false;
    }
    // Every task and phase is a subset of the session. Reject the whole delta before mutating any of them.
    if (!Number.isSafeInteger(session.tin + session.tcr + session.tout + delta.total)) {
      rejectMetric(at);
      session.reportPartial = true;
      return false;
    }
    session.tin += delta.input;
    session.tcr += delta.cacheRead;
    session.tout += delta.output;
    return true;
  };

  const recordTokenDelta = (
    delta: SessionDetailTokenCounts,
    at: Date,
    task: MutableCodexTask | null,
    phaseStart?: Date,
    context?: CodexTokenContext,
  ): boolean => {
    if (!addSessionTokens(delta, at)) {
      return false;
    }
    const phase = ensurePhase(at, phaseStart, context);
    if (phase) {
      phase.tin += delta.input;
      phase.tcr += delta.cacheRead;
      phase.tout += delta.output;
    }
    if (task) {
      addDetailTokens(task.tokens, delta);
      const bucket = task.modelTokens.getOrInsertComputed(context?.model ?? currentModel, () => emptyDetailTokens());
      addDetailTokens(bucket, delta);
    }
    return true;
  };

  // Read only the per-response counters. Cache writes have no representation in Codex session totals.
  const compactionCounters = (value: unknown): CodexTokenSnapshot | null => {
    if (!isRecord(value) || (value.cache_write_input_tokens !== undefined && value.cache_write_input_tokens !== 0)) {
      return null;
    }
    const usage = tokenSnapshotFrom(value);
    if (!usage || usage.total !== usage.input + usage.output) {
      return null;
    }
    return usage;
  };

  // The optional copy on the marker must agree with the standalone response.
  const compactionUsage = (response: Record<string, unknown>, latest: unknown): CodexTokenSnapshot | null => {
    const usage = compactionCounters(response.usage);
    if (!usage || latest == null) {
      return usage;
    }
    if (
      !isRecord(latest) ||
      latest.response_id !== response.response_id ||
      latest.thread_id !== response.thread_id ||
      latest.turn_id !== response.turn_id ||
      (latest.model != null && response.model != null && latest.model !== response.model)
    ) {
      return null;
    }
    const copy = compactionCounters(latest.usage);
    if (
      !copy ||
      copy.input !== usage.input ||
      copy.cacheRead !== usage.cacheRead ||
      copy.output !== usage.output ||
      copy.total !== usage.total
    ) {
      return null;
    }
    return usage;
  };

  const countCompaction = (
    task: MutableCodexTask,
    delta: SessionDetailTokenCounts,
    at: Date,
    model: string,
    phaseStart: Date,
  ): void => {
    // Compaction never advances the token_count baseline or the copy-selection counter.
    if (recordTokenDelta(delta, at, task, phaseStart, { effort: task.effort, model })) {
      session.hasTokenUsage = true;
      observeTask(task, at);
      addModel(model);
    }
  };

  const countEarlyCompactions = (task: MutableCodexTask): void => {
    // Nothing the task recorded comes before its first compaction, so that phase starts with the task.
    let phaseStart = task.start;
    for (const { at, delta, model } of task.earlyCompactions.splice(0)) {
      countCompaction(task, delta, at, model ?? task.model, phaseStart);
      phaseStart = at;
    }
  };

  /** The task becomes one of the session's turns. */
  const anchorTask = (task: MutableCodexTask): void => {
    task.hasContext = true;
    session.turns++;
    if (!taskObservedStart || task.start < taskObservedStart) {
      taskObservedStart = task.start;
    }
  };

  const countCompactionTurn = ({ end, task }: CodexCompactionTurn, model: string): void => {
    const shown = task.earlyCompactions.at(-1)?.model ?? model;
    task.model = model;
    countEarlyCompactions(task);
    // As for a context, the round shows the model it ended with.
    task.model = shown;
    endCompactionPhase(end);
  };

  const nameCompactionTurns = (model: string): void => {
    for (const turn of unnamedCompactionTurns.splice(0)) {
      countCompactionTurn(turn, model);
    }
  };

  /**
   * A manual compaction can be a whole turn that never records a context. The effort in effect is another
   * turn's, so it has none. Without its own model it takes the one in effect, or the next one named.
   */
  const anchorCompactionTurn = (task: MutableCodexTask, end: Date): void => {
    if (task.earlyCompactions.length === 0) {
      return;
    }
    anchorTask(task);
    task.effort = null;
    const model = [task.model, currentModel, ...task.earlyCompactions.map((compaction) => compaction.model)].find(
      (name) => name !== UNNAMED_CODEX_MODEL && name !== null,
    );
    if (!model) {
      unnamedCompactionTurns.push({ end, task });
      return;
    }
    nameCompactionTurns(model);
    countCompactionTurn({ end, task }, model);
  };

  /**
   * The live task that owns a response. Replay is settled when the task starts, from its recorded start:
   * a task that recorded none cannot be told from a copied one before its context, so it owns nothing until then.
   */
  const compactionTask = (turnId: string, respondedAt: Date, confirmedAt: Date): MutableCodexTask | null => {
    const task = openTasks.get(turnId);
    if (!task || task.replayed || !(task.hasContext || task.startRecorded)) {
      return null;
    }
    return respondedAt < task.start || respondedAt > confirmedAt ? null : task;
  };

  const recordCompaction = (payload: Record<string, unknown>, at: Date): void => {
    const line = pendingResponseLine;
    pendingResponseLine = null;
    const responseId = payload.compaction_response_id;
    if (line === null || typeof responseId !== 'string' || !responseId || compactionResponses.has(responseId)) {
      return;
    }
    if (line === OVERSIZED_RESPONSE) {
      rejectMetric(at);
      session.reportPartial = true;
      return;
    }
    skippedLines--;
    parsedLines++;
    const record = safeJSON(line);
    const timestamp = recordedTimestamp(record?.timestamp);
    if (!(timestamp && record?.type === 'token_usage_record' && isRecord(record.payload))) {
      session.malformedLines++;
      return;
    }
    // A subagent's session_id can point at its root. The thread and its native task own the response.
    const response = record.payload;
    if (
      !session.id ||
      response.thread_id !== session.id ||
      response.response_id !== responseId ||
      typeof response.turn_id !== 'string'
    ) {
      return;
    }
    const task = compactionTask(response.turn_id, timestamp, at);
    if (!task) {
      return;
    }
    const usage = compactionUsage(response, payload.latest_token_usage_record);
    if (
      !usage ||
      responseId.length > MAX_RESPONSE_ID_LENGTH ||
      responseId.trim() !== responseId ||
      compactionResponses.size >= MAX_COMPACTION_RESPONSES
    ) {
      rejectMetric(timestamp);
      session.reportPartial = true;
      return;
    }
    compactionResponses.add(responseId);
    const model = nonEmpty(response.model);
    const delta = detailDelta(usage, { cacheRead: 0, input: 0, output: 0, total: 0 });
    if (task.hasContext) {
      countCompaction(task, delta, timestamp, model ?? task.model, timestamp);
      return;
    }
    task.earlyCompactions.push({ at: timestamp, delta, model });
  };

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
  const finishUnanchoredTokens = (startedAt: Date | null, completedAt: Date | null): void => {
    if (!unanchoredTokens) {
      return;
    }
    const pending = unanchoredTokens;
    unanchoredTokens = null;
    const earliestEvidence = startedAt ?? completedAt;
    const boundary = childBirth ? childBirth.getTime() - CODEX_REPLAYED_TASK_EVENT_LAG_MS : null;
    if (boundary !== null && startedAt && startedAt.getTime() >= boundary) {
      // Replayed lines carry the rewrite time, so the recovered generation spans
      // its recorded turn instead and that turn joins the observed session span.
      const end = completedAt && completedAt > startedAt ? completedAt : startedAt;
      if (pending.buckets.length > 0) {
        if (!taskObservedStart || startedAt < taskObservedStart) {
          taskObservedStart = startedAt;
        }
        if (!taskObservedEnd || end > taskObservedEnd) {
          taskObservedEnd = end;
        }
        observedTaskIntervals.push({ endMs: end.getTime(), startMs: startedAt.getTime() });
      }
      const savedModel = currentModel;
      const savedEffort = currentEffort;
      for (const bucket of pending.buckets) {
        currentModel = bucket.model;
        currentEffort = bucket.effort;
        addModel(currentModel);
        recordTokenDelta(bucket.tokens, end, null, startedAt);
      }
      currentModel = savedModel;
      currentEffort = savedEffort;
      // Tokens are attributable, but the corresponding task start was missing.
      session.reportPartial = true;
    } else if (!(boundary !== null && earliestEvidence && earliestEvidence.getTime() < boundary)) {
      session.reportPartial = true;
    }
  };

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
  const recordChildTokens = (snapshot: CodexTokenSnapshot, lastUsage: CodexTokenSnapshot | null, at: Date): void => {
    const baseline = previousTokens;
    previousTokens = snapshot;
    const task = childTokenTurnId ? (openTasks.get(childTokenTurnId) ?? null) : null;
    const ownedTask = task && !task.replayed ? task : null;
    // A pending generation only collects usage while its own context is current.
    const unanchored = unanchoredTokens?.turnId === childTokenTurnId ? unanchoredTokens : null;
    if (!(ownedTask || unanchored)) {
      // A paginated seed can contain earlier child usage as well as inherited
      // usage. Without a native task boundary, neither attribution is proven.
      if (!task && snapshot.total !== (baseline?.total ?? 0)) {
        session.reportPartial = true;
      }
      return;
    }
    const zero = { cacheRead: 0, input: 0, output: 0, total: 0 };
    const reset =
      baseline &&
      (snapshot.total < baseline.total ||
        snapshot.input < baseline.input ||
        snapshot.cacheRead < baseline.cacheRead ||
        snapshot.output < baseline.output);
    const validLast = lastUsage && lastUsage.total === lastUsage.input + lastUsage.output ? lastUsage : null;
    let delta: SessionDetailTokenCounts;
    if (reset || !baseline) {
      // As for parent rollouts, a reset is fully recovered only when the new
      // cumulative snapshot is exactly the last operation of an owned task.
      const recovered =
        ownedTask &&
        validLast &&
        snapshot.total === validLast.total &&
        snapshot.input === validLast.input &&
        snapshot.cacheRead === validLast.cacheRead &&
        snapshot.output === validLast.output;
      if (reset && !recovered) {
        rejectMetric(at);
        session.reportPartial = true;
      }
      if (validLast) {
        if (!baseline && snapshot.total > validLast.total && ownedTask) {
          session.reportPartial = true;
        }
        delta = detailDelta(validLast, zero);
      } else {
        if (ownedTask) {
          session.reportPartial = true;
        }
        return;
      }
    } else {
      delta = detailDelta(snapshot, baseline);
    }
    if (delta.input < 0 || delta.cacheRead < 0 || delta.output < 0) {
      rejectMetric(at);
      session.reportPartial = true;
      return;
    }
    if (ownedTask) {
      observeTask(ownedTask, at);
      recordTokenDelta(delta, at, ownedTask);
    } else if (unanchored && delta.total > 0) {
      const bucket = unanchored.buckets.at(-1);
      if (bucket?.model === currentModel && bucket.effort === currentEffort) {
        addDetailTokens(bucket.tokens, delta);
      } else if (unanchored.buckets.length < CODEX_DETAIL_MAX_PHASES) {
        unanchored.buckets.push({ model: currentModel, effort: currentEffort, tokens: delta });
      } else {
        session.reportPartial = true;
      }
    }
  };

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
  const recordTokens = (payload: Record<string, unknown>, at: Date): void => {
    const hasRateLimits = isRecord(payload.rate_limits);
    if (hasRateLimits) {
      session.subscription = true;
    }
    if (payload.info === null && hasRateLimits) {
      return;
    }
    const info = isRecord(payload.info) ? payload.info : null;
    const snapshot = tokenSnapshotFrom(isRecord(info?.total_token_usage) ? info.total_token_usage : null);
    if (!snapshot) {
      rejectMetric(at);
      if (childRollout) {
        session.reportPartial = true;
      }
      return;
    }
    const lastUsage = tokenSnapshotFrom(isRecord(info?.last_token_usage) ? info.last_token_usage : null);
    if (lastUsage && snapshot.total > lastUsage.total) {
      session.observedPriorTokenUsage = true;
    }
    session.hasTokenUsage = true;
    session.maxTotal = Math.max(session.maxTotal, snapshot.total);
    if (!legacyMaxTokens || snapshot.total > legacyMaxTokens.snapshot.total) {
      legacyMaxTokens = { at, snapshot };
    }
    if (childRollout) {
      recordChildTokens(snapshot, lastUsage, at);
      return;
    }
    const task = latestOpenTask();
    const contextualTask = task?.hasContext ? task : null;
    if (contextualTask) {
      observeTask(contextualTask, at);
      hasContextualTokenSnapshot = true;
    }
    if (!previousTokens) {
      previousTokens = snapshot;
      if (contextualTask) {
        const zero = { cacheRead: 0, input: 0, output: 0, total: 0 };
        recordTokenDelta(
          lastUsage && snapshot.total > lastUsage.total ? detailDelta(lastUsage, zero) : detailDelta(snapshot, zero),
          at,
          contextualTask,
        );
      }
      return;
    }
    const nonMonotonic =
      snapshot.total < previousTokens.total ||
      snapshot.input < previousTokens.input ||
      snapshot.cacheRead < previousTokens.cacheRead ||
      snapshot.output < previousTokens.output;
    if (nonMonotonic) {
      // A complete reset is recoverable only when the new cumulative snapshot is exactly
      // the last operation and that operation can be attributed to a contextual task.
      const recovered =
        contextualTask &&
        lastUsage &&
        snapshot.total < previousTokens.total &&
        snapshot.input <= previousTokens.input &&
        snapshot.cacheRead <= previousTokens.cacheRead &&
        snapshot.output <= previousTokens.output &&
        snapshot.total === snapshot.input + snapshot.output &&
        snapshot.total === lastUsage.total &&
        snapshot.input === lastUsage.input &&
        snapshot.cacheRead === lastUsage.cacheRead &&
        snapshot.output === lastUsage.output;
      if (!recovered) {
        rejectMetric(at);
      }
      previousTokens = snapshot;
      if (lastUsage && contextualTask) {
        recordTokenDelta(detailDelta(lastUsage, { cacheRead: 0, input: 0, output: 0, total: 0 }), at, contextualTask);
      }
      return;
    }
    const delta = detailDelta(snapshot, previousTokens);
    previousTokens = snapshot;
    if (contextualTask) {
      recordTokenDelta(delta, at, contextualTask);
    }
  };

  const ownsWorkEvent = (payload: Record<string, unknown>): boolean => {
    if (!childRollout) {
      return true;
    }
    const metadata = isRecord(payload.internal_chat_message_metadata_passthrough)
      ? payload.internal_chat_message_metadata_passthrough
      : null;
    const turnId = nonEmpty(metadata?.turn_id);
    const task = turnId ? openTasks.get(turnId) : latestOpenTask();
    return Boolean(task?.hasContext && !task.replayed);
  };

  const recordUnparseableLine = (prefix: string, skillCatalogueLine: boolean): void => {
    session.malformedLines++;
    // The prefix gate in `visit` serves the usage-row parser, so passing it is
    // not evidence that this line could have carried a skill observation. A line
    // admitted only by `shouldParseCodexPrefix` — token_count, session_meta,
    // turn_context, a message, a reasoning block — cannot carry one at all,
    // and calling its loss lost skill evidence would be false rather than
    // merely uncertain. Only the two shapes that could have carried a signal
    // fail closed, each on its own channel: a tool call could have been an
    // exec reading a SKILL.md, and a developer message whose heading is still
    // readable could have been the catalogue. A truncation that cut the
    // heading away cannot be claimed as a catalogue, so it counts for
    // nothing — the same direction of error the rest of this module takes.
    if (isCodexToolCallPrefix(prefix)) {
      unreadableInvocationLines++;
    }
    if (skillCatalogueLine) {
      unreadableExposureLines++;
    }
  };

  /** A line the prefix gate dropped: counted when its prefix names no type this reader knows. */
  const noteDroppedLine = (prefix: string): void => {
    const line = classifyCodexDroppedLine(prefix);
    if (line.kind === 'known') {
      return;
    }
    session.unrecognizedRecords++;
    if (
      line.name !== null &&
      session.unrecognizedTypes.length < MAX_UNRECOGNIZED_CODEX_TYPES &&
      !session.unrecognizedTypes.includes(line.name)
    ) {
      session.unrecognizedTypes.push(line.name);
    }
  };

  const recordUndatedEvent = (
    event: Record<string, unknown>,
    payload: Record<string, unknown>,
    prefix: string,
    skillCatalogueLine: boolean,
  ): void => {
    session.malformedLines++;
    workObserver.rejectUndated(event, ownsWorkEvent(payload));
    if (isCodexToolCallPrefix(prefix) && isCodexExecToolCall(payload)) {
      unplacedInvocationSignals += matchCodexSkillDocuments(codexToolCallCommandBlob(payload)).length;
    }
    if (skillCatalogueLine) {
      unplacedExposureSignals += extractCodexSkillCatalogue(codexDeveloperMessageText(payload)).length;
    }
  };

  const extendSessionSpan = (date: Date): void => {
    if (!session.start || date < session.start) {
      session.start = date;
    }
    if (!session.end || date > session.end) {
      session.end = date;
    }
  };

  const observeToolCall = (payload: Record<string, unknown>, date: Date): void => {
    const metadata = isRecord(payload.internal_chat_message_metadata_passthrough)
      ? payload.internal_chat_message_metadata_passthrough
      : null;
    const turnId = nonEmpty(metadata?.turn_id);
    const task = turnId ? (openTasks.get(turnId) ?? null) : latestOpenTask();
    if (task?.hasContext) {
      observeTask(task, date);
      session.tools++;
      task.tools++;
    }
    if (!evidenceOnly) {
      observeCodexSkillExec(payload, date);
    }
  };

  const applySessionMeta = (sessionMetaId: string, payload: Record<string, unknown>, date: Date): void => {
    session.id = sessionMetaId;
    childRollout = Boolean(
      codexSubagentFromSource(payload.source) ||
        payload.thread_source === 'subagent' ||
        nonEmpty(payload.parent_thread_id) ||
        nonEmpty(payload.forked_from_id) ||
        nonEmpty(payload.forked_from) ||
        nonEmpty(payload.forked_from_thread_id),
    );
    inheritedHistory = Boolean(
      nonEmpty(payload.forked_from_id) ||
        nonEmpty(payload.forked_from) ||
        nonEmpty(payload.forked_from_thread_id) ||
        typeof payload.subagent_history_start_ordinal === 'number',
    );
    const declaredBirth = typeof payload.timestamp === 'string' ? new Date(payload.timestamp) : null;
    childBirth = declaredBirth && Number.isFinite(declaredBirth.getTime()) ? declaredBirth : date;
    session.cwd = typeof payload.cwd === 'string' ? payload.cwd : session.cwd;
    const sessionVcs = codexVcsFromSessionMeta(payload, date);
    if (sessionVcs) {
      session.vcs = sessionVcs;
    }
    session.threadSource = typeof payload.thread_source === 'string' ? payload.thread_source : session.threadSource;
    session.launchSource = typeof payload.source === 'string' ? payload.source : session.launchSource;
    applySessionSubagent(payload);
  };

  const applySessionSubagent = (payload: Record<string, unknown>): void => {
    const subagent = codexSubagentFromSource(payload.source);
    if (subagent) {
      session.subagentKind = subagent.kind;
    }
    if (subagent?.kind === 'thread-spawn') {
      session.parent = nonEmpty(subagent.threadSpawn.parent_thread_id) ?? session.parent;
      session.agentNickname =
        nonEmpty(subagent.threadSpawn.agent_nickname) ??
        nonEmpty(subagent.threadSpawn.agent_role) ??
        session.agentNickname;
    } else if (subagent?.kind === 'guardian' || subagent?.kind === 'review') {
      session.classifierParent = nonEmpty(payload.parent_thread_id) ?? session.classifierParent;
    }
  };

  const applyChildTurnContext = (
    payload: Record<string, unknown>,
    model: string,
    turnId: string | null,
    task: MutableCodexTask | null,
  ): void => {
    childTokenTurnId = turnId ?? task?.turnId ?? null;
    if (!task && turnId) {
      if (unanchoredTokens?.turnId !== turnId) {
        finishUnanchoredTokens(null, null);
        unanchoredTokens = { turnId, buckets: [] };
      }
      currentModel = model;
      currentEffort = nonEmpty(payload.effort) ?? nonEmpty(payload.reasoning_effort);
      nameCompactionTurns(currentModel);
    }
  };

  const applyTurnContext = (payload: Record<string, unknown>, model: string, date: Date): void => {
    const turnId = nonEmpty(payload.turn_id);
    const task = turnId ? (openTasks.get(turnId) ?? null) : latestOpenTask();
    if (childRollout) {
      applyChildTurnContext(payload, model, turnId, task);
    }
    if (task && !task.replayed) {
      currentModel = model;
      currentEffort = nonEmpty(payload.effort) ?? nonEmpty(payload.reasoning_effort);
      nameCompactionTurns(currentModel);
      addModel(currentModel);
      if (!task.hasContext) {
        anchorTask(task);
      }
      observeTask(task, date);
      task.model = currentModel;
      task.effort = currentEffort;
      countEarlyCompactions(task);
      ensurePhase(date);
    }
  };

  const visitWorkAndPrompt = (event: Record<string, unknown>, payload: Record<string, unknown>, date: Date): void => {
    const userText = userTextFromPayload(payload);
    workObserver.visit(event, date, ownsWorkEvent(payload));
    if (userText) {
      if (session.subagentKind === 'guardian' && !session.classifierParent) {
        session.classifierParent = guardianParentSessionId(userText);
      }
      const canonical = payload.type === 'user_message';
      const promptMetadata = isRecord(payload.internal_chat_message_metadata_passthrough)
        ? payload.internal_chat_message_metadata_passthrough
        : null;
      const promptTurnId = nonEmpty(promptMetadata?.turn_id);
      const promptTask = promptTurnId ? (openTasks.get(promptTurnId) ?? null) : latestOpenTask();
      recordPrompt(promptTask, userText, date, canonical);
    }
  };

  const isReplayedTaskStart = (
    syntheticChildTask: boolean,
    ambiguousChildTask: boolean,
    recordedTaskStart: Date | null,
    recordedStartPredatesRollout: boolean,
    rolloutStart: Date | null,
    date: Date,
  ): boolean =>
    syntheticChildTask ||
    ambiguousChildTask ||
    Boolean(
      recordedTaskStart &&
        recordedStartPredatesRollout &&
        (childRollout && rolloutStart ? rolloutStart.getTime() : date.getTime()) - recordedTaskStart.getTime() >
          CODEX_REPLAYED_TASK_EVENT_LAG_MS,
    );

  const startTask = (payload: Record<string, unknown>, date: Date): void => {
    const turnId = nonEmpty(payload.turn_id) ?? `turn-${lines}`;
    if (CODEX_EXTERNAL_IMPORT_TASK_ID.test(turnId)) {
      // Another harness's turn: counted so the rollout can be classified,
      // never opened, so neither its prompts nor the zero-usage token_count
      // that follows it become Codex evidence or mark the session partial.
      session.importedTasks += 1;
      return;
    }
    const recordedTaskStart = unixDate(payload.started_at);
    const replayed = classifyStartedTask(turnId, recordedTaskStart, date);
    openStartedTask(turnId, replayed, recordedTaskStart, date);
  };

  /** Settles child-token ownership and replay for a started task; returns whether it is a replay. */
  const classifyStartedTask = (turnId: string, recordedTaskStart: Date | null, date: Date): boolean => {
    const rolloutStart = childRollout ? childBirth : session.start;
    const recordedStartPredatesRollout = Boolean(recordedTaskStart && rolloutStart && recordedTaskStart < rolloutStart);
    const syntheticChildTask = childRollout && CODEX_SYNTHETIC_TASK_ID.test(turnId);
    if (childRollout && !syntheticChildTask) {
      finishUnanchoredTokens(turnId === unanchoredTokens?.turnId ? recordedTaskStart : null, null);
      childTokenTurnId = turnId;
    }
    const ambiguousChildTask = childRollout && inheritedHistory && !recordedTaskStart;
    if (ambiguousChildTask) {
      session.reportPartial = true;
    }
    const replayed = isReplayedTaskStart(
      syntheticChildTask,
      ambiguousChildTask,
      recordedTaskStart,
      recordedStartPredatesRollout,
      rolloutStart,
      date,
    );
    if (childRollout && replayed) {
      inheritedHistory = true;
    }
    const hasReplayLineage = session.parent !== null || session.threadSource === 'subagent';
    if (replayed && !hasReplayLineage) {
      session.durationPartial = true;
      session.reportPartial = true;
    }
    return replayed;
  };

  /** Opens the task unless the bounded open-task map is full of tasks that already have context or usage. */
  const openStartedTask = (turnId: string, replayed: boolean, recordedTaskStart: Date | null, date: Date): void => {
    const taskStart = recordedTaskStart ?? date;
    const restarted = openTasks.get(turnId);
    if (!(restarted || openTasks.size < CODEX_DETAIL_MAX_TURNS)) {
      const oldestUnanchored = [...openTasks].find(
        ([, task]) => !(task.hasContext || task.earlyCompactions.length > 0),
      )?.[0];
      if (!oldestUnanchored) {
        return;
      }
      openTasks.delete(oldestUnanchored);
    }
    openTasks.set(turnId, {
      canonicalPromptSeen: false,
      earlyCompactions: replayed ? [] : (restarted?.earlyCompactions ?? []),
      effort: currentEffort,
      hasContext: false,
      lastPromptAt: null,
      lastPromptNormalized: null,
      model: currentModel,
      modelTokens: new Map(),
      observedEnd: date < taskStart ? taskStart : date,
      pendingResponsePrompt: null,
      promptIds: [],
      replayed,
      start: taskStart,
      startRecorded: recordedTaskStart !== null,
      tokens: emptyDetailTokens(),
      tools: 0,
      turnId,
    });
  };

  const releaseChildTurn = (payload: Record<string, unknown>, turnId: string | null): void => {
    if (turnId === unanchoredTokens?.turnId) {
      const completedAt = unixDate(payload.completed_at);
      const duration = parseNonNegativeSafeInteger(payload.duration_ms);
      const startedAt =
        unixDate(payload.started_at) ??
        (completedAt && duration.ok ? new Date(completedAt.getTime() - duration.value) : null);
      finishUnanchoredTokens(startedAt, completedAt);
    }
    if (turnId === childTokenTurnId) {
      childTokenTurnId = null;
    }
  };

  const closeAnchoredTask = (task: MutableCodexTask, taskEnd: Date, payload: Record<string, unknown>): void => {
    flushResponsePrompt(task);
    const parsedDuration = parseNonNegativeSafeInteger(payload.duration_ms);
    const recordedDurationMs = parsedDuration.ok ? parsedDuration.value : taskEnd.getTime() - task.start.getTime();
    const turnEnd = new Date(Math.min(taskEnd.getTime(), task.start.getTime() + recordedDurationMs));
    const durationMs = turnEnd.getTime() - task.start.getTime();
    if (!evidenceOnly) {
      observedTaskIntervals.push({
        endMs: turnEnd.getTime(),
        startMs: task.start.getTime(),
      });
    }
    anchoredTaskCount += 1;
    if (captureDetail && completedTasks.length < CODEX_DETAIL_MAX_TURNS) {
      // The same task, not a copy: a later model can still name a compaction turn.
      completedTasks.push(Object.assign(task, { durationMs, end: turnEnd }));
    }
    taskObservedEnd = !taskObservedEnd || taskEnd > taskObservedEnd ? taskEnd : taskObservedEnd;
  };

  /** Ends the last phase with a turn that named no context, so no model it did not use gets a phase. */
  const endCompactionPhase = (taskEnd: Date): void => {
    const phase = session.phases.at(-1);
    if (phase && taskEnd > phase.end) {
      phase.end = taskEnd;
    }
    compactionPhase = null;
  };

  const completeTask = (payload: Record<string, unknown>, date: Date): void => {
    const turnId = nonEmpty(payload.turn_id);
    if (childRollout) {
      releaseChildTurn(payload, turnId);
    }
    const task = turnId ? (openTasks.get(turnId) ?? null) : latestOpenTask();
    const taskEnd = unixDate(payload.completed_at) ?? date;
    if (!task || taskEnd < task.start) {
      return;
    }
    const contextual = task.hasContext;
    if (!contextual) {
      anchorCompactionTurn(task, taskEnd);
    }
    openTasks.delete(task.turnId);
    if (!task.hasContext) {
      return;
    }
    closeAnchoredTask(task, taskEnd, payload);
    if (contextual) {
      ensurePhase(taskEnd);
    }
  };

  const visitEvent = (event: Record<string, unknown>, prefix: string, skillCatalogueLine: boolean): void => {
    const payload = isRecord(event.payload) ? event.payload : {};
    const timestamp =
      typeof event.timestamp === 'string' || typeof event.timestamp === 'number' ? event.timestamp : Number.NaN;
    const date = new Date(timestamp);
    if (!Number.isFinite(date.getTime())) {
      pendingResponseLine = null;
      recordUndatedEvent(event, payload, prefix, skillCatalogueLine);
      return;
    }
    if (event.type === 'compacted') {
      recordCompaction(payload, date);
      return;
    }
    if (payload.type === 'token_count' || event.type === 'turn_context' || payload.type === 'task_started') {
      pendingResponseLine = null;
    }
    visitDatedEvent(event, payload, date, prefix, skillCatalogueLine);
  };

  const visitDatedEvent = (
    event: Record<string, unknown>,
    payload: Record<string, unknown>,
    date: Date,
    prefix: string,
    skillCatalogueLine: boolean,
  ): void => {
    extendSessionSpan(date);

    if (isCodexToolCallPrefix(prefix)) {
      observeToolCall(payload, date);
    }
    if (skillCatalogueLine && !evidenceOnly) {
      observeCodexSkillCatalogue(codexDeveloperMessageText(payload), date);
    }
    const sessionMetaId = event.type === 'session_meta' ? nonEmpty(payload.id) : null;
    if (sessionMetaId && !session.id) {
      applySessionMeta(sessionMetaId, payload, date);
    }
    if (event.type === 'turn_context' && typeof payload.model === 'string') {
      applyTurnContext(payload, payload.model, date);
    }
    visitWorkAndPrompt(event, payload, date);
    visitTaskRecord(payload, date);
  };

  const visitTaskRecord = (payload: Record<string, unknown>, date: Date): void => {
    // `startTask` returns early for an imported or unadmitted task; the record
    // types tested after it cannot match a task_started payload either way.
    if (payload.type === 'task_started') {
      startTask(payload, date);
    }
    if (payload.type === 'task_complete' || payload.type === 'turn_aborted') {
      completeTask(payload, date);
    }
    if (payload.type === 'token_count' && !evidenceOnly) {
      recordTokens(payload, date);
    }
  };

  // A normal response is followed by token_count and needs no second JSON decode. Keep just one
  // candidate until a matching compacted marker, another response or a change of task/context.
  const deferResponse = (prefix: string, line: string): boolean => {
    if (
      !prefix.includes('"token_usage_record"') ||
      (CODEX_RECORD_PREFIX.exec(prefix)?.[1] ?? safeJSON(line)?.type) !== 'token_usage_record'
    ) {
      return false;
    }
    if (!evidenceOnly) {
      pendingResponseLine = line.length <= MAX_PENDING_RESPONSE_LENGTH ? line : OVERSIZED_RESPONSE;
    }
    return true;
  };

  const visit = (line: string): void => {
    if (!line) {
      return;
    }
    lines++;
    const prefix = codexLinePrefix(line);
    if (deferResponse(prefix, line)) {
      skippedLines++;
      return;
    }
    const skillCatalogueLine = isCodexSkillCatalogueLine(prefix, line);
    // A line the cheap prefix gate rejects is dropped without paying for a JSON
    // parse: on a full history sweep that parse is the dominant cost, and a
    // rejected line is not skill evidence to begin with. What a line that is
    // admitted and then fails to parse costs, and to which channel, is decided
    // by shape rather than by admission (`recordUnparseableLine`). Only a dropped line can be
    // counted as unrecognized, so nothing collected ever depends on a counted line.
    if (
      !(
        shouldParseCodexPrefix(prefix) ||
        (pendingResponseLine !== null && prefix.includes('"compacted"')) ||
        isCodexToolCallPrefix(prefix) ||
        skillCatalogueLine ||
        workObserver.acceptsOutput(prefix)
      )
    ) {
      skippedLines++;
      noteDroppedLine(prefix);
      return;
    }
    // A replacement history can itself contain the words that admit a user message or a tool call.
    if (
      pendingResponseLine === null &&
      prefix.includes('"compacted"') &&
      CODEX_RECORD_PREFIX.exec(prefix)?.[1] === 'compacted'
    ) {
      skippedLines++;
      return;
    }
    parsedLines++;
    const event = safeJSON(line);
    if (!event) {
      pendingResponseLine = null;
      recordUnparseableLine(prefix, skillCatalogueLine);
      return;
    }
    visitEvent(event, prefix, skillCatalogueLine);
  };

  const observeCodexSkillExec = (payload: Record<string, unknown>, at: Date): void => {
    if (!isCodexExecToolCall(payload)) {
      return;
    }
    const entries = matchCodexSkillDocuments(codexToolCallCommandBlob(payload));
    if (entries.length === 0) {
      return;
    }
    if (pendingExecSignals.length >= codexSkillObservationCeiling()) {
      // Flagged only for a call that actually carried a signal, and only here:
      // by materialization time the over-ceiling signals are gone, so the count
      // would look complete. A signal-less call dropped at the bound loses
      // nothing and must not claim the count is partial.
      invocationSignalsTruncated = true;
      return;
    }
    skillSignalIndex += 1;
    pendingExecSignals.push({ at, callId: codexToolCallId(payload, skillSignalIndex), entries });
  };

  const observeCodexSkillCatalogue = (text: string, at: Date): void => {
    // The catalogue is re-injected on every turn. It describes one session's
    // exposure, so the first one wins rather than accumulating duplicates.
    if (pendingCatalogue) {
      return;
    }
    const entries = extractCodexSkillCatalogue(text);
    if (entries.length > 0) {
      pendingCatalogue = { at, entries };
    }
  };

  /**
   * Project the buffered signals once the session identity is known. A session
   * that never declared an id cannot key an observation, so its signals are
   * dropped here — the same rule the usage-row path applies to such a session.
   */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
  const materializeSkillObservations = (): void => {
    const sessionId = session.id;
    if (!sessionId) {
      const exposureCandidates = pendingCatalogue?.entries.length ?? 0;
      const invocationCandidates = pendingExecSignals.reduce((total, signal) => total + signal.entries.length, 0);
      const ceiling = codexSkillObservationCeiling();
      const exposureRejected = unreadableExposureLines + unplacedExposureSignals + exposureCandidates;
      const invocationRejected = unreadableInvocationLines + unplacedInvocationSignals + invocationCandidates;
      session.rejectedSkillObservationRecords = exposureRejected + invocationRejected;
      session.skillObservationCompleteness = {
        exposure: { rejected: exposureRejected, truncated: exposureCandidates > ceiling },
        invocation: {
          rejected: invocationRejected,
          truncated: invocationSignalsTruncated || invocationCandidates > ceiling,
        },
      };
      return;
    }
    const projectPath = session.cwd;
    const exposureObservations: SkillObservation[] = [];
    const invocationObservations: SkillObservation[] = [];
    // Exact-path correlation is the only safe way to recover a plugin's
    // namespaced catalogue name. `null` marks a path claimed by two names, so
    // an ambiguous catalogue never rewrites invocation evidence.
    const catalogueNamesByPath = new Map<string, string | null>();
    let exposureCandidates = 0;
    let exposureRejected = unreadableExposureLines + unplacedExposureSignals;
    let invocationCandidates = 0;
    let invocationRejected = unreadableInvocationLines + unplacedInvocationSignals;
    if (pendingCatalogue) {
      exposureCandidates = pendingCatalogue.entries.length;
      for (const entry of pendingCatalogue.entries) {
        if (entry.path === null) {
          continue;
        }
        const previousName = catalogueNamesByPath.get(entry.path);
        catalogueNamesByPath.set(
          entry.path,
          previousName === undefined || previousName === entry.name ? entry.name : null,
        );
      }
      const exposed = codexSkillCatalogueObservations(pendingCatalogue.entries, {
        observedAt: pendingCatalogue.at.toISOString(),
        projectPath,
        sessionId,
      });
      exposureObservations.push(...exposed.observations);
      exposureRejected += exposed.rejected;
    }
    for (const signal of pendingExecSignals) {
      invocationCandidates += signal.entries.length;
      const inferred = codexSkillExecObservations(
        signal.entries,
        signal.callId,
        {
          observedAt: signal.at.toISOString(),
          projectPath,
          sessionId,
        },
        catalogueNamesByPath,
      );
      invocationObservations.push(...inferred.observations);
      invocationRejected += inferred.rejected;
    }
    const ceiling = codexSkillObservationCeiling();
    const exposureTruncated = exposureCandidates > ceiling;
    const invocationTruncated = invocationSignalsTruncated || invocationCandidates > ceiling;
    session.rejectedSkillObservationRecords = exposureRejected + invocationRejected;
    session.skillObservations = [
      ...exposureObservations.slice(0, ceiling),
      ...invocationObservations.slice(0, ceiling),
    ];
    session.skillObservationCompleteness = {
      exposure: { rejected: exposureRejected, truncated: exposureTruncated },
      invocation: { rejected: invocationRejected, truncated: invocationTruncated },
    };
  };

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
  const finalize = (): void => {
    if (finalized) {
      return;
    }
    finalized = true;
    materializeSkillObservations();
    finishUnanchoredTokens(null, null);
    for (const task of openTasks.values()) {
      if (!task.hasContext) {
        anchorCompactionTurn(task, task.observedEnd);
      }
    }
    // No model follows: the last one a compaction named is all the session says.
    nameCompactionTurns(session.models.findLast((model) => model !== UNNAMED_CODEX_MODEL) ?? UNNAMED_CODEX_MODEL);
    if (childRollout && session.hasTokenUsage && session.phases.length === 0) {
      session.reportPartial = true;
    }
    if (!(childRollout || hasContextualTokenSnapshot) && legacyMaxTokens) {
      // An independently attributed compaction can already have contributed to this session.
      addSessionTokens(
        detailDelta(legacyMaxTokens.snapshot, { cacheRead: 0, input: 0, output: 0, total: 0 }),
        legacyMaxTokens.at,
      );
    }
    if (session.models.length === 0) {
      addModel(currentModel);
    }
    for (const task of openTasks.values()) {
      if (!(task.hasContext && !task.replayed)) {
        continue;
      }
      session.durationPartial = true;
      session.reportPartial = true;
      timingPartial = true;
      flushResponsePrompt(task);
      observedTaskIntervals.push({
        endMs: task.observedEnd.getTime(),
        startMs: task.start.getTime(),
      });
      if (!taskObservedEnd || task.observedEnd > taskObservedEnd) {
        taskObservedEnd = task.observedEnd;
      }
    }
    if (taskObservedStart) {
      session.start = taskObservedStart;
    }
    if (taskObservedEnd) {
      session.end = taskObservedEnd;
    }
    session.model = dominantCodexModel(session);
    session.activeDurationMs = mergedIntervalDurationMs(observedTaskIntervals);
  };

  const detailPhases = (finished: CodexSession): SessionDetailPhase[] => {
    const sessionStart = finished.start;
    const sessionEnd = finished.end;
    if (!(sessionStart && sessionEnd)) {
      return [];
    }
    return finished.phases.flatMap((phase) => {
      const start = phase.start < sessionStart ? sessionStart : phase.start;
      const end = phase.end > sessionEnd ? sessionEnd : phase.end;
      if (end < start) {
        return [];
      }
      const tokens = {
        cacheRead: phase.tcr,
        cacheWrite: 0,
        input: phase.tin,
        output: phase.tout,
        total: phaseTokenTotal(phase),
      };
      const pricing = priceFor(phase.model, { at: end });
      return [
        {
          cost: pricing.known
            ? approxCost(pricing.rates, { cr: phase.tcr, cw: 0, in: phase.tin, out: phase.tout })
            : null,
          costKind: pricing.known ? ('approximate' as const) : ('unknown' as const),
          effort: phase.effort,
          effortKind: phase.effort ? ('recorded' as const) : ('default' as const),
          endAt: end.toISOString(),
          model: phase.model,
          startAt: start.toISOString(),
          tokens,
        },
      ];
    });
  };

  const detailTasks = () => {
    const tasks = [...completedTasks];
    for (const task of openTasks.values()) {
      if (task.hasContext && !task.replayed) {
        tasks.push({
          ...task,
          durationMs: task.observedEnd.getTime() - task.start.getTime(),
          end: task.observedEnd,
        });
      }
    }
    tasks.sort((left, right) => left.start.getTime() - right.start.getTime());
    return tasks.slice(0, CODEX_DETAIL_MAX_TURNS);
  };

  const detailTurns = (finished: CodexSession): SessionDetailTurn[] => {
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
    return detailTasks().map((task, index) => {
      const model = task.model === 'codex' ? finished.model : task.model;
      // Same pricing convention as the phases above: each model in effect
      // prices its own tokens, Codex reports cache reads but no billable cache
      // writes, so `cw` stays 0.
      let cost: number | null = 0;
      for (const [bucketModel, tokens] of task.modelTokens) {
        const pricing = priceFor(bucketModel === 'codex' ? finished.model : bucketModel, { at: task.end });
        if (!pricing.known && tokens.total > 0) {
          cost = null;
          break;
        }
        cost += approxCost(pricing.rates, { cr: tokens.cacheRead, cw: 0, in: tokens.input, out: tokens.output });
      }
      return {
        // Codex records token counts per task, not the API calls behind them.
        calls: null,
        cost,
        costKind: cost === null ? ('unknown' as const) : ('approximate' as const),
        durationMs: task.durationMs,
        effort: task.effort,
        effortKind: task.effort ? ('recorded' as const) : ('default' as const),
        endAt: task.end.toISOString(),
        index,
        intervals: [{ endAt: task.end.toISOString(), startAt: task.start.toISOString() }],
        model,
        promptIds: task.promptIds,
        startAt: task.start.toISOString(),
        timingStatus: 'recorded' as const,
        tokens: task.tokens,
        tools: task.tools,
      };
    });
  };

  /**
   * The detail of the parsed rounds with the facts of `finished`: the parser's own session, or that
   * session with the state database's metadata merged in (`mergeCodexThreadMetadata`).
   */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
  const detail = (links = codexChildLinksWithoutDatabase(), finished: CodexSession = session): SessionDetail | null => {
    if (!(captureDetail && finished.id && finished.start && finished.end)) {
      return null;
    }
    const elapsedDurationMs = finished.end.getTime() - finished.start.getTime();
    const turns = detailTurns(finished);
    const openAnchoredTasks = [...openTasks.values()].filter((task) => task.hasContext && !task.replayed).length;
    const omittedTurns = Math.max(0, anchoredTaskCount + openAnchoredTasks - turns.length);
    // Past the turn budget the retained turns no longer cover every observed
    // task, so active time is restated over what is actually listed and the
    // timing reads as partial; the session row keeps the complete figure.
    const activeDurationMs =
      omittedTurns > 0
        ? Math.min(
            elapsedDurationMs,
            mergedIntervalDurationMs(
              turns.flatMap((turn) =>
                turn.intervals.map((interval) => ({
                  endMs: Date.parse(interval.endAt),
                  startMs: Date.parse(interval.startAt),
                })),
              ),
            ),
          )
        : (finished.activeDurationMs ?? 0);
    const durationPartial = timingPartial || omittedTurns > 0;
    return {
      activeDurationMs,
      children: links.children,
      coverage: {
        childDiscovery: links.childDiscovery,
        grouping:
          omittedTurns > 0
            ? { omittedCount: omittedTurns, reasons: ['turn-budget'], status: 'partial' }
            : { omittedCount: 0, reasons: [], status: 'complete' },
        // Codex records which thread spawned a child, never the task that did.
        interactionAttribution: { omittedCount: null, reasons: ['harness-no-spawn-evidence'], status: 'unavailable' },
        promptBodies: promptsTruncated
          ? {
              omittedCount: promptBodiesOmitted + promptIdentitiesOmitted,
              reasons: promptIdentitiesOmitted > 0 ? ['prompt-body-budget', 'prompt-budget'] : ['prompt-body-budget'],
              status: 'partial',
            }
          : { omittedCount: 0, reasons: [], status: 'complete' },
        recordedTiming: durationPartial
          ? {
              omittedCount: omittedTurns > 0 ? omittedTurns : null,
              reasons: omittedTurns > 0 ? ['turn-budget'] : ['timing-rejected'],
              status: 'partial',
            }
          : { omittedCount: 0, reasons: [], status: 'complete' },
      },
      durationStatus: durationPartial ? 'partial' : 'recorded',
      efforts: [...new Set(finished.phases.flatMap((phase) => (phase.effort ? [phase.effort] : [])))],
      elapsedDurationMs,
      endedAt: finished.end.toISOString(),
      idleDurationMs: Math.max(0, elapsedDurationMs - activeDurationMs),
      interactions: [],
      models: [...finished.models],
      observedAt: new Date().toISOString(),
      phases: detailPhases(finished),
      prompts,
      promptsTruncated,
      sourceSessionId: finished.id,
      startedAt: finished.start.toISOString(),
      turns,
      turnsStatus: 'recorded',
    };
  };

  const analysis = (
    usageOwnership: CodexUsageOwnership = 'session',
    links?: CodexChildLinks,
    finished: CodexSession = session,
  ): LocalSessionAnalysis | null => {
    const parsedDetail = detail(links, finished);
    if (!parsedDetail) {
      return null;
    }
    return {
      detail: parsedDetail,
      projection: codexProjectionFacts(finished, usageOwnership),
    };
  };

  return {
    analysis,
    detail,
    /** Native ownership for evidence readers; shares replay classification with usage. */
    evidenceContext: (turnId: string | null) => {
      const task = turnId ? openTasks.get(turnId) : [...openTasks.values()].at(-1);
      return task ? { hasContext: task.hasContext, replayed: task.replayed, turnId: task.turnId } : null;
    },
    /** Same ordered native tasks used by detailTurns, never a second round derivation. */
    evidenceTurnIndexes: () => new Map(detailTasks().map((task, index) => [task.turnId, index])),
    finish: (): CodexSessionParseResult => {
      finalize();
      session.workObservation = workObserver.snapshot();
      return {
        lines,
        parseMs: Date.now() - parseStartedAt,
        parsedLines,
        rejectedMetricRecords: session.rejectedMetricRecords,
        session,
        skippedLines,
      };
    },
    visit,
  };
};

const REVIEWED_CODEX_SESSION_ID =
  /Reviewed Codex session id:\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/iu;

export const guardianParentSessionId = (conversation: string | null | undefined): string | null =>
  conversation?.match(REVIEWED_CODEX_SESSION_ID)?.[1] ?? null;

const resolveCodexRootId = (session: CodexSession, sessionsById: ReadonlyMap<string, CodexSession>): string | null => {
  const sourceSessionId = session.id;
  if (!sourceSessionId) {
    return null;
  }

  let current = session;
  const seen = new Set<string>();
  let traversedEdges = 0;
  while (current.id) {
    if (seen.has(current.id)) {
      return sourceSessionId;
    }
    seen.add(current.id);
    if (!current.parent) {
      return current.id;
    }
    if (traversedEdges >= CODEX_LINEAGE_MAX_DEPTH) {
      return sourceSessionId;
    }
    const parent = sessionsById.get(current.parent);
    if (!parent) {
      return sourceSessionId;
    }
    current = parent;
    traversedEdges++;
  }
  return sourceSessionId;
};

export const codexModelSegments = (session: CodexSession): UsageModelSegment[] => {
  const segments = new Map<string, UsageModelSegment>();
  const addSegment = (model: string, tokens: { cr: number; in: number; out: number }, at: Date | null): void => {
    const pricing = priceFor(model, { at });
    const tokenBearing = tokens.in + tokens.cr + tokens.out > 0;
    const current = segments.get(model) ?? {
      costApprox: 0,
      costKnown: true,
      model,
      tokCr: 0,
      tokCw: 0,
      tokIn: 0,
      tokOut: 0,
    };
    current.costApprox += approxCost(pricing.rates, { ...tokens, cw: 0 });
    current.costKnown = current.costKnown && (!tokenBearing || pricing.known);
    current.tokCr += tokens.cr;
    current.tokIn += tokens.in;
    current.tokOut += tokens.out;
    segments.set(model, current);
  };

  if (session.phases.length === 0) {
    addSegment(session.model, { cr: session.tcr, in: session.tin, out: session.tout }, session.end);
  } else {
    for (const phase of session.phases) {
      addSegment(phase.model, { cr: phase.tcr, in: phase.tin, out: phase.tout }, phase.end);
    }
    const phaseTotals = [...segments.values()].reduce(
      (totals, segment) => ({
        cr: totals.cr + segment.tokCr,
        in: totals.in + segment.tokIn,
        out: totals.out + segment.tokOut,
      }),
      { cr: 0, in: 0, out: 0 },
    );
    const phasesReconcile =
      phaseTotals.cr === session.tcr && phaseTotals.in === session.tin && phaseTotals.out === session.tout;
    if (!phasesReconcile) {
      // A cumulative snapshot observed outside a contextual task can only be
      // attributed when every model observation agrees. Otherwise keep the
      // aggregate intact in an explicit unsegmented lower-bound bucket.
      const observedModels = new Set([...session.models, ...session.phases.map((phase) => phase.model)]);
      if (observedModels.size === 0) {
        observedModels.add(session.model);
      }
      const fallbackModel = observedModels.size === 1 ? ([...observedModels][0] ?? session.model) : null;
      segments.clear();
      addSegment(
        fallbackModel ?? UNSEGMENTED_MULTI_MODEL_LABEL,
        { cr: session.tcr, in: session.tin, out: session.tout },
        session.end,
      );
    }
  }
  return [...segments.values()];
};

const projectionTokens = (tokens: { cr: number; cw: number; in: number; out: number }): SessionDetailTokenCounts => ({
  cacheRead: tokens.cr,
  cacheWrite: tokens.cw,
  input: tokens.in,
  output: tokens.out,
  total: tokens.cr + tokens.cw + tokens.in + tokens.out,
});

const codexProjectionFacts = (session: CodexSession, usageOwnership: CodexUsageOwnership): SessionProjectionFacts => {
  let modelSegments: SessionProjectionFacts['modelSegments'];
  if (usageOwnership === 'unknown') {
    modelSegments = null;
  } else if (usageOwnership === 'root') {
    modelSegments =
      session.models.length > 1
        ? null
        : [{ model: session.model, tokens: projectionTokens({ cr: 0, cw: 0, in: 0, out: 0 }) }];
  } else {
    modelSegments = codexModelSegments(session)
      .map((segment) => ({
        model: segment.model,
        tokens: projectionTokens({ cr: segment.tokCr, cw: segment.tokCw, in: segment.tokIn, out: segment.tokOut }),
      }))
      .sort((left, right) => left.model.localeCompare(right.model));
  }
  const usageUnavailable = usageOwnership !== 'session' || !session.hasTokenUsage;
  return {
    calls: 1,
    durationMs: session.activeDurationMs ?? 0,
    modelSegments,
    partial: session.reportPartial,
    tokens: usageUnavailable ? null : projectionTokens({ cr: session.tcr, cw: 0, in: session.tin, out: session.tout }),
    tools: session.tools,
    turns: session.turns,
  };
};

export const isCodexUsageOwnedByRoot = (
  session: CodexSession,
  sessionsById: ReadonlyMap<string, CodexSession>,
): boolean => {
  if (!(session.id && session.parent && session.observedPriorTokenUsage)) {
    return false;
  }
  if (session.phases.some((phase) => phaseTokenTotal(phase) > 0)) {
    return false;
  }
  const rootId = resolveCodexRootId(session, sessionsById);
  const root = rootId ? sessionsById.get(rootId) : undefined;
  return Boolean(rootId && root && root.id !== session.id && root.hasTokenUsage && root.maxTotal >= session.maxTotal);
};

/**
 * A rollout Codex Desktop materialized from another harness's transcript
 * (ADR 0091): every task is an `external-import-turn-N`, no native turn ever
 * received a turn_context and no token usage was recorded. Its conversation is
 * that harness's usage, collected under that harness, so it is not a Codex
 * row; the collector retires its id instead. A thread the operator continued
 * in Codex keeps its native turns and stays a Codex session. Evaluated on a
 * finished session: `turns` and the token counters are settled by `finish`.
 *
 * Retiring is a positive claim about the whole rollout, so a read that lost
 * anything is never an import: a record dropped as oversized, an admitted line
 * that did not parse or carried no timestamp, or a token_count that failed
 * validation may have been the native usage.
 */
export const isCodexExternalImport = (session: CodexSession): boolean =>
  session.importedTasks > 0 &&
  session.turns === 0 &&
  session.tin + session.tcr + session.tout === 0 &&
  session.oversizedLines === 0 &&
  session.malformedLines === 0 &&
  session.rejectedMetricRecords === 0;

/**
 * Whether `isCodexUsageOwnedByRoot` cannot be decided this pass: the session
 * meets every condition of a child whose totals the root owns, but its lineage
 * stops at an ancestor that is missing because its rollout could not be read,
 * so the root's totals are unknown. Deciding anyway would flip a root-owned
 * child into a session that owns its usage until the ancestor is readable.
 */
export const isCodexUsageOwnershipUndecided = (
  session: CodexSession,
  sessionsById: ReadonlyMap<string, CodexSession>,
  isUnreadableSession: (sessionId: string) => boolean,
): boolean => {
  if (!(session.id && session.parent && session.observedPriorTokenUsage)) {
    return false;
  }
  if (session.phases.some((phase) => phaseTokenTotal(phase) > 0)) {
    return false;
  }
  const seen = new Set<string>([session.id]);
  let current = session;
  for (let depth = 0; current.parent && depth < CODEX_LINEAGE_MAX_DEPTH; depth++) {
    if (seen.has(current.parent)) {
      return false;
    }
    const parent = sessionsById.get(current.parent);
    if (!parent) {
      return isUnreadableSession(current.parent);
    }
    seen.add(current.parent);
    current = parent;
  }
  return false;
};

const codexSourceRecord = (source: unknown): Record<string, unknown> | null => {
  if (typeof source === 'string') {
    return safeJSON(source);
  }
  return isRecord(source) ? source : null;
};

const codexSubagentFromSource = (source: unknown): CodexSubagent | null => {
  const parsedSource = codexSourceRecord(source);
  if (!parsedSource) {
    return null;
  }
  const { subagent } = parsedSource;
  if (subagent === 'review') {
    return { kind: 'review' };
  }
  if (!isRecord(subagent)) {
    return null;
  }
  if (isRecord(subagent.thread_spawn)) {
    return { kind: 'thread-spawn', threadSpawn: subagent.thread_spawn };
  }
  return subagent.other === 'guardian' ? { kind: 'guardian' } : null;
};

const threadSpawnFromSource = (source: unknown): Record<string, unknown> | null => {
  const subagent = codexSubagentFromSource(source);
  return subagent?.kind === 'thread-spawn' ? subagent.threadSpawn : null;
};
