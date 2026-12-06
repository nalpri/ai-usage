import fs from 'node:fs';
import path from 'node:path';
import { scheduler } from 'node:timers/promises';
import {
  type ClaudeTranscriptParseResult,
  extractClaudeSkillObservations,
  MAX_CLAUDE_RECORDS,
  MAX_UNRECOGNIZED_CLAUDE_TYPES,
  parseClaudeSessionFacts,
  parseClaudeTranscript,
} from '@ai-usage/local-machine/claude-session-facts';
import type { LocalHistoryError, LocalHistoryWarning } from '@ai-usage/local-machine/errors';
import { HISTORY_SCAN_MAX_FILES } from '@ai-usage/local-machine/history-budgets';
import { readLocalGitRepository } from '@ai-usage/local-machine/local-git';
import { LocalHistoryStorage, readRegularFileText, walkNewestFiles } from '@ai-usage/local-machine/local-history';
import { type HarnessPaths, resolvePaths } from '@ai-usage/local-machine/platform-paths';
import { base, safeJSON, usablePrompt } from '@ai-usage/local-machine/text';
import { claudeLaunchEvidenceFromDetail, mergeSessionLaunchEvidence } from '@ai-usage/report-core/session-lineage';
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
// usage store keeps the rows (ADR 0089) and becomes their only copy.
export const collectClaudeRetentionWarnings: Effect.Effect<LocalHistoryWarning[], never, LocalHistoryStorage> =
  Effect.gen(function* () {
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
  });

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

const parseClaudeFile = (
  storage: LocalHistoryStorage,
  filePath: string,
  provider: ClaudeProvider,
  resolveRepository: ClaudeRepositoryResolver,
  resolveProjectRoot: ClaudeProjectRootResolver,
): Effect.Effect<{ lines: number; result: ClaudeFileResult }, LocalHistoryError> =>
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
  Effect.gen(function* () {
    const sourceSessionId = path.basename(filePath, '.jsonl');
    const isAgentFile = path.basename(filePath).startsWith('agent-');
    const records: unknown[] = [];
    let lines = 0;
    let rejectedLines = 0;
    const transcriptRead = yield* storage.readLines(filePath, (line) => {
      if (!line) {
        return;
      }
      lines++;
      const event = safeJSON(line);
      if (event) {
        records.push(event);
      } else {
        // A live JSONL file can expose its final record while Claude Code is
        // still appending it. It may be a Skill call, so dropping it cannot
        // support an exact invocation-absence claim.
        rejectedLines++;
      }
    });
    // Extract independently: a transcript can record a skill invocation without
    // producing a usage row, and that invocation remains a fact about the skill.
    const extraction = extractClaudeSkillObservations({ isAgentFile, records, sourceSessionId });
    const parsed = parseClaudeTranscript({ isAgentFile, records, repository: null, sourceSessionId });
    const result: ClaudeFileResult = {
      declaredChildSourceSessionIds: [],
      launchEvidence: null,
      lineageIncomplete: false,
      observations: extraction.observations,
      observationsTruncated: extraction.truncated,
      oversizedLines: transcriptRead.oversizedLines,
      parsedWithoutUsage: false,
      projectRoot: null,
      recordBudgetTruncated: claudeRecordBudgetTruncated(parsed),
      rejectedMetricRecords: 0,
      rejectedObservations: rejectedLines + extraction.rejected,
      repositoryKey: null,
      repositorySourcePath: null,
      rows: [],
      sourcePaths: [],
      ...claudeUnrecognizedRecords(parsed),
    };
    if (parsed.kind !== 'facts') {
      // Only the parser's explicit empty observation retires a session, and only
      // when every line reached it: a line that failed to parse or was dropped for
      // size may be the usage. A rejected transcript (no timestamps, a reply whose
      // usage was malformed or missing, over budget) is not a "no usage" observation,
      // and its rejected usage records are still reported.
      result.parsedWithoutUsage = parsed.kind === 'empty' && rejectedLines === 0 && transcriptRead.oversizedLines === 0;
      if (parsed.kind === 'rejected') {
        result.rejectedMetricRecords = parsed.rejectedMetricRecords;
      }
      return { lines, result };
    }
    const initialFacts = parsed.facts;
    const repository = resolveRepository(initialFacts.source.sourcePath);
    result.repositoryKey = repositoryCacheKey(repository);
    result.repositorySourcePath = initialFacts.source.sourcePath;
    result.sourcePaths = [...initialFacts.source.sourcePaths];
    result.projectRoot = claudeProjectRootFor(result.sourcePaths, resolveProjectRoot);
    const facts = repository
      ? (parseClaudeSessionFacts({
          isAgentFile,
          records,
          repository,
          sourcePathRepository: resolveRepository,
          sourceSessionId,
        }) ?? initialFacts)
      : initialFacts;
    const { projection, report, source } = facts;
    result.declaredChildSourceSessionIds = [
      ...new Set(
        facts.detailFacts.interactions.flatMap((interaction) =>
          interaction.kind === 'spawn' && interaction.childSourceSessionId !== null
            ? [interaction.childSourceSessionId]
            : [],
        ),
      ),
    ];
    result.lineageIncomplete =
      facts.detailFacts.coverage.childDiscovery.status !== 'complete' ||
      facts.detailFacts.coverage.interactionAttribution.reasons.includes('interaction-budget');
    const unread = rejectedLines + transcriptRead.oversizedLines + report.omittedRecords + report.unreadableRecords;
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

/** Compose current evidence after the scan; never persist derived parents in per-file caches. */
const reconcileClaudeLineage = (
  rows: CollectorRow[],
  declaredChildren: ReadonlyMap<
    CollectorRow,
    Pick<ClaudeFileResult, 'declaredChildSourceSessionIds' | 'lineageIncomplete'>
  >,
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
  const supplements = new Map<string, string>();
  const parentKeys = new Map<string, string>();
  for (const [key, matching] of byIdentity) {
    const row = matching[0];
    if (!row || matching.length !== 1) {
      conflicts.add(key);
      continue;
    }
    const declared = declarations.get(key) ?? new Set<string>();
    const direct = row.source?.parentSourceSessionId;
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

interface ClaudeParsedFile {
  filePath: string;
  result: ClaudeFileResult;
}

const rowTokenTotal = (row: CollectorRow): number => row.tokIn + row.tokOut + row.tokCr + row.tokCw;
const rowEndTime = (row: CollectorRow): number => (row.endDate ?? row.date)?.getTime() ?? 0;

/** Negative when `left` is the more complete copy of one session; the path breaks exact ties. */
const compareClaudeCopies = (left: ClaudeParsedFile, right: ClaudeParsedFile): number => {
  const leftRow = left.result.rows[0];
  const rightRow = right.result.rows[0];
  if (!(leftRow && rightRow)) {
    return (
      Number(rightRow !== undefined) - Number(leftRow !== undefined) || left.filePath.localeCompare(right.filePath)
    );
  }
  return (
    rowTokenTotal(rightRow) - rowTokenTotal(leftRow) ||
    rowEndTime(rightRow) - rowEndTime(leftRow) ||
    left.filePath.localeCompare(right.filePath)
  );
};

/**
 * One transcript per session. A sub-agent transcript is copied under every parent that forked or
 * resumed the conversation, so the same session id can appear in two `subagents/` folders; the
 * copies are identical or one is a prefix of the other. Keeping the most complete copy (most
 * deduplicated usage, then the later last event, then the path) makes the result independent of
 * the walk order instead of letting the store keep whichever copy it saw last. A session is
 * retired only when every copy positively parsed without usage.
 */
const selectClaudeTranscripts = (
  files: readonly ClaudeParsedFile[],
): { duplicates: number; retained: ClaudeParsedFile[]; retiredSourceSessionIds: string[] } => {
  const copiesBySession = new Map<string, ClaudeParsedFile[]>();
  for (const file of files) {
    const sourceSessionId = path.basename(file.filePath, '.jsonl');
    const copies = copiesBySession.get(sourceSessionId) ?? [];
    copies.push(file);
    copiesBySession.set(sourceSessionId, copies);
  }
  const retained: ClaudeParsedFile[] = [];
  const retiredSourceSessionIds: string[] = [];
  let duplicates = 0;
  for (const [sourceSessionId, copies] of copiesBySession) {
    const [winner, ...others] = [...copies].sort(compareClaudeCopies);
    if (!winner) {
      continue;
    }
    // Launch evidence ignores the usage winner: another copy may hold a launch it lacks. A copy
    // parsed without usage made no call; any other copy without evidence leaves the capture partial.
    const evidence = winner.result.launchEvidence;
    const launchEvidence =
      evidence && others.length > 0
        ? mergeSessionLaunchEvidence(
            evidence,
            others.flatMap(({ result }) => (result.parsedWithoutUsage ? [] : [result.launchEvidence])),
          )
        : evidence;
    retained.push(launchEvidence === evidence ? winner : { ...winner, result: { ...winner.result, launchEvidence } });
    duplicates += copies.length - 1;
    if (winner.result.rows.length === 0 && copies.every((copy) => copy.result.parsedWithoutUsage)) {
      retiredSourceSessionIds.push(sourceSessionId);
    }
  }
  return { duplicates, retained, retiredSourceSessionIds: retiredSourceSessionIds.sort() };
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
  storage: LocalHistoryStorage,
  filePath: string,
  fingerprint: FileFingerprint | null,
  provider: ClaudeProvider,
  resolvers: { repository: ClaudeRepositoryResolver; projectRoot: ClaudeProjectRootResolver },
  pass: ClaudeParsePass,
): Effect.Effect<ClaudeFileResult> =>
  Effect.gen(function* () {
    const read = yield* Effect.result(
      parseClaudeFile(storage, filePath, provider, resolvers.repository, resolvers.projectRoot),
    );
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
 * The cache entry of a history file whose size and mtime are unchanged and whose origin repository
 * and checkout root, both outside that key, still resolve as cached; `null` when the file must be read.
 */
const claudeCacheHit = (
  cache: ReturnType<typeof readClaudeCache>,
  filePath: string,
  fingerprint: FileFingerprint | null,
  provider: ClaudeProvider,
  resolvers: { repository: ClaudeRepositoryResolver; projectRoot: ClaudeProjectRootResolver },
): ClaudeCacheEntry | null => {
  const cached =
    fingerprint && cache?.provider === provider ? reviveClaudeCacheEntry(cache.files[filePath], provider) : null;
  return cached &&
    fingerprint &&
    cached.size === fingerprint.size &&
    cached.mtimeMs === fingerprint.mtimeMs &&
    cached.repositoryKey === repositoryCacheKey(resolvers.repository(cached.repositorySourcePath)) &&
    cached.projectRoot === claudeProjectRootFor(cached.sourcePaths, resolvers.projectRoot)
    ? cached
    : null;
};

/**
 * The rows of a session one of whose copies this pass did not read are withheld (ADR 0095): the
 * unread copy may be the fuller one, and a shorter row would overwrite the stored one. A withheld
 * session keeps its stored row, which stays active, and is read again on a pass that sees every copy.
 * The sessions held back are counted by the cause that held them, in that cause's warning.
 */
const withholdClaudeSessions = (
  retained: readonly ClaudeParsedFile[],
  causes: ClaudeWithholding<ReadonlySet<string>>,
): { files: ClaudeParsedFile[]; withheld: ClaudeWithholding<number> } => {
  const withheld = { omitted: new Set<string>(), unreadable: new Set<string>() };
  const files = retained.map((file) => {
    const sessionId = path.basename(file.filePath, '.jsonl');
    const omitted = file.result.rows.length > 0 && causes.omitted.has(sessionId);
    const unreadable = file.result.rows.length > 0 && causes.unreadable.has(sessionId);
    if (omitted) {
      withheld.omitted.add(sessionId);
    }
    if (unreadable) {
      withheld.unreadable.add(sessionId);
    }
    return omitted || unreadable ? { ...file, result: { ...file.result, rows: [] } } : file;
  });
  return { files, withheld: { omitted: withheld.omitted.size, unreadable: withheld.unreadable.size } };
};

/** Per cause of withholding: a copy left out past the file budget, or one that failed to read. */
interface ClaudeWithholding<T> {
  omitted: T;
  unreadable: T;
}

const claudeSessionIdOf = (fileName: string): string => path.basename(fileName, '.jsonl');

/** A pass that left files out cannot tell an omitted copy from a pruned one, so it retires nothing (ADR 0095). */
const claudeRetirements = (retired: readonly string[], omittedFiles: number): readonly string[] =>
  omittedFiles > 0 ? [] : retired;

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
 * lineage; last the informational count of records of an unknown type.
 */
const claudePassWarnings = (
  totals: ClaudePassTotals,
  readFailures: readonly LocalHistoryError[],
  omitted: { files: number; budget: number },
  withheld: ClaudeWithholding<number>,
  lineageWarnings: readonly LocalHistoryWarning[],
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
    const paths = resolvePaths(storage);
    const dir = paths.claude.projectsDir;
    const fileBudget = options.maxFiles ?? HISTORY_SCAN_MAX_FILES;
    const walked = yield* withPerfSpan(
      'aiUsage.collect.claude.walkFiles',
      walkNewestFiles(storage, dir, (fileName) => fileName.endsWith('.jsonl'), claudeSessionIdOf, {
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
          const cached = claudeCacheHit(cache, filePath, fingerprint, provider, resolvers);
          let result: ClaudeFileResult;
          if (cached) {
            result = cached;
            nextFiles[filePath] = cached;
            hits++;
          } else {
            if (pass.parsed > 0) {
              yield* Effect.promise(() => scheduler.yield());
            }
            result = yield* readClaudeFileOrFailure(storage, filePath, fingerprint, provider, resolvers, pass);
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
      }),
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
      // A file result with launch evidence holds exactly one row: each retained file's evidence, once.
      launchEvidence: [...declaredChildren.values()].flatMap((result) =>
        result.launchEvidence ? [result.launchEvidence] : [],
      ),
      observations,
      retiredSourceSessionIds,
      rows: lineage.rows,
      warnings: claudePassWarnings(
        totals,
        pass.readFailures,
        { files: omittedFiles, budget: fileBudget },
        { omitted: parsedFiles.withheldOmitted, unreadable: parsedFiles.withheldUnreadable },
        lineage.warnings,
      ),
    };
  });

export const collectClaudeResult = collectClaudeResultWith({});

export const collectClaude = collectClaudeResult.pipe(Effect.map((result) => result.rows));
