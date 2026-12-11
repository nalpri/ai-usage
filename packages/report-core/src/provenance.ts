import * as Schema from 'effect/Schema';
import * as SchemaGetter from 'effect/SchemaGetter';
import * as SchemaTransformation from 'effect/SchemaTransformation';
import { rowHarnessKey } from './harness-metadata';
import type { OriginProvenanceKind, UsageRow } from './types';

export type UsageMetricKey =
  | 'title'
  | 'origin'
  | 'tokens'
  | 'api-value'
  | 'actual-cost'
  | 'subscription-value'
  | 'duration'
  | 'calls'
  | 'turns'
  | 'tools'
  | 'lines';

export type UsageProvenanceKind =
  | OriginProvenanceKind
  | 'title-derived'
  | 'title-desktop'
  | 'usage-unavailable'
  | 'reconciliation-ambiguous'
  | 'partial-session'
  | 'partial-api-price'
  | 'unknown-api-price'
  | 'unknown-actual-cost'
  | 'unknown-subscription-value'
  | 'partial-actual-cost'
  | 'partial-subscription-value';

export type ApiPriceMeasurementState = 'measured' | 'partially measured' | 'zero';

/**
 * A priced aggregate always carries the known subtotal and the amount of fresh
 * work that could not be priced. The state prevents an incomplete $0 subtotal
 * from being presented as genuinely zero work.
 */
export interface ApiPriceMeasurement {
  knownCost: number;
  state: ApiPriceMeasurementState;
  unpricedFreshTokens: number;
}

export interface ApiPriceMeasurementInput {
  costKnown: boolean;
  freshTokens: number;
  knownCost: number;
}

const API_PRICE_MEASUREMENT_STATES = [
  'measured',
  'partially measured',
  'zero',
] as const satisfies readonly ApiPriceMeasurementState[];
const apiPriceMeasurementStates = new Set<ApiPriceMeasurementState>(API_PRICE_MEASUREMENT_STATES);

export const parseApiPriceMeasurement = (value: unknown): ApiPriceMeasurement => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('API price measurement must be an object');
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (
    keys.length !== 3 ||
    !Object.hasOwn(record, 'knownCost') ||
    !Object.hasOwn(record, 'state') ||
    !Object.hasOwn(record, 'unpricedFreshTokens')
  ) {
    throw new Error('API price measurement contains unknown or missing fields');
  }
  const { knownCost, state, unpricedFreshTokens } = record;
  if (!(typeof knownCost === 'number' && Number.isFinite(knownCost) && knownCost >= 0)) {
    throw new Error('API price measurement known cost must be non-negative and finite');
  }
  if (
    !(typeof unpricedFreshTokens === 'number' && Number.isSafeInteger(unpricedFreshTokens) && unpricedFreshTokens >= 0)
  ) {
    throw new Error('API price measurement unpriced tokens must be a non-negative safe integer');
  }
  if (!(typeof state === 'string' && apiPriceMeasurementStates.has(state as ApiPriceMeasurementState))) {
    throw new Error('API price measurement state is invalid');
  }
  if ((state === 'zero') !== (knownCost === 0 && state !== 'partially measured')) {
    throw new Error('API price measurement zero state is inconsistent');
  }
  if (state !== 'partially measured' && unpricedFreshTokens !== 0) {
    throw new Error('API price measurement unpriced volume is inconsistent');
  }
  return Object.freeze({ knownCost, state: state as ApiPriceMeasurementState, unpricedFreshTokens });
};

/**
 * `parseApiPriceMeasurement`'s decision as a schema, decoded to what the parser returns: a frozen value in
 * its key order. The parser keeps its own checks, on the hot path of every priced aggregate, and its
 * messages; `provenance.test.ts` holds the two to the same decision and value on plain JSON values (the
 * schema also refuses a symbol key, which the parser's `Object.keys` never sees). Decode only.
 */
export const ApiPriceMeasurementSchema = Schema.Struct({
  knownCost: Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0)),
  state: Schema.Literals(API_PRICE_MEASUREMENT_STATES),
  unpricedFreshTokens: Schema.Number.check(
    Schema.makeFilter((value: number) => Number.isSafeInteger(value) && value >= 0, {
      expected: 'a non-negative safe integer',
    }),
  ),
})
  .check(
    Schema.makeFilter(
      ({ knownCost, state, unpricedFreshTokens }) =>
        (state === 'zero') === (knownCost === 0 && state !== 'partially measured') &&
        (state === 'partially measured' || unpricedFreshTokens === 0),
      { expected: 'a state that matches the known cost and the unpriced volume' },
    ),
  )
  .pipe(
    Schema.decodeTo(
      Schema.declare((value: unknown): value is ApiPriceMeasurement => typeof value === 'object' && value !== null, {
        expected: 'a normalized API price measurement',
      }),
      SchemaTransformation.makeTransformation({
        decode: SchemaGetter.transform(
          ({ knownCost, state, unpricedFreshTokens }: ApiPriceMeasurement): ApiPriceMeasurement =>
            Object.freeze({ knownCost, state, unpricedFreshTokens }),
        ),
        encode: SchemaGetter.forbiddenEncoding,
      }),
    ),
  );

const apiPriceMeasurementState = (costKnown: boolean, knownCost: number): ApiPriceMeasurementState => {
  if (!costKnown) {
    return 'partially measured';
  }
  return knownCost === 0 ? 'zero' : 'measured';
};

export const apiPriceMeasurement = ({
  costKnown,
  freshTokens,
  knownCost,
}: ApiPriceMeasurementInput): ApiPriceMeasurement =>
  parseApiPriceMeasurement({
    knownCost,
    state: apiPriceMeasurementState(costKnown, knownCost),
    unpricedFreshTokens: costKnown ? 0 : freshTokens,
  });

export const combineApiPriceMeasurements = (measurements: Iterable<ApiPriceMeasurement>): ApiPriceMeasurement => {
  let knownCost = 0;
  let partiallyMeasured = false;
  let unpricedFreshTokens = 0;
  for (const measurement of measurements) {
    const parsed = parseApiPriceMeasurement(measurement);
    knownCost += parsed.knownCost;
    partiallyMeasured ||= parsed.state === 'partially measured';
    unpricedFreshTokens += parsed.unpricedFreshTokens;
  }
  return parseApiPriceMeasurement({
    knownCost,
    state: apiPriceMeasurementState(!partiallyMeasured, knownCost),
    unpricedFreshTokens,
  });
};

export const PARTIALLY_MEASURED_LABEL = 'Partially measured';

export const partiallyMeasuredApiPriceDescription = (formattedTokenCount: string): string =>
  `${PARTIALLY_MEASURED_LABEL} — ${formattedTokenCount} tokens in this slice come from models with no published price. Their work is counted, their value is not.`;

export interface UsageRowProvenance {
  appliesTo: UsageMetricKey[];
  description: string;
  kind: UsageProvenanceKind;
  label: string;
  severity: 'info' | 'warning';
}

export interface UsageProvenanceInput {
  ambiguous?: boolean;
  /** Campaign rows only: members that reported no actual cost beside a known subtotal. */
  campaignActualUnknownCount?: number;
  /** Campaign rows only: members that reported no subscription value beside a known subtotal. */
  campaignQuotaUnknownCount?: number;
  costActual: number | null;
  costApprox: number;
  costKnown: boolean;
  costQuota?: number | null;
  harness?: string;
  origin?: UsageRow['origin'];
  originProvenance?: OriginProvenanceKind;
  partial?: boolean;
  /** The source harness key, when the row was read from one; preferred over the `harness` label. */
  source?: { readonly harnessKey: string };
  titleSource?: UsageRow['titleSource'];
  usageUnavailable?: boolean;
}

const COUNTERS_AND_AGGREGATES: UsageMetricKey[] = [
  'tokens',
  'api-value',
  'actual-cost',
  'subscription-value',
  'calls',
  'turns',
  'tools',
  'lines',
];

const USAGE_UNAVAILABLE_METRICS: UsageMetricKey[] = [
  'tokens',
  'api-value',
  'actual-cost',
  'subscription-value',
  'calls',
  'tools',
];

const hasOwn = (row: UsageProvenanceInput, key: keyof UsageProvenanceInput) => Object.hasOwn(row, key);

const partialCampaignCostDescription = (unknownCount: number): string =>
  `This is a known subtotal; ${unknownCount} ${unknownCount === 1 ? 'session' : 'sessions'} reported no amount.`;

/** A campaign actual or subscription value summed over some members only is a lower bound (ADR 0016). */
const partialCampaignCostProvenance = (row: UsageProvenanceInput): UsageRowProvenance[] => [
  ...(row.campaignActualUnknownCount === undefined
    ? []
    : [
        {
          appliesTo: ['actual-cost'] satisfies UsageMetricKey[],
          description: partialCampaignCostDescription(row.campaignActualUnknownCount),
          kind: 'partial-actual-cost' as const,
          label: 'Partial actual cost',
          severity: 'warning' as const,
        },
      ]),
  ...(row.campaignQuotaUnknownCount === undefined
    ? []
    : [
        {
          appliesTo: ['subscription-value'] satisfies UsageMetricKey[],
          description: partialCampaignCostDescription(row.campaignQuotaUnknownCount),
          kind: 'partial-subscription-value' as const,
          label: 'Partial subscription value',
          severity: 'warning' as const,
        },
      ]),
];

export const originProvenanceFor = (kind: OriginProvenanceKind): UsageRowProvenance => {
  // biome-ignore lint/style/useDefaultSwitchClause: Exhaustive by type so a future kind fails compilation.
  switch (kind) {
    case 'origin-unsupported':
      return {
        appliesTo: ['origin'],
        description: 'Origin unsupported — this harness does not record how a session was started.',
        kind,
        label: 'Origin unsupported',
        severity: 'info',
      };
    case 'origin-absent':
      return {
        appliesTo: ['origin'],
        description: 'Origin not declared — this session records no origin, and it has no parent to infer one from.',
        kind,
        label: 'Origin not declared',
        severity: 'info',
      };
    case 'origin-degraded':
      return {
        appliesTo: ['origin'],
        description:
          'Origin unavailable — this row came from a reduced history read, so its origin could not be determined.',
        kind,
        label: 'Origin unavailable',
        severity: 'warning',
      };
  }
};

export const provenanceForUsageRow = (row: UsageProvenanceInput): UsageRowProvenance[] => {
  const provenance: UsageRowProvenance[] = [];

  if (row.origin === undefined && row.originProvenance !== undefined) {
    provenance.push(originProvenanceFor(row.originProvenance));
  }

  if (row.titleSource === 'desktop') {
    provenance.push({
      kind: 'title-desktop',
      appliesTo: ['title'],
      severity: 'info',
      label: 'Claude Desktop title',
      description: 'This title comes from the Claude Desktop session list, not from the transcript.',
    });
  } else if (row.titleSource !== 'ai') {
    provenance.push({
      kind: 'title-derived',
      appliesTo: ['title'],
      severity: 'info',
      label: 'Derived title',
      description: 'This title was derived from available session metadata rather than an explicit AI title.',
    });
  }

  if (row.usageUnavailable) {
    provenance.push({
      kind: 'usage-unavailable',
      appliesTo: USAGE_UNAVAILABLE_METRICS,
      severity: 'warning',
      label: 'Usage unavailable',
      description: 'This harness did not expose usage details for these metrics.',
    });
  }

  if (row.partial) {
    const openCode = rowHarnessKey(row) === 'opencode';
    const appliesTo: UsageMetricKey[] = openCode ? ['duration'] : COUNTERS_AND_AGGREGATES;
    provenance.push({
      kind: 'partial-session',
      appliesTo,
      severity: 'warning',
      label: 'Partial session',
      description: openCode
        ? 'Recorded time may be missing an open or unusable assistant interval.'
        : 'This row may be missing part of the session data for counters and aggregate metrics.',
    });
  }

  if (row.ambiguous) {
    provenance.push({
      kind: 'reconciliation-ambiguous',
      appliesTo: COUNTERS_AND_AGGREGATES,
      severity: 'warning',
      label: 'Ambiguous reconciliation',
      description: 'This row was reconciled from ambiguous source data; counters and aggregates are best effort.',
    });
  }

  if (!row.costKnown) {
    if (row.costApprox > 0) {
      provenance.push({
        kind: 'partial-api-price',
        appliesTo: ['api-value'],
        severity: 'warning',
        label: 'Partial API value',
        description: 'This is a known subtotal; one or more model prices are unavailable.',
      });
    } else {
      provenance.push({
        kind: 'unknown-api-price',
        appliesTo: ['api-value'],
        severity: 'warning',
        label: 'Unknown API price',
        description: 'No known API price was available for this model.',
      });
    }
  }

  if (row.costActual == null) {
    provenance.push({
      kind: 'unknown-actual-cost',
      appliesTo: ['actual-cost'],
      severity: 'warning',
      label: 'Unknown actual cost',
      description: 'No actual charged cost was available for this session.',
    });
  }

  if (hasOwn(row, 'costQuota') && row.costQuota == null) {
    provenance.push({
      kind: 'unknown-subscription-value',
      appliesTo: ['subscription-value'],
      severity: 'warning',
      label: 'Unknown subscription value',
      description: 'This row declares subscription value, but the value is unavailable.',
    });
  }

  provenance.push(...partialCampaignCostProvenance(row));
  return provenance;
};

export const provenanceForMetric = (row: UsageProvenanceInput, metricKey: UsageMetricKey): UsageRowProvenance[] =>
  provenanceForUsageRow(row).filter((item) => item.appliesTo.includes(metricKey));
