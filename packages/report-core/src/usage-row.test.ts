import { describe, expect, test } from 'bun:test';
import { serializeUsageRow } from './report-data';
import { isSerializedUsageRow } from './serialized-usage-validation';
import type { CollectedUsageRow, TitleSource } from './types';
import {
  actualCost,
  type CodexForkUsageFacts,
  claudeDesktopTitleKey,
  codexForkUsageOwnedByRoot,
  MAX_CLAUDE_DESKTOP_TITLE_LENGTH,
  normalizeUsageRow,
  withClaudeDesktopTitles,
} from './usage-row';
import { WORK_ATTENTION_BOUNDS } from './work-attention';

const MACHINE = 'machine-a';

const row = (
  overrides: {
    harness?: string;
    harnessKey?: string;
    machineId?: string;
    name?: string;
    titleSource?: TitleSource;
  } = {},
): CollectedUsageRow => ({
  ...normalizeUsageRow({
    calls: 1,
    cost: actualCost(null),
    date: new Date('2026-10-20T08:00:00.000Z'),
    durationMs: 60_000,
    endDate: new Date('2026-10-20T08:01:00.000Z'),
    harness: overrides.harness ?? 'Claude Code',
    model: 'claude-sonnet-4-6',
    name: overrides.name ?? 'claude 1a2b3c4d',
    project: 'fixture',
    provider: 'Anthropic',
    titleSource: overrides.titleSource ?? 'id',
    tokens: { cr: 0, cw: 0, in: 10, out: 5 },
  }),
  source: {
    harnessKey: overrides.harnessKey ?? 'claude',
    machineId: overrides.machineId ?? MACHINE,
    machineLabel: 'Machine A',
    sourceSessionId: '1a2b3c4d-session',
  },
});

const titles = new Map([[claudeDesktopTitleKey(MACHINE, '1a2b3c4d-session'), '  Fixture: desktop title  ']]);

describe('withClaudeDesktopTitles', () => {
  test('names an id-titled Claude row with its Desktop title, trimmed, as a valid served row', () => {
    const [named] = withClaudeDesktopTitles([row()], titles);
    expect(named).toMatchObject({ name: 'Fixture: desktop title', titleSource: 'desktop' });
    const serialized = serializeUsageRow(named as CollectedUsageRow);
    expect(serialized.sessionLabel).toBe('Fixture: desktop title');
    expect(isSerializedUsageRow(serialized)).toBe(true);
  });

  test('never overwrites a declared title, a first prompt or an agent role', () => {
    for (const titleSource of ['ai', 'first-prompt', 'agent-role'] as const) {
      const original = row({ name: `Named by ${titleSource}`, titleSource });
      expect(withClaudeDesktopTitles([original], titles)).toEqual([original]);
    }
  });

  test('leaves rows of another harness, another machine, or without a title alone', () => {
    const otherHarness = row({ harness: 'Codex', harnessKey: 'codex' });
    // The display label alone never qualifies a row: only the source harness key does.
    const labelOnly = row({ harness: 'Claude Code', harnessKey: 'claude-desktop' });
    const otherMachine = row({ machineId: 'machine-b' });
    const untitled = row();
    expect(withClaudeDesktopTitles([otherHarness, labelOnly, otherMachine], titles)).toEqual([
      otherHarness,
      labelOnly,
      otherMachine,
    ]);
    expect(withClaudeDesktopTitles([untitled], new Map())).toEqual([untitled]);
    expect(
      withClaudeDesktopTitles([untitled], new Map([[claudeDesktopTitleKey(MACHINE, '1a2b3c4d-session'), '  ']])),
    ).toEqual([untitled]);
  });

  test('bounds the title as the Desktop collector does, and never mutates its input', () => {
    expect(MAX_CLAUDE_DESKTOP_TITLE_LENGTH).toBe(WORK_ATTENTION_BOUNDS.maxShortText);
    const original = row();
    const long = 'x'.repeat(WORK_ATTENTION_BOUNDS.maxShortText + 40);
    const [named] = withClaudeDesktopTitles(
      [original],
      new Map([[claudeDesktopTitleKey(MACHINE, '1a2b3c4d-session'), long]]),
    );
    expect(named?.name).toHaveLength(WORK_ATTENTION_BOUNDS.maxShortText);
    expect(original).toMatchObject({ name: 'claude 1a2b3c4d', titleSource: 'id' });
  });
});

describe('codexForkUsageOwnedByRoot', () => {
  const fork: CodexForkUsageFacts = {
    costKnown: true,
    harness: 'codex',
    hasModelSegments: false,
    hasParent: true,
    usageUnavailable: true,
  };

  test('recognizes a Codex fork with a parent, a known cost, no usage and no model segments', () => {
    expect(codexForkUsageOwnedByRoot(fork)).toBe(true);
  });

  test('refuses the shape when any one condition is false', () => {
    expect(codexForkUsageOwnedByRoot({ ...fork, harness: 'claude' })).toBe(false);
    expect(codexForkUsageOwnedByRoot({ ...fork, usageUnavailable: false })).toBe(false);
    expect(codexForkUsageOwnedByRoot({ ...fork, costKnown: false })).toBe(false);
    expect(codexForkUsageOwnedByRoot({ ...fork, hasParent: false })).toBe(false);
    // A session-owned Codex row without token usage carries model segments, even an empty list.
    expect(codexForkUsageOwnedByRoot({ ...fork, hasModelSegments: true })).toBe(false);
  });
});
