import { describe, expect, test } from 'bun:test';
import { CancelledError } from '@tanstack/svelte-query';
import { SkillsQueryError } from '../../query/identities/skills';
import { isExpectedPrefetchFailure } from './prefetch-errors';

describe('navigation prefetch failure classification', () => {
  test('a Skills read that failed with a declared availability code is an expected read failure', () => {
    expect(isExpectedPrefetchFailure(new SkillsQueryError({ message: 'Unavailable.', tag: 'Unavailable' }))).toBe(true);
    expect(isExpectedPrefetchFailure(new SkillsQueryError({ message: 'Unavailable.', tag: 'ForbiddenDemo' }))).toBe(
      true,
    );
  });

  test('a query the client cancelled is an expected prefetch failure', () => {
    expect(isExpectedPrefetchFailure(new CancelledError())).toBe(true);
  });

  test('a Skills read that failed for any other reason stays a reported defect', () => {
    expect(isExpectedPrefetchFailure(new SkillsQueryError({ message: 'Invalid.', tag: 'BAD_REQUEST' }))).toBe(false);
    expect(isExpectedPrefetchFailure(new Error('Unexpected.'))).toBe(false);
  });
});
