import { describe, expect, test } from 'bun:test';
import { provenanceFactText, provenanceMarkerGlyph, provenanceMarkerName, provenanceTitle } from './provenance';

describe('Svelte overlay provenance helpers', () => {
  test('formats every fact for both the tooltip and accessible fallback', () => {
    expect(
      provenanceTitle([
        { description: 'One', label: 'First', severity: 'info' },
        { description: 'Two', label: 'Second', severity: 'warning' },
      ]),
    ).toBe('First: One\nSecond: Two');
  });

  test('states a fact label once, even when its description already opens with it', () => {
    expect(provenanceFactText({ description: 'One', label: 'First', severity: 'info' })).toEqual({
      label: 'First',
      rest: ': One',
    });
    expect(
      provenanceFactText({
        description: 'Partially measured — 2,000 tokens come from models with no published price.',
        label: 'Partially measured',
        severity: 'warning',
      }),
    ).toEqual({ label: 'Partially measured', rest: ' — 2,000 tokens come from models with no published price.' });
    expect(
      provenanceTitle([
        {
          description: 'Partially measured — 2,000 tokens are unpriced.',
          label: 'Partially measured',
          severity: 'warning',
        },
      ]),
    ).toBe('Partially measured — 2,000 tokens are unpriced.');
  });

  test('names the marker by its distinct fact labels, leaving the descriptions to its content', () => {
    expect(
      provenanceMarkerName([
        { description: 'One', label: 'First', severity: 'info' },
        { description: 'Two', label: 'Second', severity: 'warning' },
        { description: 'Three', label: 'First', severity: 'info' },
      ]),
    ).toBe('First, Second');
  });

  test('uses the warning glyph when any fact is a warning', () => {
    expect(provenanceMarkerGlyph([{ description: 'One', label: 'First', severity: 'info' }])).toBe('i');
    expect(
      provenanceMarkerGlyph([
        { description: 'One', label: 'First', severity: 'info' },
        { description: 'Two', label: 'Second', severity: 'warning' },
      ]),
    ).toBe('!');
  });
});
