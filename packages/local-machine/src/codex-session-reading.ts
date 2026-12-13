import path from 'node:path';
import type { LocalSessionAnalysis } from '@ai-usage/report-core/session-detail';
import { Effect, Result } from 'effect';
import type { LocalHistoryError } from './errors';
import { HISTORY_JSONL_MAX_BYTES, HISTORY_LINE_MAX_BYTES } from './history-budgets';
import {
  type CodexChildLinks,
  type CodexSession,
  type CodexThreadMetadata,
  type CodexThreadMetadataRow,
  type CodexThreadSpawnEdgeRow,
  type CodexUsageOwnership,
  codexChildLinksFromEdges,
  codexParentsFromEdges,
  codexRolloutStem,
  codexStateDbCandidates,
  codexThreadMetadataFromRow,
  createCodexSessionParser,
  guardianParentSessionId,
  isCodexExternalImport,
  isCodexUsageOwnedByRoot,
  isCodexUsageOwnershipUndecided,
  nonEmpty,
  readCodexRolloutWithFallback,
  THREAD_METADATA_SQL,
} from './internal/codex-history';
import {
  type LocalHistoryDatabase,
  LocalHistoryStorage,
  type LocalHistoryStorage as LocalHistoryStorageService,
} from './local-history';
import { firstExisting } from './platform-paths';
import { deriveSessionLabelFromPrompt } from './session-label';
import { usablePrompt } from './text';
import { withLostLines } from './transcript-lost-lines';

/**
 * The one reading of Codex history that collection and the session detail share (plan 146 C1): the
 * budgets a rollout is read with, which copy stands for a session id, how the state database is read,
 * and who owns a child's usage. Collection keeps its cache, resident index and row conversion on
 * top of it; the detail reads through it uncached. A reading's session is a value (plan 146 C2).
 *
 * The names below are the parts of the internal parser module that collection, the quota backfill
 * and the shape tools use; outside this package they are reached only through this module.
 */

/** A finished session, its phases and what the state database knows about a thread. */
export type {
  CodexSession,
  CodexSessionPhase,
  CodexSubagentKind,
  CodexThreadMetadata,
} from './internal/codex-history';
/**
 * The session facts collection turns into a row, the parser, the rollout list the detail, collection
 * and the quota backfill share (ADR 0047), and the one decoder of a recorded rate-limit line.
 */
export {
  CODEX_DETAIL_MAX_PHASES,
  type CodexRecordedRateLimits,
  type CodexRolloutFileList,
  codexArchivedSessionsDir,
  codexModelSegments,
  codexRolloutListFailure,
  codexRolloutListIncomplete,
  codexRolloutSessionIdCandidates,
  codexRolloutStem,
  codexSessionsDir,
  createCodexSessionParser,
  decodeCodexRateLimitLine,
  hasCodexHistory,
  isCodexExternalImport,
  isCodexRolloutFileName,
  listCodexRolloutFilesWith,
  MAX_UNRECOGNIZED_CODEX_TYPES,
  readCodexRolloutWithFallback,
  resolveCodexRolloutFiles,
} from './internal/codex-history';

/** What one read of one rollout file yields. */
export interface CodexRolloutReading {
  /**
   * Present only on a read with `captureDetail`: the detail and projection of `session` under an
   * ownership decision, with the lines this read lost counted in the grouping coverage. `session` is
   * this reading's session or what `mergeCodexThreadMetadata` made of it: the parsed rounds are this
   * reading's, the session facts (model, dates, parent) the given session's.
   */
  readonly analysis:
    | ((session: CodexSession, ownership: CodexUsageOwnership, links?: CodexChildLinks) => LocalSessionAnalysis | null)
    | null;
  readonly bytes: number;
  /** The listed path: the tie key of the copy rule, the same in every pass that lists the file. */
  readonly filePath: string;
  readonly lines: number;
  /** Admitted lines the parser dropped as invalid JSON or undated. */
  readonly malformedLines: number;
  /** Lines the reader dropped for exceeding the per-line byte bound. */
  readonly oversizedLines: number;
  readonly parsedLines: number;
  readonly parseMs: number;
  /** Where the rollout was read: the listed path, or its next form after compression or archiving. */
  readonly path: string;
  readonly rejectedMetricRecords: number;
  /** The finished session, its `oversizedLines` set, before any thread metadata is merged. */
  readonly session: CodexSession;
  readonly skippedLines: number;
}

/**
 * Read one listed rollout with the collection budgets (`HISTORY_JSONL_MAX_BYTES` per file,
 * `HISTORY_LINE_MAX_BYTES` per line), following it to its next form when Codex compressed or archived
 * it after the listing. Only the detail's ancestors pass a smaller `maxBytes`; the session the detail
 * shows is read exactly as collection reads it.
 */
export const readCodexRollout = (
  filePath: string,
  options: { readonly captureDetail: boolean; readonly maxBytes?: number },
): Effect.Effect<CodexRolloutReading, LocalHistoryError, LocalHistoryStorageService> =>
  Effect.gen(function* () {
    const storage = yield* LocalHistoryStorage;
    const read = yield* readCodexRolloutWithFallback(storage, filePath, (candidatePath) => {
      const parser = createCodexSessionParser(options.captureDetail);
      return storage
        .readLines(candidatePath, parser.visit, {
          maxBytes: options.maxBytes ?? HISTORY_JSONL_MAX_BYTES,
          maxLineBytes: HISTORY_LINE_MAX_BYTES,
        })
        .pipe(Effect.map((lines) => ({ lines, parser })));
    });
    const { lines: result, parser } = read.value;
    const parsed = parser.finish();
    // The reader dropped these before the parser could see them, so the count joins the finished
    // session here rather than being produced by `finish`. A new value: nothing writes the parser's.
    const session: CodexSession = { ...parsed.session, oversizedLines: result.oversizedLines };
    const lostLines = { malformed: session.malformedLines, oversized: session.oversizedLines };
    return {
      analysis: options.captureDetail
        ? (facts, ownership, links) => {
            const parsedAnalysis = parser.analysis(ownership, links, facts);
            return parsedAnalysis
              ? { ...parsedAnalysis, detail: withLostLines(parsedAnalysis.detail, lostLines) }
              : null;
          }
        : null,
      bytes: result.bytes,
      filePath,
      lines: parsed.lines,
      malformedLines: session.malformedLines,
      oversizedLines: result.oversizedLines,
      parsedLines: parsed.parsedLines,
      parseMs: parsed.parseMs,
      path: read.path,
      rejectedMetricRecords: parsed.rejectedMetricRecords,
      session,
      skippedLines: parsed.skippedLines,
    };
  });

interface CodexReadingCopy {
  readonly filePath: string;
  readonly session: CodexSession;
}

const rolloutStemOf = (filePath: string): string => codexRolloutStem(path.basename(filePath));

/**
 * Whether `candidate` is the better copy: the larger cumulative counter, then the later rollout stem
 * (the file name without `.jsonl` or `.jsonl.zst`). The stem, not the whole path, because Codex moves
 * a rollout to `archived_sessions` and compresses it in place: neither changes which copy wins. The
 * list keeps one file per stem, so the whole path only orders inputs that did not come from one list.
 */
const isPreferredCodexCopy = (candidate: CodexReadingCopy, current: CodexReadingCopy): boolean => {
  if (candidate.session.maxTotal !== current.session.maxTotal) {
    return candidate.session.maxTotal > current.session.maxTotal;
  }
  const candidateStem = rolloutStemOf(candidate.filePath);
  const currentStem = rolloutStemOf(current.filePath);
  return candidateStem === currentStem ? candidate.filePath > current.filePath : candidateStem > currentStem;
};

/**
 * The one copy rule for a Codex session id that several rollouts carry (a thread and the rollout it
 * was resumed into): the larger cumulative counter is the more complete reading, and equal counters
 * fall to the last rollout in sorted name order, the latest one. A transcript Codex Desktop imported
 * from another harness is never a copy of a Codex session (ADR 0091). The answer does not depend on
 * the order of `readings`, so a complete pass, an incremental pass and the session detail keep the
 * same copy.
 */
export const pickCodexReading = <T extends CodexReadingCopy>(readings: readonly T[]): T | undefined => {
  let picked: T | undefined;
  for (const reading of readings) {
    if (isCodexExternalImport(reading.session)) {
      continue;
    }
    if (!picked || isPreferredCodexCopy(reading, picked)) {
      picked = reading;
    }
  }
  return picked;
};

/** `pickCodexReading` for every session id among `readings`; a reading without an id has no entry. */
export const pickCodexReadingsById = <T extends CodexReadingCopy>(readings: Iterable<T>): Map<string, T> => {
  const byId = new Map<string, T>();
  for (const reading of readings) {
    const { id } = reading.session;
    if (!id || isCodexExternalImport(reading.session)) {
      continue;
    }
    const current = byId.get(id);
    if (!current || isPreferredCodexCopy(reading, current)) {
      byId.set(id, reading);
    }
  }
  return byId;
};

/**
 * The one ownership decision of a Codex session's usage. `deferred`: it meets every condition of a
 * child whose root owns its totals, but its lineage stops at an ancestor that could not be read, so
 * collection leaves it out of the pass and the detail calls it `unknown`.
 */
export const decideCodexUsageOwnership = (
  session: CodexSession,
  byId: ReadonlyMap<string, CodexSession>,
  isUnreadable: (sessionId: string) => boolean,
): 'deferred' | 'root' | 'session' => {
  if (isCodexUsageOwnershipUndecided(session, byId, isUnreadable)) {
    return 'deferred';
  }
  return isCodexUsageOwnedByRoot(session, byId) ? 'root' : 'session';
};

/**
 * Only the legacy cumulative fallback adds usage outside phases. A parent learned from the state
 * database can own that snapshot while the child owns a separate compaction. Decide coverage after
 * reading the ancestors, on each pass, without changing the cached session or its copy-selection counter.
 */
export const resolveCodexUsage = (
  session: CodexSession,
  byId: ReadonlyMap<string, CodexSession>,
  isUnreadable: (sessionId: string) => boolean,
): { ownership: 'deferred' | 'root' | 'session'; session: CodexSession } => {
  if (!(session.parent && session.observedPriorTokenUsage)) {
    return { ownership: 'session', session };
  }
  const local = session.phases.reduce(
    (sum, phase) => ({ tin: sum.tin + phase.tin, tcr: sum.tcr + phase.tcr, tout: sum.tout + phase.tout }),
    { tin: 0, tcr: 0, tout: 0 },
  );
  const localTotal = local.tin + local.tcr + local.tout;
  if (localTotal > 0 && localTotal < session.tin + session.tcr + session.tout) {
    const snapshot = {
      ...session,
      phases: [],
      tin: session.tin - local.tin,
      tcr: session.tcr - local.tcr,
      tout: session.tout - local.tout,
    };
    const ownership = decideCodexUsageOwnership(snapshot, byId, isUnreadable);
    if (ownership === 'root') {
      return { ownership: 'session', session: { ...session, ...local } };
    }
    return { ownership, session };
  }
  return { ownership: decideCodexUsageOwnership(session, byId, isUnreadable), session };
};

/**
 * `session` with what the state database knows about its thread and the rollout does not say: the
 * parent, dates, working directory, a model where the rollout only says `codex`, the origin, nickname
 * and first prompt. Returns a new session and never writes `session` (its phases included), so a
 * cache entry or a resident index entry merged in one pass keeps nothing of that pass's metadata. A
 * session that names itself as its parent has none.
 */
export const mergeCodexThreadMetadata = (
  session: CodexSession,
  metadata: CodexThreadMetadata | undefined,
): CodexSession => {
  const merged = metadata ? withCodexThreadMetadata(session, metadata) : session;
  return merged.id && merged.parent === merged.id ? { ...merged, parent: null } : merged;
};

const withCodexThreadMetadata = (session: CodexSession, metadata: CodexThreadMetadata): CodexSession => {
  const metadataModel = session.model === 'codex' ? metadata.model : null;
  const subagentKind = session.subagentKind ?? metadata.subagentKind;
  const metadataFirstUser =
    metadata.firstUser && usablePrompt(metadata.firstUser) ? deriveSessionLabelFromPrompt(metadata.firstUser) : null;
  return {
    ...session,
    parent: session.parent ?? metadata.parent,
    start: session.start ?? metadata.start,
    end: session.end ?? metadata.end,
    cwd: session.cwd ?? metadata.cwd,
    ...(metadataModel
      ? {
          model: metadataModel,
          models: session.models.map((model) => (model === 'codex' ? metadataModel : model)),
          phases: session.phases.map((phase) => (phase.model === 'codex' ? { ...phase, model: metadataModel } : phase)),
        }
      : {}),
    threadSource: session.threadSource ?? metadata.threadSource,
    agentNickname: session.agentNickname ?? metadata.agentNickname,
    subagentKind,
    classifierParent:
      subagentKind === 'guardian' && !session.classifierParent
        ? guardianParentSessionId(metadata.firstUser)
        : session.classifierParent,
    firstUser: session.firstUser ?? metadataFirstUser,
  };
};

/** The Codex state database as a read meets it. */
export type CodexStateDatabase =
  /** No candidate file exists: there is no metadata to read. */
  | { readonly kind: 'absent' }
  /** The file exists but could not be opened, after the retries. */
  | { readonly failure: LocalHistoryError; readonly kind: 'unreadable' }
  | { readonly database: LocalHistoryDatabase; readonly kind: 'open' };

// Codex writes its state database while it runs. The read-only open refuses a database whose
// identity moves under it, so a read that meets a write used to fall back to no metadata at all:
// every row that takes its parent, model or origin from the database was rewritten without them and
// rewritten again on the next pass. The open is retried before giving up.
const CODEX_METADATA_READ_ATTEMPTS = 3;
const CODEX_METADATA_RETRY_DELAY_MS = 100;

const openCodexStateDatabase = (
  storage: LocalHistoryStorageService,
  dbPath: string,
): Effect.Effect<CodexStateDatabase> =>
  Effect.gen(function* () {
    for (let attempt = 1; ; attempt++) {
      // Suspended so each attempt opens the database again.
      const opened = yield* Effect.result(Effect.suspend(() => storage.openDatabase(dbPath)));
      if (Result.isSuccess(opened)) {
        return { database: opened.success, kind: 'open' } as const;
      }
      if (attempt >= CODEX_METADATA_READ_ATTEMPTS || opened.failure.operation !== 'sqlite.identityChanged') {
        return { failure: opened.failure, kind: 'unreadable' } as const;
      }
      yield* Effect.sleep(CODEX_METADATA_RETRY_DELAY_MS);
    }
  });

/**
 * Run `use` with the Codex state database: opened read-only with up to three attempts, 100 ms apart,
 * while its identity moves under the open (`sqlite.identityChanged`, the only failure the open is
 * retried on), and closed after `use`, whatever its outcome.
 */
export const withCodexStateDatabase = <A, E, R>(
  use: (state: CodexStateDatabase) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R | LocalHistoryStorageService> =>
  Effect.gen(function* () {
    const storage = yield* LocalHistoryStorage;
    const dbPath = yield* firstExisting(storage, ...codexStateDbCandidates(storage));
    if (!dbPath) {
      return yield* use({ kind: 'absent' });
    }
    return yield* Effect.acquireUseRelease(openCodexStateDatabase(storage, dbPath), use, (state) =>
      state.kind === 'open' ? state.database.close : Effect.void,
    );
  });

const THREAD_SPAWN_EDGES_SQL = `
select parent_thread_id as parent, child_thread_id as child
from thread_spawn_edges
`;

/** What collection's metadata read returns. */
export interface CodexThreadMetadataRead {
  /**
   * Why the state database gave no metadata although it exists (still being written after the
   * retries, or a query that failed). The sessions are then built from their rollouts alone; the
   * caller reports it rather than let the rows change quietly.
   */
  readonly failure: LocalHistoryError | null;
  readonly metadata: ReadonlyMap<string, CodexThreadMetadata>;
}

const readEveryCodexThreadMetadata = (
  database: LocalHistoryDatabase,
): Effect.Effect<Map<string, CodexThreadMetadata>, LocalHistoryError> =>
  Effect.gen(function* () {
    const rows = yield* database.all<CodexThreadMetadataRow>(THREAD_METADATA_SQL);
    const parents = codexParentsFromEdges(yield* database.all<CodexThreadSpawnEdgeRow>(THREAD_SPAWN_EDGES_SQL));
    const metadata = new Map<string, CodexThreadMetadata>();
    for (const row of rows) {
      const id = nonEmpty(row.id);
      const threadMetadata = id ? codexThreadMetadataFromRow(row, parents.get(id) ?? null) : null;
      if (id && threadMetadata) {
        metadata.set(id, threadMetadata);
      }
    }
    return metadata;
  });

/** Collection's read: the metadata of every thread the state database holds, or why there is none. */
export const readCodexThreadMetadata: Effect.Effect<CodexThreadMetadataRead, never, LocalHistoryStorageService> =
  withCodexStateDatabase((state) => {
    if (state.kind === 'absent') {
      return Effect.succeed({ failure: null, metadata: new Map<string, CodexThreadMetadata>() });
    }
    if (state.kind === 'unreadable') {
      return Effect.succeed({ failure: state.failure, metadata: new Map<string, CodexThreadMetadata>() });
    }
    return readEveryCodexThreadMetadata(state.database).pipe(
      Effect.map((metadata) => ({ failure: null, metadata })),
      Effect.catch((failure) => Effect.succeed({ failure, metadata: new Map<string, CodexThreadMetadata>() })),
    );
  });

const THREAD_METADATA_FOR_ID_SQL = `${THREAD_METADATA_SQL.trim()}
where id = ?
limit 2`;

const THREAD_PARENT_FOR_CHILD_SQL = `select distinct
  parent_thread_id as parent,
  child_thread_id as child
from thread_spawn_edges
where child_thread_id = ?
limit 2`;

const CODEX_DETAIL_MAX_CHILDREN = 512;

const THREAD_CHILDREN_FOR_PARENT_SQL = `select distinct
  parent_thread_id as parent,
  child_thread_id as child
from thread_spawn_edges
where parent_thread_id = ?
limit ${CODEX_DETAIL_MAX_CHILDREN + 1}`;

/** One thread's metadata, as collection derives it from the whole table; null when no single row has the id. */
export const readCodexThreadMetadataForId = (
  database: LocalHistoryDatabase,
  sessionId: string,
): Effect.Effect<CodexThreadMetadata | null, LocalHistoryError> =>
  Effect.gen(function* () {
    const rows = yield* database.all<CodexThreadMetadataRow>(THREAD_METADATA_FOR_ID_SQL, [sessionId]);
    const row = rows[0];
    if (rows.length !== 1 || !row) {
      return null;
    }
    const edges = yield* database.all<CodexThreadSpawnEdgeRow>(THREAD_PARENT_FOR_CHILD_SQL, [sessionId]);
    return codexThreadMetadataFromRow(row, codexParentsFromEdges(edges).get(sessionId) ?? null);
  });

/** The child threads the state database links to one session, labelled with their nicknames. */
export const readCodexChildLinks = (
  database: LocalHistoryDatabase,
  sessionId: string,
): Effect.Effect<CodexChildLinks, LocalHistoryError> =>
  Effect.gen(function* () {
    const edges = yield* database.all<CodexThreadSpawnEdgeRow>(THREAD_CHILDREN_FOR_PARENT_SQL, [sessionId]);
    const nicknames = new Map<string, string | null>();
    for (const edge of edges) {
      const child = edge.child;
      if (!child || nicknames.has(child) || nicknames.size >= CODEX_DETAIL_MAX_CHILDREN) {
        continue;
      }
      const rows = yield* database.all<CodexThreadMetadataRow>(THREAD_METADATA_FOR_ID_SQL, [child]);
      const row = rows[0];
      const metadata = rows.length === 1 && row ? codexThreadMetadataFromRow(row, sessionId) : null;
      nicknames.set(child, metadata?.agentNickname ?? null);
    }
    return codexChildLinksFromEdges(sessionId, edges, nicknames, CODEX_DETAIL_MAX_CHILDREN);
  });

/** Child discovery when the state database exists but could not be opened or queried. */
export const codexChildLinksUnreadable = (): CodexChildLinks => ({
  childDiscovery: { omittedCount: null, reasons: ['thread-metadata-unreadable'], status: 'unavailable' },
  children: [],
});
