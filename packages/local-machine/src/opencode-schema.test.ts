import { describe, expect, test } from 'bun:test';
import { createOpenCodeMessageClaims } from './opencode-schema';

describe('OpenCode cross-schema message claims', () => {
  test('a message read from an earlier schema is skipped in every later one', () => {
    const claims = createOpenCodeMessageClaims();

    const legacy = claims.beginSchema();
    expect(legacy('migrated')).toBe(true);
    expect(legacy('legacy-only')).toBe(true);

    const current = claims.beginSchema();
    expect(current('migrated')).toBe(false);
    expect(current('legacy-only')).toBe(false);
    expect(current('current-only')).toBe(true);
  });

  test('rows of one schema may share a message id: every one of them is read', () => {
    const claims = createOpenCodeMessageClaims();

    const legacy = claims.beginSchema();
    // A message row, then its prompt parts, tool parts and skill parts, all under one id.
    expect([legacy('message'), legacy('message'), legacy('message')]).toEqual([true, true, true]);

    const current = claims.beginSchema();
    expect([current('message'), current('message')]).toEqual([false, false]);
  });

  test('a row without a message id cannot be deduplicated and is always read', () => {
    const claims = createOpenCodeMessageClaims();

    const legacy = claims.beginSchema();
    expect(legacy(null)).toBe(true);
    const current = claims.beginSchema();
    expect(current(null)).toBe(true);
  });

  test('a schema that read nothing claims nothing, and each reading starts empty', () => {
    const first = createOpenCodeMessageClaims();
    first.beginSchema();
    const afterEmpty = first.beginSchema();
    expect(afterEmpty('message')).toBe(true);

    const second = createOpenCodeMessageClaims();
    expect(second.beginSchema()('message')).toBe(true);
  });
});
