import { describe, expect, test } from 'bun:test';
import { parseSkillName, type SkillTokenDiagnosticCode, skillTokenDiagnosticCodes } from './shared';

describe('browser-safe skill contracts', () => {
  test('shares canonical name validation', () => {
    expect(parseSkillName('example-skill')).toBe('example-skill');
    expect(() => parseSkillName('1-example')).toThrow('lowercase kebab-case');
    expect(parseSkillName('example-skill-1')).toBe('example-skill-1');
  });

  test('exports all token diagnostic codes as a typed readonly tuple', () => {
    const codes: readonly SkillTokenDiagnosticCode[] = skillTokenDiagnosticCodes;
    expect(codes).toEqual([
      'SkillMarkdownTokenHigh',
      'SkillMarkdownTokenWarning',
      'SkillReferenceTokenHigh',
      'SkillReferenceTokenWarning',
      'SkillTotalTokenHigh',
      'SkillTotalTokenWarning',
    ]);
  });
});
