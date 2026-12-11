import { describe, expect, test } from 'bun:test';
import { skillsFallbackIntent } from './skills-url';

describe('Skills URL parity', () => {
  test('[url:skills.global-scope] fallback replaces exact path and preserves unrelated query/hash', () => {
    const fallback = skillsFallbackIntent('http://local/skills?utm=kept#section');
    expect(fallback).toMatchObject({ replace: true, resetScroll: false });
    // Plan 113: the worktable is the canonical landing, so a stale deep link lands on it.
    expect(String(fallback.url)).toBe('http://local/skills?utm=kept#section');
  });
});
