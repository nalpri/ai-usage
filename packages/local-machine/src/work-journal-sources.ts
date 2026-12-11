import path from 'node:path';
import { normalizeIsoTimestamp } from '@ai-usage/report-core/provider-status';
import { parseClaudeDesktopSessionFile } from '@ai-usage/report-core/work-attention-native';
import {
  WORK_JOURNAL_NOW_WINDOW_MS,
  WORK_JOURNAL_SUB_AGENT_SCAN_MS,
  WORK_JOURNAL_TERMINAL_WINDOW_DAYS,
  WORK_JOURNAL_WINDOW_DAYS,
  type WorkJournalDesktopFact,
  type WorkJournalSkip,
  type WorkJournalSkipReason,
  type WorkJournalSourceRead,
  type WorkJournalSourceReads,
  type WorkJournalSubAgentFact,
  type WorkJournalTerminalFact,
  type WorkJournalTranscriptFact,
  workJournalCustomTitle,
  workJournalDesktopLiveness,
  workJournalLastRecordAt,
  workJournalRegistryCliSessionIds,
  workJournalSubAgentMeta,
  workJournalTranscriptHead,
  workJournalTranscriptWrittenAt,
} from '@ai-usage/report-core/work-journal';
import { Data, Effect, Result } from 'effect';
import { isMissingHistoryFileError, type LocalHistoryError } from './errors';
import { createLocalHistoryStorage, type LocalHistoryDirEntry, LocalHistoryStorage } from './local-history';
import { firstExisting, resolvePathCandidates } from './platform-paths';

/**
 * The live read behind the Work Journal (ADR 0120): the Claude Desktop session registry and the
 * Claude transcripts' last dated records, read-only and bounded, once per request. Nothing is
 * cached or stored. The registry files go through the same normalizer the Work collector uses
 * (`parseClaudeDesktopSessionFile`); the three liveness fields it does not carry are narrowed by
 * `workJournalDesktopLiveness`.
 *
 * Each source answers on its own: a source that cannot be listed is a typed failure for that source
 * only, and a file that cannot be read or understood is counted by reason in the source's
 * `skipped`, never dropped silently. Messages name the failing step and an error code, never a path.
 */

export const WORK_JOURNAL_READ_BOUNDS = {
  /** The same per-sweep ceiling as the Work collector's registry walk. */
  maxRegistryFiles: 2000,
  registryFileMaxBytes: 256 * 1024,
  maxProjectDirectories: 5000,
  maxTranscriptFiles: 50_000,
  maxSubAgentFiles: 500,
  /** Sub-agent transcripts modified inside the Now window whose tail and metadata are read, per session. */
  maxRecentSubAgents: 32,
  subAgentMetaMaxBytes: 64 * 1024,
  customTitleMaxBytes: 64 * 1024,
  /** Terminal sessions read per request, the most recently written first. */
  maxTerminalSessions: 200,
  transcriptHeadBytes: 128 * 1024,
  /** The end of a transcript read for its last dated record. */
  transcriptTailBytes: 64 * 1024,
} as const;

export type WorkJournalReadBounds = { readonly [Key in keyof typeof WORK_JOURNAL_READ_BOUNDS]: number };

/** A whole source could not be read: the step that failed and the underlying error. */
export class WorkJournalSourceError extends Data.TaggedError('WorkJournalSourceError')<{
  readonly cause: unknown;
  readonly step: string;
}> {}

export interface ReadWorkJournalSourcesOptions {
  readonly bounds?: Partial<WorkJournalReadBounds>;
  readonly now: number;
}

const SESSION_FILE_PATTERN = /^local_[^/\\]+\.json$/u;
const SUB_AGENT_TRANSCRIPT_PATTERN = /^agent-[^/\\]+\.jsonl$/u;
const TRANSCRIPT_SUFFIX = '.jsonl';
const DAY_MS = 86_400_000;
/** The registry normalizer needs a machine scope; the Journal never stores what it returns. */
const JOURNAL_MACHINE_SCOPE = 'work-journal-live-read';
const NOT_READ_IN_THIS_VERSION = 'Not read in this version of the Journal.';

/** Most recently modified first, so a bounded cut keeps what moved last. */
const newestFirst = (left: { readonly mtimeMs: number }, right: { readonly mtimeMs: number }): number =>
  right.mtimeMs - left.mtimeMs;

/** Mutable skip counts of one source, by reason. */
type SkipCounts = Partial<Record<WorkJournalSkipReason, number>>;

const skip = (counts: SkipCounts, reason: WorkJournalSkipReason, count = 1): void => {
  counts[reason] = (counts[reason] ?? 0) + count;
};

const skipsOf = (counts: SkipCounts): WorkJournalSkip[] =>
  Object.entries(counts).flatMap(([reason, count]) =>
    count === undefined || count === 0 ? [] : [{ count, reason: reason as WorkJournalSkipReason }],
  );

const errorCode = (cause: unknown): string | null => {
  const inner = typeof cause === 'object' && cause !== null && 'cause' in cause ? cause.cause : cause;
  if (typeof inner === 'object' && inner !== null && 'code' in inner && typeof inner.code === 'string') {
    return inner.code;
  }
  return null;
};

/** The public wording of a failed source: the step, and the error code when there is one. */
export const workJournalFailureMessage = (error: WorkJournalSourceError): string => {
  const code = errorCode(error.cause);
  return code === null ? `${error.step} failed.` : `${error.step} failed (${code}).`;
};

const failedRead = (error: WorkJournalSourceError): WorkJournalSourceRead<never> => ({
  message: workJournalFailureMessage(error),
  outcome: 'failed',
});

const parseJson = (text: string): { readonly ok: true; readonly value: unknown } | { readonly ok: false } => {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    // The caller counts the file as `invalid-json`.
    return { ok: false };
  }
};

/** Directory entries, `null` when the directory does not exist; any other failure is the caller's. */
const listIfPresent = (directory: string) =>
  Effect.gen(function* () {
    const storage = yield* LocalHistoryStorage;
    const listed = yield* Effect.result(storage.readDir(directory));
    if (Result.isSuccess(listed)) {
      return listed.success;
    }
    if (isMissingHistoryFileError(listed.failure)) {
      return null;
    }
    return yield* Effect.fail(listed.failure);
  });

// ---------------------------------------------------------------------------------------------
// Claude transcripts: an index of every `<projects>/<slug>/<session>.jsonl` with its mtime
// ---------------------------------------------------------------------------------------------

interface TranscriptFile {
  readonly directory: string;
  readonly mtimeMs: number;
  readonly path: string;
  readonly size: number;
}

interface TranscriptIndex {
  readonly files: ReadonlyMap<string, TranscriptFile>;
  readonly skipped: SkipCounts;
}

const transcriptsOf = (directory: string, entries: readonly LocalHistoryDirEntry[]) =>
  entries.flatMap((entry) =>
    entry.isRegularFile && entry.name.endsWith(TRANSCRIPT_SUFFIX)
      ? [
          [
            entry.name.slice(0, -TRANSCRIPT_SUFFIX.length),
            { directory, mtimeMs: entry.mtimeMs, path: path.join(directory, entry.name), size: entry.size },
          ] as const,
        ]
      : [],
  );

const readTranscriptIndex = (bounds: WorkJournalReadBounds) =>
  Effect.gen(function* () {
    const storage = yield* LocalHistoryStorage;
    const files = new Map<string, TranscriptFile>();
    const skipped: SkipCounts = {};
    const root = yield* firstExisting(storage, ...resolvePathCandidates(storage).claude.projectsDir);
    if (root === null) {
      return { files, skipped } satisfies TranscriptIndex;
    }
    const projects = yield* storage
      .readDir(root)
      .pipe(Effect.mapError((cause) => new WorkJournalSourceError({ cause, step: 'Listing Claude transcripts' })));
    const directories = projects.filter((entry) => entry.isDirectory).sort(newestFirst);
    if (directories.length > bounds.maxProjectDirectories) {
      skip(skipped, 'truncated', directories.length - bounds.maxProjectDirectories);
    }
    const listedFiles: (readonly [string, TranscriptFile])[] = [];
    for (const { name } of directories.slice(0, bounds.maxProjectDirectories)) {
      const directory = path.join(root, name);
      const listed = yield* Effect.result(storage.readDir(directory));
      if (Result.isFailure(listed)) {
        skip(skipped, 'unreadable');
        continue;
      }
      listedFiles.push(...transcriptsOf(directory, listed.success));
    }
    listedFiles.sort((left, right) => newestFirst(left[1], right[1]));
    if (listedFiles.length > bounds.maxTranscriptFiles) {
      skip(skipped, 'truncated', listedFiles.length - bounds.maxTranscriptFiles);
    }
    for (const [id, file] of listedFiles.slice(0, bounds.maxTranscriptFiles)) {
      files.set(id, file);
    }
    return { files, skipped } satisfies TranscriptIndex;
  });

// ---------------------------------------------------------------------------------------------
// Sub-agents and transcript facts
// ---------------------------------------------------------------------------------------------

const readSubAgentMeta = (file: string, bounds: WorkJournalReadBounds, skipped: SkipCounts) =>
  Effect.gen(function* () {
    const storage = yield* LocalHistoryStorage;
    const text = yield* Effect.result(storage.readText(file, bounds.subAgentMetaMaxBytes));
    if (Result.isFailure(text)) {
      if (!isMissingHistoryFileError(text.failure)) {
        skip(skipped, 'unreadable');
      }
      return workJournalSubAgentMeta(null);
    }
    const parsed = parseJson(text.success);
    if (!parsed.ok) {
      skip(skipped, 'invalid-json');
      return workJournalSubAgentMeta(null);
    }
    return workJournalSubAgentMeta(parsed.value);
  });

const listedSubAgents = (transcript: TranscriptFile, sessionId: string, skipped: SkipCounts) =>
  listIfPresent(path.join(transcript.directory, sessionId, 'subagents')).pipe(
    Effect.catch((_error: LocalHistoryError) => {
      // A sub-agent directory that exists but cannot be listed costs only its sub-agents.
      skip(skipped, 'unreadable');
      return Effect.succeed(null);
    }),
  );

interface TranscriptFactOptions {
  readonly bounds: WorkJournalReadBounds;
  readonly now: number;
  readonly skipped: SkipCounts;
}

/** A UTF-8 code point is at most four bytes, so one of four consecutive offsets starts on a boundary. */
const UTF8_MAX_CODE_POINT_BYTES = 4;

/**
 * When a transcript was last written: its last dated record, from a bounded tail, since modification
 * times are rewritten for many files at once. A tail that cannot be read is counted and leaves the
 * file's own time.
 */
const readWrittenAt = (file: Pick<TranscriptFile, 'mtimeMs' | 'path' | 'size'>, options: TranscriptFactOptions) =>
  Effect.gen(function* () {
    const storage = yield* LocalHistoryStorage;
    const { transcriptTailBytes } = options.bounds;
    const start = Math.max(0, file.size - transcriptTailBytes);
    // The range decoder refuses a range that starts inside a character; the next offsets do not.
    const attempts = start === 0 ? 1 : UTF8_MAX_CODE_POINT_BYTES;
    for (let shift = 0; shift < attempts; shift++) {
      const range = yield* Effect.result(storage.readTextRange(file.path, start + shift, transcriptTailBytes));
      if (Result.isSuccess(range)) {
        const lastRecordAt = workJournalLastRecordAt(range.success.text, start === 0);
        return workJournalTranscriptWrittenAt(file.mtimeMs, lastRecordAt);
      }
    }
    skip(options.skipped, 'unreadable');
    return file.mtimeMs;
  });

/** The sub-agents written inside the Now window, newest file first, with the latest of their writes. */
const recentSubAgentsOf = (transcript: TranscriptFile, sessionId: string, options: TranscriptFactOptions) =>
  Effect.gen(function* () {
    const { bounds, now, skipped } = options;
    const directory = path.join(transcript.directory, sessionId, 'subagents');
    const entries = yield* listedSubAgents(transcript, sessionId, skipped);
    const agents = (entries ?? [])
      .filter((entry) => entry.isRegularFile && SUB_AGENT_TRANSCRIPT_PATTERN.test(entry.name))
      .sort(newestFirst);
    if (agents.length > bounds.maxSubAgentFiles) {
      skip(skipped, 'truncated', agents.length - bounds.maxSubAgentFiles);
    }
    // A file's time can only be later than its last record, so an older file cannot hold a recent one.
    const modifiedNow = agents
      .slice(0, bounds.maxSubAgentFiles)
      .filter((agent) => now - agent.mtimeMs < WORK_JOURNAL_NOW_WINDOW_MS);
    if (modifiedNow.length > bounds.maxRecentSubAgents) {
      skip(skipped, 'truncated', modifiedNow.length - bounds.maxRecentSubAgents);
    }
    let latest: number | null = null;
    const recent: WorkJournalSubAgentFact[] = [];
    for (const agent of modifiedNow.slice(0, bounds.maxRecentSubAgents)) {
      const file = { mtimeMs: agent.mtimeMs, path: path.join(directory, agent.name), size: agent.size };
      const writtenAt = yield* readWrittenAt(file, options);
      if (now - writtenAt >= WORK_JOURNAL_NOW_WINDOW_MS) {
        continue;
      }
      latest = Math.max(latest ?? writtenAt, writtenAt);
      const metaFile = path.join(directory, `${agent.name.slice(0, -TRANSCRIPT_SUFFIX.length)}.meta.json`);
      recent.push({ ...(yield* readSubAgentMeta(metaFile, bounds, skipped)), writtenAt });
    }
    return { latest, recent };
  });

/**
 * The transcript's last write, with its recent sub-agents when the session moved recently enough to
 * list them. `readTail` is false for a transcript the Journal will not show: its file time is enough.
 */
const transcriptFact = (
  transcript: TranscriptFile,
  sessionId: string,
  read: { readonly scanSubAgents: boolean; readonly readTail: boolean },
  options: TranscriptFactOptions,
) =>
  Effect.gen(function* () {
    const writtenAt = read.readTail ? yield* readWrittenAt(transcript, options) : transcript.mtimeMs;
    if (!read.scanSubAgents) {
      return { latestSubAgentWrittenAt: null, recentSubAgents: [], writtenAt } satisfies WorkJournalTranscriptFact;
    }
    const subAgents = yield* recentSubAgentsOf(transcript, sessionId, options);
    return {
      latestSubAgentWrittenAt: subAgents.latest,
      recentSubAgents: subAgents.recent,
      writtenAt,
    } satisfies WorkJournalTranscriptFact;
  });

// ---------------------------------------------------------------------------------------------
// Claude Desktop registry
// ---------------------------------------------------------------------------------------------

interface RegistryFile {
  readonly account: string;
  readonly entry: LocalHistoryDirEntry;
  readonly organization: string;
  readonly path: string;
}

const listRegistryFiles = (root: string, bounds: WorkJournalReadBounds, skipped: SkipCounts) =>
  Effect.gen(function* () {
    const storage = yield* LocalHistoryStorage;
    const accounts = yield* storage
      .readDir(root)
      .pipe(
        Effect.mapError((cause) => new WorkJournalSourceError({ cause, step: 'Listing the Claude Desktop registry' })),
      );
    const files: RegistryFile[] = [];
    for (const account of accounts.filter((entry) => entry.isDirectory).map((entry) => entry.name)) {
      const organizations = yield* Effect.result(storage.readDir(path.join(root, account)));
      if (Result.isFailure(organizations)) {
        skip(skipped, 'unreadable');
        continue;
      }
      for (const organization of organizations.success.filter((entry) => entry.isDirectory)) {
        const directory = path.join(root, account, organization.name);
        const entries = yield* Effect.result(storage.readDir(directory));
        if (Result.isFailure(entries)) {
          skip(skipped, 'unreadable');
          continue;
        }
        for (const entry of entries.success.filter((candidate) => SESSION_FILE_PATTERN.test(candidate.name))) {
          files.push({ account, entry, organization: organization.name, path: path.join(directory, entry.name) });
        }
      }
    }
    if (files.length > bounds.maxRegistryFiles) {
      skip(skipped, 'truncated', files.length - bounds.maxRegistryFiles);
    }
    // The most recently modified files first, so a cut keeps the sessions that moved.
    return files.sort((left, right) => right.entry.mtimeMs - left.entry.mtimeMs).slice(0, bounds.maxRegistryFiles);
  });

/** One registry file as raw JSON, or the reason it was not read. */
const readRegistryJson = (file: RegistryFile, bounds: WorkJournalReadBounds) =>
  Effect.gen(function* () {
    const storage = yield* LocalHistoryStorage;
    if (!file.entry.isRegularFile) {
      return { reason: 'not-regular-file' } as const;
    }
    if (file.entry.size > bounds.registryFileMaxBytes) {
      return { reason: 'oversized' } as const;
    }
    const text = yield* Effect.result(storage.readText(file.path, bounds.registryFileMaxBytes));
    if (Result.isFailure(text)) {
      return { reason: 'unreadable' } as const;
    }
    const parsed = parseJson(text.success);
    if (!parsed.ok) {
      return { reason: 'invalid-json' } as const;
    }
    return { raw: parsed.value } as const;
  });

const registryEpoch = (value: string): number | null => {
  const instant = normalizeIsoTimestamp(value);
  return instant === null ? null : Date.parse(instant);
};

interface RegistrySession {
  readonly cliSessionIds: readonly string[];
  readonly fact: Omit<WorkJournalDesktopFact, 'cliSessionId' | 'transcript'>;
}

const registrySessionOf = (raw: unknown, file: RegistryFile, now: number, storageHome: string) => {
  const fileModifiedAt = normalizeIsoTimestamp(file.entry.mtimeMs);
  const observedAt = normalizeIsoTimestamp(now);
  if (fileModifiedAt === null || observedAt === null) {
    return null;
  }
  const parsed = parseClaudeDesktopSessionFile(raw, {
    accountDirectory: file.account,
    fileModifiedAt,
    machineId: JOURNAL_MACHINE_SCOPE,
    observedAt,
    organizationDirectory: file.organization,
    relativeFilePath: path.relative(storageHome, file.path),
  });
  const observation = parsed.kind === 'rejected' ? null : parsed.observation;
  if (observation === null) {
    return null;
  }
  const liveness = workJournalDesktopLiveness(raw);
  return {
    cliSessionIds: [
      observation.cliSessionId,
      ...(liveness.lastAssistantCliSessionId === null ? [] : [liveness.lastAssistantCliSessionId]),
    ],
    fact: {
      archived: observation.archived,
      commonDir: liveness.commonDir,
      cwd: observation.cwd,
      desktopSessionId: observation.desktopSessionId,
      lastTurnAt: liveness.lastTurnAt,
      needsAction: observation.turnSummary?.needsAction ?? null,
      pullRequests: observation.declaredPullRequests.map((pullRequest) => ({
        number: pullRequest.number,
        state: pullRequest.state,
        url: pullRequest.url,
      })),
      registryActivityAt: registryEpoch(observation.lastActivityAt),
      statusDetail: observation.turnSummary?.detail ?? null,
      title: observation.title,
    },
  } satisfies RegistrySession;
};

/**
 * The newest transcript among the CLI sessions a Desktop session wrote to. The ids come oldest
 * first, so on equal file times (files rewritten together) the registry's latest session stands.
 */
const newestTranscript = (index: TranscriptIndex, ids: readonly string[]) => {
  let newest: { readonly file: TranscriptFile; readonly id: string } | null = null;
  for (const id of ids) {
    const file = index.files.get(id);
    if (file !== undefined && (newest === null || file.mtimeMs >= newest.file.mtimeMs)) {
      newest = { file, id };
    }
  }
  return newest;
};

/** A registry session with the newest of its transcripts, and its sub-agents when it moved recently. */
const desktopFact = (
  session: RegistrySession,
  index: TranscriptIndex,
  options: { readonly bounds: WorkJournalReadBounds; readonly now: number; readonly skipped: SkipCounts },
) =>
  Effect.gen(function* () {
    const transcript = newestTranscript(index, session.cliSessionIds);
    if (transcript === null) {
      // Without a transcript the registry's latest CLI session is the one to resume.
      const cliSessionId = session.cliSessionIds.at(-1) ?? null;
      return { ...session.fact, cliSessionId, transcript: null } satisfies WorkJournalDesktopFact;
    }
    const movedAt = Math.max(session.fact.registryActivityAt ?? 0, transcript.file.mtimeMs);
    const shown = !session.fact.archived;
    const read = {
      // A file's time can only be later than its last record: a file older than the window stays out.
      readTail: shown && options.now - transcript.file.mtimeMs < WORK_JOURNAL_WINDOW_DAYS * DAY_MS,
      scanSubAgents: shown && options.now - movedAt < WORK_JOURNAL_SUB_AGENT_SCAN_MS,
    };
    return {
      ...session.fact,
      cliSessionId: transcript.id,
      transcript: yield* transcriptFact(transcript.file, transcript.id, read, options),
    } satisfies WorkJournalDesktopFact;
  });

const readDesktopSource = (
  index: TranscriptIndex,
  seenCliSessions: Set<string>,
  options: { readonly bounds: WorkJournalReadBounds; readonly now: number },
) =>
  Effect.gen(function* () {
    const storage = yield* LocalHistoryStorage;
    const skipped: SkipCounts = {};
    const root = yield* firstExisting(storage, ...resolvePathCandidates(storage).claude.desktopSessionsDir);
    if (root === null) {
      return { facts: [], outcome: 'read', skipped: [] } satisfies WorkJournalSourceRead<WorkJournalDesktopFact>;
    }
    const facts: WorkJournalDesktopFact[] = [];
    for (const file of yield* listRegistryFiles(root, options.bounds, skipped)) {
      const read = yield* readRegistryJson(file, options.bounds);
      if ('reason' in read) {
        skip(skipped, read.reason);
        continue;
      }
      const session = registrySessionOf(read.raw, file, options.now, storage.home);
      // A format this version does not read still claims its transcripts: they are not terminal sessions.
      const claimed = session === null ? workJournalRegistryCliSessionIds(read.raw) : session.cliSessionIds;
      for (const id of claimed) {
        seenCliSessions.add(id);
      }
      if (session === null) {
        skip(skipped, 'rejected-format');
        continue;
      }
      facts.push(yield* desktopFact(session, index, { ...options, skipped }));
    }
    return {
      facts,
      outcome: 'read',
      skipped: skipsOf(skipped),
    } satisfies WorkJournalSourceRead<WorkJournalDesktopFact>;
  });

// ---------------------------------------------------------------------------------------------
// Claude transcripts the registry does not know (terminal and SDK sessions)
// ---------------------------------------------------------------------------------------------

const readCustomTitle = (file: TranscriptFile, id: string, bounds: WorkJournalReadBounds, skipped: SkipCounts) =>
  Effect.gen(function* () {
    const storage = yield* LocalHistoryStorage;
    const text = yield* Effect.result(
      storage.readText(path.join(file.directory, id, 'custom-title.json'), bounds.customTitleMaxBytes),
    );
    if (Result.isFailure(text)) {
      if (!isMissingHistoryFileError(text.failure)) {
        skip(skipped, 'unreadable');
      }
      return null;
    }
    const parsed = parseJson(text.success);
    if (!parsed.ok) {
      skip(skipped, 'invalid-json');
      return null;
    }
    return workJournalCustomTitle(parsed.value);
  });

const readHead = (file: TranscriptFile, bounds: WorkJournalReadBounds, skipped: SkipCounts) =>
  Effect.gen(function* () {
    const storage = yield* LocalHistoryStorage;
    const range = yield* Effect.result(storage.readTextRange(file.path, 0, bounds.transcriptHeadBytes));
    if (Result.isFailure(range)) {
      skip(skipped, 'unreadable');
      return { cwd: null, firstPrompt: null };
    }
    const head = workJournalTranscriptHead(range.success.text, file.size <= bounds.transcriptHeadBytes);
    skip(skipped, 'malformed-transcript-lines', head.malformedLines);
    return head;
  });

const readTerminalSource = (
  index: TranscriptIndex,
  seenCliSessions: ReadonlySet<string>,
  options: { readonly bounds: WorkJournalReadBounds; readonly now: number },
) =>
  Effect.gen(function* () {
    const skipped: SkipCounts = { ...index.skipped };
    const cutoff = options.now - WORK_JOURNAL_TERMINAL_WINDOW_DAYS * DAY_MS;
    const candidates = [...index.files.entries()]
      .filter(([id, file]) => !seenCliSessions.has(id) && file.mtimeMs >= cutoff)
      .sort((left, right) => right[1].mtimeMs - left[1].mtimeMs);
    if (candidates.length > options.bounds.maxTerminalSessions) {
      skip(skipped, 'truncated', candidates.length - options.bounds.maxTerminalSessions);
    }
    const facts: WorkJournalTerminalFact[] = [];
    for (const [id, file] of candidates.slice(0, options.bounds.maxTerminalSessions)) {
      const customTitle = yield* readCustomTitle(file, id, options.bounds, skipped);
      const head = yield* readHead(file, options.bounds, skipped);
      const read = { readTail: true, scanSubAgents: true };
      const transcript = yield* transcriptFact(file, id, read, { ...options, skipped });
      facts.push({ cliSessionId: id, customTitle, cwd: head.cwd, firstPrompt: head.firstPrompt, transcript });
    }
    return {
      facts,
      outcome: 'read',
      skipped: skipsOf(skipped),
    } satisfies WorkJournalSourceRead<WorkJournalTerminalFact>;
  });

// ---------------------------------------------------------------------------------------------
// One live read of every source
// ---------------------------------------------------------------------------------------------

const settle = <Fact>(read: Effect.Effect<WorkJournalSourceRead<Fact>, WorkJournalSourceError, LocalHistoryStorage>) =>
  read.pipe(Effect.catch((error: WorkJournalSourceError) => Effect.succeed(failedRead(error))));

/**
 * One read of every Journal source, from the harness directories of the provided storage's home.
 * Never fails as a whole: each source answers its facts, its failure, or why it was not read.
 * Codex and OpenCode keep their sessions in databases this read does not open.
 */
export const readWorkJournalSources = (
  options: ReadWorkJournalSourcesOptions,
): Effect.Effect<WorkJournalSourceReads, never, LocalHistoryStorage> =>
  Effect.gen(function* () {
    const bounds: WorkJournalReadBounds = { ...WORK_JOURNAL_READ_BOUNDS, ...options.bounds };
    const context = { bounds, now: options.now };
    const index = yield* Effect.result(readTranscriptIndex(bounds));
    const emptyIndex: TranscriptIndex = { files: new Map(), skipped: {} };
    const usableIndex = Result.isSuccess(index) ? index.success : emptyIndex;
    const seenCliSessions = new Set<string>();
    const claudeDesktop = yield* settle(readDesktopSource(usableIndex, seenCliSessions, context));
    const claudeTerminal = Result.isSuccess(index)
      ? yield* settle(readTerminalSource(usableIndex, seenCliSessions, context))
      : failedRead(index.failure);
    return {
      claudeDesktop,
      claudeTerminal,
      codex: { message: NOT_READ_IN_THIS_VERSION, outcome: 'not-read' },
      opencode: { message: NOT_READ_IN_THIS_VERSION, outcome: 'not-read' },
    } satisfies WorkJournalSourceReads;
  });

/**
 * The read of `readWorkJournalSources` over the harness directories of `homeDirectory`, through
 * the hardened local-history storage. This is the web server's one entry point: it needs no
 * storage of its own. An abort rejects the promise.
 */
export const readWorkJournalSourcesAt = async (
  homeDirectory: string,
  options: ReadWorkJournalSourcesOptions & { readonly signal?: AbortSignal },
): Promise<WorkJournalSourceReads> => {
  options.signal?.throwIfAborted();
  const reads = await Effect.runPromise(
    readWorkJournalSources(options).pipe(
      Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(homeDirectory)),
    ),
    options.signal === undefined ? undefined : { signal: options.signal },
  );
  options.signal?.throwIfAborted();
  return reads;
};
