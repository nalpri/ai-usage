import { describe, expect, test } from 'bun:test';
import { apiPriceMeasurement } from '@ai-usage/report-core/provenance';
import { originGapDescription } from './view-model';

describe('Overview presentation adapters', () => {
  test('spells out every undeclared-origin cause', () => {
    const description = originGapDescription({
      causes: [
        { kind: 'origin-unsupported', sessions: 1 },
        { kind: 'origin-absent', sessions: 2 },
        { kind: 'origin-degraded', sessions: 3 },
      ],
      priceMeasurement: apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost: 0 }),
      sessions: 6,
      tokens: 0,
      total: 0,
    });
    expect(description).toContain('Origin unsupported: 1 session');
    expect(description).toContain('Origin not declared: 2 sessions');
    expect(description).toContain('Origin unavailable: 3 sessions');
  });
});
