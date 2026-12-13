import { describe, expect, test } from 'bun:test';
import * as Result from 'effect/Result';
import {
  type ApiPriceMeasurement,
  ApiPriceMeasurementSchema,
  apiPriceMeasurement,
  combineApiPriceMeasurements,
  parseApiPriceMeasurement,
  partiallyMeasuredApiPriceDescription,
  provenanceForMetric,
  provenanceForUsageRow,
} from './provenance';
import { decodeOwned } from './schema-boundary';
import type { Row } from './types';

const row = (overrides: Partial<Row> = {}): Row => ({
  date: new Date('2026-01-01T00:00:00.000Z'),
  endDate: new Date('2026-01-01T00:01:00.000Z'),
  harness: 'Codex',
  provider: 'Codex API',
  name: 'fixture',
  model: 'gpt-5.3-codex',
  project: 'ai-usage',
  tokIn: 100,
  tokOut: 50,
  tokCr: 0,
  tokCw: 0,
  costActual: 1,
  costApprox: 1,
  costKnown: true,
  calls: 1,
  durationMs: 60_000,
  turns: 1,
  tools: 2,
  linesAdded: 1,
  linesDeleted: 0,
  titleSource: 'ai',
  ...overrides,
});

describe('usage row provenance', () => {
  test('rejects internally inconsistent API price measurements', () => {
    expect(() => parseApiPriceMeasurement({ knownCost: 0, state: 'measured', unpricedFreshTokens: 0 })).toThrow(
      'zero state',
    );
    expect(() => parseApiPriceMeasurement({ knownCost: 2, state: 'measured', unpricedFreshTokens: 1 })).toThrow(
      'unpriced volume',
    );
  });

  test('distinguishes measured, partially measured, and genuine zero aggregates', () => {
    const measured = apiPriceMeasurement({ costKnown: true, freshTokens: 10, knownCost: 2 });
    const unpriced = apiPriceMeasurement({ costKnown: false, freshTokens: 57_500_000, knownCost: 0 });

    expect(measured).toEqual({ knownCost: 2, state: 'measured', unpricedFreshTokens: 0 });
    expect(unpriced).toEqual({
      knownCost: 0,
      state: 'partially measured',
      unpricedFreshTokens: 57_500_000,
    });
    expect(combineApiPriceMeasurements([measured, unpriced])).toEqual({
      knownCost: 2,
      state: 'partially measured',
      unpricedFreshTokens: 57_500_000,
    });
    expect(combineApiPriceMeasurements([])).toEqual({
      knownCost: 0,
      state: 'zero',
      unpricedFreshTokens: 0,
    });
    expect(partiallyMeasuredApiPriceDescription('57.5M')).toBe(
      'Partially measured — 57.5M tokens in this slice come from models with no published price. Their work is counted, their value is not.',
    );
  });

  test('marks non-ai titles as derived title provenance', () => {
    expect(provenanceForMetric(row({ titleSource: 'first-prompt' }), 'title').map((item) => item.kind)).toEqual([
      'title-derived',
    ]);
    expect(provenanceForMetric(row({ titleSource: 'ai' }), 'title')).toEqual([]);
  });

  test('names a Claude Desktop title as such, not as derived', () => {
    expect(provenanceForMetric(row({ titleSource: 'desktop' }), 'title')).toEqual([
      {
        appliesTo: ['title'],
        description: 'This title comes from the Claude Desktop session list, not from the transcript.',
        kind: 'title-desktop',
        label: 'Claude Desktop title',
        severity: 'info',
      },
    ]);
  });

  test('usageUnavailable applies to unavailable usage metrics but not turns', () => {
    const provenance = provenanceForUsageRow(row({ usageUnavailable: true }));
    const usageUnavailable = provenance.find((item) => item.kind === 'usage-unavailable');

    expect(usageUnavailable?.appliesTo).toContain('tokens');
    expect(usageUnavailable?.appliesTo).toContain('api-value');
    expect(usageUnavailable?.appliesTo).toContain('actual-cost');
    expect(usageUnavailable?.appliesTo).toContain('subscription-value');
    expect(usageUnavailable?.appliesTo).toContain('calls');
    expect(usageUnavailable?.appliesTo).toContain('tools');
    expect(usageUnavailable?.appliesTo).not.toContain('turns');
  });

  test('partial and ambiguous provenance apply to counters and aggregates but not title', () => {
    expect(provenanceForMetric(row({ partial: true }), 'turns').map((item) => item.kind)).toEqual(['partial-session']);
    expect(provenanceForMetric(row({ ambiguous: true }), 'lines').map((item) => item.kind)).toEqual([
      'reconciliation-ambiguous',
    ]);
    expect(provenanceForMetric(row({ partial: true, ambiguous: true }), 'title')).toEqual([]);
  });

  test('scopes incomplete OpenCode intervals to duration without caveating valid counters', () => {
    const partialOpenCodeRow = row({ harness: 'OpenCode', partial: true });

    expect(provenanceForMetric(partialOpenCodeRow, 'duration').map((item) => item.kind)).toEqual(['partial-session']);
    expect(provenanceForMetric(partialOpenCodeRow, 'tokens')).toEqual([]);
    expect(provenanceForMetric(partialOpenCodeRow, 'turns')).toEqual([]);
    expect(provenanceForMetric(row({ harness: 'Cursor', partial: true }), 'tokens').map((item) => item.kind)).toEqual([
      'partial-session',
    ]);
  });

  test('scopes OpenCode by the source harness key, not by the stored label text', () => {
    const relabelled = { ...row({ harness: 'opencode (local)', partial: true }), source: { harnessKey: 'opencode' } };

    expect(provenanceForMetric(relabelled, 'duration').map((item) => item.kind)).toEqual(['partial-session']);
    expect(provenanceForMetric(relabelled, 'tokens')).toEqual([]);
  });

  test('cost provenance is metric-specific', () => {
    const provenance = provenanceForUsageRow(row({ costKnown: false, costActual: null, costQuota: null }));

    expect(provenanceForMetric(row({ costApprox: 0, costKnown: true }), 'api-value')).toEqual([]);
    expect(provenanceForMetric(row({ costApprox: 0, costKnown: false }), 'api-value').map((item) => item.kind)).toEqual(
      ['unknown-api-price'],
    );
    expect(provenanceForMetric(row({ costApprox: 1, costKnown: false }), 'api-value').map((item) => item.kind)).toEqual(
      ['partial-api-price'],
    );
    expect(provenance.map((item) => item.kind)).toContain('unknown-actual-cost');
    expect(provenance.map((item) => item.kind)).toContain('unknown-subscription-value');
    expect(provenanceForMetric(row(), 'subscription-value')).toEqual([]);
  });

  test('marks a campaign actual or subscription subtotal that left sessions out as partial', () => {
    const campaign = {
      ...row({ costActual: 3, costQuota: 0 }),
      campaignActualUnknownCount: 2,
      campaignQuotaUnknownCount: 1,
    };

    expect(provenanceForMetric(campaign, 'actual-cost')).toEqual([
      {
        appliesTo: ['actual-cost'],
        description: 'This is a known subtotal; 2 sessions reported no amount.',
        kind: 'partial-actual-cost',
        label: 'Partial actual cost',
        severity: 'warning',
      },
    ]);
    expect(provenanceForMetric(campaign, 'subscription-value')).toEqual([
      {
        appliesTo: ['subscription-value'],
        description: 'This is a known subtotal; 1 session reported no amount.',
        kind: 'partial-subscription-value',
        label: 'Partial subscription value',
        severity: 'warning',
      },
    ]);
    expect(provenanceForMetric(row({ costActual: 3 }), 'actual-cost')).toEqual([]);
  });

  test('explains each absent origin with the collector-owned cause', () => {
    expect(provenanceForMetric(row({ originProvenance: 'origin-unsupported' }), 'origin')).toEqual([
      {
        appliesTo: ['origin'],
        description: 'Origin unsupported — this harness does not record how a session was started.',
        kind: 'origin-unsupported',
        label: 'Origin unsupported',
        severity: 'info',
      },
    ]);
    expect(provenanceForMetric(row({ originProvenance: 'origin-absent' }), 'origin')).toEqual([
      {
        appliesTo: ['origin'],
        description: 'Origin not declared — this session records no origin, and it has no parent to infer one from.',
        kind: 'origin-absent',
        label: 'Origin not declared',
        severity: 'info',
      },
    ]);
    expect(provenanceForMetric(row({ originProvenance: 'origin-degraded' }), 'origin')).toEqual([
      {
        appliesTo: ['origin'],
        description:
          'Origin unavailable — this row came from a reduced history read, so its origin could not be determined.',
        kind: 'origin-degraded',
        label: 'Origin unavailable',
        severity: 'warning',
      },
    ]);
    expect(provenanceForMetric(row({ origin: 'human' }), 'origin')).toEqual([]);
  });
});

describe('ApiPriceMeasurementSchema', () => {
  const decode = decodeOwned(ApiPriceMeasurementSchema);
  const costs: unknown[] = [0, -0, 1.25, Number.MAX_VALUE, -1, Number.NaN, Number.POSITIVE_INFINITY, '1', null];
  const states: unknown[] = ['measured', 'partially measured', 'zero', 'estimated', 'Zero', 1, null];
  const tokens: unknown[] = [
    0,
    5,
    Number.MAX_SAFE_INTEGER,
    -1,
    1.5,
    Number.MAX_SAFE_INTEGER + 1,
    Number.NaN,
    '0',
    null,
  ];
  const grid = costs.flatMap((knownCost) =>
    states.flatMap((state) => tokens.map((unpricedFreshTokens) => ({ knownCost, state, unpricedFreshTokens }))),
  );
  const valid: ApiPriceMeasurement = { knownCost: 1.25, state: 'partially measured', unpricedFreshTokens: 400 };
  const refusedShapes: unknown[] = [
    null,
    undefined,
    'measured',
    0,
    [],
    [1.25, 'partially measured', 400],
    {},
    { ...valid, extra: 1 },
    { ...valid, knownCost: undefined },
    { knownCost: 1.25, state: 'partially measured' },
    { knownCost: 1.25, unpricedFreshTokens: 400 },
    { state: 'partially measured', unpricedFreshTokens: 400 },
  ];

  test('accepts exactly the recorded 18 cases and returns the frozen fields in canonical order', () => {
    // Outcomes of the original parser, independent of both decoders. Keep -0 distinct from 0.
    const accepted = [0, -0, 1.25, Number.MAX_VALUE].flatMap<ApiPriceMeasurement>((knownCost) => [
      { knownCost, state: knownCost === 0 ? 'zero' : 'measured', unpricedFreshTokens: 0 },
      ...[0, 5, Number.MAX_SAFE_INTEGER].map<ApiPriceMeasurement>((unpricedFreshTokens) => ({
        knownCost,
        state: 'partially measured',
        unpricedFreshTokens,
      })),
    ]);
    const cases = new Map<unknown, ApiPriceMeasurement | undefined>([
      [{ unpricedFreshTokens: 400, state: 'partially measured', knownCost: 1.25 }, valid],
      [Object.freeze({ ...valid }), valid],
    ]);
    for (const value of grid) {
      cases.set(
        value,
        accepted.find(
          (price) =>
            Object.is(price.knownCost, value.knownCost) &&
            price.state === value.state &&
            price.unpricedFreshTokens === value.unpricedFreshTokens,
        ),
      );
    }
    for (const value of refusedShapes) {
      cases.set(value, undefined);
    }
    expect([...cases.values()].filter((value) => value !== undefined)).toHaveLength(18);
    for (const [value, expected] of cases) {
      const result = decode(value);
      if (expected === undefined) {
        expect(Result.isFailure(result)).toBe(true);
        expect(() => parseApiPriceMeasurement(value)).toThrow();
        continue;
      }
      for (const actual of [parseApiPriceMeasurement(value), Result.getOrThrow(result)]) {
        expect(actual).toStrictEqual(expected);
        expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
        expect(Object.isFrozen(actual)).toBe(true);
      }
    }
  });

  test('the parser counts enumerable string keys and reads its own fields, while the wire schema refuses symbols', () => {
    const withSymbol = { ...valid, [Symbol('extra')]: 1 };
    expect(parseApiPriceMeasurement(withSymbol)).toStrictEqual(valid);
    expect(Result.isFailure(decode(withSymbol))).toBe(true);
    const hidden = Object.defineProperty({ ...valid }, 'state', { enumerable: false });
    expect(() => parseApiPriceMeasurement(hidden)).toThrow('contains unknown or missing fields');
    Object.defineProperty(hidden, 'extra', { enumerable: true, value: true });
    expect(parseApiPriceMeasurement(hidden)).toStrictEqual(valid);
    const inherited = Object.create({ state: valid.state });
    Object.assign(inherited, { knownCost: 1.25, unpricedFreshTokens: 400, extra: true });
    expect(() => parseApiPriceMeasurement(inherited)).toThrow('contains unknown or missing fields');
  });

  test('reports the first fault in parser order even when several fields are invalid', () => {
    const cases: [unknown, string][] = [
      [[], 'must be an object'],
      [{ knownCost: -1, extra: 1 }, 'contains unknown or missing fields'],
      [{ knownCost: -1, state: 'bad', unpricedFreshTokens: -1 }, 'known cost must be non-negative and finite'],
      [{ ...valid, state: 'bad', unpricedFreshTokens: -1 }, 'unpriced tokens must be a non-negative safe integer'],
      [{ ...valid, state: 'bad' }, 'state is invalid'],
      [{ ...valid, state: 'zero' }, 'zero state is inconsistent'],
      [{ ...valid, state: 'measured' }, 'unpriced volume is inconsistent'],
    ];
    for (const [value, reason] of cases) {
      expect(() => parseApiPriceMeasurement(value)).toThrow(new Error(`API price measurement ${reason}`));
    }
  });

  test('combining prices still rejects malformed inputs and overflowing sums', () => {
    const measured = { knownCost: Number.MAX_VALUE, state: 'measured', unpricedFreshTokens: 0 } as const;
    const partial = {
      knownCost: 0,
      state: 'partially measured',
      unpricedFreshTokens: Number.MAX_SAFE_INTEGER,
    } as const;
    const extra = Object.freeze({ ...measured, extra: true });
    expect(() => combineApiPriceMeasurements([extra])).toThrow('contains unknown or missing fields');
    expect(() => combineApiPriceMeasurements([{ ...measured, knownCost: 0 }])).toThrow('zero state is inconsistent');
    expect(() => combineApiPriceMeasurements([measured, measured])).toThrow('known cost must be non-negative');
    expect(() => combineApiPriceMeasurements([partial, partial])).toThrow('unpriced tokens must be a non-negative');
  });
});
