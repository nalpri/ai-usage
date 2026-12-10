import { expect, test } from 'bun:test';
import { analyseText, isOffScale } from './check-design-token-usage';

const SAMPLE = [
  "const onScale = css({ p: '12px', gap: '8px 12px', fontSize: '13px', fontWeight: 600, borderRadius: 'md', zIndex: 40 });",
  "const offScale = css({ p: '13px', fontSize: '12.5px', fontWeight: 650, borderRadius: '3px', zIndex: 51 });",
  "const dynamic = css({ mt: 'calc(16px + env(safe-area-inset-bottom))', w: 'full' });",
  "const hexed = css({ bg: '#A1B2C3' });",
  "const shadow = css({ boxShadow: '0 1px 2px rgba(0, 0, 0, 0.4)' });",
].join('\n');

test('analyseText extracts every scaled property with its line', () => {
  const findings = analyseText('sample.ts', SAMPLE);
  const byCategory = (category: string) => findings.filter((finding) => finding.category === category);

  expect(byCategory('spacing').map((finding) => finding.value)).toEqual([
    '12px',
    '8px 12px',
    '13px',
    'calc(16px + env(safe-area-inset-bottom))',
  ]);
  expect(byCategory('fontSize').map((finding) => finding.value)).toEqual(['13px', '12.5px']);
  expect(byCategory('fontWeight').map((finding) => finding.value)).toEqual(['600', '650']);
  expect(byCategory('borderRadius').map((finding) => finding.value)).toEqual(['md', '3px']);
  expect(byCategory('zIndex').map((finding) => finding.value)).toEqual(['40', '51']);
  expect(byCategory('hexColor').map((finding) => finding.value)).toEqual(['#A1B2C3']);
  expect(byCategory('spacing').find((finding) => finding.value === '13px')?.line).toBe(2);
});

test('dynamic values are data, not drift', () => {
  const findings = analyseText('sample.ts', SAMPLE);
  const violations = findings.filter((finding) => isOffScale(finding.category, finding.value));

  expect(violations.map((finding) => `${finding.category}=${finding.value}`)).not.toContain(
    'spacing=calc(16px + env(safe-area-inset-bottom))',
  );
  expect(violations.map((finding) => finding.category)).toContain('hexColor');
  expect(violations.map((finding) => finding.category)).toContain('boxShadow');
});

test('isOffScale accepts the preset scales and keyed spacing', () => {
  for (const [category, value] of [
    ['spacing', '4'] as const,
    ['spacing', '-2px'] as const,
    ['fontSize', 'bodySm'] as const,
    ['fontWeight', 'semibold'] as const,
    ['fontWeight', '450'] as const,
    ['borderRadius', 'xs'] as const,
    ['zIndex', 'modal'] as const,
    ['boxShadow', 'modal'] as const,
  ]) {
    expect(isOffScale(category, value), `${category}=${value}`).toBe(false);
  }
});

test('isOffScale rejects one-off values', () => {
  for (const [category, value] of [
    ['spacing', '7px'] as const,
    ['spacing', '13px'] as const,
    ['fontSize', '12.5px'] as const,
    ['fontWeight', '750'] as const,
    ['borderRadius', '5px'] as const,
    ['zIndex', '33'] as const,
    ['boxShadow', '0 1px 2px rgba(0, 0, 0, 0.4)'] as const,
  ]) {
    expect(isOffScale(category, value), `${category}=${value}`).toBe(true);
  }
});

// The allowed sets are a hand-maintained mirror of the preset scales; this test is what keeps
// the mirror honest, so a scale change cannot slip past the gate unnoticed.
import { aiUsagePreset } from '@ai-usage/design-system/preset';
import {
  BORDER_RADIUS_VALUES,
  BOX_SHADOW_VALUES,
  FONT_SIZE_VALUES,
  FONT_WEIGHT_VALUES,
  SPACING_VALUES,
  Z_INDEX_VALUES,
} from './check-design-token-usage';

type TokenTable = Record<string, { value: string }>;
const extend = aiUsagePreset.theme?.extend as unknown as {
  semanticTokens?: { shadows?: TokenTable };
  textStyles?: Record<string, { value: Record<string, unknown> }>;
  tokens?: Record<string, TokenTable>;
};
const table = (name: string): TokenTable => extend.tokens?.[name] ?? {};
const keysOf = (tokens: TokenTable): string[] => Object.keys(tokens);
const valuesOf = (tokens: TokenTable): string[] => Object.values(tokens).map((entry) => entry.value);
const remToPx = (value: string): string => (value.endsWith('rem') ? `${Number.parseFloat(value) * 16}px` : value);
const textStyleFontSizes = (): string[] => {
  const sizes: string[] = [];
  const walk = (node: unknown): void => {
    if (typeof node === 'string') {
      return;
    }
    if (typeof node !== 'object' || node === null) {
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'fontSize') {
        if (typeof value === 'string') {
          sizes.push(value);
        } else if (typeof value === 'object' && value !== null) {
          sizes.push(...Object.values(value).filter((item): item is string => typeof item === 'string'));
        }
      } else {
        walk(value);
      }
    }
  };
  walk(extend.textStyles ?? {});
  return sizes;
};
const textStyleFontWeights = (): string[] => {
  const weights: string[] = [];
  const walk = (node: unknown): void => {
    if (typeof node !== 'object' || node === null) {
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'fontWeight' && (typeof value === 'string' || typeof value === 'number')) {
        weights.push(String(value));
      } else {
        walk(value);
      }
    }
  };
  walk(extend.textStyles ?? {});
  return weights;
};
const sorted = (values: Iterable<string>): string[] => [...new Set(values)].sort();

test('the allowed spacing set mirrors the preset scale, its keys and its px aliases', () => {
  const spacing = table('spacing');
  expect([...SPACING_VALUES].sort()).toEqual(
    sorted([...keysOf(spacing), ...valuesOf(spacing).map(remToPx), 'auto', 'full']),
  );
});

test('the allowed font size set mirrors the preset sizes and every text style size', () => {
  const fontSizes = table('fontSizes');
  expect([...FONT_SIZE_VALUES].sort()).toEqual(
    sorted([...keysOf(fontSizes), ...valuesOf(fontSizes), ...textStyleFontSizes()]),
  );
});

test('the allowed weight, radius, stacking and shadow sets mirror the preset', () => {
  const weights = table('fontWeights');
  expect([...FONT_WEIGHT_VALUES].sort()).toEqual(
    sorted([...keysOf(weights), ...valuesOf(weights), ...textStyleFontWeights()]),
  );
  const radii = table('radii');
  expect([...BORDER_RADIUS_VALUES].sort()).toEqual(sorted([...keysOf(radii), ...valuesOf(radii), '0', '0px', 'none']));
  const zIndex = table('zIndex');
  expect([...Z_INDEX_VALUES].sort()).toEqual(sorted([...keysOf(zIndex), ...valuesOf(zIndex)]));
  expect([...BOX_SHADOW_VALUES].sort()).toEqual(sorted([...keysOf(extend.semanticTokens?.shadows ?? {}), 'none']));
});
