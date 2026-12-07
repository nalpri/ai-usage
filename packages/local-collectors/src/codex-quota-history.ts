import path from 'node:path';
import { LocalHistoryError } from '@ai-usage/local-machine/errors';
import { HISTORY_LINE_MAX_BYTES } from '@ai-usage/local-machine/history-budgets';
import {
  codexRolloutStem,
  decodeCodexRateLimitLine,
  isCodexRolloutFileName,
  resolveCodexRolloutFiles,
} from '@ai-usage/local-machine/internal/codex-history';
import {
  historyPath,
  type LocalHistoryFileMetadata,
  LocalHistoryStorage,
  type LocalHistoryStorage as LocalHistoryStorageService,
  walkNewestFiles,
} from '@ai-usage/local-machine/local-history';
import { type ProviderQuotaObservation, parseProviderQuotaObservation } from '@ai-usage/report-core/provider-quota';
import { normalizeCodexRateLimitStatus } from '@ai-usage/report-core/provider-status';
import { Effect } from 'effect';
import type { ProviderQuotaBatch, ProviderQuotaCollectRequest } from './provider-quota';

const DEFAULT_MAXIMUM_FILES = 20;
const DEFAULT_MAXIMUM_BYTES = 2 * 1024 * 1024;
const DEFAULT_HISTORY_DAYS = 35;
const CODEX_ARCHIVE_SUFFIX = '.zst';
/** The store refuses a quota batch with more observations (`provider-quota-store.ts`). */
const MAX_BATCH_OBSERVATIONS = 10_000;

interface RolloutCursor {
  awaitingAppend?: boolean;
  /**
   * Archives only: the decoded bytes of the read that finished the archive. An archive is read whole,
   * so a cursor carrying it with an unchanged size and mtime means done; `offset` holds the same count.
   * An archive cursor without it was cut short by the observation bound: `offset` is the decoded start
   * of the first snapshot the batch left out, and the next read of the unchanged archive resumes there.
   */
  decodedBytes?: number;
  mtimeMs: number;
  offset: number;
  size: number;
}

export interface CodexRolloutQuotaOptions {
  maximumBytes?: number;
  maximumFiles?: number;
  /** Rollout files the listing keeps, the most recently changed first; `HISTORY_SCAN_MAX_FILES` by default. */
  maximumListedFiles?: number;
}

const parseCursor = (value: unknown): RolloutCursor | null => {
  if (!(typeof value === 'object' && value !== null)) {
    return null;
  }
  const cursor = value as Record<string, unknown>;
  return typeof cursor.mtimeMs === 'number' &&
    Number.isFinite(cursor.mtimeMs) &&
    Number.isSafeInteger(cursor.offset) &&
    Number(cursor.offset) >= 0 &&
    Number.isSafeInteger(cursor.size) &&
    Number(cursor.size) >= 0 &&
    (cursor.awaitingAppend === undefined || typeof cursor.awaitingAppend === 'boolean') &&
    (cursor.decodedBytes === undefined ||
      (Number.isSafeInteger(cursor.decodedBytes) && Number(cursor.decodedBytes) >= 0))
    ? (cursor as unknown as RolloutCursor)
    : null;
};

const isExpiredReplay = (observation: ProviderQuotaObservation): boolean => {
  const resets = observation.windows
    .map((window) => window.resetsAt)
    .filter((reset): reset is string => reset !== null);
  return resets.length > 0 && resets.every((reset) => Date.parse(reset) <= Date.parse(observation.observedAt));
};

const normalizeRolloutObservation = (
  rateLimits: unknown,
  timestamp: string,
  request: Pick<ProviderQuotaCollectRequest, 'machineId' | 'machineLabel' | 'accountScope'>,
): ProviderQuotaObservation | null => {
  const status = normalizeCodexRateLimitStatus({
    generatedAt: timestamp,
    machineId: request.machineId,
    ...(request.machineLabel ? { machineLabel: request.machineLabel } : {}),
    rateLimits,
    source: 'local-history',
  });
  if (!status) {
    return null;
  }
  const observation: ProviderQuotaObservation = {
    accountScope: request.accountScope ?? null,
    machineId: request.machineId,
    machineLabel: status.machineLabel ?? null,
    observedAt: timestamp,
    plan: status.plan ?? null,
    providerGeneratedAt: null,
    providerKey: 'codex',
    providerLabel: 'Codex',
    source: { confidence: 'historical', key: 'codex-rollout', mode: 'backfill' },
    state: status.state,
    windows: status.windows,
  };
  // The store refuses a whole batch, its checkpoints included, for one observation its validator refuses;
  // such a line is left out here instead, and the cursor passes it. The window budget is the normalizer's.
  return isExpiredReplay(observation) ? null : parseProviderQuotaObservation(observation);
};

const completeText = (text: string, reachedEnd: boolean): string => {
  if (reachedEnd && text.endsWith('\n')) {
    return text;
  }
  const lastNewline = text.lastIndexOf('\n');
  return lastNewline < 0 ? '' : text.slice(0, lastNewline + 1);
};

/** The batch being assembled; rollouts add to it in path order. */
interface QuotaBatchState {
  bytesRemaining: number;
  readonly checkpoints: ProviderQuotaBatch['checkpoints'];
  hasMore: boolean;
  readonly observations: ProviderQuotaObservation[];
  processedFiles: number;
  readonly sourceEvents: ProviderQuotaBatch['sourceEvents'];
}

type QuotaRequestIdentity = Pick<ProviderQuotaCollectRequest, 'machineId' | 'machineLabel' | 'accountScope'>;

interface RolloutFileInput {
  cursor: RolloutCursor | null;
  filePath: string;
  from: Date;
  metadata: LocalHistoryFileMetadata;
  request: QuotaRequestIdentity;
  state: QuotaBatchState;
  storage: LocalHistoryStorageService;
}

/** Whether the batch goes on to the next rollout. */
type RolloutFileOutcome = 'continue' | 'stop';

interface QuotaEvent {
  key: string;
  observation: ProviderQuotaObservation;
  /** The byte offset of the event's line, decoded for an archive; a resumed read starts there. */
  offset: number;
}

const lineBudgetFailure = (filePath: string): LocalHistoryError =>
  new LocalHistoryError({
    operation: 'quotaHistoryLineBudget',
    cause: new Error('Quota history record exceeds the history line budget'),
    path: filePath,
  });

/** The Quota snapshot one rollout line carries within the window, if any. */
const rolloutLineObservation = (
  line: string,
  from: Date,
  request: QuotaRequestIdentity,
): ProviderQuotaObservation | null => {
  // A malformed rollout line, or one whose time has no four-digit year, decodes to nothing. The
  // normalizer leaves out a field no valid value can be read from, and an observation the store would
  // refuse is not emitted, so one line never makes the store refuse the batch or stop its cursor.
  const record = decodeCodexRateLimitLine(line);
  return record && record.observedAt.getTime() >= from.getTime()
    ? normalizeRolloutObservation(record.rateLimits, record.observedAt.toISOString(), request)
    : null;
};

/**
 * Add the events the store's observation bound still allows. Returns the offset of the first event left
 * out, where the file's next read starts, or `null` when every event fit.
 */
const addQuotaEvents = (state: QuotaBatchState, events: readonly QuotaEvent[]): number | null => {
  const room = MAX_BATCH_OBSERVATIONS - state.observations.length;
  for (const { key, observation } of events.slice(0, room)) {
    state.sourceEvents.push({ key, observationIndex: state.observations.length });
    state.observations.push(observation);
  }
  const firstLeftOut = events[room];
  if (firstLeftOut === undefined) {
    return null;
  }
  state.hasMore = true;
  return firstLeftOut.offset;
};

/** From `offset`, the complete lines the byte budget allows, or at least one bounded record. */
const readCompleteRolloutText = (
  storage: LocalHistoryStorageService,
  filePath: string,
  offset: number,
  size: number,
  state: QuotaBatchState,
) =>
  Effect.gen(function* () {
    let range = yield* storage.readTextRange(filePath, offset, Math.min(state.bytesRemaining, size - offset));
    state.bytesRemaining -= range.bytesRead;
    const completed = completeText(range.text, offset + range.bytesRead >= size);
    if (completed.length > 0 || offset + range.bytesRead >= size) {
      return { completed, range };
    }
    // A normal 2 MiB chunk may end inside a prompt/image line. Read at most one
    // bounded history record so the next run does not replay that same prefix forever.
    range = yield* storage.readTextRange(filePath, offset, Math.min(HISTORY_LINE_MAX_BYTES + 1, size - offset));
    state.bytesRemaining -= range.bytesRead;
    const newline = range.text.indexOf('\n');
    if (newline < 0 && range.bytesRead > HISTORY_LINE_MAX_BYTES) {
      return yield* Effect.fail(lineBudgetFailure(filePath));
    }
    return { completed: newline < 0 ? '' : range.text.slice(0, newline + 1), range };
  });

/** A plain rollout its cursor says was read to the end, or whose incomplete tail waits for an append. */
const isPlainRolloutCurrent = (cursor: RolloutCursor | null, metadata: LocalHistoryFileMetadata): boolean =>
  cursor !== null &&
  cursor.size === metadata.size &&
  cursor.mtimeMs === metadata.mtimeMs &&
  (cursor.offset >= metadata.size || cursor.awaitingAppend === true);

/** The Quota snapshots of complete plain lines read from `offset`, keyed by path and byte offset. */
const plainLineEvents = (
  completed: string,
  filePath: string,
  offset: number,
  from: Date,
  request: QuotaRequestIdentity,
): QuotaEvent[] => {
  const events: QuotaEvent[] = [];
  let relativeOffset = 0;
  for (const line of completed.split('\n')) {
    const observation = line ? rolloutLineObservation(line, from, request) : null;
    if (observation) {
      events.push({ key: `${filePath}:${offset + relativeOffset}`, observation, offset: offset + relativeOffset });
    }
    relativeOffset += Buffer.byteLength(line) + 1;
  }
  return events;
};

/**
 * A plain rollout, read from its byte cursor in budgeted ranges; an incomplete tail waits for its append.
 * A read the observation bound cuts short resumes at the first snapshot it left out and ends the batch.
 */
const collectPlainRolloutQuota = (input: RolloutFileInput): Effect.Effect<RolloutFileOutcome, LocalHistoryError> =>
  Effect.gen(function* () {
    const { cursor, filePath, metadata, state } = input;
    if (isPlainRolloutCurrent(cursor, metadata)) {
      return 'continue' as const;
    }
    const offset = cursor && metadata.size >= cursor.offset ? cursor.offset : 0;
    state.processedFiles++;
    if (offset >= metadata.size) {
      state.checkpoints.push({ key: filePath, value: { ...metadata, offset } satisfies RolloutCursor });
      return 'continue' as const;
    }
    const { completed, range } = yield* readCompleteRolloutText(input.storage, filePath, offset, metadata.size, state);
    const leftOutAt = addQuotaEvents(state, plainLineEvents(completed, filePath, offset, input.from, input.request));
    if (leftOutAt !== null) {
      state.checkpoints.push({ key: filePath, value: { ...metadata, offset: leftOutAt } satisfies RolloutCursor });
      return 'stop' as const;
    }
    const nextOffset = offset + Buffer.byteLength(completed);
    const awaitingAppend =
      nextOffset < metadata.size &&
      offset + range.bytesRead >= metadata.size &&
      !range.text.slice(completed.length).includes('\n');
    state.checkpoints.push({
      key: filePath,
      value: {
        ...metadata,
        offset: nextOffset,
        ...(awaitingAppend ? { awaitingAppend } : {}),
      } satisfies RolloutCursor,
    });
    if (nextOffset < metadata.size && !awaitingAppend) {
      state.hasMore = true;
    }
    return 'continue' as const;
  });

/**
 * Every Quota snapshot of an archive, read whole through `readLines`. Each event is keyed by the plain
 * path and the line's decoded start, which is its byte offset in the plain file, so a record the plain
 * file already yielded keeps its key (ADR 0047, amendment of 2026-12-05). Those offsets are tracked
 * from the visited lines, so a record over the line budget, a stripped carriage return or any other
 * gap between the tracked and the decoded total fails the batch rather than emit shifted keys.
 */
const readArchiveQuotaEvents = (
  storage: LocalHistoryStorageService,
  filePath: string,
  from: Date,
  request: QuotaRequestIdentity,
) =>
  Effect.gen(function* () {
    const plainPath = filePath.slice(0, -CODEX_ARCHIVE_SUFFIX.length);
    const events: QuotaEvent[] = [];
    let position = 0;
    const read = yield* storage.readLines(filePath, (line) => {
      const observation = line ? rolloutLineObservation(line, from, request) : null;
      if (observation) {
        events.push({ key: `${plainPath}:${position}`, observation, offset: position });
      }
      position += Buffer.byteLength(line) + 1;
    });
    if (read.oversizedLines > 0) {
      return yield* Effect.fail(lineBudgetFailure(filePath));
    }
    // A final line without a newline is visited as if it had one.
    if (read.carriageReturns > 0 || !(position === read.bytes || position === read.bytes + 1)) {
      return yield* Effect.fail(
        new LocalHistoryError({
          operation: 'quotaHistoryArchiveOffsets',
          cause: new Error(
            `The decoded positions of the archive's records are not recoverable (${read.carriageReturns} carriage return(s), ${position} tracked of ${read.bytes} decoded bytes)`,
          ),
          path: filePath,
        }),
      );
    }
    return { bytes: read.bytes, events };
  });

/**
 * An archive is a finished rollout, decoded whole by every read; its decoded bytes are charged to the
 * budget after the read. When the store's observation bound leaves snapshots out, the cursor records the
 * decoded start of the first one and the batch ends; the next batch decodes the archive again and takes
 * the snapshots from there. An unchanged archive resumes; a rewritten one is read from its start.
 */
const collectArchiveRolloutQuota = (input: RolloutFileInput): Effect.Effect<RolloutFileOutcome, LocalHistoryError> =>
  Effect.gen(function* () {
    const { cursor, filePath, metadata, state } = input;
    const unchanged = cursor !== null && cursor.size === metadata.size && cursor.mtimeMs === metadata.mtimeMs;
    if (unchanged && cursor.decodedBytes !== undefined) {
      return 'continue';
    }
    const resumeAt = unchanged ? cursor.offset : 0;
    const read = yield* readArchiveQuotaEvents(input.storage, filePath, input.from, input.request);
    state.processedFiles++;
    state.bytesRemaining -= read.bytes;
    const remaining = read.events.filter(({ offset }) => offset >= resumeAt);
    const leftOutAt = addQuotaEvents(state, remaining);
    if (leftOutAt !== null) {
      state.checkpoints.push({ key: filePath, value: { ...metadata, offset: leftOutAt } satisfies RolloutCursor });
      return 'stop';
    }
    state.checkpoints.push({
      key: filePath,
      value: { ...metadata, decodedBytes: read.bytes, offset: read.bytes } satisfies RolloutCursor,
    });
    return 'continue';
  });

/** Where the backfill window starts: the request's `from`, or `DEFAULT_HISTORY_DAYS` before its observation time. */
const backfillWindowStart = (request: Pick<ProviderQuotaCollectRequest, 'from' | 'observedAt'>): Date =>
  request.from ?? new Date((request.observedAt ?? new Date()).getTime() - DEFAULT_HISTORY_DAYS * 86_400_000);

/** Hand one rollout to the reader of its form, unless it was last changed before the window. */
const collectRolloutFile = (
  storage: LocalHistoryStorageService,
  filePath: string,
  cursor: unknown,
  from: Date,
  request: QuotaRequestIdentity,
  state: QuotaBatchState,
): Effect.Effect<RolloutFileOutcome, LocalHistoryError> =>
  Effect.gen(function* () {
    const metadata = yield* storage.readFileMetadata(filePath);
    if (metadata.mtimeMs > 0 && metadata.mtimeMs < from.getTime()) {
      return 'continue' as const;
    }
    const collectFile = filePath.endsWith(CODEX_ARCHIVE_SUFFIX) ? collectArchiveRolloutQuota : collectPlainRolloutQuota;
    return yield* collectFile({ cursor: parseCursor(cursor), filePath, from, metadata, request, state, storage });
  });

/** The listing key of one rollout copy: its kind and its stem, so a cut copy's kind is known. */
const rolloutCopyKey = (fileName: string): string =>
  `${fileName.endsWith(CODEX_ARCHIVE_SUFFIX) ? 'archive' : 'plain'}:${codexRolloutStem(fileName)}`;

const rolloutStemOfCopyKey = (key: string): string => key.slice(key.indexOf(':') + 1);

/**
 * Whether a copy the listing budget cut could be the one ADR 0047 picks over this kept copy: a cut
 * plain file always could; a cut archive could only over a kept archive (two copies of one kind are
 * ordered by a path the listing does not keep), never over a kept plain file.
 */
const cutCopyCouldWin = (omittedKeys: ReadonlySet<string>, fileName: string): boolean => {
  const stem = codexRolloutStem(fileName);
  return (
    omittedKeys.has(`plain:${stem}`) || (fileName.endsWith(CODEX_ARCHIVE_SUFFIX) && omittedKeys.has(`archive:${stem}`))
  );
};

export const collectCodexRolloutQuotaBatch = <CursorError = never>(
  request: ProviderQuotaCollectRequest<CursorError>,
  options: CodexRolloutQuotaOptions = {},
): Effect.Effect<ProviderQuotaBatch, LocalHistoryError | CursorError, LocalHistoryStorageService> =>
  Effect.gen(function* () {
    const storage = yield* LocalHistoryStorage;
    const from = backfillWindowStart(request);
    const maximumFiles = options.maximumFiles ?? DEFAULT_MAXIMUM_FILES;
    const sessionsDirectory = historyPath(storage, '.codex', 'sessions');
    // The store holds an observation only with a machine id. A blank one is decided here, before any file is
    // read, as a failure of the pass: no line is taken as left out and no cursor is committed.
    if (request.machineId.trim() === '') {
      return yield* Effect.fail(
        new LocalHistoryError({
          operation: 'quotaHistoryMachineId',
          cause: new Error('The Codex quota backfill was asked for a blank machine id'),
          path: sessionsDirectory,
        }),
      );
    }
    // Past the file budget, the most recently changed rollouts (ADR 0095): an omitted rollout changed
    // before every kept one, so it is in the window only when more than the budget changed inside it.
    // One file per rollout stem, the plain file winning over its archive (ADR 0047), picked among every
    // copy on disk: a kept copy is read only when no cut copy could have won over it, so a rollout whose
    // pick the budget cut is left out whole and a kept archive never stands in for a cut plain file.
    const listed = yield* walkNewestFiles(storage, sessionsDirectory, isCodexRolloutFileName, rolloutCopyKey, {
      ...(options.maximumListedFiles === undefined ? {} : { maxFiles: options.maximumListedFiles }),
    });
    const files = resolveCodexRolloutFiles(
      listed.files.filter((filePath) => !cutCopyCouldWin(listed.omittedKeys, path.basename(filePath))),
      sessionsDirectory,
    );
    const readStems = new Set(files.map((filePath) => codexRolloutStem(path.basename(filePath))));
    const unlistedFiles = [...new Set([...listed.omittedKeys].map(rolloutStemOfCopyKey))].filter(
      (stem) => !readStems.has(stem),
    ).length;
    const state: QuotaBatchState = {
      bytesRemaining: options.maximumBytes ?? DEFAULT_MAXIMUM_BYTES,
      checkpoints: [],
      hasMore: false,
      observations: [],
      processedFiles: 0,
      sourceEvents: [],
    };
    let cursors = request.cursors ?? {};

    for (const [index, filePath] of files.entries()) {
      if (
        state.processedFiles >= maximumFiles ||
        state.bytesRemaining <= 0 ||
        state.observations.length >= MAX_BATCH_OBSERVATIONS
      ) {
        state.hasMore = true;
        break;
      }
      if (request.loadCursors && index % DEFAULT_MAXIMUM_FILES === 0) {
        cursors = yield* request.loadCursors(files.slice(index, index + DEFAULT_MAXIMUM_FILES));
      }
      if ((yield* collectRolloutFile(storage, filePath, cursors[filePath], from, request, state)) === 'stop') {
        break;
      }
    }

    const { checkpoints, hasMore, observations, sourceEvents } = state;
    return { checkpoints, hasMore, observations, sourceEvents, unlistedFiles };
  });
