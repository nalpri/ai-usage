import { afterEach, describe, expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ProviderQuotaBatch } from '@ai-usage/local-collectors';
import { createLocalHistoryStorage, LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import { normalizeCodexRateLimitStatus } from '@ai-usage/report-core/provider-status';
import { initializeUsageStore, usageStorePath } from '@ai-usage/usage-store/testing';
import { queryProviderQuotaObservations, queryProviderQuotaSourceStates } from '@ai-usage/usage-store/writer';
import { Effect } from 'effect';
import { refreshLocalProviderQuotas } from './provider-quota';

// Rollout lines through the real refresh: the Codex backfill collects them, the store imports the batch,
// and the cursor it commits is where the next refresh resumes. One line the store would refuse fails the
// whole batch and its checkpoints, so every later refresh would stop at it; these sequences pin that a
// line either reaches the store or is left out, and that its valid neighbours are stored either way.

const machineId = 'machine-1';
const resetsAt = '2026-07-15T15:00:00.000Z';
const firstAt = '2026-07-15T10:00:00.000Z';
const lineAt = '2026-07-15T10:05:00.000Z';
const secondAt = '2026-07-15T10:10:00.000Z';
const appendedAt = '2026-07-15T10:15:00.000Z';
const emptyBatch: ProviderQuotaBatch = { checkpoints: [], hasMore: false, observations: [], sourceEvents: [] };

const rolloutLine = (rateLimits: unknown, timestamp: string): string =>
  JSON.stringify({ payload: { rate_limits: rateLimits, type: 'token_count' }, timestamp, type: 'event_msg' });
const validLine = (timestamp: string, usedPercent: number): string =>
  rolloutLine({ primary: { resets_at: resetsAt, used_percent: usedPercent, window_minutes: 300 } }, timestamp);

/** `count` model windows: one additional limit carries a primary and a secondary window. */
const modelLimits = (count: number) =>
  Array.from({ length: Math.ceil(count / 2) }, (_, index) => ({
    limit_name: `model-${index}`,
    rate_limit: {
      primary_window: { limit_window_seconds: 18_000, used_percent: 1 },
      ...(2 * index + 1 < count ? { secondary_window: { limit_window_seconds: 604_800, used_percent: 1 } } : {}),
    },
  }));

const lines: ReadonlyArray<{ ids?: readonly string[]; name: string; stored: boolean; text: string }> = [
  {
    name: 'values no consumer accepts in every field',
    stored: true,
    text: rolloutLine(
      {
        credits: -5,
        primary: { resets_at: '+275760-09-13T00:00:00Z', used_percent: '   ', window_minutes: 1e308 },
        secondary: { reset_at: 300_000_000_000, used_percent: '\t', window_minutes: '1e400' },
      },
      lineAt,
    ),
  },
  {
    name: 'exactly 256 windows',
    stored: true,
    text: rolloutLine({ additional_rate_limits: modelLimits(256) }, lineAt),
  },
  { name: '257 windows', stored: false, text: rolloutLine({ additional_rate_limits: modelLimits(257) }, lineAt) },
  // Lines whose additional limits name one window id twice; the store's key is (observation, window id).
  {
    name: 'a limit name and a model name that are the same',
    stored: true,
    text: '{"timestamp":"2026-07-15T10:05:00.000Z","type":"event_msg","payload":{"type":"token_count","rate_limits":{"additional_rate_limits":[{"limit_name":"m","primary":{"used_percent":1,"window_minutes":300}},{"model":"m","primary":{"used_percent":1,"window_minutes":300}}]}}}',
  },
  {
    name: 'two items with the same limit name',
    stored: true,
    text: rolloutLine(
      {
        additional_rate_limits: [
          { limit_name: 'm', primary: { used_percent: 1, window_minutes: 300 } },
          { limit_name: 'm', primary: { used_percent: 2, window_minutes: 300 } },
        ],
      },
      lineAt,
    ),
  },
  {
    name: 'a limit named like the fallback id of an unnamed item',
    stored: true,
    text: rolloutLine(
      {
        additional_rate_limits: [
          { limit_name: 'additional-2', primary: { used_percent: 1, window_minutes: 300 } },
          { primary: { used_percent: 2, window_minutes: 300 } },
        ],
      },
      lineAt,
    ),
  },
  {
    name: 'one named limit under the nested rate_limit and at the payload root',
    stored: true,
    text: rolloutLine(
      {
        additional_rate_limits: [{ limit_name: 'm', primary: { used_percent: 2, window_minutes: 300 } }],
        rate_limit: {
          additional_rate_limits: [{ limit_name: 'm', primary: { used_percent: 1, window_minutes: 300 } }],
        },
      },
      lineAt,
    ),
  },
  // Ids that differ in JavaScript but not in the store, which writes a lone UTF-16 surrogate as U+FFFD.
  {
    ids: ['\ufffd:primary'],
    name: 'two different lone surrogates as limit names',
    stored: true,
    text: '{"timestamp":"2026-07-15T10:05:00.000Z","type":"event_msg","payload":{"type":"token_count","rate_limits":{"additional_rate_limits":[{"limit_name":"\\ud800","primary":{"used_percent":1,"window_minutes":300}},{"limit_name":"\\udbff","primary":{"used_percent":2,"window_minutes":300}}]}}}',
  },
  {
    ids: ['\ufffd:primary'],
    name: 'a lone surrogate beside U+FFFD itself',
    stored: true,
    text: rolloutLine(
      {
        additional_rate_limits: [
          { limit_name: '\ud800', primary: { used_percent: 1, window_minutes: 300 } },
          { limit_name: '\ufffd', primary: { used_percent: 2, window_minutes: 300 } },
        ],
      },
      lineAt,
    ),
  },
  {
    ids: ['\ufffd:primary'],
    name: 'two different lone surrogates as model names',
    stored: true,
    text: rolloutLine(
      {
        additional_rate_limits: [
          { model: '\ud800', primary: { used_percent: 1, window_minutes: 300 } },
          { model: '\udc00', primary: { used_percent: 2, window_minutes: 300 } },
        ],
      },
      lineAt,
    ),
  },
];

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

const rolloutFixture = async (text: string) => {
  const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-codex-quota-backfill-'));
  homes.push(home);
  const sessions = path.join(home, '.codex', 'sessions', '2026', '07', '15');
  mkdirSync(sessions, { recursive: true });
  const filePath = path.join(sessions, 'rollout.jsonl');
  writeFileSync(filePath, text);
  const dbPath = usageStorePath(home);
  await Effect.runPromise(initializeUsageStore({ dbPath }));
  const refresh = (id = machineId) =>
    Effect.runPromise(
      refreshLocalProviderQuotas({
        dbPath,
        machine: { id, label: 'Laptop' },
        options: {
          liveCadenceMs: 0,
          liveSource: { collect: () => Effect.succeed(emptyBatch) },
          now: () => new Date('2026-07-15T10:20:00.000Z'),
        },
      }).pipe(Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(home))),
    );
  const storedObservations = async () =>
    (
      await Effect.runPromise(
        queryProviderQuotaObservations({ dbPath, from: '2026-07-01T00:00:00.000Z', to: '2026-08-01T00:00:00.000Z' }),
      )
    ).observations.map(({ observation }) => observation);
  const storedObservedAt = async (): Promise<string[]> =>
    (await storedObservations()).map(({ observedAt }) => observedAt).sort();
  const cursorOffset = async (id = machineId, cursorPath = filePath): Promise<unknown[]> =>
    (
      await Effect.runPromise(
        queryProviderQuotaSourceStates({
          cursorKeys: [cursorPath],
          dbPath,
          machineId: id,
          providerKey: 'codex',
          sourceKey: 'codex-rollout',
        }),
      )
    ).map(({ cursor }) => (cursor as { offset?: unknown } | null)?.offset);
  return { cursorOffset, filePath, refresh, storedObservations, storedObservedAt };
};

test('a CRLF archive fails without advancing the quota batch or its checkpoints', async () => {
  const first = `${validLine(firstAt, 10)}\n`;
  const fixture = await rolloutFixture(first);
  await fixture.refresh();
  const before = await fixture.cursorOffset();
  expect(before).toEqual([Buffer.byteLength(first)]);
  appendFileSync(fixture.filePath, `${validLine(secondAt, 30)}\n`);
  const archive = path.join(path.dirname(fixture.filePath), 'rollout-other.jsonl.zst');
  writeFileSync(archive, Bun.zstdCompressSync(`${validLine(lineAt, 20)}\r\n`));
  expect((await fixture.refresh()).backfill).toBe('failed');
  expect(await fixture.cursorOffset()).toEqual(before);
  expect(await fixture.cursorOffset(machineId, archive)).toEqual([]);
  expect(await fixture.storedObservedAt()).toEqual([firstAt]);

  writeFileSync(archive, Bun.zstdCompressSync(`${validLine(lineAt, 20)}\n`));
  expect((await fixture.refresh()).backfill).toBe('complete');
  expect(await fixture.storedObservedAt()).toEqual([firstAt, lineAt, secondAt]);
});

describe('a Codex rollout line between two valid lines, over two refreshes', () => {
  test.each(lines)('$name', async ({ ids, stored, text: poison }) => {
    const text = `${validLine(firstAt, 10)}\n${poison}\n${validLine(secondAt, 30)}\n`;
    const fixture = await rolloutFixture(text);

    const first = await fixture.refresh();
    expect({ backfill: first.backfill, warnings: first.warnings }).toEqual({ backfill: 'complete', warnings: [] });
    expect(await fixture.storedObservedAt()).toEqual(stored ? [firstAt, lineAt, secondAt] : [firstAt, secondAt]);
    expect(await fixture.cursorOffset()).toEqual([Buffer.byteLength(text)]);
    if (ids !== undefined) {
      // The id the store holds is the id the normalizer emitted.
      const emitted = normalizeCodexRateLimitStatus({
        generatedAt: lineAt,
        rateLimits: JSON.parse(poison).payload.rate_limits,
        source: 'local-history',
      });
      const storedLine = (await fixture.storedObservations()).find(({ observedAt }) => observedAt === lineAt);
      expect(emitted?.windows.map(({ id }) => id)).toEqual([...ids]);
      expect(storedLine?.windows.map(({ id }) => id)).toEqual([...ids]);
    }

    // The next refresh resumes from the cursor the first one committed and stores an appended line.
    const appended = `${validLine(appendedAt, 40)}\n`;
    appendFileSync(fixture.filePath, appended);
    const second = await fixture.refresh();
    expect({ backfill: second.backfill, warnings: second.warnings }).toEqual({ backfill: 'complete', warnings: [] });
    expect(await fixture.storedObservedAt()).toEqual(
      stored ? [firstAt, lineAt, secondAt, appendedAt] : [firstAt, secondAt, appendedAt],
    );
    expect(await fixture.cursorOffset()).toEqual([Buffer.byteLength(`${text}${appended}`)]);
  });
});

// The machine id is required by the store: a blank one fails the backfill pass visibly, before any line is
// read, so no line is taken as dropped and no cursor is stored; a later pass with a proper id imports the line.
describe('a blank machine id from the request', () => {
  test.each([
    { id: '  ', name: 'spaces' },
    { id: '\t', name: 'a tab' },
  ])('$name: the backfill fails visibly, and a proper id imports the line', async ({ id }) => {
    const text = `${validLine(firstAt, 10)}\n`;
    const fixture = await rolloutFixture(text);

    const blank = await fixture.refresh(id);
    expect({ backfill: blank.backfill, warnings: blank.warnings }).toEqual({
      backfill: 'failed',
      warnings: ['Codex backfill could not advance; live and previously stored history remain available.'],
    });
    expect(await fixture.cursorOffset(id)).toEqual([]);
    expect(await fixture.storedObservedAt()).toEqual([]);

    const proper = await fixture.refresh();
    expect({ backfill: proper.backfill, warnings: proper.warnings }).toEqual({ backfill: 'complete', warnings: [] });
    expect(await fixture.storedObservedAt()).toEqual([firstAt]);
    expect(await fixture.cursorOffset()).toEqual([Buffer.byteLength(text)]);
  });
});
