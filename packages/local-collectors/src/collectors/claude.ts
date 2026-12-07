import fs from 'node:fs';
import path from 'node:path';
import { scheduler } from 'node:timers/promises';
import {
  type ClaudeSidecarDirectory,
  claudeSidecarFingerprintFrom,
  readClaudeSessionFile,
  readClaudeSidecarFingerprint,
} from '@ai-usage/local-machine/claude-session-analysis';
import {
  type ClaudeTranscriptParseResult,
  MAX_CLAUDE_RECORDS,
  MAX_UNRECOGNIZED_CLAUDE_TYPES,
} from '@ai-usage/local-machine/claude-session-facts';
import type { LocalHistoryError, LocalHistoryWarning } from '@ai-usage/local-machine/errors';
import { HISTORY_SCAN_MAX_FILES } from '@ai-usage/local-machine/history-budgets';
import { readLocalGitRepository } from '@ai-usage/local-machine/local-git';
import {
  type LocalHistoryDirEntry,
  LocalHistoryStorage,
  readRegularFileText,
  walkNewestFiles,
} from '@ai-usage/local-machine/local-history';
import { type HarnessPaths, resolvePaths } from '@ai-usage/local-machine/platform-paths';
import { base, safeJSON, usablePrompt } from '@ai-usage/local-machine/text';
import type { SessionDetail } from '@ai-usage/report-core/session-detail';
import { claudeLaunchEvidenceFromDetail, type SessionLaunchEvidence } from '@ai-usage/report-core/session-lineage';
import type { SessionVcsRepository } from '@ai-usage/report-core/session-vcs';
import {
  MAX_SKILL_OBSERVATIONS_PER_SESSION,
  type SkillObservation,
  type SkillObservationCollectionCompleteness,
} from '@ai-usage/report-core/skill-observation';
import { actualCost, approximateApiCost } from '@ai-usage/report-core/usage-row';
import { Effect, Result } from 'effect';
import { type CollectedSession, sessionToUsageRow } from '../collected-session';
import { SMALL_HISTORY_JSON_MAX_BYTES } from '../history-budgets';
import {
  metricValidationWarning,
  omittedHistoryFilesWarning,
  oversizedHistoryLineWarning,
  recordBudgetHistoryFileWarning,
  skillObservationTruncationWarning,
  skillObservationValidationWarning,
  unreadableHistoryFileWarning,
  unrecognizedHistoryRecordWarning,
} from '../metric-validation';
import { withPerfSpan } from '../perf';
import type { CollectorRow } from '../rtk-enrichment';
import {
  type ClaudeCacheEntry,
  type ClaudeFileResult,
  type ClaudeProvider,
  type FileFingerprint,
  fileFingerprint,
  readClaudeCache,
  reviveClaudeCacheEntry,
  writeClaudeCache,
} from './claude-cache';
import {
  type ClaudeParsedFile,
  type ClaudeWithholding,
  claudeRetirements,
  selectClaudeTranscripts,
  withholdClaudeSessions,
} from './claude-copies';

interface ClaudeHistoryFallback {
  end: Date;
  project: string | null;
  sessionId: string;
  start: Date;
  turns: number;
}

type ClaudeRepositoryResolver = (sourcePath: string | null) => SessionVcsRepository | null;

const repositoryCacheKey = (repository: SessionVcsRepository | null): string | null =>
  repository ? JSON.stringify([repository.host, repository.ownerPath, repository.provenance, repository.webUrl]) : null;

/** Memoised per scan: transcripts of one project share a single `.git/config` read. */
const createClaudeRepositoryResolver = (): ClaudeRepositoryResolver => {
  const resolved = new Map<string, SessionVcsRepository | null>();
  return (sourcePath) => {
    if (sourcePath === null) {
      return null;
    }
    if (!resolved.has(sourcePath)) {
      resolved.set(sourcePath, readLocalGitRepository(sourcePath));
    }
    return resolved.get(sourcePath) ?? null;
  };
};

const MAX_PROJECT_ROOT_SEARCH_DEPTH = 32;
const MAX_GIT_POINTER_BYTES = 4096;
const GIT_POINTER = /^gitdir:\s*(.+?)\s*$/m;
const LINKED_WORKTREE_GIT_DIR = /^(.*)[/\\]\.git[/\\]worktrees[/\\][^/\\]+$/;

/**
 * The checkout root a folder belongs to: the directory holding `.git`. A linked worktree (`git
 * worktree add`, including Claude Code's `.claude/worktrees/<name>` and sibling folders outside the
 * clone) carries a `.git` file pointing into `<root>/.git/worktrees/<name>`; it resolves to that
 * main root so every worktree of one repository is the same project. A deleted worktree inside the
 * clone still walks up to the clone. `null` when no checkout encloses the folder.
 */
export const resolveClaudeProjectRoot = (folder: string | null): string | null => {
  if (!(folder && path.isAbsolute(folder) && !folder.includes('\0'))) {
    return null;
  }
  let current = path.resolve(folder);
  for (let depth = 0; depth <= MAX_PROJECT_ROOT_SEARCH_DEPTH; depth += 1) {
    const gitPath = path.join(current, '.git');
    try {
      const gitStat = fs.lstatSync(gitPath);
      if (gitStat.isDirectory()) {
        return current;
      }
      if (gitStat.isFile()) {
        const pointer = GIT_POINTER.exec(readRegularFileText(gitPath, MAX_GIT_POINTER_BYTES))?.[1];
        const gitDirectory = pointer ? path.resolve(current, pointer) : null;
        const linked = gitDirectory ? LINKED_WORKTREE_GIT_DIR.exec(gitDirectory)?.[1] : undefined;
        return linked ? linked : current;
      }
    } catch {
      // Missing or unsafe checkout metadata is absence, never session failure.
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return null;
};

type ClaudeProjectRootResolver = (folder: string) => string | null;

/** Memoised per scan: transcripts launched in one folder share a single lookup. */
const createClaudeProjectRootResolver = (): ClaudeProjectRootResolver => {
  const resolved = new Map<string, string | null>();
  return (folder) => {
    if (!resolved.has(folder)) {
      resolved.set(folder, resolveClaudeProjectRoot(folder));
    }
    return resolved.get(folder) ?? null;
  };
};

/**
 * The session's project is the checkout of the first recorded folder that lies in one. The launch
 * folder is the operator's stated intent and stays fixed for the session's lifetime, unlike the
 * last `cd`; skipping folders outside any checkout covers sessions launched from a scratch
 * workspace or a parent folder before moving into the repository.
 */
const claudeProjectRootFor = (sourcePaths: readonly string[], resolveProjectRoot: ClaudeProjectRootResolver) => {
  for (const folder of sourcePaths) {
    const root = resolveProjectRoot(folder);
    if (root !== null) {
      return root;
    }
  }
  return null;
};

const HOUSEKEEPING_COMMANDS = new Set(['/clear', '/model', '/effort', '/usage', '/rate-limit-options', '/resume']);

const isUsageBearingHistoryEntry = (text: string | null) => {
  if (!text) {
    return false;
  }
  const cleaned = text.trim();
  return cleaned.length > 0 && !HOUSEKEEPING_COMMANDS.has(cleaned);
};

const readClaudeHistoryFallbacks = (
  storage: LocalHistoryStorage,
  existingSessionIds: Set<string>,
  paths: import('@ai-usage/local-machine/platform-paths').HarnessPaths,
): Effect.Effect<ClaudeHistoryFallback[], LocalHistoryError> =>
  Effect.gen(function* () {
    const historyFile = paths.claude.historyFile;
    if (!(yield* storage.exists(historyFile))) {
      return [];
    }

    const sessions = new Map<string, ClaudeHistoryFallback>();
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
    yield* storage.readLines(historyFile, (line) => {
      if (!line) {
        return;
      }
      const event = safeJSON(line);
      if (!event) {
        return;
      }
      const sessionId = typeof event?.sessionId === 'string' ? event.sessionId : null;
      if (!sessionId || existingSessionIds.has(sessionId)) {
        return;
      }
      const timestamp = Number(event.timestamp);
      const date = new Date(timestamp);
      if (!Number.isFinite(date.getTime())) {
        return;
      }

      const display = typeof event.display === 'string' ? event.display : null;
      const prompt = usablePrompt(display);
      const usageBearing = isUsageBearingHistoryEntry(prompt);
      const current = sessions.get(sessionId) ?? {
        sessionId,
        start: date,
        end: date,
        project: typeof event.project === 'string' ? event.project : null,
        turns: 0,
      };

      if (date < current.start) {
        current.start = date;
      }
      if (date > current.end) {
        current.end = date;
      }
      if (!current.project && typeof event.project === 'string') {
        current.project = event.project;
      }
      if (usageBearing) {
        current.turns++;
      }
      sessions.set(sessionId, current);
    });

    return [...sessions.values()].filter((session) => session.turns > 0);
  });

// Claude Code prunes chat transcripts whose last activity is older than this many
// days; the default applies when `cleanupPeriodDays` is unset in settings.json.
const CLAUDE_DEFAULT_CLEANUP_DAYS = 30;

// Surface a heads-up when Claude Code is configured to delete transcripts: usage not yet
// collected when its transcript is pruned is lost, and for usage already collected the
// usage store keeps the rows (ADR 0089) and becomes their only copy. Read on every pass and never
// cached: the settings file is outside every transcript's cache key.
const claudeRetentionWarnings: Effect.Effect<LocalHistoryWarning[], never, LocalHistoryStorage> = Effect.gen(
  function* () {
    const storage = yield* LocalHistoryStorage;
    const paths: HarnessPaths = resolvePaths(storage);
    const settingsFile = paths.claude.settingsFile;

    const exists = yield* storage.exists(settingsFile).pipe(Effect.catch(() => Effect.succeed(false)));
    // Settings are user-managed config, so read them through the
    // symlink-following path: dotfiles managers commonly install
    // ~/.claude/settings.json as a symlink, which the hardened history read
    // rejects by design.
    const raw = exists
      ? yield* storage
          .readConfigText(settingsFile, SMALL_HISTORY_JSON_MAX_BYTES)
          .pipe(Effect.catch(() => Effect.succeed(null)))
      : '{}';
    const parsed = raw === null ? null : safeJSON(raw);
    if (parsed === null) {
      // The file exists but could not be read or parsed. Retention is unknown
      // here — say so instead of wrongly claiming the lossy default applies.
      return [
        {
          harness: 'claude',
          operation: 'claude.settings',
          path: settingsFile,
          message: `Claude Code transcript retention could not be verified: ${settingsFile} exists but could not be read as JSON. If cleanupPeriodDays is unset there, Claude Code deletes transcripts after ${CLAUDE_DEFAULT_CLEANUP_DAYS} days and that usage can no longer be reported.`,
        },
      ];
    }
    const configured = parsed.cleanupPeriodDays;
    const hasExplicit = typeof configured === 'number' && Number.isFinite(configured);
    const days = hasExplicit ? configured : CLAUDE_DEFAULT_CLEANUP_DAYS;

    // Only warn when retention is at or below the lossy default; raising the value
    // (or disabling cleanup) means history is being kept, so stay quiet.
    if (days > CLAUDE_DEFAULT_CLEANUP_DAYS) {
      return [];
    }

    const detail = hasExplicit
      ? `cleanupPeriodDays is set to ${days}`
      : `cleanupPeriodDays is unset, so the ${CLAUDE_DEFAULT_CLEANUP_DAYS}-day default applies`;
    return [
      {
        harness: 'claude',
        operation: 'claude.settings',
        path: settingsFile,
        message: `Claude Code deletes chat transcripts after ${days} days (${detail}). Usage older than ${days} days is removed permanently and can no longer be reported — raise cleanupPeriodDays in ~/.claude/settings.json to keep your history.`,
      },
    ];
  },
);

export interface ClaudeCollectionResult {
  observationCompleteness: SkillObservationCollectionCompleteness;
  /**
   * A new fact drawn from the collection source this collector already reads —
   * not a new collection source. The source vocabulary is unchanged.
   */
  observations: SkillObservation[];
  /**
   * Source session ids whose transcript exists, parsed cleanly and holds neither usage nor a human
   * prompt (mode, permission and system records only): positively observed and deliberately not a
   * usage row, so a row stored for them earlier may be retired. Never a session that is merely
   * absent, unreadable, over budget, or only known from the prompt-history fallback.
   */
  retiredSourceSessionIds: string[];
  rows: CollectorRow[];
  warnings: LocalHistoryWarning[];
}

const claudeObservationCompleteness = (
  rejected: number,
  truncated: boolean,
): SkillObservationCollectionCompleteness => ({
  exposure: { rejected: 0, truncated: false },
  invocation: { rejected, truncated },
});

/** The file held more records than the parser reads, whether or not the records within the budget made a session. */
const claudeRecordBudgetTruncated = (parsed: ClaudeTranscriptParseResult): boolean =>
  parsed.kind === 'facts'
    ? parsed.facts.report.omittedRecords > 0
    : parsed.kind === 'rejected' && parsed.reason === 'record-budget';

/** The records of a type the parser does not know, from whichever variant the parse produced. */
const claudeUnrecognizedRecords = (
  parsed: ClaudeTranscriptParseResult,
): Pick<ClaudeFileResult, 'unrecognizedRecords' | 'unrecognizedTypes'> => {
  const { unrecognizedRecords, unrecognizedTypes } = parsed.kind === 'facts' ? parsed.facts.report : parsed;
  return { unrecognizedRecords, unrecognizedTypes };
};

/**
 * The children a parent declares. Explicit: its launches that name their child (by the tool result,
 * or by a sidecar's `toolUseId`). Sidecar-only: the other children its own `subagents` sidecars name,
 * among the children the reading retained, such as a Workflow fan-out's agents. A message recipient
 * alone declares nothing (its `to` may be a name, not an agent id).
 */
const claudeDeclaredChildren = (
  detail: SessionDetail,
  sidecarChildren: readonly string[],
): Pick<ClaudeFileResult, 'declaredChildSourceSessionIds' | 'sidecarChildSourceSessionIds'> => {
  const explicit = new Set<string>();
  for (const interaction of detail.interactions) {
    if (interaction.kind === 'spawn' && interaction.childSourceSessionId !== null) {
      explicit.add(interaction.childSourceSessionId);
    }
  }
  const named = new Set(sidecarChildren);
  return {
    declaredChildSourceSessionIds: [...explicit],
    sidecarChildSourceSessionIds: detail.children.flatMap(({ sourceSessionId }) =>
      named.has(sourceSessionId) && !explicit.has(sourceSessionId) ? [sourceSessionId] : [],
    ),
  };
};

/** Convert one reading of a history file (`readClaudeSessionFile`) into its cache entry content and row. */
const parseClaudeFile = (
  filePath: string,
  provider: ClaudeProvider,
  resolveRepository: ClaudeRepositoryResolver,
  resolveProjectRoot: ClaudeProjectRootResolver,
): Effect.Effect<{ lines: number; result: ClaudeFileResult }, LocalHistoryError, LocalHistoryStorage> =>
  Effect.gen(function* () {
    const sourceSessionId = path.basename(filePath, '.jsonl');
    const reading = yield* readClaudeSessionFile(filePath, { resolveRepository });
    const { lines, oversizedLines, parse: parsed, skillExtraction: extraction, unparseableLines } = reading;
    const result: ClaudeFileResult = {
      declaredChildSourceSessionIds: [],
      launchEvidence: null,
      lineageIncomplete: false,
      observations: extraction.observations,
      observationsTruncated: extraction.truncated,
      oversizedLines,
      parsedWithoutUsage: false,
      projectRoot: null,
      recordBudgetTruncated: claudeRecordBudgetTruncated(parsed),
      rejectedMetricRecords: 0,
      // A line that failed to parse may be a Skill call (a live JSONL file can expose its final record
      // while Claude Code is still appending it), so it cannot support an exact invocation-absence claim.
      rejectedObservations: unparseableLines + extraction.rejected,
      repositoryKey: null,
      repositorySourcePath: null,
      rows: [],
      sidecarChildSourceSessionIds: [],
      sidecarFingerprint: reading.sidecars.fingerprint,
      sourcePaths: [],
      ...claudeUnrecognizedRecords(parsed),
    };
    if (parsed.kind !== 'facts') {
      // Only the parser's explicit empty observation retires a session, and only
      // when every line reached it: a line that failed to parse or was dropped for
      // size may be the usage. A rejected transcript (no timestamps, a reply whose
      // usage was malformed or missing, over budget) is not a "no usage" observation,
      // and its rejected usage records are still reported.
      result.parsedWithoutUsage = parsed.kind === 'empty' && unparseableLines === 0 && oversizedLines === 0;
      if (parsed.kind === 'rejected') {
        result.rejectedMetricRecords = parsed.rejectedMetricRecords;
      }
      return { lines, result };
    }
    const facts = parsed.facts;
    // The parse resolved the repository of this folder already; the memoised resolver answers again for the cache key.
    result.repositoryKey = repositoryCacheKey(resolveRepository(facts.source.sourcePath));
    result.repositorySourcePath = facts.source.sourcePath;
    result.sourcePaths = [...facts.source.sourcePaths];
    result.projectRoot = claudeProjectRootFor(result.sourcePaths, resolveProjectRoot);
    const { projection, report, source } = facts;
    Object.assign(result, claudeDeclaredChildren(facts.detailFacts, reading.sidecars.childSourceSessionIds));
    result.lineageIncomplete =
      facts.detailFacts.coverage.childDiscovery.status !== 'complete' ||
      facts.detailFacts.coverage.interactionAttribution.reasons.includes('interaction-budget');
    const unread = unparseableLines + oversizedLines + report.omittedRecords + report.unreadableRecords;
    const launchUnread = unread + report.unkeyedLaunchCalls;
    result.launchEvidence = claudeLaunchEvidenceFromDetail(sourceSessionId, facts.detailFacts, launchUnread);
    result.rejectedMetricRecords = report.rejectedMetricRecords;
    const session: CollectedSession = {
      source: {
        harnessKey: 'claude',
        sourceSessionId,
        ...(source.delegatedSessions ? { delegatedSessions: source.delegatedSessions } : {}),
        ...(source.launchMode === undefined ? {} : { launchMode: source.launchMode }),
        ...(source.parentSourceSessionId === null ? {} : { parentSourceSessionId: source.parentSourceSessionId }),
        sourcePath: source.sourcePath,
        ...(source.vcs ? { vcs: source.vcs } : {}),
      },
      projectPath: source.sourcePath,
      date: report.start,
      endDate: report.end,
      provider,
      name: report.name,
      titleSource: report.titleSource,
      model: report.model,
      models: report.models,
      modelSegments: report.modelSegments,
      origin: report.sidechain ? 'subagent' : 'human',
      // The checkout the session started working in, whatever folder it ended in:
      // a worktree or package of one repository is that repository's work.
      project: base(result.projectRoot ?? source.sourcePaths[0] ?? source.sourcePath),
      tokens: report.tokens,
      cost: provider === 'Claude API' ? approximateApiCost : actualCost(0),
      calls: report.calls,
      durationMs: projection.durationMs,
      partial: projection.partial,
      turns: report.turns,
      tools: report.tools,
      linesAdded: null,
      linesDeleted: null,
      subagent: report.sidechain,
    };
    result.rows.push(sessionToUsageRow(session));
    return { lines, result };
  });

const claudeLineageIdentity = (row: CollectorRow, sessionId = row.source?.sourceSessionId): string | null =>
  row.source?.harnessKey === 'claude' && sessionId ? JSON.stringify([row.source.machineId ?? null, sessionId]) : null;

type ClaudeLineageEvidence = Pick<
  ClaudeFileResult,
  'declaredChildSourceSessionIds' | 'lineageIncomplete' | 'sidecarChildSourceSessionIds'
>;

/**
 * The parents whose own `subagents` sidecars name each collected child, by child identity. Weaker
 * than an explicit launch: a forked or resumed parent may hold a copy of its origin's sidecars, so
 * this evidence is used only for a child with neither a recorded direct parent nor an explicit
 * launch, and never makes a conflict on its own. A child it names that was not collected is unresolved.
 */
const claudeSidecarDeclarations = (
  declaredChildren: ReadonlyMap<CollectorRow, ClaudeLineageEvidence>,
  byIdentity: ReadonlyMap<string, readonly CollectorRow[]>,
  unresolved: Set<string>,
): Map<string, Set<string>> => {
  const declarations = new Map<string, Set<string>>();
  for (const [parent, evidence] of declaredChildren) {
    const parentKey = claudeLineageIdentity(parent);
    if (parentKey === null || byIdentity.get(parentKey)?.length !== 1) {
      continue;
    }
    for (const childId of evidence.sidecarChildSourceSessionIds) {
      const childKey = claudeLineageIdentity(parent, childId);
      if (childKey === null || childKey === parentKey) {
        continue;
      }
      if (byIdentity.has(childKey)) {
        declarations.getOrInsertComputed(childKey, () => new Set<string>()).add(parentKey);
      } else {
        unresolved.add(childKey);
      }
    }
  }
  return declarations;
};

/** Compose current evidence after the scan; never persist derived parents in per-file caches. */
const reconcileClaudeLineage = (
  rows: CollectorRow[],
  declaredChildren: ReadonlyMap<CollectorRow, ClaudeLineageEvidence>,
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
): { rows: CollectorRow[]; warnings: LocalHistoryWarning[] } => {
  const byIdentity = new Map<string, CollectorRow[]>();
  for (const row of rows) {
    const key = claudeLineageIdentity(row);
    if (key !== null) {
      const matching = byIdentity.get(key) ?? [];
      matching.push(row);
      byIdentity.set(key, matching);
    }
  }
  const unresolved = new Set<string>();
  const conflicts = new Set<string>();
  const declarations = new Map<string, Set<string>>();
  const partial = new Set<string>();
  for (const [parent, evidence] of declaredChildren) {
    const parentKey = claudeLineageIdentity(parent);
    if (parentKey === null) {
      continue;
    }
    if (evidence.lineageIncomplete) {
      partial.add(parentKey);
    }
    for (const childId of evidence.declaredChildSourceSessionIds) {
      const childKey = claudeLineageIdentity(parent, childId);
      if (childKey === null) {
        continue;
      }
      if (!byIdentity.has(childKey)) {
        unresolved.add(childKey);
      } else if (byIdentity.get(parentKey)?.length !== 1 || parentKey === childKey) {
        conflicts.add(childKey);
      } else {
        const parents = declarations.get(childKey) ?? new Set<string>();
        parents.add(parentKey);
        declarations.set(childKey, parents);
      }
    }
  }
  const sidecarDeclarations = claudeSidecarDeclarations(declaredChildren, byIdentity, unresolved);
  const supplements = new Map<string, string>();
  const parentKeys = new Map<string, string>();
  for (const [key, matching] of byIdentity) {
    const row = matching[0];
    if (!row || matching.length !== 1) {
      conflicts.add(key);
      continue;
    }
    const direct = row.source?.parentSourceSessionId;
    const declared = declarations.get(key) ?? (direct ? undefined : sidecarDeclarations.get(key)) ?? new Set<string>();
    const directKey = direct ? claudeLineageIdentity(row, direct) : null;
    if (directKey !== null) {
      parentKeys.set(key, directKey);
      if (!byIdentity.has(directKey)) {
        unresolved.add(key);
      }
      if ([...declared].some((parent) => parent !== directKey)) {
        conflicts.add(key);
      }
    } else if (declared.size > 1) {
      conflicts.add(key);
    } else if (!conflicts.has(key)) {
      const parentKey = [...declared][0];
      const parentId = parentKey === undefined ? undefined : byIdentity.get(parentKey)?.[0]?.source?.sourceSessionId;
      if (parentKey !== undefined && parentId) {
        supplements.set(key, parentId);
        parentKeys.set(key, parentKey);
      }
    }
  }
  // Memoised walks remain linear even for deeply nested launches. Any path into a
  // cycle is unresolved; recorded direct parents remain intact for diagnosis.
  const reachesCycle = new Map<string, boolean>();
  for (const start of supplements.keys()) {
    const visiting = new Set<string>();
    let current: string | undefined = start;
    while (current !== undefined && !visiting.has(current) && !reachesCycle.has(current)) {
      visiting.add(current);
      current = parentKeys.get(current);
    }
    const cycle = current !== undefined && (visiting.has(current) || reachesCycle.get(current) === true);
    for (const key of visiting) {
      reachesCycle.set(key, cycle);
    }
  }
  const linkedRows = rows.map((row) => {
    const key = claudeLineageIdentity(row);
    const parent = key === null ? undefined : supplements.get(key);
    if (!(key !== null && parent && row.source)) {
      return row;
    }
    if (reachesCycle.get(key)) {
      conflicts.add(key);
      return row;
    }
    return { ...row, source: { ...row.source, parentSourceSessionId: parent } };
  });
  const warnings: LocalHistoryWarning[] = [];
  if (partial.size > 0) {
    warnings.push({
      affectedSessions: partial.size,
      harness: 'claude',
      operation: 'claude.lineage-partial',
      message: `${partial.size} Claude sessions have incomplete launch evidence or exceeded a link budget. Additional related sessions may be unlinked.`,
    });
  }
  if (unresolved.size > 0) {
    warnings.push({
      affectedSessions: unresolved.size,
      harness: 'claude',
      operation: 'claude.lineage-unresolved',
      message: `${unresolved.size} Claude session links name a parent or child absent from collected history. Related work may be missing.`,
    });
  }
  if (conflicts.size > 0) {
    warnings.push({
      affectedSessions: conflicts.size,
      harness: 'claude',
      operation: 'claude.lineage-conflict',
      message: `${conflicts.size} Claude sessions have conflicting or ambiguous lineage evidence. Recorded direct parents are preserved; no ambiguous parent is added.`,
    });
  }
  return { rows: linkedRows, warnings };
};

/** A history file whose read failed: no row, and never observed empty, so it can neither retire its session nor win selection. */
const unreadClaudeFileResult = (): ClaudeFileResult => ({
  declaredChildSourceSessionIds: [],
  launchEvidence: null,
  lineageIncomplete: false,
  observations: [],
  observationsTruncated: false,
  oversizedLines: 0,
  parsedWithoutUsage: false,
  projectRoot: null,
  recordBudgetTruncated: false,
  rejectedMetricRecords: 0,
  rejectedObservations: 0,
  repositoryKey: null,
  repositorySourcePath: null,
  rows: [],
  sidecarChildSourceSessionIds: [],
  sidecarFingerprint: '',
  sourcePaths: [],
  unrecognizedRecords: 0,
  unrecognizedTypes: [],
});

interface ClaudeParsePass {
  lines: number;
  readonly nextFiles: Record<string, ClaudeCacheEntry>;
  parsed: number;
  readonly readFailures: LocalHistoryError[];
  /** Sessions with a copy this pass did not read: their rows are withheld (see `withholdClaudeSessions`). */
  readonly unreadSessionIds: Set<string>;
}

/**
 * Read one history file that missed the cache. A read failure costs only that file (ADR 0095,
 * generalizing ADR 0047 decision 4): it is kept as a typed failure, gets no cache entry so the next
 * pass retries it, and enters copy selection as a result with no row. Defects are not caught.
 */
const readClaudeFileOrFailure = (
  filePath: string,
  fingerprint: FileFingerprint | null,
  provider: ClaudeProvider,
  resolvers: { repository: ClaudeRepositoryResolver; projectRoot: ClaudeProjectRootResolver },
  pass: ClaudeParsePass,
): Effect.Effect<ClaudeFileResult, never, LocalHistoryStorage> =>
  Effect.gen(function* () {
    const read = yield* Effect.result(parseClaudeFile(filePath, provider, resolvers.repository, resolvers.projectRoot));
    pass.parsed++;
    if (Result.isFailure(read)) {
      pass.readFailures.push(read.failure);
      pass.unreadSessionIds.add(path.basename(filePath, '.jsonl'));
      return unreadClaudeFileResult();
    }
    pass.lines += read.success.lines;
    if (fingerprint) {
      pass.nextFiles[filePath] = { ...fingerprint, ...read.success.result };
    }
    return read.success.result;
  });

/**
 * The cache entry of a history file whose size and mtime are unchanged and whose origin repository,
 * checkout root and sub-agent sidecars, all outside that key, are still as cached; `null` when the
 * file must be read. The sidecars are listed only once every other check passed.
 */
const claudeCacheHit = (
  cache: ReturnType<typeof readClaudeCache>,
  filePath: string,
  fingerprint: FileFingerprint | null,
  provider: ClaudeProvider,
  resolvers: { repository: ClaudeRepositoryResolver; projectRoot: ClaudeProjectRootResolver },
  walked: WalkedListings,
): Effect.Effect<ClaudeCacheEntry | null, never, LocalHistoryStorage> => {
  const cached =
    fingerprint && cache?.provider === provider ? reviveClaudeCacheEntry(cache.files[filePath], provider) : null;
  const unchanged =
    cached &&
    fingerprint &&
    cached.size === fingerprint.size &&
    cached.mtimeMs === fingerprint.mtimeMs &&
    cached.repositoryKey === repositoryCacheKey(resolvers.repository(cached.repositorySourcePath)) &&
    cached.projectRoot === claudeProjectRootFor(cached.sourcePaths, resolvers.projectRoot);
  if (!unchanged) {
    return Effect.succeed(null);
  }
  const same = (sidecars: string) => (sidecars === cached.sidecarFingerprint ? cached : null);
  // The walk listed the session's directories already; the storage answers only what it did not list.
  const replayed = claudeSidecarFingerprintFrom(filePath, walked.listed);
  return replayed === undefined
    ? Effect.map(readClaudeSidecarFingerprint(filePath), same)
    : Effect.succeed(same(replayed));
};

const claudeSessionIdOf = (fileName: string): string => path.basename(fileName, '.jsonl');

/** The directory listings one pass's walk made, and a storage that replays them. */
interface WalkedListings {
  /**
   * A directory as the walk saw it: its entries, `'missing'` when the nearest listed directory above
   * it does not name the next folder down, `undefined` when the walk did not list it.
   */
  readonly listed: (directory: string) => ClaudeSidecarDirectory | undefined;
  /**
   * The pass's storage: a directory the walk listed is not listed again, and a path in a listed
   * directory exists exactly when that listing names it. Everything else goes to the storage.
   */
  readonly storage: LocalHistoryStorage;
}

/**
 * Record the listings a pass's walk makes. The walk lists every session's `subagents` directory, so
 * checking a cached transcript's sidecars lists nothing twice; a sidecar written after the walk is
 * seen by the next pass.
 */
const recordWalkedListings = (storage: LocalHistoryStorage): WalkedListings => {
  const listings = new Map<string, LocalHistoryDirEntry[]>();
  const names = new Map<string, ReadonlySet<string>>();
  const listedNames = (directory: string): ReadonlySet<string> | undefined => {
    const listing = listings.get(directory);
    return listing && names.getOrInsertComputed(directory, () => new Set(listing.map(({ name }) => name)));
  };
  /**
   * Whether `target` exists by the walk's listings: its listed parent names it, or the nearest listed
   * directory above it lacks the next folder down. `undefined` when the listings cannot tell.
   */
  const namedByListing = (target: string): boolean | undefined => {
    for (
      let child = target, parent = path.dirname(target);
      parent !== child;
      child = parent, parent = path.dirname(parent)
    ) {
      const siblings = listedNames(parent);
      if (siblings) {
        if (!siblings.has(path.basename(child))) {
          return false;
        }
        // A folder its parent names but the walk did not list (not a directory to the walk) is unknown.
        return child === target ? true : undefined;
      }
    }
    return undefined;
  };
  return {
    listed: (directory) => listings.get(directory) ?? (namedByListing(directory) === false ? 'missing' : undefined),
    storage: {
      home: storage.home,
      exists: (filePath) => {
        const named = namedByListing(filePath);
        return named === undefined ? storage.exists(filePath) : Effect.succeed(named);
      },
      openDatabase: (dbPath) => storage.openDatabase(dbPath),
      readConfigText: (filePath, maxBytes) => storage.readConfigText(filePath, maxBytes),
      readDir: (dirPath) => {
        const listing = listings.get(dirPath);
        return listing
          ? Effect.succeed(listing)
          : storage.readDir(dirPath).pipe(Effect.tap((entries) => Effect.sync(() => listings.set(dirPath, entries))));
      },
      readFileMetadata: (filePath) => storage.readFileMetadata(filePath),
      readLines: (filePath, visit, limits) => storage.readLines(filePath, visit, limits),
      readText: (filePath, maxBytes) => storage.readText(filePath, maxBytes),
      readTextRange: (filePath, offset, maximumBytes) => storage.readTextRange(filePath, offset, maximumBytes),
    },
  };
};

/** Partial-data counters summed over the history files a pass retained. */
interface ClaudePassTotals {
  observationsTruncated: boolean;
  oversizedLines: number;
  recordBudgetFiles: number;
  rejectedMetricRecords: number;
  rejectedObservations: number;
  unrecognizedRecords: number;
  unrecognizedTypes: string[];
}

const addClaudeFileTotals = (totals: ClaudePassTotals, result: ClaudeFileResult): void => {
  totals.rejectedMetricRecords += result.rejectedMetricRecords;
  totals.rejectedObservations += result.rejectedObservations;
  totals.observationsTruncated ||= result.observationsTruncated;
  totals.oversizedLines += result.oversizedLines;
  totals.recordBudgetFiles += Number(result.recordBudgetTruncated);
  totals.unrecognizedRecords += result.unrecognizedRecords;
  for (const name of result.unrecognizedTypes) {
    if (totals.unrecognizedTypes.length < MAX_UNRECOGNIZED_CLAUDE_TYPES && !totals.unrecognizedTypes.includes(name)) {
      totals.unrecognizedTypes.push(name);
    }
  }
};

/**
 * Loss first, because the control plane keeps at most eight warnings per source (ADR 0095): files
 * not read, files left out, files read only up to the record budget; then record validation, then
 * lineage; then the informational count of records of an unknown type; last the retention notice,
 * which the engine's per-source cap moves ahead of the collector's own warnings (`source-warnings.ts`).
 */
const claudePassWarnings = (
  totals: ClaudePassTotals,
  readFailures: readonly LocalHistoryError[],
  omitted: { files: number; budget: number },
  withheld: ClaudeWithholding<number>,
  lineageWarnings: readonly LocalHistoryWarning[],
  retentionWarnings: readonly LocalHistoryWarning[],
): LocalHistoryWarning[] =>
  [
    unreadableHistoryFileWarning('claude', readFailures, withheld.unreadable),
    omittedHistoryFilesWarning('claude', omitted.files, omitted.budget, withheld.omitted),
    recordBudgetHistoryFileWarning('claude', totals.recordBudgetFiles, MAX_CLAUDE_RECORDS),
    metricValidationWarning('claude', totals.rejectedMetricRecords),
    skillObservationValidationWarning('claude', totals.rejectedObservations),
    oversizedHistoryLineWarning('claude', totals.oversizedLines),
    totals.observationsTruncated
      ? skillObservationTruncationWarning('claude', MAX_SKILL_OBSERVATIONS_PER_SESSION)
      : null,
    ...lineageWarnings,
    unrecognizedHistoryRecordWarning('claude', totals.unrecognizedRecords, totals.unrecognizedTypes),
    ...retentionWarnings,
  ].filter((value) => value !== null);

/**
 * Collect the Claude history. Past `maxFiles` history files (`HISTORY_SCAN_MAX_FILES` by default)
 * the most recently changed ones are read (ADR 0095). A pass that left files out declares no
 * retirement and emits no prompt-history fallback row, because an omitted file is
 * indistinguishable from a pruned one, and withholds every session one of whose copies it left out.
 */
export const collectClaudeResultWith = (options: { maxFiles?: number }) =>
  Effect.gen(function* () {
    const storage = yield* LocalHistoryStorage;
    // The walk lists every session's `subagents` directory; the sidecar reads replay those listings.
    const walkListings = recordWalkedListings(storage);
    const paths = resolvePaths(storage);
    const dir = paths.claude.projectsDir;
    const fileBudget = options.maxFiles ?? HISTORY_SCAN_MAX_FILES;
    const walked = yield* withPerfSpan(
      'aiUsage.collect.claude.walkFiles',
      walkNewestFiles(walkListings.storage, dir, (fileName) => fileName.endsWith('.jsonl'), claudeSessionIdOf, {
        maxFiles: fileBudget,
      }),
      (value) => ({ files: value.files.length, omitted: value.omittedFiles }),
    );
    const { files, omittedFiles } = walked;
    const cache = yield* withPerfSpan(
      'aiUsage.collect.claude.cache.read',
      Effect.sync(() => readClaudeCache(storage)),
      (value) => ({ entries: Object.keys(value?.files ?? {}).length }),
    );

    let provider: ClaudeProvider = 'Claude sub';
    const cfg = paths.claude.configFile;
    if (yield* storage.exists(cfg).pipe(Effect.catch(() => Effect.succeed(false)))) {
      const json = safeJSON(
        yield* storage.readConfigText(cfg, SMALL_HISTORY_JSON_MAX_BYTES).pipe(Effect.catch(() => Effect.succeed(''))),
      );
      if (json?.hasApiKey) {
        provider = 'Claude API';
      }
    }

    const rows: CollectorRow[] = [];
    const declaredChildren = new Map<CollectorRow, ClaudeFileResult>();
    const pass: ClaudeParsePass = { lines: 0, nextFiles: {}, parsed: 0, readFailures: [], unreadSessionIds: new Set() };
    const { nextFiles } = pass;
    const observations: SkillObservation[] = [];
    const launchEvidence: SessionLaunchEvidence[] = [];
    const retiredSourceSessionIds: string[] = [];
    const existingSessionIds = new Set(files.map((filePath) => path.basename(filePath, '.jsonl')));
    const totals: ClaudePassTotals = {
      observationsTruncated: false,
      oversizedLines: 0,
      recordBudgetFiles: 0,
      rejectedMetricRecords: 0,
      rejectedObservations: 0,
      unrecognizedRecords: 0,
      unrecognizedTypes: [],
    };

    const parsedFiles = yield* withPerfSpan(
      'aiUsage.collect.claude.parseFiles',
      Effect.gen(function* () {
        let hits = 0;
        const resolvers = {
          repository: createClaudeRepositoryResolver(),
          projectRoot: createClaudeProjectRootResolver(),
        };
        const transcripts: ClaudeParsedFile[] = [];
        for (const filePath of files) {
          const fingerprint = fileFingerprint(filePath);
          const cached = yield* claudeCacheHit(cache, filePath, fingerprint, provider, resolvers, walkListings);
          let result: ClaudeFileResult;
          if (cached) {
            result = cached;
            nextFiles[filePath] = cached;
            hits++;
          } else {
            if (pass.parsed > 0) {
              yield* Effect.promise(() => scheduler.yield());
            }
            result = yield* readClaudeFileOrFailure(filePath, fingerprint, provider, resolvers, pass);
          }
          transcripts.push({ filePath, result });
        }
        const selected = selectClaudeTranscripts(transcripts);
        const withholding = withholdClaudeSessions(selected.retained, {
          omitted: walked.omittedKeys,
          unreadable: pass.unreadSessionIds,
        });
        for (const { result } of withholding.files) {
          rows.push(...result.rows);
          for (const row of result.rows) {
            declaredChildren.set(row, result);
          }
          observations.push(...result.observations);
          addClaudeFileTotals(totals, result);
        }
        launchEvidence.push(...withholding.evidence);
        retiredSourceSessionIds.push(...claudeRetirements(selected.retiredSourceSessionIds, omittedFiles));
        const pruned = Object.keys(cache?.files ?? {}).filter((filePath) => !Object.hasOwn(nextFiles, filePath)).length;
        return {
          files: files.length,
          parsed: pass.parsed,
          hits,
          pruned,
          unreadable: pass.readFailures.length,
          withheldOmitted: withholding.withheld.omitted,
          withheldUnreadable: withholding.withheld.unreadable,
          duplicates: selected.duplicates,
          lines: pass.lines,
          observations: observations.length,
          retired: retiredSourceSessionIds.length,
          sessions: rows.length,
        };
      }).pipe(Effect.provideService(LocalHistoryStorage, walkListings.storage)),
      (result) => result,
    );

    const fallbacks = omittedFiles > 0 ? [] : yield* readClaudeHistoryFallbacks(storage, existingSessionIds, paths);
    for (const session of fallbacks) {
      rows.push(
        sessionToUsageRow({
          source: { harnessKey: 'claude', sourceSessionId: session.sessionId, sourcePath: session.project },
          projectPath: session.project,
          date: session.start,
          endDate: session.end,
          provider,
          name: `claude ${session.sessionId.slice(0, 8)}`,
          titleSource: 'id',
          originProvenance: 'origin-degraded',
          model: 'usage unavailable',
          project: base(session.project),
          tokens: { in: 0, out: 0, cr: 0, cw: 0 },
          cost: actualCost(null),
          calls: 0,
          turns: session.turns,
          tools: 0,
          linesAdded: null,
          linesDeleted: null,
          usageUnavailable: true,
        }),
      );
    }

    if (parsedFiles.parsed > 0 || parsedFiles.pruned > 0) {
      yield* withPerfSpan(
        'aiUsage.collect.claude.cache.write',
        Effect.sync(() => writeClaudeCache(storage, provider, nextFiles)),
        (wrote) => ({ wrote }),
      );
    }
    const lineage = reconcileClaudeLineage(rows, declaredChildren);
    return {
      // An unread or omitted file may hold a Skill call, so it weakens the invocation tier like a
      // rejected record, without being counted as a malformed skill record.
      observationCompleteness: claudeObservationCompleteness(
        totals.rejectedObservations + pass.readFailures.length + omittedFiles,
        totals.observationsTruncated,
      ),
      // Each retained file's evidence, once; a withheld session's is partial.
      launchEvidence,
      observations,
      retiredSourceSessionIds,
      rows: lineage.rows,
      warnings: claudePassWarnings(
        totals,
        pass.readFailures,
        { files: omittedFiles, budget: fileBudget },
        { omitted: parsedFiles.withheldOmitted, unreadable: parsedFiles.withheldUnreadable },
        lineage.warnings,
        yield* claudeRetentionWarnings,
      ),
    };
  });

export const collectClaudeResult = collectClaudeResultWith({});
