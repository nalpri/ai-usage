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
    ['spacing', '0 12px 16px'] as const,
    ['spacing', '0 auto'] as const,
    ['spacing', '0 full'] as const,
    ['borderRadius', 'none xs'] as const,
    ['fontSize', '15px'] as const,
    ['borderRadius', '0 4px 0px 4px'] as const,
    ['zIndex', '40'] as const,
    ['fontSize', 'bodySm'] as const,
    ['fontWeight', 'semibold'] as const,
    ['fontSize', '36px'] as const,
    ['fontSize', 'clamp(44px, 4.4vw, 68px)'] as const,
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
    ['spacing', '7px auto'] as const,
    ['spacing', '13px'] as const,
    ['fontSize', '12.5px'] as const,
    ['fontWeight', '450'] as const,
    ['fontSize', '42px'] as const,
    ['fontWeight', '750'] as const,
    ['borderRadius', '5px'] as const,
    ['zIndex', '33'] as const,
    ['boxShadow', '0 1px 2px rgba(0, 0, 0, 0.4)'] as const,
  ]) {
    expect(isOffScale(category, value), `${category}=${value}`).toBe(true);
  }
});
