import type { CanonicalInstant } from './canonical-instant';
import { isRecord } from './datasets';
import { normalizeIsoTimestamp } from './provider-status';

/**
 * The Work Journal (ADR 0120): what the harnesses wrote recently, read live from the files they
 * already keep and assembled here, purely. Nothing is stored. The reader in
 * `@ai-usage/local-machine/work-journal-sources` supplies the facts below; this module decides what
 * they mean.
 *
 * "Written N ago" is the only liveness claim: a session is in the Journal's Now group when its own
 * transcript, or one of its sub-agents' transcripts, was modified less than
 * `WORK_JOURNAL_NOW_WINDOW_MS` ago. That is not proof the session is running, and no field says so.
 */

export const WORK_JOURNAL_NOW_WINDOW_MS = 3 * 60_000;
export const WORK_JOURNAL_WINDOW_DAYS = 14;
/** Claude transcripts the Desktop registry does not know are listed only when written this recently. */
export const WORK_JOURNAL_TERMINAL_WINDOW_DAYS = 3;
/** Sub-agent directories are listed only for sessions that moved this recently. */
export const WORK_JOURNAL_SUB_AGENT_SCAN_MS = 86_400_000;
const DAY_MS = 86_400_000;

export const WORK_JOURNAL_BOUNDS = {
  maxEntries: 600,
  /** An entry id, source prefix included: the Work contracts' identifier bound. */
  maxId: 512,
  maxMessage: 512,
  /** A resume command line, its quoted directory included. */
  maxCommand: 4096,
  maxDirectory: 2048,
  maxProject: 256,
  maxPullRequests: 64,
  maxSkipReasons: 8,
  maxSubAgents: 32,
  maxText: 512,
  maxTitle: 256,
  maxUrl: 2048,
} as const;

/**
 * A heuristic: a first prompt that opens like a delegation brief ("You are …", or a markdown H1 as
 * its first line) is a worker another session launched. Ordinary operator prompts ("Read …",
 * "Task: …", "Context: …") are not matched, so a real session is never hidden from Now.
 */
const WORKER_BRIEF = /^(?:You are |# )/u;
/** A registry time this far past the read is clock skew, not a time the app could have written. */
const REGISTRY_CLOCK_SKEW_MS = 60_000;
const FIRST_PROMPT_TITLE_LENGTH = 90;
const ELLIPSIS = '…';
const SYSTEM_REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/gu;
const WHITESPACE_RUN = /\s+/gu;
const PATH_SEPARATOR = /[\\/]+/u;
const TRAILING_SEPARATORS = /[\\/]+$/u;
const CLAUDE_WORKTREE_SEGMENT = '/.claude/worktrees/';

export const WORK_JOURNAL_SOURCE_KEYS = ['claude-desktop', 'claude-terminal', 'codex', 'opencode'] as const;
export type WorkJournalSourceKey = (typeof WORK_JOURNAL_SOURCE_KEYS)[number];

export const WORK_JOURNAL_SOURCE_LABELS: Readonly<Record<WorkJournalSourceKey, string>> = {
  'claude-desktop': 'Claude Desktop',
  'claude-terminal': 'Claude terminal',
  codex: 'Codex',
  opencode: 'OpenCode',
};

export const WORK_JOURNAL_SKIP_REASONS = [
  'duplicate-session',
  'invalid-json',
  'malformed-transcript-lines',
  'not-regular-file',
  'oversized',
  'rejected-format',
  'truncated',
  'unreadable',
] as const;
export type WorkJournalSkipReason = (typeof WORK_JOURNAL_SKIP_REASONS)[number];

export const WORK_JOURNAL_LAST_WRITE_SOURCES = [
  'transcript',
  'sub-agent transcript',
  'last turn',
  'app registry',
] as const;
export type WorkJournalLastWriteSource = (typeof WORK_JOURNAL_LAST_WRITE_SOURCES)[number];

// ---------------------------------------------------------------------------------------------
// Facts: what the reader found on disk, as epoch milliseconds and narrowed fields
// ---------------------------------------------------------------------------------------------

export interface WorkJournalSubAgentFact {
  readonly agentType: string | null;
  readonly description: string | null;
  readonly writtenAt: number;
}

export interface WorkJournalTranscriptFact {
  /** The latest write among the sub-agents written inside the Now window, when there is one. */
  readonly latestSubAgentWrittenAt: number | null;
  /** Sub-agents whose transcript was written inside the Now window, with their metadata. */
  readonly recentSubAgents: readonly WorkJournalSubAgentFact[];
  /** The transcript's last write: see {@link workJournalTranscriptWrittenAt}. */
  readonly writtenAt: number;
}

export interface WorkJournalPullRequestFact {
  readonly number: number;
  readonly state: string;
  readonly url: string | null;
}

export interface WorkJournalDesktopFact {
  readonly archived: boolean;
  /** The CLI session to resume: the one whose transcript is the newest, else the registry's latest. */
  readonly cliSessionId: string | null;
  readonly commonDir: string | null;
  readonly cwd: string;
  readonly desktopSessionId: string;
  readonly lastTurnAt: number | null;
  readonly needsAction: string | null;
  readonly pullRequests: readonly WorkJournalPullRequestFact[];
  /** The registry's own `lastActivityAt`: rewritten in batches by the app, so it dates a session last. */
  readonly registryActivityAt: number | null;
  readonly statusDetail: string | null;
  readonly title: string;
  readonly transcript: WorkJournalTranscriptFact | null;
}

export interface WorkJournalTerminalFact {
  readonly cliSessionId: string;
  readonly customTitle: string | null;
  readonly cwd: string | null;
  readonly firstPrompt: string | null;
  readonly transcript: WorkJournalTranscriptFact;
}

export interface WorkJournalSkip {
  readonly count: number;
  readonly reason: WorkJournalSkipReason;
}

/** One source's read: what it found and what it could not read, or why it was not read at all. */
export type WorkJournalSourceRead<Fact> =
  | { readonly facts: readonly Fact[]; readonly outcome: 'read'; readonly skipped: readonly WorkJournalSkip[] }
  | { readonly message: string; readonly outcome: 'failed' }
  | { readonly message: string; readonly outcome: 'not-read' };

export interface WorkJournalSourceReads {
  readonly claudeDesktop: WorkJournalSourceRead<WorkJournalDesktopFact>;
  readonly claudeTerminal: WorkJournalSourceRead<WorkJournalTerminalFact>;
  readonly codex: WorkJournalSourceRead<never>;
  readonly opencode: WorkJournalSourceRead<never>;
}

// ---------------------------------------------------------------------------------------------
// The Journal: the dataset the page renders
// ---------------------------------------------------------------------------------------------

export type WorkJournalStatus =
  | { readonly kind: 'your-move'; readonly text: string }
  | { readonly kind: 'detail'; readonly text: string };

export interface WorkJournalPullRequestLink {
  readonly number: number;
  readonly url: string | null;
}

export interface WorkJournalPullRequestSummary {
  readonly merged: readonly WorkJournalPullRequestLink[];
  readonly open: readonly WorkJournalPullRequestLink[];
  readonly other: number;
}

/** How to take a session up again in a terminal. Nothing is executed: the page only offers the text. */
export interface WorkJournalResume {
  /** The CLI session the command resumes; the session card is read by it. */
  readonly cliSessionId: string;
  /** One shell line: enter the directory when it is known, then resume the CLI session. */
  readonly command: string;
  readonly directory: string | null;
}

export interface WorkJournalSubAgent {
  readonly agentType: string | null;
  readonly description: string;
  readonly writtenAt: CanonicalInstant;
}

export interface WorkJournalEntry {
  readonly harness: 'claude';
  readonly id: string;
  readonly lastWriteAt: CanonicalInstant;
  readonly lastWriteSource: WorkJournalLastWriteSource;
  /** The project's name (the git root's directory name), `null` when the session names no directory. */
  readonly project: string | null;
  readonly pullRequests: WorkJournalPullRequestSummary;
  /** `null` when the session's CLI session is unknown or is not a plain identifier. */
  readonly resume: WorkJournalResume | null;
  readonly status: WorkJournalStatus | null;
  /** Sub-agents written inside the Now window, newest first. */
  readonly subAgents: readonly WorkJournalSubAgent[];
  readonly surface: 'desktop' | 'terminal';
  readonly title: string;
  /** A transcript of this session or of one of its sub-agents was written inside the Now window. */
  readonly writtenNow: boolean;
}

export type WorkJournalSource =
  | {
      readonly key: WorkJournalSourceKey;
      readonly label: string;
      /** Files this source read and understood, before the window and archive rules. */
      readonly filesRead: number;
      readonly outcome: 'read';
      /** Sessions this source contributed inside its window, workers included. */
      readonly sessions: number;
      readonly skipped: readonly WorkJournalSkip[];
      /** The window this source's sessions are kept for, in days. */
      readonly windowDays: number;
    }
  | {
      readonly key: WorkJournalSourceKey;
      readonly label: string;
      readonly message: string;
      readonly outcome: 'failed' | 'not-read';
    };

export interface WorkJournal {
  /** The operator's sessions, newest write first. */
  readonly entries: readonly WorkJournalEntry[];
  readonly generatedAt: CanonicalInstant;
  readonly nowWindowSeconds: number;
  /** Entries beyond the bound, newest kept. */
  readonly omittedEntries: number;
  readonly sources: readonly WorkJournalSource[];
  readonly windowDays: number;
  /** Sessions another session launched, newest write first. */
  readonly workers: readonly WorkJournalEntry[];
}

// ---------------------------------------------------------------------------------------------
// Pure derivations
// ---------------------------------------------------------------------------------------------

const clamp = (value: string, maximum: number): string =>
  value.length <= maximum ? value : `${value.slice(0, maximum - ELLIPSIS.length)}${ELLIPSIS}`;

/**
 * One fact that cannot become a valid entry (a time outside the Date range, an id beyond the
 * contract's bound). `assembleWorkJournal` catches it, leaves the fact out and counts it as a skip
 * of its source; no other error is caught.
 */
class UnusableWorkJournalFact extends Error {}

const instantOf = (epochMs: number): CanonicalInstant => {
  const instant = normalizeIsoTimestamp(epochMs);
  if (instant === null) {
    throw new UnusableWorkJournalFact(`Work Journal time ${epochMs} is not a valid instant.`);
  }
  return instant;
};

const entryId = (prefix: string, id: string): string => {
  const value = `${prefix}:${id}`;
  if (value.length > WORK_JOURNAL_BOUNDS.maxId) {
    throw new UnusableWorkJournalFact('A Work Journal session id exceeds the identifier bound.');
  }
  return value;
};

/**
 * A time the registry declared, kept only when it is a valid instant and not later than the read
 * plus a small clock-skew allowance; otherwise the field is treated as absent.
 */
export const workJournalRegistryTime = (value: number | null, now: number): number | null => {
  if (value === null || normalizeIsoTimestamp(value) === null || value > now + REGISTRY_CLOCK_SKEW_MS) {
    return null;
  }
  return value;
};

const lastSegment = (value: string): string | null => {
  const segments = value.replace(TRAILING_SEPARATORS, '').split(PATH_SEPARATOR);
  const name = segments.at(-1) ?? '';
  return name === '' ? null : name;
};

const parentOf = (value: string): string => {
  const trimmed = value.replace(TRAILING_SEPARATORS, '');
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return cut <= 0 ? '' : trimmed.slice(0, cut);
};

/**
 * The project a session belongs to: the directory name of its git root. The root is the parent of
 * the git common directory when the registry names one, else the path before Claude's own
 * `/.claude/worktrees/` segment, else the working directory itself.
 */
export const workJournalProjectName = (cwd: string, commonDir: string | null): string | null => {
  if (commonDir !== null && commonDir.trim() !== '') {
    const root = lastSegment(parentOf(commonDir));
    if (root !== null) {
      return clamp(root, WORK_JOURNAL_BOUNDS.maxProject);
    }
  }
  const marker = cwd.indexOf(CLAUDE_WORKTREE_SEGMENT);
  const root = lastSegment(marker === -1 ? cwd : cwd.slice(0, marker));
  return root === null ? null : clamp(root, WORK_JOURNAL_BOUNDS.maxProject);
};

/** A session another session launched: its first prompt reads as a brief, and nobody titled it. */
export const isWorkJournalWorker = (customTitle: string | null, firstPrompt: string | null): boolean =>
  customTitle === null && firstPrompt !== null && WORKER_BRIEF.test(firstPrompt);

const pullRequestLink = (pullRequest: WorkJournalPullRequestFact): WorkJournalPullRequestLink => {
  const url = pullRequest.url?.startsWith('https://') ? pullRequest.url : null;
  return { number: pullRequest.number, url: url === null ? null : clamp(url, WORK_JOURNAL_BOUNDS.maxUrl) };
};

/** Open and merged pull requests one by one, each with its link when it is an https one; the rest as a count. */
export const summarizeWorkJournalPullRequests = (
  pullRequests: readonly WorkJournalPullRequestFact[],
): WorkJournalPullRequestSummary => {
  const open: WorkJournalPullRequestLink[] = [];
  const merged: WorkJournalPullRequestLink[] = [];
  let other = 0;
  for (const pullRequest of pullRequests.slice(0, WORK_JOURNAL_BOUNDS.maxPullRequests)) {
    const state = pullRequest.state.toUpperCase();
    if (state === 'OPEN') {
      open.push(pullRequestLink(pullRequest));
    } else if (state === 'MERGED') {
      merged.push(pullRequestLink(pullRequest));
    } else {
      other++;
    }
  }
  return { merged, open, other };
};

/**
 * A CLI session id that needs no quoting: anything else is not turned into a command, and is not
 * an id the session card can be read by.
 */
export const WORK_JOURNAL_CLI_SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const shellQuote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;
/**
 * A backslash is an escape inside fish's single quotes and not inside a POSIX shell's, and a control
 * character does not survive a paste: a directory holding either is not turned into a `cd`.
 */
const UNQUOTABLE_DIRECTORY = /[\\\p{Cc}]/u;
const quotableDirectory = (directory: string | null): directory is string =>
  directory !== null &&
  directory.trim() !== '' &&
  directory.length <= WORK_JOURNAL_BOUNDS.maxDirectory &&
  !UNQUOTABLE_DIRECTORY.test(directory);

/**
 * The line that takes a Claude session up again: `claude --resume <id>`, after entering the session's
 * directory when it is known, short enough, and reads the same quoted in a POSIX shell and in fish.
 * The directory is used as it was recorded. `null` when there is no plain session id.
 */
export const workJournalResume = (cliSessionId: string | null, directory: string | null): WorkJournalResume | null => {
  if (cliSessionId === null || !WORK_JOURNAL_CLI_SESSION_ID_PATTERN.test(cliSessionId)) {
    return null;
  }
  const resume = `claude --resume ${cliSessionId}`;
  if (!quotableDirectory(directory)) {
    return { cliSessionId, command: resume, directory: null };
  }
  const command = `cd ${shellQuote(directory)} && ${resume}`;
  if (command.length > WORK_JOURNAL_BOUNDS.maxCommand) {
    return { cliSessionId, command: resume, directory: null };
  }
  return { cliSessionId, command, directory };
};

/** What the session asks of the operator, else what it last said it did; `null` when it declared nothing. */
export const workJournalStatus = (needsAction: string | null, detail: string | null): WorkJournalStatus | null => {
  const action = needsAction?.trim() ?? '';
  if (action !== '') {
    return { kind: 'your-move', text: clamp(action, WORK_JOURNAL_BOUNDS.maxText) };
  }
  const said = detail?.trim() ?? '';
  if (said !== '') {
    return { kind: 'detail', text: clamp(said, WORK_JOURNAL_BOUNDS.maxText) };
  }
  return null;
};

export interface WorkJournalLastWrite {
  readonly at: number;
  /** Whether a file write (not the registry, not a turn edge) dates it. */
  readonly fromFile: boolean;
  readonly source: WorkJournalLastWriteSource;
}

/**
 * When the session was last written: the latest of its transcript and its sub-agents' transcripts.
 * The registry's last turn edge dates a session without a transcript; its `lastActivityAt`, which the
 * app rewrites in batches, dates one whose transcript and last turn are both unknown.
 */
export const workJournalLastWrite = (
  transcript: WorkJournalTranscriptFact | null,
  lastTurnAt: number | null,
  registryActivityAt: number | null,
): WorkJournalLastWrite | null => {
  if (transcript !== null) {
    const subAgentAt = transcript.latestSubAgentWrittenAt ?? Number.NEGATIVE_INFINITY;
    if (subAgentAt > transcript.writtenAt) {
      return { at: subAgentAt, fromFile: true, source: 'sub-agent transcript' };
    }
    return { at: transcript.writtenAt, fromFile: true, source: 'transcript' };
  }
  if (lastTurnAt !== null) {
    return { at: lastTurnAt, fromFile: false, source: 'last turn' };
  }
  if (registryActivityAt !== null) {
    return { at: registryActivityAt, fromFile: false, source: 'app registry' };
  }
  return null;
};

/** Written inside the Now window: strictly less than three minutes before `now`, and by a file. */
export const isWrittenNow = (lastWrite: WorkJournalLastWrite, now: number): boolean =>
  lastWrite.fromFile && now - lastWrite.at < WORK_JOURNAL_NOW_WINDOW_MS;

const recentSubAgents = (transcript: WorkJournalTranscriptFact | null, now: number): WorkJournalSubAgent[] =>
  (transcript?.recentSubAgents ?? [])
    .filter((agent) => now - agent.writtenAt < WORK_JOURNAL_NOW_WINDOW_MS)
    .sort((left, right) => right.writtenAt - left.writtenAt)
    .slice(0, WORK_JOURNAL_BOUNDS.maxSubAgents)
    .map((agent) => ({
      agentType: agent.agentType === null ? null : clamp(agent.agentType, WORK_JOURNAL_BOUNDS.maxTitle),
      description: clamp(agent.description ?? 'sub-agent', WORK_JOURNAL_BOUNDS.maxTitle),
      writtenAt: instantOf(agent.writtenAt),
    }));

interface Candidate {
  readonly entry: WorkJournalEntry;
  readonly worker: boolean;
}

const desktopLastWrite = (fact: WorkJournalDesktopFact, now: number): WorkJournalLastWrite | null =>
  workJournalLastWrite(
    fact.transcript,
    workJournalRegistryTime(fact.lastTurnAt, now),
    workJournalRegistryTime(fact.registryActivityAt, now),
  );

const desktopCandidate = (fact: WorkJournalDesktopFact, now: number): Candidate | null => {
  if (fact.archived) {
    return null;
  }
  const lastWrite = desktopLastWrite(fact, now);
  if (lastWrite === null) {
    throw new UnusableWorkJournalFact('A Claude Desktop session carries no usable time.');
  }
  if (now - lastWrite.at > WORK_JOURNAL_WINDOW_DAYS * DAY_MS) {
    return null;
  }
  const title = fact.title.trim() === '' ? '(untitled)' : fact.title;
  return {
    entry: {
      harness: 'claude',
      id: entryId('claude-desktop', fact.desktopSessionId),
      lastWriteAt: instantOf(lastWrite.at),
      lastWriteSource: lastWrite.source,
      project: workJournalProjectName(fact.cwd, fact.commonDir),
      pullRequests: summarizeWorkJournalPullRequests(fact.pullRequests),
      resume: workJournalResume(fact.cliSessionId, fact.cwd),
      status: workJournalStatus(fact.needsAction, fact.statusDetail),
      subAgents: recentSubAgents(fact.transcript, now),
      surface: 'desktop',
      title: clamp(title, WORK_JOURNAL_BOUNDS.maxTitle),
      writtenNow: isWrittenNow(lastWrite, now),
    },
    worker: false,
  };
};

const terminalTitle = (fact: WorkJournalTerminalFact): string => {
  if (fact.customTitle !== null && fact.customTitle.trim() !== '') {
    return fact.customTitle;
  }
  if (fact.firstPrompt !== null) {
    return fact.firstPrompt;
  }
  return `claude ${fact.cliSessionId.slice(0, 8)}`;
};

const terminalCandidate = (fact: WorkJournalTerminalFact, now: number): Candidate | null => {
  const lastWrite = workJournalLastWrite(fact.transcript, null, null);
  if (lastWrite === null || now - lastWrite.at > WORK_JOURNAL_TERMINAL_WINDOW_DAYS * DAY_MS) {
    return null;
  }
  return {
    entry: {
      harness: 'claude',
      id: entryId('claude-terminal', fact.cliSessionId),
      lastWriteAt: instantOf(lastWrite.at),
      lastWriteSource: lastWrite.source,
      project: fact.cwd === null ? null : workJournalProjectName(fact.cwd, null),
      pullRequests: { merged: [], open: [], other: 0 },
      resume: workJournalResume(fact.cliSessionId, fact.cwd),
      status: null,
      subAgents: recentSubAgents(fact.transcript, now),
      surface: 'terminal',
      title: clamp(terminalTitle(fact), WORK_JOURNAL_BOUNDS.maxTitle),
      writtenNow: isWrittenNow(lastWrite, now),
    },
    worker: isWorkJournalWorker(fact.customTitle, fact.firstPrompt),
  };
};

const newestFirst = (left: WorkJournalEntry, right: WorkJournalEntry): number => {
  if (left.lastWriteAt !== right.lastWriteAt) {
    return left.lastWriteAt < right.lastWriteAt ? 1 : -1;
  }
  return left.id.localeCompare(right.id, 'en');
};

interface SourceCandidates {
  readonly candidates: readonly Candidate[];
  /** Facts the source read, before the window and archive rules. */
  readonly filesRead: number;
  /** Facts left out by the assembly itself, by reason. */
  readonly skipped: ReadonlyMap<WorkJournalSkipReason, number>;
}

const NO_CANDIDATES: SourceCandidates = { candidates: [], filesRead: 0, skipped: new Map() };

const mergedSkips = (
  reader: readonly WorkJournalSkip[],
  assembly: ReadonlyMap<WorkJournalSkipReason, number>,
): WorkJournalSkip[] => {
  const counts = new Map<WorkJournalSkipReason, number>();
  for (const { count, reason } of reader) {
    counts.set(reason, (counts.get(reason) ?? 0) + count);
  }
  for (const [reason, count] of assembly) {
    counts.set(reason, (counts.get(reason) ?? 0) + count);
  }
  return [...counts]
    .filter(([, count]) => count > 0)
    .map(([reason, count]) => ({ count, reason }))
    .slice(0, WORK_JOURNAL_BOUNDS.maxSkipReasons);
};

const sourceOf = <Fact>(
  key: WorkJournalSourceKey,
  read: WorkJournalSourceRead<Fact>,
  assembled: SourceCandidates,
  windowDays: number,
): WorkJournalSource => {
  const label = WORK_JOURNAL_SOURCE_LABELS[key];
  if (read.outcome === 'read') {
    return {
      filesRead: assembled.filesRead,
      key,
      label,
      outcome: 'read',
      sessions: assembled.candidates.length,
      skipped: mergedSkips(read.skipped, assembled.skipped),
      windowDays,
    };
  }
  return { key, label, message: clamp(read.message, WORK_JOURNAL_BOUNDS.maxMessage), outcome: read.outcome };
};

const candidatesOf = <Fact>(
  facts: readonly Fact[],
  toCandidate: (fact: Fact) => Candidate | null,
  skipped: Map<WorkJournalSkipReason, number>,
): Candidate[] =>
  facts.flatMap((fact) => {
    try {
      const candidate = toCandidate(fact);
      return candidate === null ? [] : [candidate];
    } catch (error) {
      if (!(error instanceof UnusableWorkJournalFact)) {
        throw error;
      }
      skipped.set('rejected-format', (skipped.get('rejected-format') ?? 0) + 1);
      return [];
    }
  });

/** The order desktop copies of one session are ranked in: the latest usable write wins. */
const desktopWrittenAt = (fact: WorkJournalDesktopFact, now: number): number =>
  desktopLastWrite(fact, now)?.at ?? Number.NEGATIVE_INFINITY;

/**
 * One fact per Desktop session id: registry files of different account or organization
 * directories can carry the same session. The most recently written copy is kept.
 */
const distinctDesktopFacts = (
  facts: readonly WorkJournalDesktopFact[],
  now: number,
  skipped: Map<WorkJournalSkipReason, number>,
): WorkJournalDesktopFact[] => {
  const kept = new Map<string, WorkJournalDesktopFact>();
  for (const fact of facts) {
    const previous = kept.get(fact.desktopSessionId);
    if (previous !== undefined) {
      skipped.set('duplicate-session', (skipped.get('duplicate-session') ?? 0) + 1);
      if (desktopWrittenAt(previous, now) >= desktopWrittenAt(fact, now)) {
        continue;
      }
    }
    kept.set(fact.desktopSessionId, fact);
  }
  return [...kept.values()];
};

const desktopCandidates = (read: WorkJournalSourceRead<WorkJournalDesktopFact>, now: number): SourceCandidates => {
  if (read.outcome !== 'read') {
    return NO_CANDIDATES;
  }
  const skipped = new Map<WorkJournalSkipReason, number>();
  const facts = distinctDesktopFacts(read.facts, now, skipped);
  const candidates = candidatesOf(facts, (fact) => desktopCandidate(fact, now), skipped);
  return { candidates, filesRead: read.facts.length, skipped };
};

const terminalCandidates = (read: WorkJournalSourceRead<WorkJournalTerminalFact>, now: number): SourceCandidates => {
  if (read.outcome !== 'read') {
    return NO_CANDIDATES;
  }
  const skipped = new Map<WorkJournalSkipReason, number>();
  const candidates = candidatesOf(read.facts, (fact) => terminalCandidate(fact, now), skipped);
  return { candidates, filesRead: read.facts.length, skipped };
};

/**
 * Assembles the Journal from one live read of every source. A failed source costs only its own
 * sessions, and a fact that cannot become a valid entry costs only itself: it is counted as a skip.
 */
export const assembleWorkJournal = (reads: WorkJournalSourceReads, now: number): WorkJournal => {
  const desktop = desktopCandidates(reads.claudeDesktop, now);
  const terminal = terminalCandidates(reads.claudeTerminal, now);
  const all = [...desktop.candidates, ...terminal.candidates];
  const entries = all.flatMap((candidate) => (candidate.worker ? [] : [candidate.entry])).sort(newestFirst);
  const workers = all.flatMap((candidate) => (candidate.worker ? [candidate.entry] : [])).sort(newestFirst);
  const { maxEntries } = WORK_JOURNAL_BOUNDS;
  const keptWorkers = workers.slice(0, Math.max(0, maxEntries - Math.min(entries.length, maxEntries)));
  const keptEntries = entries.slice(0, maxEntries);
  return {
    entries: keptEntries,
    generatedAt: instantOf(now),
    nowWindowSeconds: WORK_JOURNAL_NOW_WINDOW_MS / 1000,
    omittedEntries: entries.length - keptEntries.length + workers.length - keptWorkers.length,
    sources: [
      sourceOf('claude-desktop', reads.claudeDesktop, desktop, WORK_JOURNAL_WINDOW_DAYS),
      sourceOf('claude-terminal', reads.claudeTerminal, terminal, WORK_JOURNAL_TERMINAL_WINDOW_DAYS),
      sourceOf('codex', reads.codex, NO_CANDIDATES, WORK_JOURNAL_WINDOW_DAYS),
      sourceOf('opencode', reads.opencode, NO_CANDIDATES, WORK_JOURNAL_WINDOW_DAYS),
    ],
    windowDays: WORK_JOURNAL_WINDOW_DAYS,
    workers: keptWorkers,
  };
};

/** Every source left unread for one reason (the isolated demo reads no local history). */
export const unreadWorkJournalSources = (message: string): WorkJournalSourceReads => ({
  claudeDesktop: { message, outcome: 'not-read' },
  claudeTerminal: { message, outcome: 'not-read' },
  codex: { message, outcome: 'not-read' },
  opencode: { message, outcome: 'not-read' },
});

// ---------------------------------------------------------------------------------------------
// Narrowing of the raw harness files the reader opens
// ---------------------------------------------------------------------------------------------

const optionalString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value : null;

/** A time the registry wrote, as epoch milliseconds, only when it is a valid instant. */
const optionalEpoch = (value: unknown): number | null => {
  if (typeof value !== 'number' && typeof value !== 'string') {
    return null;
  }
  const instant = normalizeIsoTimestamp(value);
  return instant === null ? null : Date.parse(instant);
};

const optionalIdentifier = (value: unknown): string | null => {
  const text = optionalString(value);
  return text === null || text.length > WORK_JOURNAL_BOUNDS.maxId ? null : text;
};

/**
 * The CLI sessions a registry file names, read from the raw JSON alone. A file whose JSON parsed but
 * whose format the normalizer rejects still claims its transcripts, so they are not shown again as
 * terminal sessions.
 */
export const workJournalRegistryCliSessionIds = (raw: unknown): string[] => {
  if (!isRecord(raw)) {
    return [];
  }
  return [optionalIdentifier(raw.cliSessionId), optionalIdentifier(raw.lastAssistantCliSessionId)].flatMap((id) =>
    id === null ? [] : [id],
  );
};

/**
 * The registry fields the stored Work observation does not carry and the Journal needs: the newer
 * CLI session a resumed Desktop session writes to, the last turn edge, and the git common directory.
 */
export interface WorkJournalDesktopLiveness {
  readonly commonDir: string | null;
  readonly lastAssistantCliSessionId: string | null;
  readonly lastTurnAt: number | null;
}

export const workJournalDesktopLiveness = (raw: unknown): WorkJournalDesktopLiveness => {
  if (!isRecord(raw)) {
    return { commonDir: null, lastAssistantCliSessionId: null, lastTurnAt: null };
  }
  const anchors = Array.isArray(raw.gitAnchors) ? raw.gitAnchors : [];
  const firstAnchor: unknown = anchors[0];
  return {
    commonDir: isRecord(firstAnchor) ? optionalString(firstAnchor.commonDir) : null,
    lastAssistantCliSessionId: optionalString(raw.lastAssistantCliSessionId),
    lastTurnAt: optionalEpoch(raw.lastTurnEdgeAt),
  };
};

/** `agent-*.meta.json`: what the launching session called the sub-agent. */
export const workJournalSubAgentMeta = (
  raw: unknown,
): { readonly agentType: string | null; readonly description: string | null } => {
  if (!isRecord(raw)) {
    return { agentType: null, description: null };
  }
  return { agentType: optionalString(raw.agentType), description: optionalString(raw.description) };
};

/** `custom-title.json` beside a transcript: the title the operator gave the session. */
export const workJournalCustomTitle = (raw: unknown): string | null =>
  isRecord(raw) ? optionalString(raw.customTitle) : null;

const promptText = (content: unknown): string => {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return '';
  }
  return content
    .flatMap((block: unknown) =>
      isRecord(block) && block.type === 'text' && typeof block.text === 'string' ? [block.text] : [],
    )
    .join(' ');
};

const humanPrompt = (record: Record<string, unknown>): string | null => {
  if (record.type !== 'user' || record.isSidechain === true || record.isMeta === true) {
    return null;
  }
  const message = record.message;
  const text = promptText(isRecord(message) ? message.content : undefined)
    .replace(SYSTEM_REMINDER, '')
    .trim();
  if (text === '' || text.startsWith('<')) {
    return null;
  }
  return clamp(text.replace(WHITESPACE_RUN, ' '), FIRST_PROMPT_TITLE_LENGTH);
};

export interface WorkJournalTranscriptHead {
  readonly cwd: string | null;
  readonly firstPrompt: string | null;
  /** Lines that were not JSON objects; the partial last line of a cut head is not counted. */
  readonly malformedLines: number;
}

const parseLine = (line: string): unknown => {
  try {
    return JSON.parse(line);
  } catch {
    // Counted by the caller as a malformed line, never dropped silently.
    return undefined;
  }
};

/**
 * The time of the last dated record in a bounded tail of a transcript. When the tail was cut
 * (`complete` false) its first line is partial and is not read; a last line still being written
 * does not parse and is passed over.
 */
export const workJournalLastRecordAt = (text: string, complete: boolean): number | null => {
  const lines = text.split('\n');
  if (!complete) {
    lines.shift();
  }
  for (let index = lines.length - 1; index >= 0; index--) {
    const record = parseLine(lines[index] ?? '');
    if (!isRecord(record)) {
      continue;
    }
    const at = optionalEpoch(record.timestamp);
    if (at !== null) {
      return at;
    }
  }
  return null;
};

/**
 * When a transcript was last written. Modification times are rewritten for many transcripts at
 * once on a real machine, so the file's time alone does not date a session: the last dated record
 * does, unless it is missing or later than the file's own time, and then the file's time stands.
 */
export const workJournalTranscriptWrittenAt = (modifiedAt: number, lastRecordAt: number | null): number => {
  if (lastRecordAt === null || lastRecordAt > modifiedAt + REGISTRY_CLOCK_SKEW_MS) {
    return modifiedAt;
  }
  return lastRecordAt;
};

/**
 * The first working directory and the first human prompt of a transcript, from a bounded head of
 * it. When the head was cut (`complete` false), its last line may be partial and is not read.
 */
export const workJournalTranscriptHead = (text: string, complete: boolean): WorkJournalTranscriptHead => {
  const lines = text.split('\n');
  if (!complete) {
    lines.pop();
  }
  let cwd: string | null = null;
  let malformedLines = 0;
  for (const line of lines) {
    if (line.trim() === '') {
      continue;
    }
    const record = parseLine(line);
    if (!isRecord(record)) {
      malformedLines++;
      continue;
    }
    cwd ??= optionalString(record.cwd);
    const prompt = humanPrompt(record);
    if (prompt !== null) {
      return { cwd, firstPrompt: prompt, malformedLines };
    }
  }
  return { cwd, firstPrompt: null, malformedLines };
};
