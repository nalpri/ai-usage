import { describe, expect, test } from 'bun:test';
import {
  aggregateApiPriceProvenance,
  aggregateApiValueMarkerFacts,
  aggregateApiValuePresentation,
  apiValueMarkerFacts,
  apiValuePresentation,
  PARTIAL_PRICE_HINT,
  UNKNOWN_PRICE_HINT,
} from './report-value';

describe('API value presentation', () => {
  test('distinguishes exact values, known lower bounds, and wholly unknown prices', () => {
    expect(apiValuePresentation({ costApprox: 68.09, costKnown: true })).toEqual({
      label: '$68.09',
      status: 'exact',
      title: 'Estimated API-equivalent value at standard prices',
    });
    expect(apiValuePresentation({ costApprox: 1234.5, costKnown: true })).toMatchObject({ label: '$1,234.50' });
    expect(apiValuePresentation({ costApprox: 0, costKnown: true })).toEqual({
      label: '$0.00',
      status: 'exact',
      title: 'Estimated API-equivalent value at standard prices',
    });
    expect(apiValuePresentation({ costApprox: 69.3, costKnown: false })).toEqual({
      label: '≥ $69.30',
      status: 'lower-bound',
      title: PARTIAL_PRICE_HINT,
    });
    expect(apiValuePresentation({ costApprox: 0, costKnown: false })).toEqual({
      label: '—',
      status: 'unknown',
      title: UNKNOWN_PRICE_HINT,
    });
  });

  test('presents a partial aggregate as a lower bound with the locked provenance copy', () => {
    const measurement = {
      knownCost: 4.63,
      state: 'partially measured' as const,
      unpricedFreshTokens: 57_500_000,
    };

    expect(aggregateApiValuePresentation(measurement)).toEqual({
      label: '≥ $4.63',
      status: 'lower-bound',
      title:
        'Partially measured — 57.5M tokens in this slice come from models with no published price. Their work is counted, their value is not.',
    });
    expect(aggregateApiPriceProvenance(measurement)).toEqual({
      description:
        'Partially measured — 57.5M tokens in this slice come from models with no published price. Their work is counted, their value is not.',
      label: 'Partially measured',
      severity: 'warning',
    });
    expect(
      aggregateApiValuePresentation({
        knownCost: 14_134.47,
        state: 'partially measured',
        unpricedFreshTokens: 1,
      }),
    ).toMatchObject({ label: '≥ $14,134.47' });
  });
});

describe('API value marker facts', () => {
  test('gives an exact aggregate no marker and a partial one its locked provenance fact', () => {
    expect(aggregateApiValueMarkerFacts({ knownCost: 3, state: 'measured', unpricedFreshTokens: 0 })).toEqual([]);
    expect(
      aggregateApiValueMarkerFacts({ knownCost: 0, state: 'partially measured', unpricedFreshTokens: 2000 }),
    ).toEqual([
      {
        description:
          'Partially measured — 2,000 tokens in this slice come from models with no published price. Their work is counted, their value is not.',
        label: 'Partially measured',
        severity: 'warning',
      },
    ]);
  });

  test('gives a row value its own api-value fact and an exact one none', () => {
    expect(apiValueMarkerFacts({ costApprox: 4, costKnown: true })).toEqual([]);
    expect(apiValueMarkerFacts({ costApprox: 4, costKnown: false })).toEqual([
      {
        description: 'This is a known subtotal; one or more model prices are unavailable.',
        label: 'Partial API value',
        severity: 'warning',
      },
    ]);
    expect(apiValueMarkerFacts({ costApprox: 0, costKnown: false })).toEqual([
      {
        description: 'No known API price was available for this model.',
        label: 'Unknown API price',
        severity: 'warning',
      },
    ]);
  });
});
