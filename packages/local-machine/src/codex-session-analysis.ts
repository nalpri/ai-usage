import path from 'node:path';
import type { LocalSessionAnalysis } from '@ai-usage/report-core/session-detail';
import { Effect, Result } from 'effect';
import {
  type CodexRolloutReading,
  type CodexStateDatabase,
  codexChildLinksUnreadable,
  mergeCodexThreadMetadata,
  pickCodexReading,
  readCodexChildLinks,
  readCodexRollout,
  readCodexThreadMetadataForId,
  resolveCodexUsage,
  withCodexStateDatabase,
} from './codex-session-reading';
import type { LocalHistoryError } from './errors';
import {
  CODEX_LINEAGE_MAX_DEPTH,
  type CodexChildLinks,
  type CodexSession,
  type CodexThreadMetadata,
  type CodexUsageOwnership,
  codexRolloutListFailure,
  codexRolloutSessionIdCandidates,
  isCodexRolloutFileName,
  listCodexRolloutFiles,
} from './internal/codex-history';
import type { LocalHistoryDatabase, LocalHistoryStorage as LocalHistoryStorageService } from './local-history';

/**
 * The Codex skill extractors live in their own module because
 * `internal/codex-history.ts` — which this file imports — needs them during
 * parsing, and re-exporting them here rather than defining them here keeps that
 * dependency acyclic. They remain reachable at this seam, per plan 111.
 */
export {
  CODEX_AVAILABLE_SKILLS_HEADING,
  type CodexSkillCatalogueEntry,
  type CodexSkillObservationContext,
  codexSkillCatalogueObservations,
  codexSkillDirectory,
  extractCodexSkillCatalogue,
  extractCodexSkillExecObservation,
} from './codex-skill-observation';

/**
 * What a drawer click may read for the ancestors of the session it shows, after that session itself,
 * which is read with the collection budgets.
 */
const CODEX_DETAIL_ANCESTOR_MAX_BYTES = 128 * 1024 * 1024;

const SAFE_CODEX_SESSION_ID = /^[a-z\d][a-z\d-]{0,127}$/i;

const indexCodexRolloutFiles = (files: readonly string[]): ReadonlyMap<string, readonly string[]> => {
  const filesBySessionId = new Map<string, string[]>();
  for (const filePath of files) {
    const fileName = path.basename(filePath);
    if (!isCodexRolloutFileName(fileName)) {
      continue;
    }
    for (const candidate of codexRolloutSessionIdCandidates(fileName)) {
      if (!SAFE_CODEX_SESSION_ID.test(candidate)) {
        continue;
      }
      const candidateFiles = filesBySessionId.getOrInsertComputed(candidate, () => []);
      if (!candidateFiles.includes(filePath)) {
        candidateFiles.push(filePath);
      }
    }
  }
  return filesBySessionId;
};

/**
 * The state database's metadata for the sessions one detail reads, through one lease. The first
 * query that fails ends every later lookup: the detail then says the metadata could not be read
 * instead of showing a session without it as if there were none.
 */
const codexDetailMetadata = (state: CodexStateDatabase) => {
  let unreadable = state.kind === 'unreadable';
  const lookup = <A>(query: (database: LocalHistoryDatabase) => Effect.Effect<A, LocalHistoryError>) =>
    Effect.gen(function* () {
      if (unreadable || state.kind !== 'open') {
        return null;
      }
      const result = yield* Effect.result(query(state.database));
      if (Result.isFailure(result)) {
        unreadable = true;
        return null;
      }
      return result.success;
    });
  return {
    childLinks: (sessionId: string): Effect.Effect<CodexChildLinks | undefined> =>
      lookup((database) => readCodexChildLinks(database, sessionId)).pipe(
        Effect.map((links) => {
          if (unreadable) {
            return codexChildLinksUnreadable();
          }
          // No database: the parser's own answer, that Codex left no child evidence.
          return links ?? undefined;
        }),
      ),
    thread: (sessionId: string): Effect.Effect<CodexThreadMetadata | undefined> =>
      lookup((database) => readCodexThreadMetadataForId(database, sessionId)).pipe(
        Effect.map((metadata) => metadata ?? undefined),
      ),
  };
};

/** Every listed copy of one session, read in turn; the copy rule picks among those carrying its id. */
const readCodexSessionCopies = (
  files: readonly string[],
  sessionId: string,
  options: { readonly captureDetail: boolean; readonly maxBytes?: number },
) =>
  Effect.gen(function* () {
    const readings: CodexRolloutReading[] = [];
    let bytes = 0;
    for (const filePath of files) {
      const maxBytes = options.maxBytes === undefined ? undefined : Math.max(0, options.maxBytes - bytes);
      const reading = yield* readCodexRollout(filePath, {
        captureDetail: options.captureDetail,
        ...(maxBytes === undefined ? {} : { maxBytes }),
      });
      bytes += reading.bytes;
      if (reading.session.id === sessionId) {
        readings.push(reading);
      }
    }
    return { bytes, reading: pickCodexReading(readings) };
  });

/**
 * The copy of the detail's session that collection keeps, with its detail. With several copies, each
 * is read for its counter alone and only the kept one is read again with every line, so a drawer holds
 * the detail of one copy at a time, however many copies Codex wrote.
 */
const readCodexDetailTarget = (files: readonly string[], sessionId: string) =>
  Effect.gen(function* () {
    if (files.length <= 1) {
      return (yield* readCodexSessionCopies(files, sessionId, { captureDetail: true })).reading;
    }
    const { reading: kept } = yield* readCodexSessionCopies(files, sessionId, { captureDetail: false });
    if (!kept) {
      return;
    }
    const reading = yield* readCodexRollout(kept.filePath, { captureDetail: true });
    return reading.session.id === sessionId ? pickCodexReading([reading]) : undefined;
  });

/**
 * The ancestors of a detail's session, each copy read and picked as collection does, sharing the
 * detail's ancestor budget. An ancestor that cannot be read within it is unreadable: the root's totals
 * are then unknown, as collection defers a child whose ancestor it could not read.
 */
const readCodexDetailAncestors = (
  target: CodexSession,
  filesBySessionId: ReadonlyMap<string, readonly string[]>,
  metadata: ReturnType<typeof codexDetailMetadata>,
) =>
  Effect.gen(function* () {
    const sessionsById = new Map<string, CodexSession>(target.id ? [[target.id, target]] : []);
    const unreadableIds = new Set<string>();
    let remainingBytes = CODEX_DETAIL_ANCESTOR_MAX_BYTES;
    let ancestorId = target.parent;
    for (let depth = 0; ancestorId && depth < CODEX_LINEAGE_MAX_DEPTH; depth += 1) {
      const files = filesBySessionId.get(ancestorId);
      if (sessionsById.has(ancestorId) || !files) {
        break;
      }
      const read = yield* Effect.result(
        readCodexSessionCopies(files, ancestorId, { captureDetail: false, maxBytes: remainingBytes }),
      );
      if (Result.isFailure(read)) {
        unreadableIds.add(ancestorId);
        break;
      }
      remainingBytes = Math.max(0, remainingBytes - read.success.bytes);
      const reading = read.success.reading;
      if (!reading) {
        break;
      }
      const ancestor = mergeCodexThreadMetadata(reading.session, yield* metadata.thread(ancestorId));
      sessionsById.set(ancestorId, ancestor);
      ancestorId = ancestor.parent;
    }
    return { sessionsById, unreadableIds };
  });

export const readCodexSessionAnalysis = (
  sourceSessionId: string,
): Effect.Effect<LocalSessionAnalysis | null, LocalHistoryError, LocalHistoryStorageService> =>
  Effect.gen(function* () {
    if (!SAFE_CODEX_SESSION_ID.test(sourceSessionId)) {
      return null;
    }
    const list = yield* listCodexRolloutFiles;
    // Why the list may lack a rollout: the archived directory unlisted, or rollouts past the file budget.
    const listFailure = codexRolloutListFailure(list);
    const filesBySessionId = indexCodexRolloutFiles(list.files);

    // A copy left out past the file budget may be the one collection keeps; collection then holds the
    // row back (ADR 0095), so the detail cannot answer with another copy either.
    const omittedCopy = [...list.omittedStems].some((stem) =>
      codexRolloutSessionIdCandidates(stem).includes(sourceSessionId),
    );
    if (listFailure && omittedCopy) {
      return yield* Effect.fail(listFailure);
    }
    // Every listed copy of the session is read as collection reads it, and collection's copy rule
    // picks the one shown. A copy that cannot be read fails the detail: it may be the one collection keeps.
    const target = yield* readCodexDetailTarget(filesBySessionId.get(sourceSessionId) ?? [], sourceSessionId);
    if (!target?.analysis) {
      // Not found is only an answer when every rollout was listed; with the
      // archived directory unlisted or rollouts left out, the session may be there.
      if (listFailure) {
        return yield* Effect.fail(listFailure);
      }
      return null;
    }
    const { analysis } = target;

    return yield* withCodexStateDatabase((state) =>
      Effect.gen(function* () {
        const metadata = codexDetailMetadata(state);
        const session = mergeCodexThreadMetadata(target.session, yield* metadata.thread(sourceSessionId));
        const { sessionsById, unreadableIds } = yield* readCodexDetailAncestors(session, filesBySessionId, metadata);
        // An ancestor absent from a partial listing may be an unlisted rollout.
        const resolved = resolveCodexUsage(
          session,
          sessionsById,
          (sessionId) => listFailure !== null || unreadableIds.has(sessionId),
        );
        const ownership: CodexUsageOwnership = resolved.ownership === 'deferred' ? 'unknown' : resolved.ownership;
        return analysis(resolved.session, ownership, yield* metadata.childLinks(sourceSessionId));
      }),
    );
  });
