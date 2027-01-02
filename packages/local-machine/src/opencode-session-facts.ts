import { approxCost, priceFor } from '@ai-usage/report-core/pricing';
import type { SessionDetailTokenCounts } from '@ai-usage/report-core/session-detail';
import {
  MAX_SKILL_OBSERVATION_PATH_LENGTH,
  parseSkillObservation,
  type SkillObservation,
} from '@ai-usage/report-core/skill-observation';
import type { UsageModelSegment } from '@ai-usage/report-core/types';
import {
  addNonNegativeFiniteNumbers,
  addNonNegativeSafeIntegers,
  parseFiniteTimestamp,
  parseOptionalNonNegativeFiniteNumber,
  parseOptionalNonNegativeSafeInteger,
} from './metric-validation';
import { dominant, isJsonObject } from './text';

export interface OpenCodeMessageFact {
  /** Present on a v2 `compaction` call: OpenCode records no completion for it, and no model when it failed. */
  compaction?: true;
  completedMs: number | null;
  cost: number;
  createdMs: number | null;
  effort: string | null;
  id: string | null;
  model: string;
  modelId: string;
  parentId: string | null;
  providerId: string;
  reportedCostKnown: boolean;
  tokens: SessionDetailTokenCounts;
}

export type OpenCodeMessageDecodeResult =
  | { kind: 'fact'; value: OpenCodeMessageFact }
  | { kind: 'ignored' }
  | { kind: 'invalid' };

export interface OpenCodeProjectionSummary {
  calls: number;
  costApprox: number;
  costKnown: boolean;
  dominantModelId: string;
  dominantProviderId: string;
  durationMs: number;
  endMs: number | null;
  modelSegments: UsageModelSegment[];
  models: string[];
  partial: boolean;
  providerCosts: ReadonlyMap<string, number>;
  providerCostsKnown: ReadonlyMap<string, boolean>;
  reportedCost: number;
  reportedCostKnown: boolean;
  startMs: number | null;
  tokens: SessionDetailTokenCounts;
}

export interface OpenCodeMillisecondInterval {
  endMs: number;
  startMs: number;
}

export type OpenCodeParentKind = 'human' | 'internal' | 'unresolved';

/**
 * Providers whose usage another harness already records (ADR 0090). OpenCode's
 * `claude-agent` provider drives the Claude Agent SDK on the operator's Claude
 * Code login, and the SDK writes the same turns as `entrypoint: "sdk-ts"`
 * transcripts under `~/.claude/projects`, where the Claude collector counts them
 * with identical token figures. The Claude transcript is the system of record;
 * OpenCode keeps the session as a transcript but not as usage.
 */
export const OPENCODE_FOREIGN_USAGE_PROVIDER_IDS: ReadonlySet<string> = new Set(['claude-agent']);

export const isOpenCodeForeignUsageProvider = (providerId: string): boolean =>
  OPENCODE_FOREIGN_USAGE_PROVIDER_IDS.has(providerId);

const UNRECORDED_PROVIDER_ID = '?';

const isForeignFact = (fact: OpenCodeMessageFact): boolean => isOpenCodeForeignUsageProvider(fact.providerId);

export interface OpenCodeUsageFactPartition {
  /** Facts another harness owns; never summed into OpenCode usage. */
  foreign: OpenCodeMessageFact[];
  /** Facts OpenCode is the system of record for. */
  owned: OpenCodeMessageFact[];
}

/**
 * Split a session's assistant facts into the ones OpenCode accounts for and the
 * ones another harness owns. Both the report collector and the on-demand
 * session analysis build their usage projection from `owned` only, so the two
 * stay identical; a session with no owned fact is not an OpenCode usage row.
 * A failed compaction can keep its tokens and name no provider. When every
 * identified call of the session is foreign, that call is too. Anywhere else it
 * stays an OpenCode call of an unrecorded model.
 */
export const partitionOpenCodeUsageFacts = (facts: readonly OpenCodeMessageFact[]): OpenCodeUsageFactPartition => {
  const foreignSession =
    facts.some(isForeignFact) &&
    facts.every(
      (fact) => isForeignFact(fact) || (fact.compaction === true && fact.providerId === UNRECORDED_PROVIDER_ID),
    );
  const partition: OpenCodeUsageFactPartition = { foreign: [], owned: [] };
  for (const fact of facts) {
    (foreignSession || isForeignFact(fact) ? partition.foreign : partition.owned).push(fact);
  }
  return partition;
};

const MAX_OPEN_CODE_FACT_STRING_LENGTH = 512;
const OPEN_CODE_FLAT_TOKEN_KEYS = [
  'token_input',
  'token_output',
  'token_reasoning',
  'token_cache_read',
  'token_cache_write',
] as const;

const boundedString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim();
  return normalized.length > 0 && normalized.length <= MAX_OPEN_CODE_FACT_STRING_LENGTH ? normalized : null;
};

const timestampMs = (value: unknown): number | null => {
  const parsed = parseFiniteTimestamp(value);
  return parsed.ok ? parsed.value.getTime() : null;
};

const tokenValue = (tokens: Record<string, unknown>, flat: Record<string, unknown>, key: string): unknown => {
  if (key === 'cacheRead' || key === 'cacheWrite') {
    const cache = isJsonObject(tokens.cache) ? tokens.cache : null;
    return key === 'cacheRead' ? (cache?.read ?? flat.token_cache_read) : (cache?.write ?? flat.token_cache_write);
  }
  return tokens[key] ?? flat[`token_${key}`];
};

/**
 * Decode one OpenCode assistant message into a usage fact. Two storage shapes
 * are accepted: the legacy `message.data` (`providerID`/`modelID`/`variant` at
 * the top level, `role` inside the payload) and the `session_v2`
 * `session_message.data` (`model: { providerID, id, variant }`; the role is the
 * row's `type` column, which the caller copies into `role`).
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
export const decodeOpenCodeMessageRow = (value: unknown): OpenCodeMessageDecodeResult => {
  if (!isJsonObject(value)) {
    return { kind: 'invalid' };
  }
  if (value.role !== 'assistant') {
    return { kind: 'ignored' };
  }
  const model = isJsonObject(value.model) ? value.model : null;
  const nestedTokens = isJsonObject(value.tokens) ? value.tokens : null;
  const hasFlatTokens = OPEN_CODE_FLAT_TOKEN_KEYS.some((key) => value[key] !== undefined && value[key] !== null);
  if (!(nestedTokens || hasFlatTokens)) {
    return { kind: 'ignored' };
  }
  const tokens = nestedTokens ?? value;
  const input = parseOptionalNonNegativeSafeInteger(tokenValue(tokens, value, 'input'));
  const output = parseOptionalNonNegativeSafeInteger(tokenValue(tokens, value, 'output'));
  const reasoning = parseOptionalNonNegativeSafeInteger(tokenValue(tokens, value, 'reasoning'));
  const cacheRead = parseOptionalNonNegativeSafeInteger(tokenValue(tokens, value, 'cacheRead'));
  const cacheWrite = parseOptionalNonNegativeSafeInteger(tokenValue(tokens, value, 'cacheWrite'));
  const cost = parseOptionalNonNegativeFiniteNumber(value.cost);
  if (!(input.ok && output.ok && reasoning.ok && cacheRead.ok && cacheWrite.ok && cost.ok)) {
    return { kind: 'invalid' };
  }
  const outputWithReasoning = addNonNegativeSafeIntegers(output.value, reasoning.value);
  const inputAndOutput = outputWithReasoning.ok
    ? addNonNegativeSafeIntegers(input.value, outputWithReasoning.value)
    : outputWithReasoning;
  const caches = addNonNegativeSafeIntegers(cacheRead.value, cacheWrite.value);
  if (!(outputWithReasoning.ok && inputAndOutput.ok && caches.ok)) {
    return { kind: 'invalid' };
  }
  const total = addNonNegativeSafeIntegers(inputAndOutput.value, caches.value);
  if (!total.ok) {
    return { kind: 'invalid' };
  }
  const time = isJsonObject(value.time) ? value.time : null;
  const providerId =
    boundedString(value.providerID ?? value.provider_id ?? model?.providerID) ?? UNRECORDED_PROVIDER_ID;
  const modelId = boundedString(value.modelID ?? value.model_id ?? model?.id) ?? '?';
  return {
    kind: 'fact',
    value: {
      ...(value.compaction === 1 ? { compaction: true as const } : {}),
      completedMs: timestampMs(time?.completed ?? value.completed),
      cost: cost.value,
      createdMs: timestampMs(time?.created ?? value.created),
      effort: boundedString(value.variant ?? model?.variant),
      id: boundedString(value.id),
      model: `${providerId}/${modelId}`,
      modelId,
      parentId: boundedString(value.parentID ?? value.parent_id),
      providerId,
      reportedCostKnown: value.cost !== undefined && value.cost !== null,
      tokens: {
        cacheRead: cacheRead.value,
        cacheWrite: cacheWrite.value,
        input: input.value,
        output: outputWithReasoning.value,
        total: total.value,
      },
    },
  };
};

/**
 * One assistant message as `OPENCODE_MESSAGE_METRIC_COLUMNS` projects it. Every
 * value is `unknown`: the columns come straight from SQLite and are validated by
 * `decodeOpenCodeMessageRow`.
 */
export interface OpenCodeMessageColumnRow {
  /** 1 on a v2 `compaction` row, which is read as an assistant call. */
  compaction?: unknown;
  completed?: unknown;
  cost: unknown;
  created: unknown;
  id?: unknown;
  model_id: unknown;
  parent_id?: unknown;
  provider_id: unknown;
  role: unknown;
  token_cache_read: unknown;
  token_cache_write: unknown;
  token_input: unknown;
  token_output: unknown;
  token_reasoning: unknown;
  tokens_type: unknown;
  variant: unknown;
}

/**
 * Decode the projected metric columns of one message. A `tokens` object that
 * is present but empty still counts as a token payload; an absent or null one
 * leaves the message ignored, as with the raw payload.
 */
export const decodeOpenCodeMessageColumns = (row: OpenCodeMessageColumnRow): OpenCodeMessageDecodeResult => {
  const hasExtractedTokenValue = [
    row.token_cache_read,
    row.token_cache_write,
    row.token_input,
    row.token_output,
    row.token_reasoning,
  ].some((value) => value !== undefined && value !== null);
  const tokens =
    row.tokens_type === 'object' || hasExtractedTokenValue
      ? {
          cache: { read: row.token_cache_read, write: row.token_cache_write },
          input: row.token_input,
          output: row.token_output,
          reasoning: row.token_reasoning,
        }
      : undefined;
  return decodeOpenCodeMessageRow({
    compaction: row.compaction,
    completed: row.completed,
    cost: row.cost,
    created: row.created,
    id: row.id,
    model_id: row.model_id,
    parent_id: row.parent_id,
    provider_id: row.provider_id,
    role: row.role,
    ...(tokens ? { tokens } : {}),
    variant: row.variant,
  });
};

export interface OpenCodeSkillPartRow {
  data: unknown;
  id?: unknown;
  projectPath?: string | null;
  session_id: unknown;
  time_created?: unknown;
}

/**
 * Decode one OpenCode `skill` tool part into a `declared` skill observation.
 *
 * Two shapes are accepted: a legacy `part` row (`tool`, `callID`,
 * `state.time.start`) and a `session_v2` content item embedded in the
 * assistant message (`name`, `id`, `time.created`); the state payload carrying
 * the skill name, directory and status is the same in both.
 *
 * Measured against real local history, every skill part carries a resolved
 * skill directory in `state.metadata.dir`. That is captured when present, but
 * its absence is a state and not a rejection (ADR 0022): the observation is
 * still returned, with a `null` resolved path, so an unresolvable name remains
 * visible as the "invoked but unmanaged" evidence it is.
 *
 * OpenCode's skill tool input carries only the skill name — there is no
 * argument prose to record, so `argsPresent` is `null` rather than `false`.
 */
export const decodeOpenCodeSkillPart = (row: OpenCodeSkillPartRow): SkillObservation | null => {
  const data = typeof row.data === 'string' ? (safeParse(row.data) ?? null) : row.data;
  if (!(isJsonObject(data) && data.type === 'tool' && (data.tool ?? data.name) === 'skill')) {
    return null;
  }
  const state = isJsonObject(data.state) ? data.state : null;
  const input = isJsonObject(state?.input) ? state.input : null;
  const metadata = isJsonObject(state?.metadata) ? state.metadata : null;
  const time = isJsonObject(state?.time) ? state.time : null;
  const itemTime = isJsonObject(data.time) ? data.time : null;
  const observedMs = timestampMs(time?.start) ?? timestampMs(itemTime?.created) ?? timestampMs(row.time_created);
  const callId = boundedString(data.callID) ?? boundedString(data.id) ?? boundedString(row.id);
  return parseSkillObservation({
    argsPresent: null,
    harnessKey: 'opencode',
    observationKey: callId,
    observedAt: observedMs === null ? null : new Date(observedMs).toISOString(),
    projectPath: row.projectPath ?? null,
    // A skill directory routinely exceeds the 512-char fact bound used for
    // labels, so it gets the path bound instead. Downgrading a real path to
    // "unresolved" because it is long would fabricate the very state ADR 0022
    // reserves for genuinely unresolvable skills.
    resolvedPath: boundedPath(metadata?.dir),
    sessionId: boundedString(row.session_id),
    skillName: boundedString(input?.name) ?? boundedString(metadata?.name),
    success: openCodeSkillSuccess(state?.status),
    tier: 'declared',
  });
};

const boundedPath = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim();
  return normalized.length > 0 && normalized.length <= MAX_SKILL_OBSERVATION_PATH_LENGTH ? normalized : null;
};

const openCodeSkillSuccess = (status: unknown): boolean | null => {
  if (status === 'completed') {
    return true;
  }
  return status === 'error' ? false : null;
};

const safeParse = (value: string): unknown => {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
};

export const mergeOpenCodeActivityIntervals = (
  intervals: readonly OpenCodeMillisecondInterval[],
): OpenCodeMillisecondInterval[] => {
  const ordered = [...intervals].sort((left, right) => left.startMs - right.startMs || left.endMs - right.endMs);
  const first = ordered[0];
  if (!first) {
    return [];
  }
  const merged: OpenCodeMillisecondInterval[] = [];
  let currentStart = first.startMs;
  let currentEnd = first.endMs;
  for (const interval of ordered.slice(1)) {
    if (interval.startMs > currentEnd) {
      merged.push({ endMs: currentEnd, startMs: currentStart });
      currentStart = interval.startMs;
      currentEnd = interval.endMs;
      continue;
    }
    currentEnd = Math.max(currentEnd, interval.endMs);
  }
  merged.push({ endMs: currentEnd, startMs: currentStart });
  return merged;
};

export const openCodeActivityDuration = (intervals: readonly OpenCodeMillisecondInterval[]): number =>
  mergeOpenCodeActivityIntervals(intervals).reduce((total, interval) => total + interval.endMs - interval.startMs, 0);

export const openCodeParentKind = (
  parentId: string | null,
  userMessageIds: ReadonlySet<string>,
  directUserMessageIds: ReadonlySet<string>,
): OpenCodeParentKind => {
  if (parentId === null || !userMessageIds.has(parentId)) {
    return 'unresolved';
  }
  return directUserMessageIds.has(parentId) ? 'human' : 'internal';
};

export const buildOpenCodeProjectionSummary = (
  facts: readonly OpenCodeMessageFact[],
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
): OpenCodeProjectionSummary | null => {
  if (facts.length === 0) {
    return null;
  }
  const modelSegments = new Map<string, UsageModelSegment>();
  const modelWeights = new Map<string, number>();
  const providerCosts = new Map<string, number>();
  const providerCostsKnown = new Map<string, boolean>();
  const models: string[] = [];
  const tokens: SessionDetailTokenCounts = { cacheRead: 0, cacheWrite: 0, input: 0, output: 0, total: 0 };
  let reportedCost = 0;
  let reportedCostKnown = true;
  let startMs: number | null = null;
  let endMs: number | null = null;
  let partial = false;
  const intervals: OpenCodeMillisecondInterval[] = [];
  for (const fact of facts) {
    const nextValues = {
      cacheRead: addNonNegativeSafeIntegers(tokens.cacheRead, fact.tokens.cacheRead),
      cacheWrite: addNonNegativeSafeIntegers(tokens.cacheWrite, fact.tokens.cacheWrite),
      input: addNonNegativeSafeIntegers(tokens.input, fact.tokens.input),
      output: addNonNegativeSafeIntegers(tokens.output, fact.tokens.output),
      total: addNonNegativeSafeIntegers(tokens.total, fact.tokens.total),
      reportedCost: addNonNegativeFiniteNumbers(reportedCost, fact.cost),
      providerCost: addNonNegativeFiniteNumbers(providerCosts.get(fact.providerId) ?? 0, fact.cost),
      modelWeight: addNonNegativeSafeIntegers(modelWeights.get(fact.model) ?? 0, fact.tokens.total),
    };
    if (
      !(
        nextValues.cacheRead.ok &&
        nextValues.cacheWrite.ok &&
        nextValues.input.ok &&
        nextValues.output.ok &&
        nextValues.total.ok &&
        nextValues.reportedCost.ok &&
        nextValues.providerCost.ok &&
        nextValues.modelWeight.ok
      )
    ) {
      return null;
    }
    tokens.cacheRead = nextValues.cacheRead.value;
    tokens.cacheWrite = nextValues.cacheWrite.value;
    tokens.input = nextValues.input.value;
    tokens.output = nextValues.output.value;
    tokens.total = nextValues.total.value;
    reportedCost = nextValues.reportedCost.value;
    reportedCostKnown = reportedCostKnown && fact.reportedCostKnown;
    providerCosts.set(fact.providerId, nextValues.providerCost.value);
    providerCostsKnown.set(
      fact.providerId,
      (providerCostsKnown.get(fact.providerId) ?? true) && fact.reportedCostKnown,
    );
    modelWeights.set(fact.model, nextValues.modelWeight.value);
    if (!models.includes(fact.model)) {
      models.push(fact.model);
    }
    const pricingAt = fact.completedMs ?? fact.createdMs;
    const pricing = priceFor(fact.modelId, { at: pricingAt === null ? null : new Date(pricingAt) });
    const current = modelSegments.get(fact.model) ?? {
      costApprox: 0,
      costKnown: true,
      model: fact.model,
      tokCr: 0,
      tokCw: 0,
      tokIn: 0,
      tokOut: 0,
    };
    const costApprox = addNonNegativeFiniteNumbers(
      current.costApprox,
      pricing.known
        ? approxCost(pricing.rates, {
            cr: fact.tokens.cacheRead,
            cw: fact.tokens.cacheWrite,
            in: fact.tokens.input,
            out: fact.tokens.output,
          })
        : 0,
    );
    const segmentValues = {
      cr: addNonNegativeSafeIntegers(current.tokCr, fact.tokens.cacheRead),
      cw: addNonNegativeSafeIntegers(current.tokCw, fact.tokens.cacheWrite),
      in: addNonNegativeSafeIntegers(current.tokIn, fact.tokens.input),
      out: addNonNegativeSafeIntegers(current.tokOut, fact.tokens.output),
    };
    if (!(costApprox.ok && segmentValues.cr.ok && segmentValues.cw.ok && segmentValues.in.ok && segmentValues.out.ok)) {
      return null;
    }
    modelSegments.set(fact.model, {
      ...current,
      costApprox: costApprox.value,
      costKnown: current.costKnown && (fact.tokens.total === 0 || pricing.known),
      tokCr: segmentValues.cr.value,
      tokCw: segmentValues.cw.value,
      tokIn: segmentValues.in.value,
      tokOut: segmentValues.out.value,
    });
    if (fact.createdMs === null) {
      partial = true;
    } else {
      startMs = startMs === null ? fact.createdMs : Math.min(startMs, fact.createdMs);
      const observedEnd = fact.completedMs ?? fact.createdMs;
      endMs = endMs === null ? observedEnd : Math.max(endMs, observedEnd);
      if (fact.completedMs !== null && fact.completedMs >= fact.createdMs) {
        intervals.push({ endMs: fact.completedMs, startMs: fact.createdMs });
      } else if (fact.completedMs !== null || !fact.compaction) {
        // A compaction never records its completion: that alone says nothing about its counters.
        partial = true;
      }
    }
  }
  const dominantModel = dominant(modelWeights) ?? models[0] ?? '?/?';
  const separator = dominantModel.indexOf('/');
  return {
    calls: facts.length,
    costApprox: [...modelSegments.values()].reduce((total, segment) => total + segment.costApprox, 0),
    costKnown: [...modelSegments.values()].every((segment) => segment.costKnown),
    dominantModelId: dominantModel.slice(separator + 1),
    dominantProviderId: dominantModel.slice(0, separator),
    durationMs: openCodeActivityDuration(intervals),
    endMs,
    modelSegments: models.flatMap((model) => {
      const segment = modelSegments.get(model);
      return segment ? [segment] : [];
    }),
    models,
    partial,
    providerCosts,
    providerCostsKnown,
    reportedCost,
    reportedCostKnown,
    startMs,
    tokens,
  };
};
