/**
 * Characterization of the stored RTK savings guard (plan 148 packet E2), recorded on the hand guard
 * before its conversion to Effect Schema. `isRtkSavingsContribution` re-validates
 * `usage_row_enrichments.payload_json` on every report read, and decides which contributions an import
 * keeps (`importRtkEnrichments`, `rtkSavingsFromRow`): each case pins its answer, `true` or `false`,
 * and `rtkSavingsFromRow` pins its whole result. The guard accepts exactly what it accepted before.
 */
import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { actualCost, normalizeUsageRow } from '@ai-usage/report-core/usage-row';
import { Effect } from 'effect';
import { queryEnrichableUsageRows, upsertRtkSavingsContributions } from './enrichment';
import { importLocalRows } from './local-rows';
import { queryReportRows } from './report-rows';
import {
  enrichmentContentHash,
  isRtkSavingsContribution,
  RTK_SAVINGS_KEYS,
  type RtkSavingsContribution,
  rtkSavingsFromRow,
} from './rtk-savings';

type Json = Record<string, unknown>;
type Case = readonly [name: string, value: unknown];

const contribution: Json = { rtkCommandCount: 3, rtkInputTokens: 120, rtkOutputTokens: 40, rtkSavedTokens: 80 };

const NUMERIC_STATES: readonly (readonly [string, unknown])[] = [
  ['zero', 0],
  ['-0', -0],
  ['one', 1],
  ['negative', -1],
  ['fractional', 1.5],
  ['2^53 - 1', Number.MAX_SAFE_INTEGER],
  ['2^53 (unsafe)', 2 ** 53],
  ['-(2^53 - 1)', -Number.MAX_SAFE_INTEGER],
  ['NaN', Number.NaN],
  ['Infinity', Number.POSITIVE_INFINITY],
  ['a numeric text', '5'],
  ['null', null],
  ['undefined', undefined],
  ['true', true],
  ['an array', [5]],
];

const withField = (record: Json, key: string, value: unknown): Json => ({ ...record, [key]: value });
const withoutField = (record: Json, key: string): Json =>
  Object.fromEntries(Object.entries(record).filter(([candidate]) => candidate !== key));

const CASES: readonly Case[] = [
  ['the base contribution', contribution],
  ['keys in reverse order', Object.fromEntries(Object.entries(contribution).reverse())],
  ['undefined', undefined],
  ['null', null],
  ['a number', 5],
  ['a text', 'text'],
  ['an empty object', {}],
  ['an array', [3, 120, 40, 80]],
  ['an extra key', withField(contribution, 'extra', 1)],
  ['an extra key set to undefined', withField(contribution, 'extra', undefined)],
  ['an own __proto__ key', JSON.parse(`{"__proto__":{},${JSON.stringify(contribution).slice(1)}`)],
  ['a missing key replaced by another', withField(withoutField(contribution, 'rtkInputTokens'), 'rtkTokens', 120)],
  ...RTK_SAVINGS_KEYS.map((key): Case => [`${key} removed`, withoutField(contribution, key)]),
  ...RTK_SAVINGS_KEYS.flatMap((key) =>
    NUMERIC_STATES.map(([label, value]): Case => [`${key} ${label}`, withField(contribution, key, value)]),
  ),
  ['every field zero', { rtkCommandCount: 0, rtkInputTokens: 0, rtkOutputTokens: 0, rtkSavedTokens: 0 }],
  [
    'every field zero but the saved tokens',
    { rtkCommandCount: 0, rtkInputTokens: 0, rtkOutputTokens: 0, rtkSavedTokens: 1 },
  ],
  [
    'every field at the safe integer bound',
    {
      rtkCommandCount: Number.MAX_SAFE_INTEGER,
      rtkInputTokens: Number.MAX_SAFE_INTEGER,
      rtkOutputTokens: Number.MAX_SAFE_INTEGER,
      rtkSavedTokens: Number.MAX_SAFE_INTEGER,
    },
  ],
];

const GUARD_OUTCOMES: Record<string, boolean> = {
  'the base contribution': true,
  'keys in reverse order': true,
  undefined: false,
  null: false,
  'a number': false,
  'a text': false,
  'an empty object': false,
  'an array': false,
  'an extra key': false,
  'an extra key set to undefined': false,
  'an own __proto__ key': false,
  'a missing key replaced by another': false,
  'rtkCommandCount removed': false,
  'rtkInputTokens removed': false,
  'rtkOutputTokens removed': false,
  'rtkSavedTokens removed': false,
  'rtkCommandCount zero': true,
  'rtkCommandCount -0': true,
  'rtkCommandCount one': true,
  'rtkCommandCount negative': false,
  'rtkCommandCount fractional': false,
  'rtkCommandCount 2^53 - 1': true,
  'rtkCommandCount 2^53 (unsafe)': false,
  'rtkCommandCount -(2^53 - 1)': false,
  'rtkCommandCount NaN': false,
  'rtkCommandCount Infinity': false,
  'rtkCommandCount a numeric text': false,
  'rtkCommandCount null': false,
  'rtkCommandCount undefined': false,
  'rtkCommandCount true': false,
  'rtkCommandCount an array': false,
  'rtkInputTokens zero': true,
  'rtkInputTokens -0': true,
  'rtkInputTokens one': true,
  'rtkInputTokens negative': false,
  'rtkInputTokens fractional': false,
  'rtkInputTokens 2^53 - 1': true,
  'rtkInputTokens 2^53 (unsafe)': false,
  'rtkInputTokens -(2^53 - 1)': false,
  'rtkInputTokens NaN': false,
  'rtkInputTokens Infinity': false,
  'rtkInputTokens a numeric text': false,
  'rtkInputTokens null': false,
  'rtkInputTokens undefined': false,
  'rtkInputTokens true': false,
  'rtkInputTokens an array': false,
  'rtkOutputTokens zero': true,
  'rtkOutputTokens -0': true,
  'rtkOutputTokens one': true,
  'rtkOutputTokens negative': false,
  'rtkOutputTokens fractional': false,
  'rtkOutputTokens 2^53 - 1': true,
  'rtkOutputTokens 2^53 (unsafe)': false,
  'rtkOutputTokens -(2^53 - 1)': false,
  'rtkOutputTokens NaN': false,
  'rtkOutputTokens Infinity': false,
  'rtkOutputTokens a numeric text': false,
  'rtkOutputTokens null': false,
  'rtkOutputTokens undefined': false,
  'rtkOutputTokens true': false,
  'rtkOutputTokens an array': false,
  'rtkSavedTokens zero': false,
  'rtkSavedTokens -0': false,
  'rtkSavedTokens one': true,
  'rtkSavedTokens negative': false,
  'rtkSavedTokens fractional': false,
  'rtkSavedTokens 2^53 - 1': true,
  'rtkSavedTokens 2^53 (unsafe)': false,
  'rtkSavedTokens -(2^53 - 1)': false,
  'rtkSavedTokens NaN': false,
  'rtkSavedTokens Infinity': false,
  'rtkSavedTokens a numeric text': false,
  'rtkSavedTokens null': false,
  'rtkSavedTokens undefined': false,
  'rtkSavedTokens true': false,
  'rtkSavedTokens an array': false,
  'every field zero': false,
  'every field zero but the saved tokens': true,
  'every field at the safe integer bound': true,
};
const FROM_ROW_OUTCOMES: Record<string, string> = {
  'the base contribution': '{"rtkCommandCount":3,"rtkInputTokens":120,"rtkOutputTokens":40,"rtkSavedTokens":80}',
  'keys in reverse order': '{"rtkCommandCount":3,"rtkInputTokens":120,"rtkOutputTokens":40,"rtkSavedTokens":80}',
  'an empty object': 'undefined',
  'an extra key': '{"rtkCommandCount":3,"rtkInputTokens":120,"rtkOutputTokens":40,"rtkSavedTokens":80}',
  'an extra key set to undefined':
    '{"rtkCommandCount":3,"rtkInputTokens":120,"rtkOutputTokens":40,"rtkSavedTokens":80}',
  'an own __proto__ key': '{"rtkCommandCount":3,"rtkInputTokens":120,"rtkOutputTokens":40,"rtkSavedTokens":80}',
  'a missing key replaced by another': 'undefined',
  'rtkCommandCount removed': 'undefined',
  'rtkInputTokens removed': 'undefined',
  'rtkOutputTokens removed': 'undefined',
  'rtkSavedTokens removed': 'undefined',
  'rtkCommandCount zero': '{"rtkCommandCount":0,"rtkInputTokens":120,"rtkOutputTokens":40,"rtkSavedTokens":80}',
  'rtkCommandCount -0': '{"rtkCommandCount":"-0","rtkInputTokens":120,"rtkOutputTokens":40,"rtkSavedTokens":80}',
  'rtkCommandCount one': '{"rtkCommandCount":1,"rtkInputTokens":120,"rtkOutputTokens":40,"rtkSavedTokens":80}',
  'rtkCommandCount negative': 'undefined',
  'rtkCommandCount fractional': 'undefined',
  'rtkCommandCount 2^53 - 1':
    '{"rtkCommandCount":9007199254740991,"rtkInputTokens":120,"rtkOutputTokens":40,"rtkSavedTokens":80}',
  'rtkCommandCount 2^53 (unsafe)': 'undefined',
  'rtkCommandCount -(2^53 - 1)': 'undefined',
  'rtkCommandCount NaN': 'undefined',
  'rtkCommandCount Infinity': 'undefined',
  'rtkCommandCount a numeric text': 'undefined',
  'rtkCommandCount null': 'undefined',
  'rtkCommandCount undefined': 'undefined',
  'rtkCommandCount true': 'undefined',
  'rtkCommandCount an array': 'undefined',
  'rtkInputTokens zero': '{"rtkCommandCount":3,"rtkInputTokens":0,"rtkOutputTokens":40,"rtkSavedTokens":80}',
  'rtkInputTokens -0': '{"rtkCommandCount":3,"rtkInputTokens":"-0","rtkOutputTokens":40,"rtkSavedTokens":80}',
  'rtkInputTokens one': '{"rtkCommandCount":3,"rtkInputTokens":1,"rtkOutputTokens":40,"rtkSavedTokens":80}',
  'rtkInputTokens negative': 'undefined',
  'rtkInputTokens fractional': 'undefined',
  'rtkInputTokens 2^53 - 1':
    '{"rtkCommandCount":3,"rtkInputTokens":9007199254740991,"rtkOutputTokens":40,"rtkSavedTokens":80}',
  'rtkInputTokens 2^53 (unsafe)': 'undefined',
  'rtkInputTokens -(2^53 - 1)': 'undefined',
  'rtkInputTokens NaN': 'undefined',
  'rtkInputTokens Infinity': 'undefined',
  'rtkInputTokens a numeric text': 'undefined',
  'rtkInputTokens null': 'undefined',
  'rtkInputTokens undefined': 'undefined',
  'rtkInputTokens true': 'undefined',
  'rtkInputTokens an array': 'undefined',
  'rtkOutputTokens zero': '{"rtkCommandCount":3,"rtkInputTokens":120,"rtkOutputTokens":0,"rtkSavedTokens":80}',
  'rtkOutputTokens -0': '{"rtkCommandCount":3,"rtkInputTokens":120,"rtkOutputTokens":"-0","rtkSavedTokens":80}',
  'rtkOutputTokens one': '{"rtkCommandCount":3,"rtkInputTokens":120,"rtkOutputTokens":1,"rtkSavedTokens":80}',
  'rtkOutputTokens negative': 'undefined',
  'rtkOutputTokens fractional': 'undefined',
  'rtkOutputTokens 2^53 - 1':
    '{"rtkCommandCount":3,"rtkInputTokens":120,"rtkOutputTokens":9007199254740991,"rtkSavedTokens":80}',
  'rtkOutputTokens 2^53 (unsafe)': 'undefined',
  'rtkOutputTokens -(2^53 - 1)': 'undefined',
  'rtkOutputTokens NaN': 'undefined',
  'rtkOutputTokens Infinity': 'undefined',
  'rtkOutputTokens a numeric text': 'undefined',
  'rtkOutputTokens null': 'undefined',
  'rtkOutputTokens undefined': 'undefined',
  'rtkOutputTokens true': 'undefined',
  'rtkOutputTokens an array': 'undefined',
  'rtkSavedTokens zero': 'undefined',
  'rtkSavedTokens -0': 'undefined',
  'rtkSavedTokens one': '{"rtkCommandCount":3,"rtkInputTokens":120,"rtkOutputTokens":40,"rtkSavedTokens":1}',
  'rtkSavedTokens negative': 'undefined',
  'rtkSavedTokens fractional': 'undefined',
  'rtkSavedTokens 2^53 - 1':
    '{"rtkCommandCount":3,"rtkInputTokens":120,"rtkOutputTokens":40,"rtkSavedTokens":9007199254740991}',
  'rtkSavedTokens 2^53 (unsafe)': 'undefined',
  'rtkSavedTokens -(2^53 - 1)': 'undefined',
  'rtkSavedTokens NaN': 'undefined',
  'rtkSavedTokens Infinity': 'undefined',
  'rtkSavedTokens a numeric text': 'undefined',
  'rtkSavedTokens null': 'undefined',
  'rtkSavedTokens undefined': 'undefined',
  'rtkSavedTokens true': 'undefined',
  'rtkSavedTokens an array': 'undefined',
  'every field zero': 'undefined',
  'every field zero but the saved tokens':
    '{"rtkCommandCount":0,"rtkInputTokens":0,"rtkOutputTokens":0,"rtkSavedTokens":1}',
  'every field at the safe integer bound':
    '{"rtkCommandCount":9007199254740991,"rtkInputTokens":9007199254740991,"rtkOutputTokens":9007199254740991,"rtkSavedTokens":9007199254740991}',
};

/** Every value `rtkSavingsFromRow` can return, told apart: `undefined`, key order and `-0`. */
const describeFromRow = (value: unknown): string =>
  value === undefined
    ? 'undefined'
    : JSON.stringify(value, (_key, item: unknown) => (Object.is(item, -0) ? '-0' : item));

describe('isRtkSavingsContribution (characterization recorded on b9546b58)', () => {
  test('every case keeps its recorded answer', () => {
    const names = CASES.map(([name]) => name);
    expect(new Set(names).size).toBe(names.length);
    expect(Object.fromEntries(CASES.map(([name, value]) => [name, isRtkSavingsContribution(value)]))).toStrictEqual(
      GUARD_OUTCOMES,
    );
  });

  test('a usage row yields its contribution only when the guard accepts the four columns', () => {
    const rows = CASES.filter((entry): entry is readonly [string, Json] => {
      const value = entry[1];
      return typeof value === 'object' && value !== null && !Array.isArray(value);
    });
    expect(
      Object.fromEntries(
        rows.map(([name, value]) => [
          name,
          describeFromRow(rtkSavingsFromRow(value as Parameters<typeof rtkSavingsFromRow>[0])),
        ]),
      ),
    ).toStrictEqual(FROM_ROW_OUTCOMES);
  });
});

const machine = { id: 'machine-rtk', label: 'Machine RTK' };
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { force: true, recursive: true });
  }
});

const usageRow = (sourceSessionId: string) => ({
  ...normalizeUsageRow({
    calls: 1,
    cost: actualCost(null),
    date: new Date('2026-06-01T10:00:00.000Z'),
    endDate: new Date('2026-06-01T10:01:00.000Z'),
    harness: 'Codex',
    model: 'synthetic-model',
    name: 'Session',
    provider: 'OpenAI',
    tokens: { cr: 0, cw: 0, in: 10, out: 20 },
  }),
  source: { harnessKey: 'codex', sourceSessionId },
});

describe('stored RTK savings re-read by the report rows', () => {
  test('a stored contribution joins its row only when the guard accepts it; a refused one is counted in skipped', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'usage-store-rtk-guard-'));
    roots.push(root);
    const dbPath = path.join(root, 'usage-store.sqlite');
    // Each payload is stored with the content hash of its own text, so only the guard decides.
    const payloads: Record<string, string> = {
      kept: JSON.stringify(contribution),
      'zero-counts': '{"rtkCommandCount":0,"rtkInputTokens":0,"rtkOutputTokens":-0,"rtkSavedTokens":1}',
      'extra-key': JSON.stringify({ ...contribution, extra: 1 }),
      negative: JSON.stringify({ ...contribution, rtkInputTokens: -1 }),
      fractional: JSON.stringify({ ...contribution, rtkOutputTokens: 1.5 }),
      unsafe: JSON.stringify({ ...contribution, rtkCommandCount: 2 ** 53 }),
      'nothing-saved': JSON.stringify({ ...contribution, rtkSavedTokens: 0 }),
      'missing-key': JSON.stringify(withoutField(contribution, 'rtkCommandCount')),
    };
    const sessions = Object.keys(payloads);
    await Effect.runPromise(importLocalRows({ dbPath, machine, rows: sessions.map(usageRow) }));
    const enrichable = await Effect.runPromise(queryEnrichableUsageRows({ dbPath }));
    const rowKeyOf = new Map(enrichable.rows.map(({ row, rowKey }) => [row.source?.sourceSessionId ?? '', rowKey]));
    await Effect.runPromise(
      upsertRtkSavingsContributions({
        contributions: sessions.map((session) => ({
          contribution: contribution as unknown as RtkSavingsContribution,
          rowKey: rowKeyOf.get(session) ?? '',
        })),
        dbPath,
      }),
    );
    const db = new Database(dbPath, { create: false, readwrite: true });
    for (const [session, payload] of Object.entries(payloads)) {
      db.query('UPDATE usage_row_enrichments SET payload_json = ?, content_hash = ? WHERE row_key = ?').run(
        payload,
        enrichmentContentHash(JSON.parse(payload)),
        rowKeyOf.get(session) ?? '',
      );
    }
    db.close(true);

    const read = await Effect.runPromise(queryReportRows({ dbPath }));

    expect(read.skipped).toBe(6);
    const savings = Object.fromEntries(
      read.rows.map((row) => [
        row.source?.sourceSessionId,
        RTK_SAVINGS_KEYS.map((key) => (row[key] === undefined ? 'absent' : String(row[key]))).join(' '),
      ]),
    );
    expect(savings).toEqual({
      kept: '3 120 40 80',
      'zero-counts': '0 0 0 1',
      'extra-key': 'absent absent absent absent',
      negative: 'absent absent absent absent',
      fractional: 'absent absent absent absent',
      unsafe: 'absent absent absent absent',
      'nothing-saved': 'absent absent absent absent',
      'missing-key': 'absent absent absent absent',
    });
  });
});
