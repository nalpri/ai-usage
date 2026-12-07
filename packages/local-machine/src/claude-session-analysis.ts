import { createHash } from 'node:crypto';
import path from 'node:path';
import type {
  LocalSessionAnalysis,
  SessionDetail,
  SessionDetailCoverageFact,
} from '@ai-usage/report-core/session-detail';
import type { SessionVcsRepository } from '@ai-usage/report-core/session-vcs';
import type { SkillObservationExtraction } from '@ai-usage/report-core/skill-observation';
import { Effect } from 'effect';
import {
  type ClaudeAgentMeta,
  type ClaudeTranscriptParseResult,
  claudeChildSessionId,
  extractClaudeSkillObservations,
  parseClaudeTranscript,
} from './claude-session-facts';
import { LocalHistoryError } from './errors';
import {
  HISTORY_JSONL_MAX_BYTES,
  HISTORY_LINE_MAX_BYTES,
  HISTORY_SCAN_MAX_DEPTH,
  HISTORY_SCAN_MAX_VISITED_FILES,
} from './history-budgets';
import { readLocalGitRepository } from './local-git';
import {
  type LocalHistoryDirEntry,
  LocalHistoryStorage,
  type LocalHistoryStorage as LocalHistoryStorageService,
} from './local-history';
import { resolvePaths } from './platform-paths';
import { safeJSON } from './text';

/**
 * The one reading of a Claude Code transcript file, shared by collection and the session detail
 * (plan 146 packet A): one line read, one parse with the session's sub-agent sidecars and its
 * repository resolved inside it, one rule for choosing among copies of a session, and every line
 * the reading lost counted. Collection keeps its cache, row conversion and pass warnings.
 */

const SAFE_CLAUDE_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,511}$/;

/**
 * The copy rule's key: how much usage one copy of a session holds. Null when the copy yields no
 * usage session (empty, rejected or unread).
 */
export interface ClaudeSessionCopyUsage {
  readonly endedAtMs: number;
  /** Input, output, cache-read and cache-write tokens together. */
  readonly tokens: number;
}

/** One file holding a copy of a Claude session, with the key the copy rule orders it by. */
export interface ClaudeSessionCopy {
  readonly filePath: string;
  readonly usage: ClaudeSessionCopyUsage | null;
}

/** What one transcript file's sub-agent sidecars contributed to its reading. */
export interface ClaudeSessionSidecars {
  /** The child sessions the readable sidecars name: each lies in this session's own `subagents` directory. */
  readonly childSourceSessionIds: readonly string[];
  /** The sidecar part of a cache key; see `readClaudeSidecarFingerprint`. */
  readonly fingerprint: string;
  /** Sidecars, or sidecar directories, that existed but could not be read within budget. */
  readonly unreadable: number;
}

export interface ClaudeSessionReading extends ClaudeSessionCopy {
  /** Non-empty lines visited. */
  readonly lines: number;
  /** Lines dropped by the storage read for exceeding the per-line bound. */
  readonly oversizedLines: number;
  /** The one parse of the file's records, with its sidecars and its repository resolved inside it. */
  readonly parse: ClaudeTranscriptParseResult;
  readonly sidecars: ClaudeSessionSidecars;
  /** Extracted independently: a transcript can record a skill invocation without yielding a usage session. */
  readonly skillExtraction: SkillObservationExtraction;
  /** Lines that were not a JSON object, such as a final record still being appended. */
  readonly unparseableLines: number;
}

export interface ClaudeSessionReadOptions {
  /** Resolves a working folder to its checkout's repository; the caller may memoise it. */
  readonly resolveRepository: (sourcePath: string) => SessionVcsRepository | null;
}

/** Negative when `left` is the more complete copy: usage before none, more tokens, the later last event, then the path. */
const compareClaudeSessionCopies = (left: ClaudeSessionCopy, right: ClaudeSessionCopy): number => {
  if (!(left.usage && right.usage)) {
    return Number(right.usage !== null) - Number(left.usage !== null) || left.filePath.localeCompare(right.filePath);
  }
  return (
    right.usage.tokens - left.usage.tokens ||
    right.usage.endedAtMs - left.usage.endedAtMs ||
    left.filePath.localeCompare(right.filePath)
  );
};

/**
 * The copies of one session, most complete first. A sub-agent transcript is copied under every
 * parent that forked or resumed the conversation; the copies are identical or one is a prefix of
 * the other, so the order is independent of the walk.
 */
export const orderClaudeSessionCopies = <T extends ClaudeSessionCopy>(copies: readonly T[]): T[] =>
  [...copies].sort(compareClaudeSessionCopies);

/** The most complete copy of one session; `undefined` for no copy. */
export const pickClaudeSessionCopy = <T extends ClaudeSessionCopy>(copies: readonly T[]): T | undefined =>
  orderClaudeSessionCopies(copies)[0];

const claudeCopyUsage = (parse: ClaudeTranscriptParseResult): ClaudeSessionCopyUsage | null => {
  if (parse.kind !== 'facts') {
    return null;
  }
  const { end, tokens } = parse.facts.report;
  return { endedAtMs: end.getTime(), tokens: tokens.in + tokens.out + tokens.cr + tokens.cw };
};

const MAX_CLAUDE_AGENT_META_FILES = 512;
const MAX_CLAUDE_WORKFLOW_RUN_DIRECTORIES = 64;
const MAX_CLAUDE_AGENT_META_BYTES = 64 * 1024;
const CLAUDE_AGENT_META_SUFFIX = '.meta.json';
const CLAUDE_AGENT_FILE_PREFIX = 'agent-';
const CLAUDE_WORKFLOWS_DIRECTORY = 'workflows';
const SAFE_CLAUDE_WORKFLOW_RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const MAX_CLAUDE_AGENT_META_STRING_LENGTH = 256;

const isAgentTranscript = (filePath: string): boolean => path.basename(filePath).startsWith(CLAUDE_AGENT_FILE_PREFIX);

/**
 * A session's sidecars live beside its transcript, under `<id>/subagents`. The transcript path is
 * already normalized (a walk or search joined it), so appending keeps it normalized without the cost
 * of a join, which a warm collection pass would pay for every transcript.
 */
const sidecarDirectory = (filePath: string): string =>
  `${filePath.endsWith('.jsonl') ? filePath.slice(0, -'.jsonl'.length) : filePath}${path.sep}subagents`;

/** One listed sidecar. Its path is joined only when it is read, never for a fingerprint. */
interface ClaudeSidecarEntry {
  readonly directory: string;
  readonly entry: LocalHistoryDirEntry;
  readonly workflowRunId: string | null;
}

/** The sidecars of one session within budget, listed without reading any of them. */
interface ClaudeSidecarListing {
  readonly entries: readonly ClaudeSidecarEntry[];
  /** Sidecars past the file budget and Workflow runs past the directory budget. */
  readonly overBudget: number;
  /** Directories that existed but could not be listed. */
  readonly unreadableDirectories: number;
}

const NO_SIDECARS: ClaudeSidecarListing = { entries: [], overBudget: 0, unreadableDirectories: 0 };

const isSidecarFile = (entry: LocalHistoryDirEntry): boolean =>
  entry.isRegularFile &&
  entry.name.startsWith(CLAUDE_AGENT_FILE_PREFIX) &&
  entry.name.endsWith(CLAUDE_AGENT_META_SUFFIX);

const byName = (left: LocalHistoryDirEntry, right: LocalHistoryDirEntry): number => left.name.localeCompare(right.name);

/** What one directory request of the sidecar listing found. */
export type ClaudeSidecarDirectory = readonly LocalHistoryDirEntry[] | 'missing' | 'unlistable';

/**
 * The sidecar listing as a traversal that asks for one directory at a time, so one rule serves a
 * listing through the storage and one replayed from listings a walk already made.
 */
type ClaudeSidecarTraversal = Generator<string, ClaudeSidecarListing, ClaudeSidecarDirectory>;

/** The sidecars of each `workflows/<run>/` directory a Workflow fan-out filled, within the run budget. */
function* traverseWorkflowSidecars(workflowsDirectory: string): ClaudeSidecarTraversal {
  const listed = yield workflowsDirectory;
  const runs = (typeof listed === 'string' ? [] : listed)
    .filter((entry) => entry.isDirectory && SAFE_CLAUDE_WORKFLOW_RUN_ID.test(entry.name))
    .sort(byName);
  const entries: ClaudeSidecarEntry[] = [];
  let unreadableDirectories = typeof listed === 'string' ? 1 : 0;
  for (const run of runs.slice(0, MAX_CLAUDE_WORKFLOW_RUN_DIRECTORIES)) {
    const runDirectory = path.join(workflowsDirectory, run.name);
    const sidecars = yield runDirectory;
    if (typeof sidecars === 'string') {
      unreadableDirectories += 1;
      continue;
    }
    for (const entry of sidecars.filter(isSidecarFile).sort(byName)) {
      entries.push({ directory: runDirectory, entry, workflowRunId: run.name });
    }
  }
  return {
    entries,
    overBudget: Math.max(0, runs.length - MAX_CLAUDE_WORKFLOW_RUN_DIRECTORIES),
    unreadableDirectories,
  };
}

/**
 * List the `agent-<id>.meta.json` sidecars of one session's sub-agents: the top level of its
 * `subagents` directory first, then each `workflows/<run>/` directory, in name order. A missing
 * directory is an ordinary session without sub-agents; a directory that cannot be listed is counted,
 * never fatal, so the session keeps its rounds and reports the gap.
 */
function* traverseClaudeSidecars(directory: string): ClaudeSidecarTraversal {
  const top = yield directory;
  if (top === 'missing') {
    return NO_SIDECARS;
  }
  if (top === 'unlistable') {
    return { ...NO_SIDECARS, unreadableDirectories: 1 };
  }
  const topSidecars: ClaudeSidecarEntry[] = top
    .filter(isSidecarFile)
    .sort(byName)
    .map((entry) => ({ directory, entry, workflowRunId: null }));
  const workflows = top.some((entry) => entry.isDirectory && entry.name === CLAUDE_WORKFLOWS_DIRECTORY)
    ? yield* traverseWorkflowSidecars(path.join(directory, CLAUDE_WORKFLOWS_DIRECTORY))
    : NO_SIDECARS;
  const found = [...topSidecars, ...workflows.entries];
  // Every sidecar, readable or not, is charged against one budget.
  return {
    entries: found.slice(0, MAX_CLAUDE_AGENT_META_FILES),
    overBudget: workflows.overBudget + Math.max(0, found.length - MAX_CLAUDE_AGENT_META_FILES),
    unreadableDirectories: workflows.unreadableDirectories,
  };
}

const requestDirectory = (
  storage: LocalHistoryStorageService,
  directory: string,
): Effect.Effect<ClaudeSidecarDirectory> =>
  Effect.flatMap(
    Effect.orElseSucceed(storage.exists(directory), () => true),
    (present): Effect.Effect<ClaudeSidecarDirectory> =>
      present
        ? Effect.orElseSucceed(storage.readDir(directory), (): ClaudeSidecarDirectory => 'unlistable')
        : Effect.succeed('missing'),
  );

const listClaudeSidecars = (
  storage: LocalHistoryStorageService,
  directory: string,
): Effect.Effect<ClaudeSidecarListing> =>
  Effect.gen(function* () {
    const traversal = traverseClaudeSidecars(directory);
    let step = traversal.next();
    while (!step.done) {
      step = traversal.next(yield* requestDirectory(storage, step.value));
    }
    return step.value;
  });

/** Names, sizes and modification times of the listed sidecars: a changed, added or removed sidecar changes it. */
const sidecarFingerprint = (listing: ClaudeSidecarListing): string => {
  if (listing === NO_SIDECARS) {
    return '';
  }
  const key = JSON.stringify([
    listing.entries.map(({ entry, workflowRunId }) => [workflowRunId, entry.name, entry.size, entry.mtimeMs]),
    listing.overBudget,
    listing.unreadableDirectories,
  ]);
  return createHash('sha256').update(key).digest('hex');
};

/**
 * The sidecar part of a transcript file's cache key, read without reading any sidecar: `''` for an
 * agent transcript or a session without a `subagents` directory. It equals the `sidecars.fingerprint`
 * of a reading of the same file while no sidecar changes.
 */
export const readClaudeSidecarFingerprint = (
  filePath: string,
): Effect.Effect<string, never, LocalHistoryStorageService> =>
  isAgentTranscript(filePath)
    ? Effect.succeed('')
    : LocalHistoryStorage.use((storage) =>
        Effect.map(listClaudeSidecars(storage, sidecarDirectory(filePath)), sidecarFingerprint),
      );

/**
 * `readClaudeSidecarFingerprint` answered from directory listings already made, such as a collection
 * walk's, without touching the storage; `undefined` when a directory it needs was not listed.
 */
export const claudeSidecarFingerprintFrom = (
  filePath: string,
  listed: (directory: string) => ClaudeSidecarDirectory | undefined,
): string | undefined => {
  if (isAgentTranscript(filePath)) {
    return '';
  }
  const traversal = traverseClaudeSidecars(sidecarDirectory(filePath));
  let step = traversal.next();
  while (!step.done) {
    const answer = listed(step.value);
    if (answer === undefined) {
      return undefined;
    }
    step = traversal.next(answer);
  }
  return sidecarFingerprint(step.value);
};

const optionalString = (value: unknown): string | null => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return null;
  }
  return value.trim().slice(0, MAX_CLAUDE_AGENT_META_STRING_LENGTH);
};

/** Read the listed sidecars. One that cannot be read within budget is counted, never fatal. */
const readClaudeAgentMetas = (
  storage: LocalHistoryStorageService,
  listing: ClaudeSidecarListing,
): Effect.Effect<{ agentMetas: ClaudeAgentMeta[]; agentMetasUnreadable: number }> =>
  Effect.gen(function* () {
    const agentMetas: ClaudeAgentMeta[] = [];
    let agentMetasUnreadable = listing.overBudget + listing.unreadableDirectories;
    for (const { directory, entry, workflowRunId } of listing.entries) {
      const agentId = entry.name.slice(CLAUDE_AGENT_FILE_PREFIX.length, -CLAUDE_AGENT_META_SUFFIX.length);
      const text = SAFE_CLAUDE_SESSION_ID.test(agentId)
        ? yield* storage
            .readText(path.join(directory, entry.name), MAX_CLAUDE_AGENT_META_BYTES)
            .pipe(Effect.catch(() => Effect.succeed(null)))
        : null;
      const parsed = text === null ? null : safeJSON(text);
      if (parsed === null) {
        agentMetasUnreadable += 1;
        continue;
      }
      agentMetas.push({
        agentId,
        agentType: optionalString(parsed.agentType),
        description: optionalString(parsed.description),
        toolUseId: optionalString(parsed.toolUseId),
        workflowRunId,
      });
    }
    return { agentMetas, agentMetasUnreadable };
  });

/**
 * Read one Claude Code transcript file once. The sidecars are listed before the transcript is
 * read, so a sidecar written during the read changes the next pass's fingerprint. A transcript
 * read failure is the typed `LocalHistoryError`; a sidecar failure is counted in `sidecars.unreadable`.
 */
export const readClaudeSessionFile = (
  filePath: string,
  options: ClaudeSessionReadOptions,
): Effect.Effect<ClaudeSessionReading, LocalHistoryError, LocalHistoryStorageService> =>
  Effect.gen(function* () {
    const storage = yield* LocalHistoryStorage;
    const sourceSessionId = path.basename(filePath, '.jsonl');
    const isAgentFile = isAgentTranscript(filePath);
    const listing = isAgentFile ? NO_SIDECARS : yield* listClaudeSidecars(storage, sidecarDirectory(filePath));
    const records: unknown[] = [];
    let lines = 0;
    let unparseableLines = 0;
    const read = yield* storage.readLines(
      filePath,
      (line) => {
        if (!line) {
          return;
        }
        lines += 1;
        const record = safeJSON(line);
        if (record) {
          records.push(record);
        } else {
          unparseableLines += 1;
        }
      },
      { maxBytes: HISTORY_JSONL_MAX_BYTES, maxLineBytes: HISTORY_LINE_MAX_BYTES },
    );
    const { agentMetas, agentMetasUnreadable } = yield* readClaudeAgentMetas(storage, listing);
    const parse = parseClaudeTranscript({
      agentMetas,
      agentMetasUnreadable,
      isAgentFile,
      records,
      repository: null,
      sourcePathRepository: options.resolveRepository,
      sourceSessionId,
    });
    return {
      filePath,
      lines,
      oversizedLines: read.oversizedLines,
      parse,
      sidecars: {
        childSourceSessionIds: agentMetas.map(({ agentId }) => claudeChildSessionId(agentId)),
        fingerprint: sidecarFingerprint(listing),
        unreadable: agentMetasUnreadable,
      },
      skillExtraction: extractClaudeSkillObservations({ isAgentFile, records, sourceSessionId }),
      unparseableLines,
      usage: claudeCopyUsage(parse),
    };
  });

/**
 * Bounds of the transcript search. Finding one transcript by name keeps nothing per entry, so the
 * collection file budget (`HISTORY_SCAN_MAX_FILES`) does not apply: a session collection read past
 * it must still open its detail. The search is bounded by the walk's completeness bound instead.
 */
interface ClaudeTranscriptSearchBudgets {
  /**
   * Regular `.jsonl` files the search visits before failing with
   * `readClaudeSessionAnalysis.completenessLimit`. It is the unit `walkNewestFiles` counts in the
   * Claude collection walk, so directories and other entries do not consume it.
   */
  readonly maxVisitedFiles: number;
}

const DEFAULT_TRANSCRIPT_SEARCH_BUDGETS: ClaudeTranscriptSearchBudgets = {
  maxVisitedFiles: HISTORY_SCAN_MAX_VISITED_FILES,
};

/** The entries the Claude collection walk counts: regular files named `*.jsonl`. */
const isTranscriptFile = (entry: { readonly isRegularFile: boolean; readonly name: string }): boolean =>
  entry.isRegularFile && entry.name.endsWith('.jsonl');

/** Every transcript file named for the session: a sub-agent session can be copied under several parents. */
const findClaudeTranscripts = (
  storage: LocalHistoryStorageService,
  sourceSessionId: string,
  budgets: ClaudeTranscriptSearchBudgets,
): Effect.Effect<string[], LocalHistoryError> =>
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
  Effect.gen(function* () {
    const root = resolvePaths(storage).claude.projectsDir;
    if (!(yield* storage.exists(root))) {
      return [];
    }
    const targetName = `${sourceSessionId}.jsonl`;
    const pending = [{ depth: 0, directory: root }];
    const matches: string[] = [];
    let visited = 0;
    while (pending.length > 0) {
      const current = pending.pop();
      if (!current) {
        break;
      }
      if (current.depth > HISTORY_SCAN_MAX_DEPTH) {
        return yield* Effect.fail(
          new LocalHistoryError({
            operation: 'readClaudeSessionAnalysis.depthLimit',
            path: current.directory,
            cause: new Error('Claude history exceeds its scan depth budget'),
          }),
        );
      }
      const entries = yield* storage.readDir(current.directory);
      for (const entry of entries) {
        visited += isTranscriptFile(entry) ? 1 : 0;
        if (visited > budgets.maxVisitedFiles) {
          return yield* Effect.fail(
            new LocalHistoryError({
              operation: 'readClaudeSessionAnalysis.completenessLimit',
              path: root,
              cause: new Error('Claude history exceeds its visited transcript-file limit'),
            }),
          );
        }
        const candidate = path.join(current.directory, entry.name);
        if (entry.name === targetName) {
          if (!entry.isRegularFile) {
            return yield* Effect.fail(
              new LocalHistoryError({
                operation: 'readClaudeSessionAnalysis.unsafeFile',
                path: candidate,
                cause: new Error('Claude transcript is not a regular no-follow file'),
              }),
            );
          }
          matches.push(candidate);
        } else if (entry.isDirectory) {
          pending.push({ depth: current.depth + 1, directory: candidate });
        }
      }
    }
    return matches;
  });

/**
 * Lines the reading could not turn into records may have held a prompt or a call, so the rounds are
 * partial: the grouping coverage carries the loss, while the projection stays the one the collected
 * row holds.
 */
const withLostLines = (detail: SessionDetail, lostLines: number): SessionDetail => {
  if (lostLines === 0) {
    return detail;
  }
  const { grouping } = detail.coverage;
  const lost: SessionDetailCoverageFact =
    grouping.status === 'complete'
      ? { omittedCount: lostLines, reasons: ['record-oversized'], status: 'partial' }
      : {
          omittedCount: grouping.omittedCount === null ? null : grouping.omittedCount + lostLines,
          reasons: grouping.reasons.includes('record-oversized')
            ? grouping.reasons
            : [...grouping.reasons, 'record-oversized'],
          status: grouping.status,
        };
  return { ...detail, coverage: { ...detail.coverage, grouping: lost } };
};

/**
 * The detail of one Claude session: every copy found is read, and the copy collection keeps is the
 * one shown, so the detail compares with the collected row. A copy that fails to read fails the
 * detail, since the copy left out may be the more complete one.
 */
export const readClaudeSessionAnalysis = (
  sourceSessionId: string,
  budgets: ClaudeTranscriptSearchBudgets = DEFAULT_TRANSCRIPT_SEARCH_BUDGETS,
): Effect.Effect<LocalSessionAnalysis | null, LocalHistoryError, LocalHistoryStorageService> =>
  Effect.gen(function* () {
    if (!SAFE_CLAUDE_SESSION_ID.test(sourceSessionId)) {
      return null;
    }
    const storage = yield* LocalHistoryStorage;
    const readings: ClaudeSessionReading[] = [];
    for (const transcript of yield* findClaudeTranscripts(storage, sourceSessionId, budgets)) {
      readings.push(yield* readClaudeSessionFile(transcript, { resolveRepository: readLocalGitRepository }));
    }
    const reading = pickClaudeSessionCopy(readings);
    if (reading?.parse.kind !== 'facts') {
      return null;
    }
    const { detailFacts, projection } = reading.parse.facts;
    return { detail: withLostLines(detailFacts, reading.unparseableLines + reading.oversizedLines), projection };
  });
