import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createUsageMergeBundle } from '@ai-usage/report-core/merge-bundle';
import type { UsageRowWithOptionalSource } from '@ai-usage/report-core/types';
import { actualCost, normalizeUsageRow } from '@ai-usage/report-core/usage-row';
import { Effect } from 'effect';
import { canonicalBundleJson, importPeerMergeBundle } from './peer-merge';
import { initializeUsageStore, usageStorePath } from './writer';

// Recorded once from the implementation before plan 144 packet C and pasted as literals. Peers on other
// versions compare the digests built on this text, so it must not move. The fixture carries keys whose
// `localeCompare` order differs from code-unit order, `undefined` members in an object and in an array,
// and a character outside the Basic Multilingual Plane.
describe('canonical bundle JSON golden', () => {
  const value = { a: [1, undefined, { c: undefined, d: 'x' }], B: 1, skipped: undefined, é: 'é\u{1F600}' };

  test('keeps undefined members and orders keys with localeCompare', () => {
    expect(canonicalBundleJson(value)).toBe(
      '{"a":[1,,{"c":undefined,"d":"x"}],"B":1,"é":"é\u{1F600}","skipped":undefined}',
    );
  });

  test('keeps its literal digest', () => {
    expect(createHash('sha256').update(canonicalBundleJson(value)).digest('hex')).toBe(
      'e27228dcdaeb03fa2a93e952c0bd5157b7d7b94e803dd42a2152416fa4370fd3',
    );
  });
});

describe('a peer bundle import SQLite already rolled back', () => {
  const homes: string[] = [];
  afterEach(() => {
    for (const home of homes.splice(0)) {
      rmSync(home, { force: true, recursive: true });
    }
  });
  const peerRow = (sourceSessionId: string): UsageRowWithOptionalSource => ({
    ...normalizeUsageRow({
      calls: 1,
      cost: actualCost(null),
      date: new Date('2026-07-30T10:00:00.000Z'),
      endDate: new Date('2026-07-30T10:01:00.000Z'),
      harness: 'Codex',
      model: 'gpt-5',
      name: 'Session',
      provider: 'OpenAI',
      tokens: { cr: 0, cw: 0, in: 10, out: 20 },
    }),
    source: { harnessKey: 'codex', sourceSessionId },
  });

  test('fails with that failure as its cause, and the row it wrote first is gone', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-peer-rolled-back-'));
    homes.push(home);
    const dbPath = usageStorePath(home);
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const raw = new Database(dbPath, { create: false, readwrite: true });
    raw.exec(`CREATE TRIGGER refuse_second_peer_row BEFORE INSERT ON usage_rows WHEN NEW.source_session_id = 'second' BEGIN
        SELECT RAISE(ROLLBACK, 'the store refused the second peer row');
      END`);
    raw.close();

    const failure = await Effect.runPromise(
      Effect.flip(
        importPeerMergeBundle({
          bundle: createUsageMergeBundle({
            machine: { id: 'machine-peer', label: 'Peer machine' },
            rows: [peerRow('first'), peerRow('second')],
          }),
          dbPath,
          localMachineId: 'machine-local',
        }),
      ),
    );
    expect(failure.reason).toBe('storage-failure');
    expect(failure.message).toContain('the store refused the second peer row');
    expect(failure.message).not.toContain('no transaction is active');
    const read = new Database(dbPath, { readonly: true });
    try {
      expect(read.query('SELECT COUNT(*) AS count FROM usage_rows').get()).toEqual({ count: 0 });
    } finally {
      read.close();
    }
  });
});
