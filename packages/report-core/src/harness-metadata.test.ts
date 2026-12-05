import { describe, expect, test } from 'bun:test';
import { HARNESS_METADATA, harnessDisplayLabel, harnessKeys, isHarnessKey, rowHarnessKey } from './harness-metadata';

describe('harness display labels', () => {
  test('names every registry key by its registry label', () => {
    for (const key of harnessKeys) {
      expect(harnessDisplayLabel(key)).toBe(HARNESS_METADATA[key].label);
    }
    expect(harnessDisplayLabel('claude')).toBe('Claude Code');
  });

  test('reads the delegation spelling of Claude Code as the registry key', () => {
    expect(harnessDisplayLabel('claude-code')).toBe('Claude Code');
  });

  test('names a harness that has no collector by its label, without making it a registry key', () => {
    expect(harnessDisplayLabel('gemini')).toBe('Gemini');
    expect(isHarnessKey('gemini')).toBe(false);
    expect(harnessKeys).not.toContain('gemini');
  });

  test('keeps a value it knows no label for unchanged', () => {
    expect(harnessDisplayLabel('some-new-harness')).toBe('some-new-harness');
    expect(harnessDisplayLabel('Claude Code')).toBe('Claude Code');
  });
});

describe('row harness key', () => {
  test('prefers the source harness key over the stored label', () => {
    expect(rowHarnessKey({ harness: 'Something else', source: { harnessKey: 'opencode' } })).toBe('opencode');
  });

  test('falls back to the stored label when the source key is absent or unknown', () => {
    expect(rowHarnessKey({ harness: 'Cursor' })).toBe('cursor');
    expect(rowHarnessKey({ harness: 'Codex', source: { harnessKey: 'not-a-harness' } })).toBe('codex');
  });

  test('returns null when neither names a registry harness', () => {
    expect(rowHarnessKey({ harness: 'Unknown tool' })).toBeNull();
    expect(rowHarnessKey({})).toBeNull();
  });
});
