// biome-ignore-all lint/style/noExcessiveLinesPerFile: legacy, plan 127
import { isRecord } from '@ai-usage/report-core/datasets';
import { approxCost, priceFor } from '@ai-usage/report-core/pricing';
import {
  completeCoverage,
  type SessionDetail,
  type SessionDetailChildLink,
  type SessionDetailCoverage,
  type SessionDetailCoverageFact,
  type SessionDetailCoverageReason,
  type SessionDetailInteraction,
  type SessionDetailInterval,
  type SessionDetailPhase,
  type SessionDetailPrompt,
  type SessionDetailTokenCounts,
  type SessionDetailTurn,
  type SessionProjectionFacts,
} from '@ai-usage/report-core/session-detail';
import {
  compactSessionVcsBranchObservations,
  normalizeSessionVcsPullRequests,
  parseSessionVcsContext,
  type SessionVcsContext,
  type SessionVcsPullRequest,
  type SessionVcsRepository,
  sessionVcsRepositoryAliasKey,
} from '@ai-usage/report-core/session-vcs';
import {
  MAX_SKILL_OBSERVATIONS_PER_SESSION,
  parseSkillObservation,
  type SkillObservation,
  type SkillObservationExtraction,
} from '@ai-usage/report-core/skill-observation';
import type { UsageModelSegment, UsageRowSource } from '@ai-usage/report-core/types';
import { claudeReplayedPrefixLength } from './claude-replayed-records';
import { addNonNegativeSafeIntegers, parseOptionalNonNegativeSafeInteger } from './metric-validation';
import { dominant, usablePrompt } from './text';

/**
 * Records the reader parses from one transcript. A longer transcript is read up to this many
 * records and its session is a lower bound (ADR 0095); exported so a collector can tell a budget
 * cut from a positive parse.
 */
export const MAX_CLAUDE_RECORDS = 100_000;
/**
 * Claude Code writes an assistant record with this model when it answers locally instead of
 * calling the API (spend or session limits, OAuth refresh failures). It carries zero usage and is
 * not a model attribution.
 */
export const CLAUDE_SYNTHETIC_MODEL = '<synthetic>';
/** Distinct working folders retained per session; a session rarely visits more than a dozen. */
export const MAX_CLAUDE_SOURCE_PATHS = 64;
// Prompt identities group activity into rounds, so they share the turn budget.
// Bodies are bounded separately: past the total byte budget an identity is
// kept with an empty body and the omission is reported through coverage.
const MAX_CLAUDE_PROMPTS = 1024;
const MAX_CLAUDE_PROMPT_BYTES = 32 * 1024;
const MAX_CLAUDE_PROMPT_TOTAL_BYTES = 1024 * 1024;
const MAX_CLAUDE_TURNS = 1024;
const MAX_CLAUDE_CHILDREN = 512;
const MAX_CLAUDE_CODEX_LAUNCHES = 32;
const MAX_CLAUDE_INTERACTIONS = 2048;
const CLAUDE_SPAWN_TOOL_NAMES = new Set(['Agent', 'Task', 'Workflow']);
const CLAUDE_MESSAGE_TOOL_NAME = 'SendMessage';
const CLAUDE_AGENT_SESSION_PREFIX = 'agent-';
const MAX_CLAUDE_LINK_LABEL_LENGTH = 256;
// Nested conflicting records are resolved recursively; past this depth the
// activity stays unattributed rather than risking the call stack.
const MAX_CLAUDE_CONFLICT_DEPTH = 64;
/**
 * Every top-level record `type` this reader knows. A record of another declared type is counted
 * and named (`unrecognizedRecords`, `unrecognizedTypes`) so a Claude Code format change shows up
 * instead of passing silently; it changes no classification.
 */
const CLAUDE_KNOWN_RECORD_TYPES: ReadonlySet<string> = new Set([
  // Consulted by this parser.
  'user',
  'assistant',
  'system',
  'ai-title',
  'pr-link',
  // Housekeeping it deliberately ignores, named in its doc comments and tests.
  'mode',
  'last-prompt',
  'bridge-session',
  'permission-mode',
  // Further types a census of real transcripts found (2026-12-05); never consulted.
  'agent-name',
  'api-request',
  'api-request-blob',
  'api-request-shape',
  'artifact-autoreact-ledger',
  'artifact-comment-monitor',
  'atis-latch',
  'attachment',
  'cost-state',
  'custom-title',
  'data-flow-incomplete',
  'data-flow-records',
  'denial-counts',
  'derived-from',
  'failed',
  'file-history-delta',
  'file-history-snapshot',
  'fork-context-ref',
  'frame-link',
  'launched',
  'queue-operation',
  'relocated',
  'result',
  'session-owner',
  'started',
  'tools-used',
  'worktree-state',
]);
/** Distinct unrecognized type names kept per transcript and per collection pass. */
export const MAX_UNRECOGNIZED_CLAUDE_TYPES = 8;
const MAX_UNRECOGNIZED_CLAUDE_TYPE_LENGTH = 64;
const unrecognizedTypeCharacters = /[^a-zA-Z0-9._-]/g;

/**
 * The collector names an agent transcript by its file stem, `agent-<id>`, so
 * that is the child session identity a link must carry to join the report row.
 * Tool results and sidecar file names carry the bare id.
 */
export const claudeChildSessionId = (agentId: string): string =>
  agentId.startsWith(CLAUDE_AGENT_SESSION_PREFIX) ? agentId : `${CLAUDE_AGENT_SESSION_PREFIX}${agentId}`;

/** The shape Claude Code gives every agent id; any other message recipient is a name (`main`, a teammate). */
const CLAUDE_AGENT_ID = /^(?:agent-)?[0-9a-f]{17}$/;

const boundedLabel = (value: string | null): string | null => {
  if (value === null) {
    return null;
  }
  return value.length > MAX_CLAUDE_LINK_LABEL_LENGTH ? value.slice(0, MAX_CLAUDE_LINK_LABEL_LENGTH) : value;
};
const TRAILING_REPLACEMENT_CHARACTER = /\uFFFD$/u;

/**
 * One `<session>/subagents/agent-<id>.meta.json` sidecar. It names the agent's
 * type, its task description and the `tool_use` that launched it, so a child
 * stays linked even when the launching tool result was dropped as oversized.
 */
export interface ClaudeAgentMeta {
  agentId: string;
  agentType: string | null;
  description: string | null;
  /** The agent that launched this one, when it was not the session itself (a nested agent). */
  parentAgentId: string | null;
  toolUseId: string | null;
  /** Run id of the Workflow that spawned the agent, when the sidecar lives under `subagents/workflows/<run>/`. */
  workflowRunId: string | null;
}

export interface ClaudeSessionInput {
  agentMetas?: readonly ClaudeAgentMeta[];
  /** Sidecars that existed but could not be read within budget. */
  agentMetasUnreadable?: number;
  isAgentFile?: boolean;
  records: readonly unknown[];
  /** The session's repository; when null, the parse resolves it with `sourcePathRepository`, if given. */
  repository: SessionVcsRepository | null;
  /**
   * Resolves each recorded `cwd` to its checkout's repository. With a null `repository`, the
   * session's repository is the one it resolves for the last recorded `cwd` (`sourcePath`). When
   * every `cwd` resolves to that repository (a `cd` into a subdirectory or a worktree of the same
   * clone), several folders are not ambiguous; without it, any second folder marks the context partial.
   */
  sourcePathRepository?: (sourcePath: string) => SessionVcsRepository | null;
  sourceSessionId: string;
}

export interface ClaudeReportFacts {
  calls: number;
  end: Date;
  model: string;
  modelSegments: UsageModelSegment[];
  models: string[];
  name: string;
  /** Records past `MAX_CLAUDE_RECORDS` that were not read; the session is a lower bound when positive. */
  omittedRecords: number;
  rejectedMetricRecords: number;
  sidechain: boolean;
  start: Date;
  titleSource: 'agent-role' | 'ai' | 'id';
  tokens: { cr: number; cw: number; in: number; out: number };
  tools: number;
  turns: number;
  /**
   * Launch (`Task`/`Agent`) or message (`SendMessage`) tool uses without a call id: the call happened but
   * cannot be named, so the session's launch list is not complete (ADR 0111).
   */
  unkeyedLaunchCalls: number;
  /** Records within the budget the parser could not place (`ClaudeParsedEvents.unreadableRecords`). */
  unreadableRecords: number;
  unrecognizedRecords: number;
  unrecognizedTypes: readonly string[];
}

/**
 * Records whose declared `type` this reader does not know, read within the record budget. Informational:
 * they change no classification, no retirement and no `partial` flag.
 */
interface ClaudeUnrecognizedRecords {
  unrecognizedRecords: number;
  /**
   * Up to `MAX_UNRECOGNIZED_CLAUDE_TYPES` distinct names in order of first sight, each reduced to
   * `[a-zA-Z0-9._-]` and 64 characters.
   */
  unrecognizedTypes: readonly string[];
}

export interface ClaudeSourceFacts {
  delegatedSessions?: UsageRowSource['delegatedSessions'];
  /** From the session's own first `entrypoint` (ADR 0110); absent when not declared or not mapped. */
  launchMode?: UsageRowSource['launchMode'];
  parentSourceSessionId: string | null;
  sourcePath: string | null;
  /**
   * The distinct `cwd` values the transcript recorded, in order of first observation and bounded
   * by `MAX_CLAUDE_SOURCE_PATHS`. The first is the folder the session was launched in, which is
   * also how Claude Code files the transcript; `sourcePath` is the last one.
   */
  sourcePaths: readonly string[];
  vcs?: SessionVcsContext;
}

export interface ClaudeSessionFacts {
  codexLaunches: readonly ClaudeCodexLaunch[];
  codexLaunchesTruncated: boolean;
  detailFacts: SessionDetail;
  projection: SessionProjectionFacts;
  report: ClaudeReportFacts;
  source: ClaudeSourceFacts;
}

export interface ClaudeCodexLaunch {
  at: string;
  evidence: 'resume-argument' | 'thread-started' | 'session-id-header';
  sourceSessionId: string;
}

/**
 * Why a transcript yields no facts and is not an explicit empty observation either.
 *
 * - `no-session-id`: the caller gave no session identity.
 * - `record-budget`: more records than the reader accepts and the records within the budget hold
 *   no usage session.
 * - `no-timestamped-record`: no record carries a parseable `timestamp`, so nothing could be placed
 *   in time (an empty file, a `bridge-session`-only stub, or a format change).
 * - `rejected-usage`: at least one model reply carried `usage` that failed validation, or was not
 *   a readable message object, and nothing else made the session a row; the usage may be real and
 *   the count is reported.
 * - `usage-absent`: a model reply (not `<synthetic>`) carried no `usage` field at all; whether it
 *   consumed tokens is unknown.
 * - `unreadable-record`: a record the parser could not place and nothing else made the session a
 *   row: a line that is not an object record, or a `user`, `assistant` or untyped record without a
 *   parseable `timestamp`. Claude Code's housekeeping records (`mode`, `last-prompt`, `ai-title`…)
 *   carry no timestamp by design and are not counted: they declare a type the usage read never
 *   consults, so dropping them loses nothing.
 */
export type ClaudeTranscriptRejection =
  | 'no-session-id'
  | 'no-timestamped-record'
  | 'record-budget'
  | 'rejected-usage'
  | 'unreadable-record'
  | 'usage-absent';

/**
 * The outcome of reading one transcript. `facts` is a usage session; `empty` is a positive
 * observation that the transcript holds timestamped records, no model usage, no human prompt and
 * nothing it had to reject or could not read (a session opened and closed without a prompt, or
 * answered only by a `<synthetic>` local reply); `rejected` is neither, and must never be read as
 * "no usage".
 */
export type ClaudeTranscriptParseResult =
  | ({ kind: 'empty' } & ClaudeUnrecognizedRecords)
  | { kind: 'facts'; facts: ClaudeSessionFacts }
  | ({
      kind: 'rejected';
      reason: ClaudeTranscriptRejection;
      rejectedMetricRecords: number;
    } & ClaudeUnrecognizedRecords);

interface ClaudeEvent {
  at: Date;
  index: number;
  parentUuid: string | null;
  record: Record<string, unknown>;
  uuid: string | null;
}

interface MutableTurn {
  assistants: ClaudeAssistant[];
  durationIntervals: SessionDetailInterval[];
  end: Date;
  key: string;
  prompt: SessionDetailPrompt | null;
  start: Date;
  timingRejected: boolean;
}

interface ClaudeAssistant {
  at: Date;
  model: string;
  tokens: SessionDetailTokenCounts;
  tools: number;
  uuid: string | null;
}

interface ClaudeGraphIndex {
  /** Every parent a conflicting uuid was recorded with, in file order. */
  conflictingParents: ReadonlyMap<string, readonly (string | null)[]>;
  conflictingUuids: ReadonlySet<string>;
  events: ReadonlyMap<string, ClaudeEvent>;
  parents: ReadonlyMap<string, string | null>;
}

interface ClaudePromptFacts {
  bodiesOmitted: number;
  identitiesOmitted: number;
  partial: boolean;
  promptEvents: ReadonlyMap<string, ClaudeEvent>;
  /** Claude's own `promptId` on a prompt record → that prompt's identity here. */
  promptIdsByRecordedId: ReadonlyMap<string, string>;
  prompts: SessionDetailPrompt[];
  promptsTruncated: boolean;
}

interface ClaudeAssistantFacts {
  assistants: ClaudeAssistant[];
  /** Every attributable assistant record, streamed later blocks included, keyed to its round. */
  assistantTurnKey: ReadonlyMap<string, string>;
  budgetExhaustions: number;
  cycles: number;
  partial: boolean;
  rejectedMetricRecords: number;
  /** Prompt key of any attributable event, for records outside every counted message. */
  resolveTurnKey: (event: ClaudeEvent) => string | null;
  unattributed: number;
  /** First observations of a non-synthetic model reply that carried no `usage` field. */
  usageAbsentRecords: number;
}

interface ClaudeTurnFacts {
  detailTurns: SessionDetailTurn[];
  partial: boolean;
  turnIndexByKey: ReadonlyMap<string, number>;
}

interface ClaudeToolCall {
  at: Date;
  input: Record<string, unknown>;
  name: string;
  toolUseId: string;
  turnKey: string | null;
}

interface ClaudeLinkFacts {
  children: SessionDetailChildLink[];
  codexLaunches: ClaudeCodexLaunch[];
  codexLaunchesTruncated: boolean;
  coverage: Pick<SessionDetailCoverage, 'childDiscovery' | 'interactionAttribution'>;
  interactions: SessionDetailInteraction[];
  unkeyedLaunchCalls: number;
}

interface ClaudeMetadataFacts extends ClaudeSourceFacts {
  sidechain: boolean;
  title: string | null;
}

const eventDate = (value: unknown): Date | null => {
  if (typeof value !== 'string' && typeof value !== 'number') {
    return null;
  }
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
};

const iso = (date: Date): string => date.toISOString();

const emptyTokens = (): SessionDetailTokenCounts => ({
  cacheRead: 0,
  cacheWrite: 0,
  input: 0,
  output: 0,
  total: 0,
});

const addTokens = (target: SessionDetailTokenCounts, delta: SessionDetailTokenCounts): boolean => {
  const cacheRead = addNonNegativeSafeIntegers(target.cacheRead, delta.cacheRead);
  const cacheWrite = addNonNegativeSafeIntegers(target.cacheWrite, delta.cacheWrite);
  const input = addNonNegativeSafeIntegers(target.input, delta.input);
  const output = addNonNegativeSafeIntegers(target.output, delta.output);
  const total = addNonNegativeSafeIntegers(target.total, delta.total);
  if (!(cacheRead.ok && cacheWrite.ok && input.ok && output.ok && total.ok)) {
    return false;
  }
  target.cacheRead = cacheRead.value;
  target.cacheWrite = cacheWrite.value;
  target.input = input.value;
  target.output = output.value;
  target.total = total.value;
  return true;
};

const parseUsage = (value: unknown): SessionDetailTokenCounts | null => {
  if (!isRecord(value)) {
    return null;
  }
  const input = parseOptionalNonNegativeSafeInteger(value.input_tokens);
  const output = parseOptionalNonNegativeSafeInteger(value.output_tokens);
  const cacheRead = parseOptionalNonNegativeSafeInteger(value.cache_read_input_tokens);
  const cacheWrite = parseOptionalNonNegativeSafeInteger(value.cache_creation_input_tokens);
  if (!(input.ok && output.ok && cacheRead.ok && cacheWrite.ok)) {
    return null;
  }
  const total = input.value + output.value + cacheRead.value + cacheWrite.value;
  if (!Number.isSafeInteger(total)) {
    return null;
  }
  return {
    cacheRead: cacheRead.value,
    cacheWrite: cacheWrite.value,
    input: input.value,
    output: output.value,
    total,
  };
};

const blockType = (value: unknown): string | null =>
  isRecord(value) && typeof value.type === 'string' ? value.type : null;

const humanPromptText = (message: unknown): string | null => {
  if (!isRecord(message) || (message.role !== undefined && message.role !== 'user')) {
    return null;
  }
  const { content } = message;
  if (typeof content === 'string') {
    return usablePrompt(content);
  }
  if (!Array.isArray(content) || content.some((block) => blockType(block) === 'tool_result')) {
    return null;
  }
  for (const block of content) {
    if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') {
      const prompt = usablePrompt(block.text);
      if (prompt) {
        return prompt;
      }
    }
  }
  return null;
};

const boundedPrompt = (
  text: string,
  remainingBytes: number,
): { text: string; truncated: boolean; usedBytes: number } | null => {
  if (remainingBytes <= 0) {
    return null;
  }
  const bytes = Buffer.from(text, 'utf8');
  const maximumBytes = Math.min(MAX_CLAUDE_PROMPT_BYTES, remainingBytes);
  const truncated = bytes.byteLength > maximumBytes;
  const bounded = truncated
    ? bytes.subarray(0, maximumBytes).toString('utf8').replace(TRAILING_REPLACEMENT_CHARACTER, '')
    : text;
  return { text: bounded, truncated, usedBytes: Buffer.byteLength(bounded, 'utf8') };
};

const intervalUnionMs = (intervals: readonly SessionDetailInterval[]): number => {
  const ordered = intervals
    .map((interval) => ({ end: Date.parse(interval.endAt), start: Date.parse(interval.startAt) }))
    .sort((left, right) => left.start - right.start || left.end - right.end);
  let total = 0;
  let start: number | null = null;
  let end: number | null = null;
  for (const interval of ordered) {
    if (start === null || end === null) {
      start = interval.start;
      end = interval.end;
    } else if (interval.start <= end) {
      end = Math.max(end, interval.end);
    } else {
      total += end - start;
      start = interval.start;
      end = interval.end;
    }
  }
  return start === null || end === null ? total : total + end - start;
};

/**
 * Nearest prompt above an event, resolved with memoisation instead of a depth
 * cap. A round in a long agentic session routinely reaches 150 hops of
 * parentUuid, and the old 64-hop ceiling turned every assistant record past it
 * into its own "turn". Every visited uuid is memoised, so the walk stays linear
 * over the transcript; a cycle or a missing parent resolves to no prompt.
 */
const createPromptResolver = (
  graph: ClaudeGraphIndex,
  promptIds: ReadonlySet<string>,
): { budgetExhaustions: () => number; cycles: () => number; resolve: (startUuid: string | null) => string | null } => {
  const memo = new Map<string, string | null>();
  let cycles = 0;
  let budgetExhaustions = 0;
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
  const resolve = (startUuid: string | null, visiting = new Set<string>(), depth = 0): string | null => {
    const path: string[] = [];
    let current = startUuid;
    let result: string | null = null;
    while (current) {
      if (promptIds.has(current)) {
        result = current;
        break;
      }
      const memoised = memo.get(current);
      if (memoised !== undefined) {
        result = memoised;
        break;
      }
      if (visiting.has(current)) {
        cycles += 1;
        break;
      }
      visiting.add(current);
      path.push(current);
      const conflicting = graph.conflictingParents.get(current);
      if (conflicting) {
        // Each recorded parent must lead to the same prompt; otherwise the
        // activity below stays unattributed rather than guessing a duplicate.
        if (depth >= MAX_CLAUDE_CONFLICT_DEPTH) {
          budgetExhaustions += 1;
          break;
        }
        const resolved = new Set(conflicting.map((parent) => resolve(parent, visiting, depth + 1)));
        result = resolved.size === 1 ? ([...resolved][0] ?? null) : null;
        break;
      }
      if (!graph.parents.has(current)) {
        break;
      }
      current = graph.parents.get(current) ?? null;
    }
    for (const uuid of path) {
      memo.set(uuid, result);
    }
    return result;
  };
  return {
    budgetExhaustions: () => budgetExhaustions,
    cycles: () => cycles,
    resolve: (startUuid) => resolve(startUuid),
  };
};

/**
 * Claude Code stamps every user record with the `promptId` of the human prompt
 * it belongs to. An assistant record carries none, but its parent (a tool
 * result) does, which recovers the round when an oversized dropped record broke
 * the parentUuid chain.
 */
const recordedPromptIdFor = (event: ClaudeEvent, graph: ClaudeGraphIndex): string | null => {
  const own = event.record.promptId;
  if (typeof own === 'string' && own.length > 0) {
    return own;
  }
  const parent = event.parentUuid ? graph.events.get(event.parentUuid) : undefined;
  const inherited = parent?.record.promptId;
  return typeof inherited === 'string' && inherited.length > 0 ? inherited : null;
};

const modelSegments = (assistants: readonly ClaudeAssistant[]): UsageModelSegment[] => {
  const segments = new Map<string, UsageModelSegment>();
  for (const assistant of assistants) {
    const pricing = priceFor(assistant.model, { at: assistant.at });
    const current = segments.get(assistant.model) ?? {
      costApprox: 0,
      costKnown: true,
      model: assistant.model,
      tokCr: 0,
      tokCw: 0,
      tokIn: 0,
      tokOut: 0,
    };
    current.costApprox += approxCost(pricing.rates, {
      cr: assistant.tokens.cacheRead,
      cw: assistant.tokens.cacheWrite,
      in: assistant.tokens.input,
      out: assistant.tokens.output,
    });
    current.costKnown = current.costKnown && pricing.known;
    current.tokCr += assistant.tokens.cacheRead;
    current.tokCw += assistant.tokens.cacheWrite;
    current.tokIn += assistant.tokens.input;
    current.tokOut += assistant.tokens.output;
    segments.set(assistant.model, current);
  }
  return [...segments.values()];
};

const detailPhases = (assistants: readonly ClaudeAssistant[]): SessionDetailPhase[] => {
  const phases: SessionDetailPhase[] = [];
  for (const assistant of assistants) {
    const pricing = priceFor(assistant.model, { at: assistant.at });
    const cost = approxCost(pricing.rates, {
      cr: assistant.tokens.cacheRead,
      cw: assistant.tokens.cacheWrite,
      in: assistant.tokens.input,
      out: assistant.tokens.output,
    });
    const previous = phases.at(-1);
    if (previous?.model === assistant.model) {
      previous.endAt = iso(assistant.at);
      addTokens(previous.tokens, assistant.tokens);
      previous.cost = previous.cost === null || !pricing.known ? null : previous.cost + cost;
      previous.costKind = previous.cost === null ? 'unknown' : 'approximate';
      continue;
    }
    phases.push({
      cost: pricing.known ? cost : null,
      costKind: pricing.known ? 'approximate' : 'unknown',
      effort: null,
      effortKind: 'unavailable',
      endAt: iso(assistant.at),
      model: assistant.model,
      startAt: iso(assistant.at),
      tokens: { ...assistant.tokens },
    });
  }
  return phases;
};

interface ClaudeParsedEvents {
  /** Timestamped object records in time order; the only input of every read below. */
  events: ClaudeEvent[];
  /**
   * Records dropped here that the usage read would have consulted had they been readable: a
   * non-object line, or an undated `user`, `assistant` or untyped record. Undated records of any
   * other declared type are Claude Code housekeeping and are not counted.
   */
  unreadableRecords: number;
  unrecognized: ClaudeUnrecognizedRecords;
}

const noUnrecognizedRecords = (): ClaudeUnrecognizedRecords => ({ unrecognizedRecords: 0, unrecognizedTypes: [] });

/** Count a record of a declared type outside `CLAUDE_KNOWN_RECORD_TYPES` and keep its reduced name. */
const noteUnrecognizedRecord = (
  unrecognized: { unrecognizedRecords: number; unrecognizedTypes: string[] },
  record: Record<string, unknown>,
): void => {
  if (typeof record.type !== 'string' || CLAUDE_KNOWN_RECORD_TYPES.has(record.type)) {
    return;
  }
  unrecognized.unrecognizedRecords += 1;
  const name = record.type.replace(unrecognizedTypeCharacters, '-').slice(0, MAX_UNRECOGNIZED_CLAUDE_TYPE_LENGTH);
  if (
    name &&
    unrecognized.unrecognizedTypes.length < MAX_UNRECOGNIZED_CLAUDE_TYPES &&
    !unrecognized.unrecognizedTypes.includes(name)
  ) {
    unrecognized.unrecognizedTypes.push(name);
  }
};

const isUndatedConversationRecord = (record: Record<string, unknown>): boolean =>
  record.type === 'user' || record.type === 'assistant' || typeof record.type !== 'string';

const parseClaudeEvents = (records: readonly unknown[]): ClaudeParsedEvents => {
  const events: ClaudeEvent[] = [];
  let unreadableRecords = 0;
  const unrecognizedTypes: string[] = [];
  const unrecognized = { unrecognizedRecords: 0, unrecognizedTypes };
  for (const [index, value] of records.entries()) {
    if (!isRecord(value)) {
      unreadableRecords += 1;
      continue;
    }
    noteUnrecognizedRecord(unrecognized, value);
    const at = eventDate(value.timestamp);
    if (!at) {
      if (isUndatedConversationRecord(value)) {
        unreadableRecords += 1;
      }
      continue;
    }
    events.push({
      at,
      index,
      parentUuid: typeof value.parentUuid === 'string' ? value.parentUuid : null,
      record: value,
      uuid: typeof value.uuid === 'string' ? value.uuid : null,
    });
  }
  events.sort((left, right) => left.at.getTime() - right.at.getTime() || left.index - right.index);
  return { events, unreadableRecords, unrecognized };
};

const isQueuedCommand = ({ record }: ClaudeEvent): boolean =>
  record.type === 'attachment' && isRecord(record.attachment) && record.attachment.type === 'queued_command';

/**
 * Claude Code writes the commands queued in the parent into an agent transcript, at its head and again after a
 * compaction. They take the agent's identity but keep their dates, some days older than the agent. Those dated
 * before the agent's first message are the parent's activity: they neither date the agent nor place its branch.
 * A transcript without any message keeps them: they are then all that shows it recorded something.
 */
const withoutInheritedQueue = (events: readonly ClaudeEvent[], isAgentFile: boolean): readonly ClaudeEvent[] => {
  if (!isAgentFile) {
    return events;
  }
  // Events are in time order, so the ones before this index are the ones dated before the first message.
  const firstMessage = events.findIndex(({ record }) => record.type === 'user' || record.type === 'assistant');
  return events.filter((event, index) => index >= firstMessage || !isQueuedCommand(event));
};

const createClaudeGraphIndex = (events: readonly ClaudeEvent[]): ClaudeGraphIndex => {
  const parents = new Map<string, string | null>();
  const eventsByUuid = new Map<string, ClaudeEvent>();
  const graphSignatures = new Map<string, string>();
  const conflictingUuids = new Set<string>();
  const conflictingParents = new Map<string, (string | null)[]>();
  for (const event of events) {
    if (!event.uuid) {
      continue;
    }
    const signature = `${String(event.record.type ?? '')}\0${event.parentUuid ?? ''}`;
    const existingSignature = graphSignatures.get(event.uuid);
    if (existingSignature !== undefined && existingSignature !== signature) {
      conflictingUuids.add(event.uuid);
      const recorded = conflictingParents.getOrInsertComputed(event.uuid, (uuid) => [parents.get(uuid) ?? null]);
      recorded.push(event.parentUuid);
    } else if (existingSignature === undefined) {
      graphSignatures.set(event.uuid, signature);
      parents.set(event.uuid, event.parentUuid);
      eventsByUuid.set(event.uuid, event);
    }
  }
  // A conflicting uuid (Claude Code re-writes attachment records with a second
  // parent) is not cut out of the graph: that would sever every chain below it
  // and turn the whole round into unattributed activity. The resolver walks
  // each recorded parent and only accepts them when they agree on one prompt;
  // the conflict itself stays visible and keeps such records from owning
  // prompts or usage.
  for (const uuid of conflictingUuids) {
    parents.delete(uuid);
    eventsByUuid.delete(uuid);
  }
  return { conflictingParents, conflictingUuids, events: eventsByUuid, parents };
};

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
const collectClaudePrompts = (events: readonly ClaudeEvent[], graph: ClaudeGraphIndex): ClaudePromptFacts => {
  const prompts: SessionDetailPrompt[] = [];
  const promptEvents = new Map<string, ClaudeEvent>();
  const promptIdsByRecordedId = new Map<string, string>();
  let promptBytes = 0;
  let promptsTruncated = false;
  let bodiesOmitted = 0;
  let identitiesOmitted = 0;
  let partial = graph.conflictingUuids.size > 0;
  for (const current of events) {
    const { record } = current;
    if (record.type !== 'user' || record.isMeta === true || record.isSynthetic === true) {
      continue;
    }
    const text = humanPromptText(record.message);
    if (!text) {
      continue;
    }
    if (prompts.length >= MAX_CLAUDE_PROMPTS) {
      identitiesOmitted += 1;
      promptsTruncated = true;
      partial = true;
      continue;
    }
    const usableUuid = current.uuid && !graph.conflictingUuids.has(current.uuid) ? current.uuid : null;
    if (usableUuid && promptEvents.has(usableUuid)) {
      partial = true;
      continue;
    }
    const id = usableUuid ?? `prompt-${current.index + 1}`;
    // The identity is kept whatever the body budget says: it is what groups
    // the activity below it into a round. Only the body is subject to bytes.
    const bounded = boundedPrompt(text, MAX_CLAUDE_PROMPT_TOTAL_BYTES - promptBytes);
    if (bounded) {
      prompts.push({ id, text: bounded.text, timestamp: iso(current.at), truncated: bounded.truncated });
      promptBytes += bounded.usedBytes;
      promptsTruncated ||= bounded.truncated;
    } else {
      prompts.push({ id, text: '', timestamp: iso(current.at), truncated: true });
      bodiesOmitted += 1;
      promptsTruncated = true;
    }
    if (usableUuid) {
      promptEvents.set(usableUuid, current);
    }
    if (
      typeof record.promptId === 'string' &&
      record.promptId.length > 0 &&
      !promptIdsByRecordedId.has(record.promptId)
    ) {
      promptIdsByRecordedId.set(record.promptId, id);
    }
  }
  return { bodiesOmitted, identitiesOmitted, partial, promptEvents, promptIdsByRecordedId, prompts, promptsTruncated };
};

/**
 * Counts the tool_use blocks of one record that no earlier record counted.
 * With `requireId`, id-less blocks are dropped because they cannot be
 * deduplicated.
 */
const countNewToolUses = (
  content: unknown,
  seenToolUses: Set<string>,
  { requireId }: { requireId: boolean },
): number => {
  let tools = 0;
  for (const block of Array.isArray(content) ? content : []) {
    if (blockType(block) !== 'tool_use') {
      continue;
    }
    const toolUseId = isRecord(block) && typeof block.id === 'string' && block.id.length > 0 ? block.id : null;
    if (toolUseId === null) {
      if (requireId) {
        continue;
      }
    } else if (seenToolUses.has(toolUseId)) {
      continue;
    } else {
      seenToolUses.add(toolUseId);
    }
    tools += 1;
  }
  return tools;
};

/**
 * Content blocks repeat message-level usage while output grows during
 * streaming. Keeps the first input/cache counts and the largest output;
 * summing the observations would count the same request more than once.
 * Returns false when the observation is rejected, leaving `tokens` unchanged.
 */
const mergeStreamedUsage = (tokens: SessionDetailTokenCounts, usage: unknown): boolean => {
  const observed = parseUsage(usage);
  if (!observed) {
    return false;
  }
  const output = Math.max(tokens.output, observed.output);
  const total = tokens.input + tokens.cacheRead + tokens.cacheWrite + output;
  if (!Number.isSafeInteger(total)) {
    return false;
  }
  tokens.output = output;
  tokens.total = total;
  return true;
};

/**
 * A later content-block record of a streamed message joins the round of its
 * first observation, so the tool calls and tool results that hang off it are
 * attributed to the round that counts the tool.
 */
const anchorStreamedRecord = (
  current: ClaudeEvent,
  first: ClaudeAssistant,
  graph: ClaudeGraphIndex,
  assistantTurnKey: Map<string, string>,
): void => {
  if (!current.uuid || graph.conflictingUuids.has(current.uuid) || assistantTurnKey.has(current.uuid)) {
    return;
  }
  const key = first.uuid ? assistantTurnKey.get(first.uuid) : undefined;
  if (key !== undefined) {
    assistantTurnKey.set(current.uuid, key);
  }
};

const collectClaudeAssistants = (
  events: readonly ClaudeEvent[],
  graph: ClaudeGraphIndex,
  promptFacts: ClaudePromptFacts,
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
): ClaudeAssistantFacts => {
  const promptIds = new Set(promptFacts.promptEvents.keys());
  const resolver = createPromptResolver(graph, promptIds);
  const assistants: ClaudeAssistant[] = [];
  const assistantTurnKey = new Map<string, string>();
  const assistantsByMessage = new Map<string, ClaudeAssistant>();
  const seenToolUses = new Set<string>();
  let partial = false;
  let rejectedMetricRecords = 0;
  let unattributed = 0;
  let usageAbsentRecords = 0;
  for (const current of events) {
    const { record } = current;
    if (record.type !== 'assistant') {
      continue;
    }
    const message = isRecord(record.message) ? record.message : null;
    if (!message) {
      // The record declares a model reply; a `message` that is not an object is
      // a usage record this read cannot validate, not the absence of one.
      rejectedMetricRecords += 1;
      continue;
    }
    if (message.model === CLAUDE_SYNTHETIC_MODEL) {
      continue;
    }
    const messageId = typeof message.id === 'string' ? message.id : null;
    const requestId = typeof record.requestId === 'string' ? record.requestId : '';
    const deduplicationKey = messageId ? `${messageId}:${requestId}` : null;
    const first = deduplicationKey ? assistantsByMessage.get(deduplicationKey) : undefined;
    if (first) {
      // A streamed message is written as one record per content block, and a
      // tool_use block usually follows the thinking or text that opened it.
      // Its tool uses belong to the first observation whatever this record's
      // usage says. Only identified tool uses count: an id-less block in a
      // later record cannot be told apart from a replay.
      first.tools += countNewToolUses(message.content, seenToolUses, { requireId: true });
      anchorStreamedRecord(current, first, graph, assistantTurnKey);
      if (message.usage && !mergeStreamedUsage(first.tokens, message.usage)) {
        rejectedMetricRecords += 1;
      }
      continue;
    }
    if (!message.usage) {
      usageAbsentRecords += 1;
      continue;
    }
    const tokens = parseUsage(message.usage);
    if (!tokens) {
      rejectedMetricRecords += 1;
      continue;
    }
    const model = typeof message.model === 'string' && message.model.length > 0 ? message.model : 'unknown';
    // A tool use carries an id; a record that repeats one already counted
    // (a streamed duplicate the usage key did not catch) must not count twice.
    const tools = countNewToolUses(message.content, seenToolUses, { requireId: false });
    const assistant: ClaudeAssistant = { at: current.at, model, tokens, tools, uuid: current.uuid };
    if (deduplicationKey) {
      assistantsByMessage.set(deduplicationKey, assistant);
    }
    assistants.push(assistant);
    if (current.uuid && !graph.conflictingUuids.has(current.uuid)) {
      const key = promptKeyFor(current, graph, resolver.resolve, promptFacts.promptIdsByRecordedId);
      if (key === null) {
        unattributed += 1;
        partial = true;
      }
      assistantTurnKey.set(current.uuid, key ?? `assistant:${current.uuid}`);
    } else {
      partial = true;
    }
  }
  return {
    assistants,
    assistantTurnKey,
    budgetExhaustions: resolver.budgetExhaustions(),
    cycles: resolver.cycles(),
    partial: partial || resolver.cycles() > 0 || resolver.budgetExhaustions() > 0,
    rejectedMetricRecords,
    resolveTurnKey: (event) => promptKeyFor(event, graph, resolver.resolve, promptFacts.promptIdsByRecordedId),
    unattributed,
    usageAbsentRecords,
  };
};

/** Ancestry first; Claude's own `promptId` stamp second, for records whose chain was broken. */
const promptKeyFor = (
  event: ClaudeEvent,
  graph: ClaudeGraphIndex,
  resolve: (startUuid: string | null) => string | null,
  promptIdsByRecordedId: ReadonlyMap<string, string>,
): string | null => {
  const ancestor = resolve(event.parentUuid);
  if (ancestor) {
    return ancestor;
  }
  const recorded = recordedPromptIdFor(event, graph);
  return recorded ? (promptIdsByRecordedId.get(recorded) ?? null) : null;
};

const createClaudeTurns = (
  prompts: readonly SessionDetailPrompt[],
  promptEvents: ReadonlyMap<string, ClaudeEvent>,
  assistants: readonly ClaudeAssistant[],
  assistantTurnKey: ReadonlyMap<string, string>,
): { partial: boolean; turnsByKey: Map<string, MutableTurn> } => {
  const turnsByKey = new Map<string, MutableTurn>();
  let partial = prompts.length > MAX_CLAUDE_TURNS;
  for (const prompt of prompts.slice(0, MAX_CLAUDE_TURNS)) {
    const promptEvent = promptEvents.get(prompt.id);
    const at = promptEvent?.at ?? new Date(prompt.timestamp);
    turnsByKey.set(prompt.id, {
      assistants: [],
      durationIntervals: [],
      end: at,
      key: prompt.id,
      prompt,
      start: at,
      timingRejected: false,
    });
  }
  for (const [assistantIndex, assistant] of assistants.entries()) {
    const key = assistant.uuid
      ? (assistantTurnKey.get(assistant.uuid) ?? `assistant:${assistant.uuid}`)
      : `assistant:${assistantIndex}`;
    let turn = turnsByKey.get(key);
    if (!turn) {
      if (turnsByKey.size >= MAX_CLAUDE_TURNS) {
        partial = true;
        continue;
      }
      turn = {
        assistants: [],
        durationIntervals: [],
        end: assistant.at,
        key,
        prompt: null,
        start: assistant.at,
        timingRejected: false,
      };
      turnsByKey.set(key, turn);
      partial = true;
    }
    turn.assistants.push(assistant);
    turn.start = assistant.at < turn.start ? assistant.at : turn.start;
    turn.end = assistant.at > turn.end ? assistant.at : turn.end;
  }
  return { partial, turnsByKey };
};

/**
 * A round's observed span ends with the last record attributable to it, tool
 * results included: an assistant call that ran a long tool ends when the
 * result came back, not when the request went out.
 */
const extendClaudeTurnBounds = (
  events: readonly ClaudeEvent[],
  assistantTurnKey: ReadonlyMap<string, string>,
  turnsByKey: ReadonlyMap<string, MutableTurn>,
): void => {
  for (const current of events) {
    if (current.record.type !== 'user' || !current.parentUuid) {
      continue;
    }
    const message = isRecord(current.record.message) ? current.record.message : null;
    const content = message?.content;
    if (!(Array.isArray(content) && content.some((block) => blockType(block) === 'tool_result'))) {
      continue;
    }
    const key = assistantTurnKey.get(current.parentUuid);
    const turn = key ? turnsByKey.get(key) : undefined;
    if (turn && current.at > turn.end) {
      turn.end = current.at;
    }
  }
};

const applyClaudeTurnDurations = (
  events: readonly ClaudeEvent[],
  graph: ClaudeGraphIndex,
  assistantTurnKey: ReadonlyMap<string, string>,
  turnsByKey: ReadonlyMap<string, MutableTurn>,
  sessionStart: Date,
  sessionEnd: Date,
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
): boolean => {
  // Streamed later blocks are anchored too, so a duration recorded below one
  // whose own parent chain is broken still reaches its round.
  const assistantIds = new Set(assistantTurnKey.keys());
  const resolver = createPromptResolver(graph, assistantIds);
  let partial = false;
  for (const current of events) {
    if (!(current.record.type === 'system' && current.record.subtype === 'turn_duration')) {
      continue;
    }
    const ancestor = resolver.resolve(current.parentUuid);
    const key = ancestor ? assistantTurnKey.get(ancestor) : null;
    const turn = key ? turnsByKey.get(key) : null;
    const durationMs = current.record.durationMs;
    const hasLaterAssistant = turn?.assistants.some((assistant) => assistant.at > current.at) ?? false;
    if (!(turn && Number.isSafeInteger(durationMs) && Number(durationMs) > 0 && !hasLaterAssistant)) {
      if (turn) {
        turn.timingRejected = true;
      }
      partial = true;
      continue;
    }
    const intervalStart = new Date(current.at.getTime() - Number(durationMs));
    if (intervalStart < sessionStart || current.at > sessionEnd) {
      turn.timingRejected = true;
      partial = true;
      continue;
    }
    turn.start = intervalStart < turn.start ? intervalStart : turn.start;
    turn.end = current.at > turn.end ? current.at : turn.end;
    turn.durationIntervals.push({ endAt: iso(current.at), startAt: iso(intervalStart) });
  }
  return partial;
};

const turnCost = (assistants: readonly ClaudeAssistant[]): { cost: number | null; known: boolean } => {
  let cost = 0;
  let known = true;
  for (const assistant of assistants) {
    const pricing = priceFor(assistant.model, { at: assistant.at });
    known &&= pricing.known || assistant.tokens.total === 0;
    cost += approxCost(pricing.rates, {
      cr: assistant.tokens.cacheRead,
      cw: assistant.tokens.cacheWrite,
      in: assistant.tokens.input,
      out: assistant.tokens.output,
    });
  }
  return known ? { cost, known } : { cost: null, known };
};

const serializeClaudeTurns = (turnsByKey: ReadonlyMap<string, MutableTurn>): ClaudeTurnFacts => {
  const detailTurns: SessionDetailTurn[] = [];
  const turnIndexByKey = new Map<string, number>();
  let partial = false;
  const orderedTurns = [...turnsByKey.values()].sort((left, right) => left.start.getTime() - right.start.getTime());
  for (const [index, turn] of orderedTurns.entries()) {
    const tokens = emptyTokens();
    let tools = 0;
    for (const assistant of turn.assistants) {
      partial ||= !addTokens(tokens, assistant.tokens);
      tools += assistant.tools;
    }
    const intervals = turn.timingRejected ? [] : turn.durationIntervals;
    const durationMs = intervals.length > 0 ? intervalUnionMs(intervals) : null;
    const pricing = turnCost(turn.assistants);
    turnIndexByKey.set(turn.key, index);
    detailTurns.push({
      calls: turn.assistants.length,
      cost: pricing.cost,
      costKind: pricing.cost === null ? 'unknown' : 'approximate',
      durationMs,
      effort: null,
      effortKind: 'unavailable',
      endAt: iso(turn.end),
      index,
      intervals,
      model: turn.assistants.at(-1)?.model ?? 'unknown',
      promptIds: turn.prompt ? [turn.prompt.id] : [],
      startAt: iso(turn.start),
      timingStatus: durationMs === null ? 'unavailable' : 'recorded',
      tokens,
      tools,
    });
  }
  return { detailTurns, partial, turnIndexByKey };
};

const stringInput = (input: Record<string, unknown>, key: string): string | null => {
  const value = input[key];
  return boundedLabel(typeof value === 'string' && value.trim().length > 0 ? value.trim() : null);
};

const CODEX_THREAD_ID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/iu;
const SHELL_ASSIGNMENT = /^[A-Za-z_][A-Za-z_\d]*=/u;
const SHELL_SPACE = /[ \t]/u;
const SHELL_IO_NUMBER = /^\d+$/u;
const TIMEOUT_SECONDS = /^\d+(?:\.\d+)?$/u;
const SHELL_STATUS_COMMANDS = new Set(['echo', 'printf', 'cat', 'grep', 'true', 'false']);
const CODEX_VALUE_OPTIONS = new Set([
  '-c',
  '--config',
  '-m',
  '--model',
  '-s',
  '--sandbox',
  '-p',
  '--profile',
  '-C',
  '--cd',
  '-i',
  '--image',
  '-o',
  '--output-last-message',
  '--output-schema',
  '--color',
  '--add-dir',
  '--enable',
  '--disable',
  '--local-provider',
]);
const CODEX_FLAG_OPTIONS = new Set([
  '--json',
  '--full-auto',
  '--dangerously-bypass-approvals-and-sandbox',
  '--skip-git-repo-check',
  '--ephemeral',
  '--oss',
  '--last',
  '--all',
]);

interface LiteralShellWord {
  assignment: boolean;
  redirection?: boolean;
  value: string;
}

interface LiteralShellCommand {
  separator: '&&' | ';' | null;
  statusOnlyEcho: boolean;
  words: LiteralShellWord[] | null;
}

/** Literal simple commands only; unsupported expansions invalidate their segment, never execute. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
const shellCommands = (command: string): LiteralShellCommand[] | null => {
  const commands: LiteralShellCommand[] = [];
  let words: LiteralShellWord[] = [];
  let word = '';
  let started = false;
  let assignment = true;
  let valid = true;
  let commandRequired = false;
  let quote: 'single' | 'double' | null = null;
  const flushWord = (): void => {
    if (started) {
      words.push({ assignment: assignment && SHELL_ASSIGNMENT.test(word), value: word });
      word = '';
      started = false;
      assignment = true;
    }
  };
  for (let index = 0; index < command.length; index += 1) {
    const character = command[index];
    if (quote === 'single') {
      if (character === "'") {
        quote = null;
      } else {
        word += character;
      }
      continue;
    }
    if (character === '\\') {
      const next = command[index + 1];
      if (next === undefined) {
        return null;
      }
      if (next !== '\n') {
        if (!word.includes('=')) {
          assignment = false;
        }
        if (quote === 'double' && !['$', '`', '"', '\\'].includes(next)) {
          word += '\\';
        }
        word += next;
        started = true;
      }
      index += 1;
      continue;
    }
    if (character === '`' || (character === '$' && command[index + 1] === '(')) {
      return null;
    }
    if (character === '$') {
      valid = false;
    }
    if (quote === 'double') {
      if (character === '"') {
        quote = null;
      } else {
        word += character;
      }
      continue;
    }
    if (character === '"' || character === "'") {
      if (!word.includes('=')) {
        assignment = false;
      }
      quote = character === '"' ? 'double' : 'single';
      started = true;
    } else if (character === ';' || (character === '&' && command[index + 1] === '&')) {
      flushWord();
      if (words.length === 0) {
        return null;
      }
      commands.push({
        separator: character === ';' ? ';' : '&&',
        statusOnlyEcho: isStatusOnlyEcho(words),
        words: valid ? words : null,
      });
      words = [];
      valid = true;
      commandRequired = character === '&';
      if (commandRequired) {
        index += 1;
      }
    } else if (character === '>' || character === '<') {
      let descriptor = '';
      if (started && assignment && SHELL_IO_NUMBER.test(word)) {
        if (word !== '2' || character !== '>') {
          return null;
        }
        descriptor = word;
        word = '';
        started = false;
      }
      flushWord();
      let operator = `${descriptor}${character}`;
      if (character === '>' && command[index + 1] === '>') {
        operator += '>';
        index += 1;
      } else if (descriptor === '2' && command.slice(index, index + 3) === '>&1') {
        operator = '2>&1';
        index += 2;
      } else if (character === '<' && command[index + 1] === '<') {
        return null;
      }
      words.push({ assignment: false, redirection: true, value: operator });
    } else if (character && '|&(){}#\n\r'.includes(character)) {
      return null;
    } else if (character && '*?[]'.includes(character)) {
      valid = false;
      word += character;
      started = true;
    } else if (character && SHELL_SPACE.test(character)) {
      flushWord();
    } else {
      word += character;
      started = true;
    }
  }
  if (quote !== null) {
    return null;
  }
  flushWord();
  if (words.length === 0 && (commandRequired || commands.length === 0)) {
    return null;
  }
  if (words.length > 0) {
    commands.push({
      separator: null,
      statusOnlyEcho: isStatusOnlyEcho(words),
      words: valid ? words : null,
    });
  }
  return commands;
};

/** Redirect targets are file operands, never executable names, options or positional arguments. */
const withoutTrailingRedirects = (words: readonly LiteralShellWord[]): readonly LiteralShellWord[] | null => {
  const firstRedirect = words.findIndex((word) => word.redirection);
  if (firstRedirect === -1) {
    return words;
  }
  for (let index = firstRedirect; index < words.length; index += 1) {
    const operator = words[index];
    if (!operator?.redirection) {
      return null;
    }
    if (operator.value !== '2>&1') {
      const target = words[index + 1];
      if (!target || target.redirection || target.value.length === 0) {
        return null;
      }
      index += 1;
    }
  }
  return words.slice(0, firstRedirect);
};

/** This exact status footer cannot emit a native thread header, even with its exit-code expansion. */
const isStatusOnlyEcho = (words: readonly LiteralShellWord[]): boolean => {
  const argumentsOnly = withoutTrailingRedirects(words);
  return argumentsOnly?.length === 2 && argumentsOnly[0]?.value === 'echo' && argumentsOnly[1]?.value === 'exit=$?';
};

/** null is not an execution; an empty list is an execution without a literal resume id. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
const codexExecResumeIds = (commandWords: readonly LiteralShellWord[]): string[] | null => {
  const shellWords = withoutTrailingRedirects(commandWords);
  if (shellWords === null) {
    return null;
  }
  const words = shellWords.map(({ value }) => value);
  let index = 0;
  while (shellWords[index]?.assignment) {
    index += 1;
  }
  if (words[index] === 'env') {
    index += 1;
    if (words[index] === '-i' || words[index] === '--ignore-environment') {
      index += 1;
    }
    while (SHELL_ASSIGNMENT.test(words[index] ?? '')) {
      index += 1;
    }
  }
  if (words[index] === 'timeout') {
    if (!TIMEOUT_SECONDS.test(words[index + 1] ?? '')) {
      return null;
    }
    index += 2;
  }
  const executable = words[index];
  if (!(executable === 'codex' || executable?.endsWith('/codex')) || words[index + 1] !== 'exec') {
    return null;
  }
  index += 2;
  let resume = false;
  let literalArguments = false;
  const positional: string[] = [];
  while (index < words.length) {
    const argument = words[index] ?? '';
    if (literalArguments) {
      positional.push(argument);
      index += 1;
      continue;
    }
    if (argument === '--') {
      literalArguments = true;
      index += 1;
      continue;
    }
    const [option] = argument.split('=', 1);
    if (CODEX_VALUE_OPTIONS.has(option ?? '')) {
      if (!argument.includes('=')) {
        if (words[index + 1] === undefined) {
          return null;
        }
        index += 1;
      }
    } else if (CODEX_FLAG_OPTIONS.has(argument)) {
      // This flag consumes no argument.
    } else if (argument.startsWith('-') && argument !== '-') {
      // Includes help/version and unknown options: no positive launch evidence.
      return null;
    } else if (!resume && positional.length === 0 && argument === 'resume') {
      resume = true;
    } else {
      positional.push(argument);
    }
    index += 1;
  }
  if (positional.length > (resume ? 2 : 1)) {
    return null;
  }
  const sessionId = positional[0];
  return resume && sessionId !== undefined && CODEX_THREAD_ID.test(sessionId) ? [sessionId] : [];
};

interface ClaudeCodexCommand {
  resultAttestable: boolean;
  resumeEvidenceAttestable: boolean;
  resumes: ClaudeCodexResume[];
}

interface ClaudeCodexResume {
  exitStatusApplies: boolean;
  sourceSessionId: string;
}

interface ClaudePendingResumes {
  call: ClaudeToolCall;
  nativeEvidenceAttestable: boolean;
  nativeSourceSessionId: string | null;
  resumes: readonly ClaudeCodexResume[];
}

const isQuietShellSetup = (words: readonly LiteralShellWord[]): boolean => {
  const commandIndex = words.findIndex((word) => !word.assignment);
  if (commandIndex === -1) {
    return true;
  }
  const commandWords = words.slice(commandIndex);
  // cd has no ordinary output for a literal directory. `cd -` does print,
  // and named options may enable behavior outside this literal subset.
  return commandWords.length === 2 && commandWords[0]?.value === 'cd' && !commandWords[1]?.value.startsWith('-');
};

/** A closed simple-command grammar keeps shell control or unsupported wrappers from masking status. */
const isExitStatusSafeCommand = ({ statusOnlyEcho, words }: LiteralShellCommand): boolean => {
  if (statusOnlyEcho) {
    return true;
  }
  if (words === null || withoutTrailingRedirects(words) === null) {
    return false;
  }
  const executable = words.find((word) => !word.assignment)?.value;
  return (
    codexExecResumeIds(words) !== null ||
    isQuietShellSetup(words) ||
    (executable !== undefined && SHELL_STATUS_COMMANDS.has(executable))
  );
};

const codexLaunchCommand = (input: Record<string, unknown>): ClaudeCodexCommand | null => {
  if (typeof input.command !== 'string') {
    return null;
  }
  const commands = shellCommands(input.command);
  if (commands === null) {
    return null;
  }
  let executions = 0;
  let resultAttestable = true;
  let resumeEvidenceAttestable = true;
  const resumes: ClaudeCodexResume[] = [];
  const finalChainStart = Math.max(
    0,
    commands.findLastIndex((_, index) => commands[index - 1]?.separator === ';'),
  );
  const exitStatusReliable = commands.every(isExitStatusSafeCommand);
  for (const [index, { statusOnlyEcho, words }] of commands.entries()) {
    if (words === null) {
      resultAttestable = false;
      resumeEvidenceAttestable &&= statusOnlyEcho;
      continue;
    }
    const ids = codexExecResumeIds(words);
    if (ids !== null) {
      executions += 1;
      resumes.push(
        ...ids.map((sourceSessionId) => ({
          exitStatusApplies: exitStatusReliable && index >= finalChainStart,
          sourceSessionId,
        })),
      );
    } else if (!isQuietShellSetup(words)) {
      // A Bash result mixes the output of every chained command. A copied
      // log or echo cannot attest the Codex process sharing that result.
      resultAttestable = false;
      resumeEvidenceAttestable &&= statusOnlyEcho;
    }
  }
  return executions > 0
    ? {
        resultAttestable: resultAttestable && executions === 1 && resumes.length === 0,
        resumeEvidenceAttestable,
        resumes,
      }
    : null;
};

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
const codexResultLaunch = (content: unknown, at: Date): ClaudeCodexLaunch | null => {
  let texts: string[] = [];
  if (typeof content === 'string') {
    texts = [content];
  } else if (Array.isArray(content)) {
    texts = content.flatMap((block) =>
      isRecord(block) && block.type === 'text' && typeof block.text === 'string' ? [block.text] : [],
    );
  }
  for (const text of texts) {
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (trimmed.startsWith('session id:')) {
        const sourceSessionId = trimmed.slice('session id:'.length).trim();
        if (CODEX_THREAD_ID.test(sourceSessionId)) {
          return { at: iso(at), evidence: 'session-id-header', sourceSessionId };
        }
      } else if (trimmed.startsWith('{')) {
        let event: unknown;
        try {
          event = JSON.parse(trimmed);
        } catch {
          // Output includes ordinary text and incomplete JSONL lines, neither is evidence.
          continue;
        }
        if (
          isRecord(event) &&
          event.type === 'thread.started' &&
          typeof event.thread_id === 'string' &&
          CODEX_THREAD_ID.test(event.thread_id)
        ) {
          return { at: iso(at), evidence: 'thread-started', sourceSessionId: event.thread_id };
        }
      }
    }
  }
  return null;
};

/**
 * Sub-agent launches (`Task`/`Agent`) and follow-up messages (`SendMessage`)
 * as the assistant issued them, each keyed to the turn of the assistant record
 * that carried the call.
 */
const collectClaudeToolCalls = (
  events: readonly ClaudeEvent[],
  graph: ClaudeGraphIndex,
  assistantTurnKey: ReadonlyMap<string, string>,
  resolveTurnKey: (event: ClaudeEvent) => string | null,
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
): { calls: ClaudeToolCall[]; unkeyedLaunchCalls: number } => {
  const calls: ClaudeToolCall[] = [];
  let unkeyedLaunchCalls = 0;
  const seenToolUses = new Set<string>();
  for (const current of events) {
    if (current.record.type !== 'assistant') {
      continue;
    }
    const message = isRecord(current.record.message) ? current.record.message : null;
    const content = message?.content;
    if (!Array.isArray(content)) {
      continue;
    }
    // A streamed message is written as several records sharing one message id;
    // the assistant pass anchors a later record carrying the tool_use block to
    // the round of the first valid observation, which counts the tool. Only a
    // record outside any counted message resolves its round through ancestry.
    const attributable = current.uuid && !graph.conflictingUuids.has(current.uuid);
    const turnKey =
      attributable && current.uuid ? (assistantTurnKey.get(current.uuid) ?? resolveTurnKey(current)) : null;
    for (const block of content) {
      if (!(isRecord(block) && block.type === 'tool_use' && typeof block.name === 'string')) {
        continue;
      }
      if (
        !(CLAUDE_SPAWN_TOOL_NAMES.has(block.name) || block.name === CLAUDE_MESSAGE_TOOL_NAME || block.name === 'Bash')
      ) {
        continue;
      }
      const toolUseId = typeof block.id === 'string' && block.id.length > 0 ? block.id : null;
      if (!toolUseId && block.name !== 'Bash') {
        unkeyedLaunchCalls += 1;
      }
      // A streamed message repeats its blocks across records; one tool use is one call.
      if (!toolUseId || seenToolUses.has(toolUseId)) {
        continue;
      }
      seenToolUses.add(toolUseId);
      calls.push({
        at: current.at,
        input: isRecord(block.input) ? block.input : {},
        name: block.name,
        toolUseId,
        turnKey,
      });
    }
  }
  return { calls, unkeyedLaunchCalls };
};

interface ClaudeSpawnResults {
  /** `toolUseResult.agentId` of the tool result that answered a Task/Agent launch. */
  agentIdsByToolUse: ReadonlyMap<string, string>;
  codexLaunches: ClaudeCodexLaunch[];
  /** `toolUseResult.runId` of the tool result that answered a Workflow launch. */
  workflowRunsByToolUse: ReadonlyMap<string, string>;
}

const collectClaudeSpawnResults = (
  events: readonly ClaudeEvent[],
  calls: readonly ClaudeToolCall[],
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
): ClaudeSpawnResults => {
  const agentIdsByToolUse = new Map<string, string>();
  const workflowRunsByToolUse = new Map<string, string>();
  const codexCalls = new Map<string, ClaudeToolCall>();
  const codexResumes = new Map<string, ClaudePendingResumes>();
  const codexLaunches: ClaudeCodexLaunch[] = [];
  for (const call of calls) {
    const command = call.name === 'Bash' ? codexLaunchCommand(call.input) : null;
    if (command === null) {
      continue;
    }
    if (command.resultAttestable) {
      codexCalls.set(call.toolUseId, call);
    }
    if (command.resumes.length > 0) {
      codexResumes.set(call.toolUseId, {
        call,
        nativeSourceSessionId: null,
        nativeEvidenceAttestable: command.resumeEvidenceAttestable,
        resumes: command.resumes,
      });
    }
  }
  for (const current of events) {
    if (current.record.type !== 'user') {
      continue;
    }
    const toolUseResult = isRecord(current.record.toolUseResult) ? current.record.toolUseResult : null;
    const agentId = optionalRecordString(toolUseResult, 'agentId');
    const runId = optionalRecordString(toolUseResult, 'runId');
    const message = isRecord(current.record.message) ? current.record.message : null;
    const content = message?.content;
    if (!Array.isArray(content)) {
      continue;
    }
    for (const block of content) {
      if (!(isRecord(block) && block.type === 'tool_result' && typeof block.tool_use_id === 'string')) {
        continue;
      }
      const resume = codexResumes.get(block.tool_use_id);
      if (resume && current.at >= resume.call.at) {
        if (resume.nativeEvidenceAttestable) {
          resume.nativeSourceSessionId ??=
            codexResultLaunch(block.content, current.at)?.sourceSessionId.toLowerCase() ?? null;
        }
        const pendingResumes: ClaudeCodexResume[] = [];
        for (const resumed of resume.resumes) {
          // The shell status describes the last semicolon-separated && chain.
          // Earlier chains and failed calls need native evidence for this exact id.
          if (
            (resumed.exitStatusApplies && block.is_error !== true) ||
            resumed.sourceSessionId.toLowerCase() === resume.nativeSourceSessionId
          ) {
            codexLaunches.push({
              at: iso(resume.call.at),
              evidence: 'resume-argument',
              sourceSessionId: resumed.sourceSessionId,
            });
          } else {
            pendingResumes.push(resumed);
          }
        }
        if (pendingResumes.length === 0) {
          codexResumes.delete(block.tool_use_id);
        } else {
          resume.resumes = pendingResumes;
        }
      }
      const launch = codexCalls.get(block.tool_use_id);
      if (launch && current.at >= launch.at) {
        const resultLaunch = codexResultLaunch(block.content, current.at);
        if (resultLaunch) {
          codexLaunches.push(resultLaunch);
          // One execution starts one native thread. Later output, including
          // streamed/replayed results, cannot declare a second identity.
          codexCalls.delete(block.tool_use_id);
        }
      }
      if (agentId) {
        agentIdsByToolUse.set(block.tool_use_id, agentId);
      }
      if (runId) {
        workflowRunsByToolUse.set(block.tool_use_id, runId);
      }
    }
  }
  return { agentIdsByToolUse, codexLaunches, workflowRunsByToolUse };
};

const optionalRecordString = (record: Record<string, unknown> | null, key: string): string | null => {
  const value = record?.[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
};

const collectClaudeLinks = (
  events: readonly ClaudeEvent[],
  graph: ClaudeGraphIndex,
  assistantFacts: ClaudeAssistantFacts,
  turnIndexByKey: ReadonlyMap<string, number>,
  input: ClaudeSessionInput,
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
): ClaudeLinkFacts => {
  const { calls, unkeyedLaunchCalls } = collectClaudeToolCalls(
    events,
    graph,
    assistantFacts.assistantTurnKey,
    assistantFacts.resolveTurnKey,
  );
  const spawnResults = collectClaudeSpawnResults(events, calls);
  const uniqueCodexLaunches = new Map<string, ClaudeCodexLaunch>();
  for (const launch of spawnResults.codexLaunches.sort((left, right) => left.at.localeCompare(right.at))) {
    const sourceSessionId = launch.sourceSessionId.toLowerCase();
    if (!uniqueCodexLaunches.has(sourceSessionId)) {
      uniqueCodexLaunches.set(sourceSessionId, { ...launch, sourceSessionId });
    }
  }
  const codexLaunches = [...uniqueCodexLaunches.values()].slice(0, MAX_CLAUDE_CODEX_LAUNCHES);
  const codexLaunchesOmitted = uniqueCodexLaunches.size - codexLaunches.length;
  const metasByToolUse = new Map<string, ClaudeAgentMeta>();
  const metasByAgent = new Map<string, ClaudeAgentMeta>();
  const metasByWorkflowRun = new Map<string, ClaudeAgentMeta[]>();
  for (const meta of input.agentMetas ?? []) {
    metasByAgent.set(meta.agentId, meta);
    if (meta.toolUseId) {
      metasByToolUse.set(meta.toolUseId, meta);
    }
    if (meta.workflowRunId) {
      const run = metasByWorkflowRun.getOrInsertComputed(meta.workflowRunId, () => []);
      run.push(meta);
    }
  }
  const children = new Map<string, SessionDetailChildLink>();
  const interactions: SessionDetailInteraction[] = [];
  let resultsMissing = 0;
  let unattributedInteractions = 0;
  let interactionsOmitted = 0;
  const childFor = (
    agentId: string,
    evidence: SessionDetailChildLink['evidence'],
    label: string | null,
    agentType: string | null,
    turnIndex: number | null,
  ): void => {
    const meta = metasByAgent.get(agentId);
    const sourceSessionId = claudeChildSessionId(agentId);
    const boundedLabelValue = boundedLabel(label ?? meta?.description ?? null);
    const boundedAgentType = boundedLabel(agentType ?? meta?.agentType ?? null);
    const existing = children.get(sourceSessionId);
    if (existing) {
      if (existing.spawnTurnIndex === null && turnIndex !== null) {
        existing.spawnTurnIndex = turnIndex;
      }
      existing.label ??= boundedLabelValue;
      existing.agentType ??= boundedAgentType;
      return;
    }
    children.set(sourceSessionId, {
      agentType: boundedAgentType,
      evidence,
      label: boundedLabelValue,
      sourceSessionId,
      spawnTurnIndex: turnIndex,
    });
  };
  // Every agent a launch result or a sidecar names. A message recipient outside it that is not an agent id is a
  // name, and a name never becomes a child session.
  const knownAgents = new Set([...metasByAgent.keys(), ...spawnResults.agentIdsByToolUse.values()]);
  let targetsUnknown = 0;
  for (const call of calls) {
    if (call.name === 'Bash') {
      continue;
    }
    const turnIndex = call.turnKey === null ? null : (turnIndexByKey.get(call.turnKey) ?? null);
    const isSpawn = CLAUDE_SPAWN_TOOL_NAMES.has(call.name);
    const label = isSpawn ? stringInput(call.input, 'description') : stringInput(call.input, 'summary');
    let agentId: string | null;
    if (call.name === 'Workflow') {
      // One Workflow call fans out to many agents; the run id in its result
      // names the sidecar directory that lists them, so each child links to
      // this round while the interaction itself names no single child.
      agentId = null;
      const runId = spawnResults.workflowRunsByToolUse.get(call.toolUseId) ?? null;
      const runMetas = runId ? (metasByWorkflowRun.get(runId) ?? []) : [];
      if (runMetas.length === 0) {
        resultsMissing += 1;
      }
      for (const meta of runMetas) {
        childFor(meta.agentId, 'claude-agent-meta', meta.description, meta.agentType, turnIndex);
      }
    } else if (isSpawn) {
      agentId =
        spawnResults.agentIdsByToolUse.get(call.toolUseId) ?? metasByToolUse.get(call.toolUseId)?.agentId ?? null;
      if (agentId === null) {
        resultsMissing += 1;
      } else {
        childFor(
          agentId,
          spawnResults.agentIdsByToolUse.has(call.toolUseId) ? 'claude-agent-link' : 'claude-agent-meta',
          label,
          stringInput(call.input, 'subagent_type'),
          turnIndex,
        );
      }
    } else {
      const recipient = stringInput(call.input, 'to');
      agentId =
        recipient !== null && (knownAgents.has(recipient) || CLAUDE_AGENT_ID.test(recipient)) ? recipient : null;
      if (agentId === null) {
        targetsUnknown += 1;
      } else {
        // A message names the agent it reaches; the launch that created it may
        // sit in an earlier, possibly dropped, record. The child exists either way.
        childFor(agentId, 'claude-agent-link', null, null, null);
      }
    }
    if (turnIndex === null) {
      unattributedInteractions += 1;
    }
    if (interactions.length >= MAX_CLAUDE_INTERACTIONS) {
      interactionsOmitted += 1;
      continue;
    }
    interactions.push({
      at: iso(call.at),
      childSourceSessionId: agentId === null ? null : claudeChildSessionId(agentId),
      kind: isSpawn ? 'spawn' : 'message',
      label,
      toolUseId: call.toolUseId,
      turnIndex,
    });
  }
  // Sidecars name children whose launch record never survived at all.
  for (const meta of metasByAgent.values()) {
    if (!children.has(claudeChildSessionId(meta.agentId))) {
      const evidence = meta.parentAgentId === null ? 'claude-agent-meta' : 'claude-agent-parent';
      childFor(meta.agentId, evidence, meta.description, meta.agentType, null);
    }
  }
  const orderedChildren = [...children.values()];
  const retainedChildren = orderedChildren.slice(0, MAX_CLAUDE_CHILDREN);
  const retainedIds = new Set(retainedChildren.map(({ sourceSessionId }) => sourceSessionId));
  for (const interaction of interactions) {
    if (interaction.childSourceSessionId !== null && !retainedIds.has(interaction.childSourceSessionId)) {
      interaction.childSourceSessionId = null;
    }
  }
  const childReasons: SessionDetailCoverageReason[] = [];
  const metasUnreadable = input.agentMetasUnreadable ?? 0;
  if (resultsMissing > 0) {
    childReasons.push('child-result-missing');
  }
  if (metasUnreadable > 0) {
    childReasons.push('child-metadata-unreadable');
  }
  if (orderedChildren.length > retainedChildren.length || codexLaunchesOmitted > 0) {
    childReasons.push('child-budget');
  }
  const childDiscovery: SessionDetailCoverageFact =
    childReasons.length === 0
      ? completeCoverage()
      : {
          omittedCount:
            resultsMissing +
            metasUnreadable +
            (orderedChildren.length - retainedChildren.length) +
            codexLaunchesOmitted,
          reasons: childReasons,
          status: 'partial',
        };
  const interactionReasons: SessionDetailCoverageReason[] = [];
  if (unattributedInteractions > 0) {
    interactionReasons.push('unattributed-activity');
  }
  if (interactionsOmitted > 0) {
    interactionReasons.push('interaction-budget');
  }
  if (targetsUnknown > 0) {
    interactionReasons.push('interaction-target-unknown');
  }
  const interactionAttribution: SessionDetailCoverageFact =
    interactionReasons.length === 0
      ? completeCoverage()
      : { omittedCount: interactionsOmitted + targetsUnknown, reasons: interactionReasons, status: 'partial' };
  return {
    children: retainedChildren,
    codexLaunches,
    codexLaunchesTruncated: codexLaunchesOmitted > 0,
    coverage: { childDiscovery, interactionAttribution },
    interactions,
    unkeyedLaunchCalls,
  };
};

/**
 * The `entrypoint` values whose launch meaning Claude Code itself fixes (ADR 0110). `sdk-cli` is what
 * a non-interactive run (`claude -p`, no TTY) writes; `cli` an interactive terminal. Claude Code
 * writes those two only when no host set a value. A host value (`claude-desktop`, `claude-vscode`,
 * `sdk-ts`, `sdk-py`, anything unseen) is kept even for a run without a TTY, so it names the host,
 * not a launch mode.
 */
const CLAUDE_ENTRYPOINT_LAUNCH_MODES: ReadonlyMap<string, NonNullable<UsageRowSource['launchMode']>> = new Map([
  ['sdk-cli', 'exec'],
  ['cli', 'interactive'],
]);

/**
 * How a root session says it was started: its first string `entrypoint` in file order (how the file
 * recorded the start, dated or not), read from the records it was given, which are the session's
 * own once a replayed prefix is cut (ADR 0099). A delegated transcript says it through its origin.
 */
const claudeLaunchMode = (
  records: readonly unknown[],
  delegated: boolean,
): UsageRowSource['launchMode'] | undefined => {
  if (delegated) {
    return undefined;
  }
  for (const record of records) {
    if (isRecord(record) && typeof record.entrypoint === 'string') {
      return CLAUDE_ENTRYPOINT_LAUNCH_MODES.get(record.entrypoint);
    }
  }
  return undefined;
};

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
const collectClaudeMetadata = (events: readonly ClaudeEvent[], input: ClaudeSessionInput): ClaudeMetadataFacts => {
  let title: string | null = null;
  let parentSourceSessionId: string | null = null;
  let sourcePath: string | null = null;
  let sidechain = input.isAgentFile === true;
  const observedSourcePaths = new Set<string>();
  const branchObservations: { name: string; observedAt: string | null }[] = [];
  const pullRequestCandidates: SessionVcsPullRequest[] = [];
  let invalidVcs = false;
  for (const current of events) {
    const { record } = current;
    if (input.isAgentFile && typeof record.sessionId === 'string' && record.sessionId !== input.sourceSessionId) {
      parentSourceSessionId = record.sessionId;
    }
    sidechain ||= record.isSidechain === true;
    if (record.type === 'ai-title' && typeof record.aiTitle === 'string') {
      title = record.aiTitle;
    }
    if (typeof record.cwd === 'string') {
      sourcePath = record.cwd;
      if (observedSourcePaths.size < MAX_CLAUDE_SOURCE_PATHS || observedSourcePaths.has(record.cwd)) {
        observedSourcePaths.add(record.cwd);
      }
    }
    if (typeof record.gitBranch === 'string') {
      branchObservations.push({ name: record.gitBranch, observedAt: iso(current.at) });
    } else if (record.gitBranch !== undefined) {
      invalidVcs = true;
    }
    if (record.type === 'pr-link') {
      if (typeof record.prUrl === 'string') {
        pullRequestCandidates.push({
          ...(!(input.isAgentFile || sidechain) &&
          (record.sessionId === undefined || record.sessionId === input.sourceSessionId)
            ? { provenance: 'session-pr-link' as const }
            : {}),
          number: Number.isSafeInteger(record.prNumber) && Number(record.prNumber) > 0 ? Number(record.prNumber) : null,
          observedAt: iso(current.at),
          repository: typeof record.prRepository === 'string' ? record.prRepository : null,
          url: record.prUrl,
        });
      } else {
        invalidVcs = true;
      }
    }
  }
  const resolveSourcePath = input.sourcePathRepository;
  // Resolved inside the one parse from the last folder the records named (plan 146 decision 5): a
  // caller with a resolver passes no repository, and the result equals parsing with the resolved one.
  const sessionRepository =
    input.repository ?? (sourcePath !== null && resolveSourcePath ? resolveSourcePath(sourcePath) : null);
  const repositoryKey = sessionRepository ? sessionVcsRepositoryAliasKey(sessionRepository) : null;
  const hasMultipleSourcePaths =
    observedSourcePaths.size > 1 &&
    !(
      repositoryKey !== null &&
      resolveSourcePath !== undefined &&
      [...observedSourcePaths].every((path) => {
        const repository = resolveSourcePath(path);
        return repository !== null && sessionVcsRepositoryAliasKey(repository) === repositoryKey;
      })
    );
  const compactedBranches = compactSessionVcsBranchObservations(
    branchObservations,
    'harness-recorded',
    hasMultipleSourcePaths ? null : sessionRepository,
  );
  const normalizedPullRequests = normalizeSessionVcsPullRequests(pullRequestCandidates);
  const hasVcs = Boolean(
    sessionRepository || branchObservations.length > 0 || pullRequestCandidates.length > 0 || invalidVcs,
  );
  const vcs = hasVcs
    ? parseSessionVcsContext({
        branches: compactedBranches.spans,
        headCommit: null,
        partial: invalidVcs || hasMultipleSourcePaths || compactedBranches.partial || normalizedPullRequests.partial,
        pullRequests: normalizedPullRequests.pullRequests,
        repository: sessionRepository,
      })
    : undefined;
  return {
    parentSourceSessionId,
    sidechain,
    sourcePath,
    sourcePaths: [...observedSourcePaths],
    title,
    ...(vcs ? { vcs } : {}),
  };
};

/**
 * Claude Code writes the resolved skill directory as injected prompt text a
 * couple of envelopes after the `Skill` tool call. That string is prompt text,
 * not a contract, so the scan is bounded: measured over real local history,
 * every resolvable invocation but one lands within three envelopes, and a miss
 * past the bound is recorded as an unresolved observation rather than an error
 * (ADR 0022 — unresolvable is a state, not a drop).
 */
export const CLAUDE_SKILL_LOOKAHEAD_ENVELOPES = 3;

/**
 * Testing override for the per-session observation ceiling, mirroring the
 * OpenCode read-budget seam. The production ceiling guards a corrupt transcript
 * rather than ordinary volume, so exercising it honestly would mean building
 * 4096 calls; lowering it keeps the test about the behaviour.
 */
let claudeSkillCeilingOverride: number | null = null;

export const setClaudeSkillObservationCeilingForTesting = (ceiling: number | null): void => {
  if (ceiling !== null && !(Number.isSafeInteger(ceiling) && ceiling > 0)) {
    throw new Error('Claude skill observation ceiling override must be a positive safe integer or null');
  }
  claudeSkillCeilingOverride = ceiling;
};

export const claudeSkillObservationCeiling = (): number =>
  claudeSkillCeilingOverride ?? MAX_SKILL_OBSERVATIONS_PER_SESSION;

const CLAUDE_SKILL_TOOL_NAME = 'Skill';
const CLAUDE_SKILL_BASE_DIRECTORY = /^Base directory for this skill:[ \t]*(\S.*)$/m;

export interface ClaudeSkillObservationInput {
  /** True for a sub-agent transcript, whose records carry the parent's session id by design. */
  isAgentFile?: boolean;
  records: readonly unknown[];
  sourceSessionId: string;
}

interface ClaudeSkillLookahead {
  resolvedPath: string | null;
  success: boolean | null;
}

const claudeTextBlocks = (record: Record<string, unknown>): string[] => {
  const message = isRecord(record.message) ? record.message : null;
  const { content } = message ?? {};
  if (!Array.isArray(content)) {
    return [];
  }
  const texts: string[] = [];
  for (const block of content) {
    if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') {
      texts.push(block.text);
    }
  }
  return texts;
};

const claudeReferencesToolUse = (record: Record<string, unknown>, toolUseId: string | null): boolean => {
  if (!toolUseId) {
    return true;
  }
  if (record.sourceToolUseID === toolUseId || record.sourceToolAssistantUUID === toolUseId) {
    return true;
  }
  const message = isRecord(record.message) ? record.message : null;
  const { content } = message ?? {};
  if (!Array.isArray(content)) {
    // The envelope names no tool use at all; positional adjacency is the only
    // available link, so it stays a candidate within the bounded window.
    return record.sourceToolUseID === undefined;
  }
  return content.some((block) => isRecord(block) && block.tool_use_id === toolUseId);
};

/**
 * Scan forward a bounded number of envelopes for the two facts Claude Code
 * records *after* the call: the success flag and the resolved base directory.
 * Envelopes that name a different tool use are skipped, never consumed.
 */
const claudeSkillLookahead = (
  records: readonly unknown[],
  fromIndex: number,
  toolUseId: string | null,
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
): ClaudeSkillLookahead => {
  let resolvedPath: string | null = null;
  let success: boolean | null = null;
  const limit = Math.min(records.length, fromIndex + 1 + CLAUDE_SKILL_LOOKAHEAD_ENVELOPES);
  for (let index = fromIndex + 1; index < limit; index += 1) {
    const record = records[index];
    if (!(isRecord(record) && claudeReferencesToolUse(record, toolUseId))) {
      continue;
    }
    const toolUseResult = isRecord(record.toolUseResult) ? record.toolUseResult : null;
    if (success === null && typeof toolUseResult?.success === 'boolean') {
      success = toolUseResult.success;
    }
    if (resolvedPath === null) {
      for (const text of claudeTextBlocks(record)) {
        const matched = CLAUDE_SKILL_BASE_DIRECTORY.exec(text);
        if (matched?.[1]) {
          resolvedPath = matched[1].trim();
          break;
        }
      }
    }
    if (resolvedPath !== null && success !== null) {
      break;
    }
  }
  return { resolvedPath, success };
};

/**
 * Extract `declared` skill observations from one Claude Code transcript.
 *
 * Records are read in file order rather than timestamp order: the base-directory
 * text is positionally adjacent to its call, and re-sorting would break the
 * adjacency the look-ahead depends on.
 *
 * The `args` field is deliberately reduced to a boolean. Skill arguments are
 * user prose and have been measured to carry client names and business context;
 * ADR 0022 forbids persisting them.
 */
export const extractClaudeSkillObservations = (input: ClaudeSkillObservationInput): SkillObservationExtraction => {
  if (!input.sourceSessionId) {
    return { observations: [], rejected: 0, truncated: input.records.length > MAX_CLAUDE_RECORDS };
  }
  // A replayed prefix belongs to the session it was copied from (ADR 0099). The
  // own records are read in place, so a position key does not move.
  const firstIndex = claudeReplayedPrefixLength(input);
  if (input.records.length - firstIndex <= MAX_CLAUDE_RECORDS) {
    return extractClaudeSkillObservationsWithinBudget(input, firstIndex);
  }
  // The records past the budget may contain invocations: the extraction reads
  // the same records as the usage parser and says it is truncated, so no
  // absence is certified downstream.
  const extraction = extractClaudeSkillObservationsWithinBudget(
    { records: input.records.slice(0, firstIndex + MAX_CLAUDE_RECORDS), sourceSessionId: input.sourceSessionId },
    firstIndex,
  );
  return { ...extraction, truncated: true };
};

const extractClaudeSkillObservationsWithinBudget = (
  input: ClaudeSkillObservationInput,
  firstIndex: number,
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
): SkillObservationExtraction => {
  const observations: SkillObservation[] = [];
  let rejected = 0;
  let truncated = false;
  const ceiling = claudeSkillObservationCeiling();
  for (let index = firstIndex; index < input.records.length; index += 1) {
    const record = input.records[index];
    if (truncated) {
      break;
    }
    if (!isRecord(record)) {
      continue;
    }
    const message = isRecord(record.message) ? record.message : null;
    const { content } = message ?? {};
    if (!Array.isArray(content)) {
      continue;
    }
    for (const [blockIndex, block] of content.entries()) {
      if (!(isRecord(block) && block.type === 'tool_use' && block.name === CLAUDE_SKILL_TOOL_NAME)) {
        continue;
      }
      // Checked per block, not per envelope: a single assistant message can
      // carry any number of `Skill` calls, so a per-envelope check leaves the
      // inner loop unbounded and the ceiling never trips.
      if (observations.length >= ceiling) {
        truncated = true;
        break;
      }
      const blockInput = isRecord(block.input) ? block.input : {};
      const skillName = typeof blockInput.skill === 'string' ? blockInput.skill : blockInput.name;
      const toolUseId = typeof block.id === 'string' && block.id.length > 0 ? block.id : null;
      const lookahead = claudeSkillLookahead(input.records, index, toolUseId);
      const observation = parseSkillObservation({
        argsPresent: typeof blockInput.args === 'string' && blockInput.args.trim().length > 0,
        harnessKey: 'claude',
        observationKey: toolUseId ?? `record-${index}-block-${blockIndex}`,
        observedAt: typeof record.timestamp === 'string' ? record.timestamp : null,
        projectPath: typeof record.cwd === 'string' ? record.cwd : null,
        resolvedPath: lookahead.resolvedPath,
        sessionId: typeof record.sessionId === 'string' ? record.sessionId : input.sourceSessionId,
        skillName,
        success: lookahead.success,
        tier: 'declared',
      });
      if (observation) {
        observations.push(observation);
      } else {
        // A `Skill` tool call that will not validate means the transcript shape
        // moved. Counted so that shows up, rather than the count quietly
        // shrinking.
        rejected += 1;
      }
    }
  }
  return { observations, rejected, truncated };
};

/** The facts of a usage session, or `null` when the transcript is empty or rejected; see `parseClaudeTranscript`. */
export const parseClaudeSessionFacts = (input: ClaudeSessionInput): ClaudeSessionFacts | null => {
  const result = parseClaudeTranscript(input);
  return result.kind === 'facts' ? result.facts : null;
};

const rejectedTranscript = (
  reason: ClaudeTranscriptRejection,
  unrecognized: ClaudeUnrecognizedRecords,
  rejectedMetricRecords = 0,
): ClaudeTranscriptParseResult => ({ kind: 'rejected', reason, rejectedMetricRecords, ...unrecognized });

/**
 * Read one transcript. Past `MAX_CLAUDE_RECORDS` the first records within the budget are read and
 * the session they yield is a lower bound (ADR 0016, ADR 0095): `partial`, a `record-budget`
 * grouping coverage and the count of records left unread. When those records yield no session,
 * the transcript is rejected for its budget, never observed empty, so it is never retired.
 */
export const parseClaudeTranscript = (input: ClaudeSessionInput): ClaudeTranscriptParseResult => {
  if (!input.sourceSessionId) {
    return rejectedTranscript('no-session-id', noUnrecognizedRecords());
  }
  // A forked or resumed session's replayed prefix is its origin's (ADR 0099):
  // only the own records reach the budget and the parse.
  const replayed = claudeReplayedPrefixLength(input);
  const replayOnly = replayed === 0 ? null : replayOnlyTranscript(input.records, replayed);
  if (replayOnly) {
    return replayOnly;
  }
  const own = replayed === 0 ? input : { ...input, records: input.records.slice(replayed) };
  const omittedRecords = Math.max(0, own.records.length - MAX_CLAUDE_RECORDS);
  if (omittedRecords === 0) {
    return parseClaudeRecords(own, 0);
  }
  const parsed = parseClaudeRecords({ ...own, records: own.records.slice(0, MAX_CLAUDE_RECORDS) }, omittedRecords);
  if (parsed.kind === 'facts') {
    return parsed;
  }
  const { unrecognizedRecords, unrecognizedTypes } = parsed;
  return rejectedTranscript(
    'record-budget',
    { unrecognizedRecords, unrecognizedTypes },
    parsed.kind === 'rejected' ? parsed.rejectedMetricRecords : 0,
  );
};

/**
 * A dated replayed prefix followed by nothing the session did is a positive "no usage" observation:
 * the usage is the origin's (ADR 0099). The parser would otherwise reject it for its missing dated
 * record. Own records over the budget, unreadable or dated take the ordinary path.
 */
const replayOnlyTranscript = (records: readonly unknown[], replayed: number): ClaudeTranscriptParseResult | null => {
  if (records.length - replayed > MAX_CLAUDE_RECORDS) {
    return null;
  }
  const own = parseClaudeEvents(records.slice(replayed));
  if (own.events.length > 0 || own.unreadableRecords > 0) {
    return null;
  }
  const prefixDated = records
    .slice(0, replayed)
    .some((record) => isRecord(record) && eventDate(record.timestamp) !== null);
  return prefixDated ? { kind: 'empty', ...own.unrecognized } : null;
};

/** Over the record budget the activity of the unread records is unknown, and so is their count. */
const claudeGroupingCoverage = (
  reasons: readonly SessionDetailCoverageReason[],
  unattributed: number,
  omittedRecords: number,
): SessionDetailCoverageFact => {
  if (omittedRecords > 0) {
    return { omittedCount: null, reasons: [...reasons, 'record-budget'], status: 'partial' };
  }
  return reasons.length === 0
    ? completeCoverage()
    : { omittedCount: unattributed, reasons: [...reasons], status: 'partial' };
};

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
const parseClaudeRecords = (input: ClaudeSessionInput, omittedRecords: number): ClaudeTranscriptParseResult => {
  const { events: datedEvents, unreadableRecords, unrecognized } = parseClaudeEvents(input.records);
  const events = withoutInheritedQueue(datedEvents, input.isAgentFile === true);
  const start = events[0]?.at;
  const end = events.at(-1)?.at;
  if (!(start && end)) {
    return rejectedTranscript('no-timestamped-record', unrecognized);
  }

  // The inherited queue stays in the graph: after a compaction the agent's own records hang below it.
  const graph = createClaudeGraphIndex(datedEvents);
  const promptFacts = collectClaudePrompts(events, graph);
  const assistantFacts = collectClaudeAssistants(events, graph, promptFacts);
  const { assistants } = assistantFacts;
  const { prompts, promptsTruncated } = promptFacts;
  if (assistants.length === 0 && prompts.length === 0) {
    // Nothing made this a session. That is a positive "no usage" observation
    // only when nothing was dropped on the way: a reply whose usage failed
    // validation, or carried none, or a record the parser could not place,
    // may be the usage.
    if (assistantFacts.rejectedMetricRecords > 0) {
      return rejectedTranscript('rejected-usage', unrecognized, assistantFacts.rejectedMetricRecords);
    }
    if (assistantFacts.usageAbsentRecords > 0) {
      return rejectedTranscript('usage-absent', unrecognized);
    }
    if (unreadableRecords > 0) {
      return rejectedTranscript('unreadable-record', unrecognized);
    }
    return { kind: 'empty', ...unrecognized };
  }

  const mutableTurns = createClaudeTurns(
    prompts,
    promptFacts.promptEvents,
    assistants,
    assistantFacts.assistantTurnKey,
  );
  extendClaudeTurnBounds(events, assistantFacts.assistantTurnKey, mutableTurns.turnsByKey);
  const timingPartial = applyClaudeTurnDurations(
    events,
    graph,
    assistantFacts.assistantTurnKey,
    mutableTurns.turnsByKey,
    start,
    end,
  );
  const turnFacts = serializeClaudeTurns(mutableTurns.turnsByKey);
  const { detailTurns } = turnFacts;
  const turnsPartial =
    promptFacts.partial || assistantFacts.partial || mutableTurns.partial || timingPartial || turnFacts.partial;
  let { rejectedMetricRecords } = assistantFacts;
  const links = collectClaudeLinks(events, graph, assistantFacts, turnFacts.turnIndexByKey, input);

  const recordedTurns = detailTurns.filter((turn) => turn.timingStatus === 'recorded').length;
  const activeDurationMs = recordedTurns > 0 ? intervalUnionMs(detailTurns.flatMap((turn) => turn.intervals)) : null;
  const elapsedDurationMs = end.getTime() - start.getTime();
  let durationStatus: SessionDetail['durationStatus'] = 'partial';
  if (recordedTurns === 0) {
    durationStatus = 'unavailable';
  } else if (recordedTurns === detailTurns.length) {
    durationStatus = 'recorded';
  }
  const idleDurationMs = activeDurationMs === null ? null : Math.max(0, elapsedDurationMs - activeDurationMs);
  const totalTokens = emptyTokens();
  for (const assistant of assistants) {
    if (!addTokens(totalTokens, assistant.tokens)) {
      rejectedMetricRecords += 1;
    }
  }
  const segments = modelSegments(assistants);
  const models = segments.map(({ model }) => model);
  const modelWeights = new Map(
    segments.map((segment) => [segment.model, segment.tokIn + segment.tokOut + segment.tokCr + segment.tokCw]),
  );

  const metadata = collectClaudeMetadata(events, input);
  const { sidechain, title } = metadata;
  const launchMode = claudeLaunchMode(input.records, sidechain);
  const name = title ?? `${sidechain ? 'subagent ' : 'claude '}${input.sourceSessionId.slice(0, 8)}`;
  let titleSource: ClaudeReportFacts['titleSource'] = 'id';
  if (title) {
    titleSource = 'ai';
  } else if (sidechain) {
    titleSource = 'agent-role';
  }
  const tools = assistants.reduce((total, assistant) => total + assistant.tools, 0);
  const projection: SessionProjectionFacts = {
    calls: assistants.length,
    durationMs: activeDurationMs,
    modelSegments: segments
      .map((segment) => ({
        model: segment.model,
        tokens: {
          cacheRead: segment.tokCr,
          cacheWrite: segment.tokCw,
          input: segment.tokIn,
          output: segment.tokOut,
          total: segment.tokCr + segment.tokCw + segment.tokIn + segment.tokOut,
        },
      }))
      .sort((left, right) => left.model.localeCompare(right.model)),
    partial: turnsPartial || promptsTruncated || links.codexLaunchesTruncated || omittedRecords > 0,
    tokens: totalTokens,
    tools,
    turns: prompts.length,
  };
  const groupingReasons: SessionDetailCoverageReason[] = [];
  if (assistantFacts.unattributed > 0) {
    groupingReasons.push('unattributed-activity');
  }
  if (assistantFacts.cycles > 0) {
    groupingReasons.push('ancestry-cycle');
  }
  if (assistantFacts.budgetExhaustions > 0) {
    groupingReasons.push('ancestry-budget');
  }
  if (graph.conflictingUuids.size > 0) {
    groupingReasons.push('ancestry-conflict');
  }
  if (mutableTurns.partial && detailTurns.length >= MAX_CLAUDE_TURNS) {
    groupingReasons.push('turn-budget');
  }
  if (promptFacts.identitiesOmitted > 0) {
    groupingReasons.push('prompt-budget');
  }
  const promptBodyReasons: SessionDetailCoverageReason[] = [];
  if (promptFacts.bodiesOmitted > 0 || prompts.some(({ truncated }) => truncated)) {
    promptBodyReasons.push('prompt-body-budget');
  }
  if (promptFacts.identitiesOmitted > 0) {
    promptBodyReasons.push('prompt-budget');
  }
  const timingReasons: SessionDetailCoverageReason[] = [];
  if (recordedTurns < detailTurns.length) {
    timingReasons.push('timing-not-recorded');
  }
  if (timingPartial) {
    timingReasons.push('timing-rejected');
  }
  const coverage: SessionDetailCoverage = {
    childDiscovery: links.coverage.childDiscovery,
    grouping: claudeGroupingCoverage(groupingReasons, assistantFacts.unattributed, omittedRecords),
    interactionAttribution: links.coverage.interactionAttribution,
    promptBodies:
      promptBodyReasons.length === 0
        ? completeCoverage()
        : {
            omittedCount: promptFacts.bodiesOmitted + promptFacts.identitiesOmitted,
            reasons: promptBodyReasons,
            status: 'partial',
          },
    recordedTiming:
      timingReasons.length === 0
        ? completeCoverage()
        : {
            omittedCount: detailTurns.length - recordedTurns,
            reasons: timingReasons,
            status: recordedTurns === 0 ? 'unavailable' : 'partial',
          },
  };
  const detailFacts: SessionDetail = {
    activeDurationMs,
    children: links.children,
    coverage,
    durationStatus,
    efforts: [],
    elapsedDurationMs,
    endedAt: iso(end),
    idleDurationMs,
    interactions: links.interactions,
    models,
    observedAt: new Date().toISOString(),
    phases: detailPhases(assistants),
    prompts,
    promptsTruncated,
    sourceSessionId: input.sourceSessionId,
    startedAt: iso(start),
    turns: detailTurns,
    turnsStatus: turnsPartial ? 'partial' : 'recorded',
  };
  const facts: ClaudeSessionFacts = {
    codexLaunches: links.codexLaunches,
    codexLaunchesTruncated: links.codexLaunchesTruncated,
    detailFacts,
    projection,
    report: {
      calls: assistants.length,
      end,
      model: dominant(modelWeights),
      modelSegments: segments,
      models,
      name,
      omittedRecords,
      rejectedMetricRecords,
      sidechain,
      start,
      titleSource,
      tokens: {
        cr: totalTokens.cacheRead,
        cw: totalTokens.cacheWrite,
        in: totalTokens.input,
        out: totalTokens.output,
      },
      tools,
      turns: prompts.length,
      unkeyedLaunchCalls: links.unkeyedLaunchCalls,
      unreadableRecords,
      ...unrecognized,
    },
    source: {
      ...(links.codexLaunches.length > 0
        ? {
            delegatedSessions: links.codexLaunches.map(({ sourceSessionId }) => ({
              harness: 'codex' as const,
              sourceSessionId,
            })),
          }
        : {}),
      ...(launchMode === undefined ? {} : { launchMode }),
      parentSourceSessionId: metadata.parentSourceSessionId,
      sourcePath: metadata.sourcePath,
      sourcePaths: metadata.sourcePaths,
      ...(metadata.vcs ? { vcs: metadata.vcs } : {}),
    },
  };
  return { kind: 'facts', facts };
};
