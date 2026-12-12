import { isRecord } from './datasets';
import { modelGroupKey } from './model-identity';
import { approxCost, priceFor } from './pricing';
import { type ApiPriceMeasurement, apiPriceMeasurement, combineApiPriceMeasurements } from './provenance';
import type {
  OriginProvenanceKind,
  Row,
  SessionOrigin,
  TitleSource,
  UsageModelSegment,
  UsageRow,
  UsageRowSource,
} from './types';

/**
 * The Desktop collector clamps a title to `WORK_ATTENTION_BOUNDS.maxShortText` before it is stored; the
 * overlay holds to the same bound. Stated here rather than imported: this module is in the browser's first
 * load and the Work attention contract is not (a test pins the two equal).
 */
export const MAX_CLAUDE_DESKTOP_TITLE_LENGTH = 256;

const parseUniqueModelList = (value: unknown): string[] | null => {
  if (!(Array.isArray(value) && value.length > 0)) {
    return null;
  }
  const models: string[] = [];
  const seen = new Set<string>();
  for (const candidate of value) {
    if (typeof candidate !== 'string' || candidate.length === 0 || seen.has(candidate)) {
      return null;
    }
    seen.add(candidate);
    models.push(candidate);
  }
  return models;
};

/** Check the model and segment names in stored reports and collector caches before revival. */
export const hasCoherentModelIdentity = (value: Record<string, unknown>): boolean => {
  const model = value.model;
  if (!(typeof model === 'string' && model.length > 0)) {
    return false;
  }
  const models = value.models === undefined ? undefined : parseUniqueModelList(value.models);
  if (models === null || (models !== undefined && !models.includes(model))) {
    return false;
  }
  if (value.modelSegments === undefined) {
    return true;
  }
  if (!Array.isArray(value.modelSegments)) {
    return false;
  }
  const segmentModels = value.modelSegments.flatMap((segment) =>
    isRecord(segment) && typeof segment.model === 'string' ? [segment.model] : [],
  );
  const uniqueSegmentModels = parseUniqueModelList(segmentModels);
  if (uniqueSegmentModels === null || !uniqueSegmentModels.includes(model)) {
    return false;
  }
  return (
    models === undefined ||
    (models.length === uniqueSegmentModels.length &&
      models.every((candidate, index) => candidate === uniqueSegmentModels[index]))
  );
};

export interface TokenCounts {
  cr: number;
  cw: number;
  in: number;
  out: number;
}

export type UsageCostInput =
  | { readonly _tag: 'ActualCost'; readonly amount: number | null }
  | { readonly _tag: 'ApproximateApiCost' };

export const actualCost = (amount: number | null): UsageCostInput => ({ _tag: 'ActualCost', amount });
export const approximateApiCost: UsageCostInput = { _tag: 'ApproximateApiCost' };

export interface UsageRowInput {
  ambiguous?: boolean;
  calls: number;
  cost: UsageCostInput;
  /** Sum of segments with known API pricing; a lower bound when costKnown is false. */
  costApprox?: number;
  /** True only when every token-bearing segment has known API pricing. */
  costKnown?: boolean;
  costQuota?: number | null;
  date: Date | null;
  durationMs?: number | null;
  endDate: Date | null;
  harness: string;
  linesAdded?: number | null;
  linesDeleted?: number | null;
  model: string;
  modelSegments?: UsageModelSegment[];
  models?: string[];
  name: string;
  origin?: SessionOrigin;
  originProvenance?: OriginProvenanceKind;
  partial?: boolean;
  pricingModel?: string;
  project?: string | null;
  provider: string;
  subagent?: boolean;
  titleSource?: TitleSource;
  tokens: TokenCounts;
  tools?: number;
  turns?: number;
  usageUnavailable?: boolean;
}

export interface UsageRowLineDelta {
  added: number;
  deleted: number;
  present: boolean;
  total: number;
}

export const tokenTotal = (tokens: TokenCounts) => tokens.in + tokens.out + tokens.cr + tokens.cw;

export const MAX_USAGE_MODEL_SEGMENTS = 64;
export const UNSEGMENTED_MULTI_MODEL_LABEL = '(multi-model, unsegmented)';

type ModelSegmentRow = Pick<
  Row,
  'costApprox' | 'costKnown' | 'model' | 'modelSegments' | 'models' | 'tokCr' | 'tokCw' | 'tokIn' | 'tokOut'
>;

const fallbackModelSegment = (row: ModelSegmentRow): UsageModelSegment => ({
  costApprox: row.costApprox,
  costKnown: row.costKnown,
  model: row.models && new Set(row.models).size > 1 ? UNSEGMENTED_MULTI_MODEL_LABEL : (row.models?.[0] ?? row.model),
  tokCr: row.tokCr,
  tokCw: row.tokCw,
  tokIn: row.tokIn,
  tokOut: row.tokOut,
});

/**
 * Returns truthful model contributions for analytics. Legacy multi-model rows
 * without segment attribution stay in an explicit unsegmented bucket instead
 * of assigning all of their usage to the dominant model.
 */
export const usageRowModelSegments = (row: ModelSegmentRow): readonly UsageModelSegment[] =>
  row.modelSegments?.length ? row.modelSegments : [fallbackModelSegment(row)];

const segmentCostKnown = (segment: UsageModelSegment): boolean =>
  tokenTotal({ cr: segment.tokCr, cw: segment.tokCw, in: segment.tokIn, out: segment.tokOut }) === 0 ||
  segment.costKnown;

/** What plan 150's test reads to tell that a Codex fork's usage is owned by its root (Work volume and report). */
export interface CodexForkUsageFacts {
  readonly costKnown: boolean;
  /** The harness key (`source.harnessKey`), not the harness label. */
  readonly harness: string;
  /** `modelSegments` is present, whatever its length; only an absent key means none (`json_type IS NULL`). */
  readonly hasModelSegments: boolean;
  /** The session declares a parent (`source.parentSourceSessionId` is not null). */
  readonly hasParent: boolean;
  readonly usageUnavailable: boolean;
}

/**
 * The row has the shape of a Codex fork whose usage its root owns: the collector writes such a fork with zero
 * tokens, no model segments, a known zero cost and `usageUnavailable`, because its root's counters already hold
 * its usage. Only a candidate: it is covered when its campaign root is a measured session of the same aggregate.
 */
export const codexForkUsageOwnedByRoot = (facts: CodexForkUsageFacts): boolean =>
  facts.harness === 'codex' && facts.usageUnavailable && facts.costKnown && facts.hasParent && !facts.hasModelSegments;

const combineModelSegments = (model: string, segments: readonly UsageModelSegment[]): UsageModelSegment => {
  const combined: UsageModelSegment = {
    costApprox: 0,
    costKnown: true,
    model,
    tokCr: 0,
    tokCw: 0,
    tokIn: 0,
    tokOut: 0,
  };
  for (const segment of segments) {
    combined.costApprox += segment.costApprox;
    combined.costKnown = combined.costKnown && segmentCostKnown(segment);
    combined.tokCr += segment.tokCr;
    combined.tokCw += segment.tokCw;
    combined.tokIn += segment.tokIn;
    combined.tokOut += segment.tokOut;
  }
  return combined;
};

const mergeDuplicateModelSegments = (segments: readonly UsageModelSegment[]): UsageModelSegment[] => {
  const segmentsByModel = new Map<string, UsageModelSegment[]>();
  for (const segment of segments) {
    const matchingSegments = segmentsByModel.get(segment.model) ?? [];
    matchingSegments.push(segment);
    segmentsByModel.set(segment.model, matchingSegments);
  }
  return [...segmentsByModel].map(([model, matchingSegments]) => combineModelSegments(model, matchingSegments));
};

const boundedModelSegments = (segments: readonly UsageModelSegment[], dominantModel: string): UsageModelSegment[] => {
  const mergedSegments = mergeDuplicateModelSegments(segments);
  if (mergedSegments.length <= MAX_USAGE_MODEL_SEGMENTS) {
    return mergedSegments;
  }

  const explicitSegmentLimit = MAX_USAGE_MODEL_SEGMENTS - 1;
  const explicitCandidates = mergedSegments.filter((segment) => segment.model !== UNSEGMENTED_MULTI_MODEL_LABEL);
  const retainedSegments = explicitCandidates.slice(0, explicitSegmentLimit);
  const dominantSegment = explicitCandidates.find((segment) => segment.model === dominantModel);
  if (dominantSegment && !retainedSegments.some((segment) => segment.model === dominantModel)) {
    retainedSegments[retainedSegments.length - 1] = dominantSegment;
  }
  const retainedModels = new Set(retainedSegments.map((segment) => segment.model));
  const overflowSegments = mergedSegments.filter((segment) => !retainedModels.has(segment.model));
  return [...retainedSegments, combineModelSegments(UNSEGMENTED_MULTI_MODEL_LABEL, overflowSegments)];
};

export interface UsageModelContribution extends UsageModelSegment {
  key: string;
}

/** Combines source model variants that share the same presentation key. */
export const usageRowModelContributions = (row: ModelSegmentRow): UsageModelContribution[] => {
  const contributions = new Map<string, UsageModelContribution>();
  for (const segment of usageRowModelSegments(row)) {
    const key = modelGroupKey(segment.model);
    const current = contributions.get(key) ?? {
      costApprox: 0,
      costKnown: true,
      key,
      model: segment.model,
      tokCr: 0,
      tokCw: 0,
      tokIn: 0,
      tokOut: 0,
    };
    current.costApprox += segment.costApprox;
    current.costKnown = current.costKnown && segmentCostKnown(segment);
    current.tokCr += segment.tokCr;
    current.tokCw += segment.tokCw;
    current.tokIn += segment.tokIn;
    current.tokOut += segment.tokOut;
    contributions.set(key, current);
  }
  return [...contributions.values()];
};

const segmentTokenCounts = (segments: readonly UsageModelSegment[]): TokenCounts => {
  const tokens: TokenCounts = { cr: 0, cw: 0, in: 0, out: 0 };
  for (const segment of segments) {
    tokens.cr += segment.tokCr;
    tokens.cw += segment.tokCw;
    tokens.in += segment.tokIn;
    tokens.out += segment.tokOut;
  }
  return tokens;
};

const costActual = (cost: UsageCostInput, costApprox: number, costKnown: boolean) => {
  if (cost._tag !== 'ApproximateApiCost') {
    return cost.amount;
  }
  return costKnown ? costApprox : null;
};

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
export const normalizeUsageRow = (input: UsageRowInput): Row => {
  const { rates, known } = priceFor(input.pricingModel ?? input.model, { at: input.endDate ?? input.date });
  const segments = input.modelSegments?.length ? boundedModelSegments(input.modelSegments, input.model) : undefined;
  const segmentModels = segments?.map((segment) => segment.model);
  const model = segmentModels?.includes(input.model) ? input.model : (segmentModels?.[0] ?? input.model);
  const models = input.models === undefined ? undefined : (segmentModels ?? [...new Set([model, ...input.models])]);
  const tokens = segments ? segmentTokenCounts(segments) : input.tokens;
  const costApprox = segments
    ? segments.reduce((total, segment) => total + segment.costApprox, 0)
    : (input.costApprox ?? approxCost(rates, input.tokens));
  const normalizedCostKnown = segments ? segments.every(segmentCostKnown) : (input.costKnown ?? known);
  let computedDurationMs = input.durationMs;
  if (computedDurationMs === undefined) {
    computedDurationMs = input.date && input.endDate ? input.endDate.getTime() - input.date.getTime() : null;
  }
  // A duration where the end precedes the start is not a real elapsed time (clock skew or
  // reversed source timestamps); treat it as unknown so it never persists as a negative metric.
  const durationMs = computedDurationMs !== null && computedDurationMs >= 0 ? computedDurationMs : null;

  return {
    date: input.date,
    endDate: input.endDate,
    harness: input.harness,
    provider: input.provider,
    name: input.name,
    ...(input.origin === undefined ? {} : { origin: input.origin }),
    ...(input.originProvenance === undefined ? {} : { originProvenance: input.originProvenance }),
    model,
    ...(segments === undefined ? {} : { modelSegments: segments }),
    ...(models === undefined ? {} : { models }),
    project: input.project ?? '',
    tokIn: tokens.in,
    tokOut: tokens.out,
    tokCr: tokens.cr,
    tokCw: tokens.cw,
    costActual: costActual(input.cost, costApprox, normalizedCostKnown),
    ...(input.costQuota === undefined ? {} : { costQuota: input.costQuota }),
    costApprox,
    costKnown: normalizedCostKnown,
    calls: input.calls,
    durationMs,
    turns: input.turns ?? 0,
    tools: input.tools ?? 0,
    linesAdded: input.linesAdded ?? null,
    linesDeleted: input.linesDeleted ?? null,
    ...(input.subagent === undefined ? {} : { subagent: input.subagent }),
    ...(input.partial === undefined ? {} : { partial: input.partial }),
    ...(input.usageUnavailable === undefined ? {} : { usageUnavailable: input.usageUnavailable }),
    ...(input.ambiguous === undefined ? {} : { ambiguous: input.ambiguous }),
    ...(input.titleSource === undefined ? {} : { titleSource: input.titleSource }),
  };
};

export const usageRowTokens = (row: Row): TokenCounts => ({
  in: row.tokIn,
  out: row.tokOut,
  cr: row.tokCr,
  cw: row.tokCw,
});

export const usageRowTokenTotal = (row: Row) => tokenTotal(usageRowTokens(row));
export const usageRowFreshTokens = (row: Row) => row.tokIn + row.tokOut + row.tokCw;
export const usageRowCacheReadTokens = (row: Row) => row.tokCr;
export const usageRowActiveDate = (row: Row) => row.endDate ?? row.date;

export const usageRowIsRecent = (row: Row, now = Date.now(), windowMs = 5 * 60_000) => {
  const activeAt = usageRowActiveDate(row)?.getTime() ?? 0;
  return activeAt >= now - windowMs;
};

export const usageRowLineDelta = (row: Row): UsageRowLineDelta => {
  const present = row.linesAdded != null || row.linesDeleted != null;
  const added = row.linesAdded ?? 0;
  const deleted = row.linesDeleted ?? 0;
  return { present, added, deleted, total: added + deleted };
};

export const usageRowPricedCost = (row: Row) => (row.costKnown ? row.costApprox : null);

const usageSegmentFreshTokens = (segment: UsageModelSegment): number => segment.tokIn + segment.tokOut + segment.tokCw;

export const usageModelSegmentApiPriceMeasurement = (segment: UsageModelSegment): ApiPriceMeasurement =>
  apiPriceMeasurement({
    costKnown: segmentCostKnown(segment),
    freshTokens: usageSegmentFreshTokens(segment),
    knownCost: segment.costApprox,
  });

/** Preserves price coverage before source variants collapse to one model key. */
export const usageRowModelApiPriceMeasurements = (row: ModelSegmentRow): ReadonlyMap<string, ApiPriceMeasurement> => {
  const measurements = new Map<string, ApiPriceMeasurement>();
  for (const segment of usageRowModelSegments(row)) {
    const key = modelGroupKey(segment.model);
    const current = measurements.get(key);
    const segmentMeasurement = usageModelSegmentApiPriceMeasurement(segment);
    measurements.set(key, current ? combineApiPriceMeasurements([current, segmentMeasurement]) : segmentMeasurement);
  }
  return measurements;
};

/** Returns the segment-accurate API-price measurement for one usage row. */
export const usageRowApiPriceMeasurement = (row: ModelSegmentRow): ApiPriceMeasurement =>
  combineApiPriceMeasurements(usageRowModelSegments(row).map(usageModelSegmentApiPriceMeasurement));

export const usageRowSessionLabel = (row: Row): string => row.name;

/**
 * The key of a Claude CLI session in a Desktop title map. The pair is encoded as a JSON array, so no
 * machine id or session id can join with another pair into the same key (`a` with `b/c` and `a/b`
 * with `c` stay apart).
 */
export const claudeDesktopTitleKey = (machineId: string, cliSessionId: string): string =>
  JSON.stringify([machineId, cliSessionId]);

/**
 * Names id-titled Claude Sessions with the title Claude Desktop gave them (ADR 0050, amended
 * 2026-12-06). Only a row with `source.harnessKey === 'claude'` (never the display label in
 * `harness`), `titleSource === 'id'` and a non-empty title for its machine and session changes: its
 * `name`, so its session label, becomes the trimmed, bounded title and its `titleSource` becomes
 * `'desktop'`. A title the transcript declared (`ai`), a first prompt or an agent role is never
 * overwritten. Rows are never mutated; unchanged rows are returned as they are.
 */
export const withClaudeDesktopTitles = <Value extends UsageRow & { readonly source: UsageRowSource }>(
  rows: readonly Value[],
  titles: ReadonlyMap<string, string>,
): Value[] =>
  rows.map((row) => {
    const { harnessKey, machineId, sourceSessionId } = row.source;
    if (harnessKey !== 'claude' || row.titleSource !== 'id' || !machineId || !sourceSessionId) {
      return row;
    }
    const title = titles
      .get(claudeDesktopTitleKey(machineId, sourceSessionId))
      ?.trim()
      .slice(0, MAX_CLAUDE_DESKTOP_TITLE_LENGTH)
      .trim();
    return title ? { ...row, name: title, titleSource: 'desktop' } : row;
  });
