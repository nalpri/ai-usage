import { describe, expect, test } from 'bun:test';
import { isSerializedMergeRow, toSerializedMergeRow, usageContentHash } from './merge-bundle';
import { isSerializedUsageRowWithSource, UsageRowSchema } from './serialized-usage-row-schema';
import {
  isSerializedUsageRow,
  isSerializedUsageRowShape,
  isSerializedUsageRowSource,
  SERIALIZED_SOURCE_FIELD_RULES,
  SERIALIZED_SOURCE_KEYS,
  SERIALIZED_USAGE_FIELD_RULES,
  SERIALIZED_USAGE_ROW_KEYS,
  serializedUsageRowSourceValidationReason,
} from './serialized-usage-validation';
import { actualCost, normalizeUsageRow } from './usage-row';

const source = {
  harnessKey: 'claude',
  machineId: 'synthetic-machine',
  machineLabel: 'Synthetic machine',
  sourceSessionId: 'synthetic-parent',
};

const serialized = toSerializedMergeRow(
  {
    ...normalizeUsageRow({
      calls: 1,
      cost: actualCost(null),
      date: new Date('2026-01-01T00:00:00.000Z'),
      endDate: null,
      harness: 'Claude Code',
      model: 'synthetic-model',
      name: 'Synthetic session',
      provider: 'Anthropic',
      tokens: { in: 1, out: 2, cr: 0, cw: 0 },
    }),
    source,
  },
  { id: source.machineId, label: source.machineLabel },
);

const storedWithDelegations = (delegatedSessions: unknown) => {
  const { contentHash: _contentHash, ...content } = serialized;
  const updated = { ...content, source: { ...source, delegatedSessions } };
  return { ...updated, contentHash: usageContentHash(updated) };
};

describe('serialized source delegation facts', () => {
  test('keeps old stored rows without delegation facts valid', () => {
    expect(isSerializedUsageRowSource(source)).toBe(true);
    expect(serializedUsageRowSourceValidationReason(source)).toBeNull();
    expect(isSerializedMergeRow(serialized)).toBe(true);
    expect(isSerializedUsageRowSource({ ...source, parentSourceSessionId: null, sourcePath: null })).toBe(true);
    const {
      contentHash: _contentHash,
      rowKey: _rowKey,
      sourceFingerprint: _fingerprint,
      status: _status,
      ...row
    } = serialized;
    expect(isSerializedUsageRowWithSource(row)).toBe(true);
  });

  test('accepts declared Codex delegations on stored rows without changing their stable identity', () => {
    const delegatedSessions = [{ harness: 'codex', sourceSessionId: '00000000-0000-4000-8000-000000000001' }];
    const stored = storedWithDelegations(delegatedSessions);
    expect(isSerializedUsageRowSource(stored.source)).toBe(true);
    expect(serializedUsageRowSourceValidationReason(stored.source)).toBeNull();
    expect(isSerializedMergeRow(stored)).toBe(true);
    expect(stored.rowKey).toBe(serialized.rowKey);
    expect(stored.contentHash).not.toBe(serialized.contentHash);
  });

  test('leaves collection limits and deduplication to the producer', () => {
    expect(isSerializedUsageRowSource({ ...source, delegatedSessions: [] })).toBe(true);
    const delegatedSessions = Array.from({ length: 33 }, () => ({ harness: 'codex', sourceSessionId: 'same-id' }));
    expect(isSerializedMergeRow(storedWithDelegations(delegatedSessions))).toBe(true);
  });

  test.each([
    ['wrong harness', [{ harness: 'claude', sourceSessionId: 'child' }]],
    ['non-string id', [{ harness: 'codex', sourceSessionId: 42 }]],
    ['missing id', [{ harness: 'codex' }]],
    ['null list', null],
    ['object instead of list', { harness: 'codex', sourceSessionId: 'child' }],
    ['null entry', [null]],
    ['unknown entry field', [{ harness: 'codex', sourceSessionId: 'child', guessed: true }]],
  ])('rejects %s with a typed delegation reason', (_label, delegatedSessions) => {
    const stored = storedWithDelegations(delegatedSessions);
    expect(isSerializedUsageRowSource(stored.source)).toBe(false);
    expect(serializedUsageRowSourceValidationReason(stored.source)).toBe('invalid-delegated-sessions');
    expect(isSerializedMergeRow(stored)).toBe(false);
  });

  test('retains the rejection of unrelated invalid source fields', () => {
    expect(serializedUsageRowSourceValidationReason(null)).toBe('invalid-source');
    expect(serializedUsageRowSourceValidationReason({ ...source, machineId: '' })).toBe('invalid-source');
    expect(serializedUsageRowSourceValidationReason({ ...source, unrelated: true })).toBe('invalid-source');
  });
});

describe('stored usage-row schema', () => {
  test('names exactly the keys the hand-written row checks still list', () => {
    expect(Object.keys(UsageRowSchema.fields).sort()).toEqual([...SERIALIZED_USAGE_ROW_KEYS].sort());
  });

  test('names exactly the source keys the hand-written source check lists', () => {
    expect(Object.keys(UsageRowSchema.fields.source.fields).sort()).toEqual([...SERIALIZED_SOURCE_KEYS].sort());
    expect([...Object.keys(SERIALIZED_SOURCE_FIELD_RULES), 'delegatedSessions'].sort()).toEqual(
      [...SERIALIZED_SOURCE_KEYS].sort(),
    );
  });

  test('accepts a row whose optional fields are present but undefined, as the hand guard did', () => {
    const { contentHash: _c, rowKey: _r, sourceFingerprint: _s, status: _t, ...row } = serialized;
    expect(
      isSerializedUsageRowWithSource({ ...row, projectGroupId: undefined, source: { ...row.source, vcs: undefined } }),
    ).toBe(true);
  });
});

describe('field rule tables', () => {
  const { contentHash: _c, rowKey: _r, sourceFingerprint: _s, status: _t, ...usageRow } = serialized;
  // Values that no rule of a table accepts all of: each rule refuses at least one.
  const candidates: readonly unknown[] = [42, -1, 1.5, 'text', '', null, true, {}, [], undefined, { toString: 1 }];
  const refusedBy = (rule: (value: unknown) => boolean): readonly unknown[] => {
    const refused = candidates.filter((candidate) => !rule(candidate));
    if (refused.length === 0) {
      throw new Error('A field rule accepts every candidate');
    }
    return refused;
  };

  test('name every field of a serialized usage row', () => {
    expect(Object.keys(SERIALIZED_USAGE_FIELD_RULES).sort()).toEqual([...SERIALIZED_USAGE_ROW_KEYS].sort());
  });

  // The field-only check, so that the derived-totals check cannot refuse a candidate in place of the field's rule.
  test('are each applied by the full usage-row check', () => {
    expect(isSerializedUsageRow(usageRow)).toBe(true);
    const ignored = Object.entries(SERIALIZED_USAGE_FIELD_RULES).flatMap(([key, rule]) =>
      refusedBy(rule).some((candidate) => isSerializedUsageRowShape({ ...usageRow, [key]: candidate })) ? [key] : [],
    );
    expect(ignored).toEqual([]);
  });

  test('are each applied by the full source check', () => {
    expect(isSerializedUsageRowSource(source)).toBe(true);
    const ignored = Object.entries(SERIALIZED_SOURCE_FIELD_RULES).flatMap(([key, rule]) =>
      refusedBy(rule).some((candidate) => isSerializedUsageRowSource({ ...source, [key]: candidate })) ? [key] : [],
    );
    expect(ignored).toEqual([]);
  });
});
