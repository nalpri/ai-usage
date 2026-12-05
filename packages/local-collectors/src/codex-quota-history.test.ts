import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { HISTORY_LINE_MAX_BYTES } from '@ai-usage/local-machine/history-budgets';
import { createLocalHistoryStorage, LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import { Effect, Result } from 'effect';
import { type CodexRolloutQuotaOptions, collectCodexRolloutQuotaBatch } from './codex-quota-history';
import type { ProviderQuotaBatch } from './provider-quota';

const event = (timestamp: string, usedPercent: number): string =>
  JSON.stringify({
    timestamp,
    type: 'event_msg',
    payload: {
      type: 'token_count',
      rate_limits: {
        primary: {
          used_percent: usedPercent,
          window_minutes: 300,
          resets_at: '2026-07-15T15:00:00.000Z',
        },
      },
    },
  });

describe('Codex rollout quota backfill', () => {
  test('advances past a record larger than the chunk budget without losing following quota events', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-quota-large-record-'));
    const sessions = path.join(home, '.codex', 'sessions');
    mkdirSync(sessions, { recursive: true });
    const file = path.join(sessions, 'rollout.jsonl');
    const largeLine = `${JSON.stringify({ payload: { type: 'message', text: 'x'.repeat(512) } })}\n`;
    writeFileSync(file, `${largeLine}${event('2026-07-15T10:10:00.000Z', 30)}\n`);
    const storage = createLocalHistoryStorage(home);
    const request = { from: new Date('2026-07-01T00:00:00.000Z'), machineId: 'machine-1' };
    const first = await Effect.runPromise(
      collectCodexRolloutQuotaBatch(request, { maximumBytes: 64 }).pipe(
        Effect.provideService(LocalHistoryStorage, storage),
      ),
    );
    expect(first.checkpoints[0]?.value).toEqual(expect.objectContaining({ offset: Buffer.byteLength(largeLine) }));
    expect(first.hasMore).toBe(true);
    const second = await Effect.runPromise(
      collectCodexRolloutQuotaBatch(
        { ...request, cursors: Object.fromEntries(first.checkpoints.map(({ key, value }) => [key, value])) },
        { maximumBytes: 64 },
      ).pipe(Effect.provideService(LocalHistoryStorage, storage)),
    );
    expect(second.observations).toHaveLength(1);
    expect(second.hasMore).toBe(false);
  });

  test('waits for an incomplete tail to change while continuing to later files', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-quota-partial-tail-'));
    const sessions = path.join(home, '.codex', 'sessions');
    mkdirSync(sessions, { recursive: true });
    writeFileSync(path.join(sessions, 'a.jsonl'), '{"incomplete":');
    writeFileSync(path.join(sessions, 'b.jsonl'), `${event('2026-07-15T10:10:00.000Z', 30)}\n`);
    const storage = createLocalHistoryStorage(home);
    const request = { from: new Date('2026-07-01T00:00:00.000Z'), machineId: 'machine-1' };
    const first = await Effect.runPromise(
      collectCodexRolloutQuotaBatch(request, { maximumFiles: 1 }).pipe(
        Effect.provideService(LocalHistoryStorage, storage),
      ),
    );
    expect(first.checkpoints[0]?.value).toEqual(expect.objectContaining({ offset: 0, awaitingAppend: true }));
    const second = await Effect.runPromise(
      collectCodexRolloutQuotaBatch(
        { ...request, cursors: Object.fromEntries(first.checkpoints.map(({ key, value }) => [key, value])) },
        { maximumFiles: 1 },
      ).pipe(Effect.provideService(LocalHistoryStorage, storage)),
    );
    expect(second.observations).toHaveLength(1);
  });

  test('resumes from a committed byte cursor and leaves partial lines unread', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-codex-quota-history-'));
    const sessions = path.join(home, '.codex', 'sessions', '2026', '07', '15');
    mkdirSync(sessions, { recursive: true });
    const rollout = path.join(sessions, 'rollout.jsonl');
    const firstLine = event('2026-07-15T10:00:00.000Z', 20);
    const secondLine = event('2026-07-15T10:10:00.000Z', 30);
    writeFileSync(rollout, `${firstLine}\n${secondLine.slice(0, 40)}`);
    const storage = createLocalHistoryStorage(home);

    const first = await Effect.runPromise(
      collectCodexRolloutQuotaBatch({
        from: new Date('2026-07-01T00:00:00.000Z'),
        machineId: 'machine-1',
      }).pipe(Effect.provideService(LocalHistoryStorage, storage)),
    );
    expect(first.observations).toHaveLength(1);
    const cursor = first.checkpoints[0];
    expect(cursor?.key).toBe(rollout);

    writeFileSync(rollout, `${firstLine}\n${secondLine}\n`);
    const second = await Effect.runPromise(
      collectCodexRolloutQuotaBatch({
        cursors: cursor ? { [cursor.key]: cursor.value } : {},
        from: new Date('2026-07-01T00:00:00.000Z'),
        machineId: 'machine-1',
      }).pipe(Effect.provideService(LocalHistoryStorage, storage)),
    );

    expect(second.observations.map(({ observedAt }) => observedAt)).toEqual(['2026-07-15T10:10:00.000Z']);
    expect(second.sourceEvents).toHaveLength(1);
  });

  test('commits complete lines when a bounded range ends inside a multibyte character', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-codex-quota-utf8-'));
    const sessions = path.join(home, '.codex', 'sessions', '2026', '07', '15');
    mkdirSync(sessions, { recursive: true });
    const rollout = path.join(sessions, 'rollout.jsonl');
    const completeLine = event('2026-07-15T10:00:00.000Z', 20);
    const incompleteLine = JSON.stringify({ message: 'é', type: 'diagnostic' });
    const completePrefix = `${completeLine}\n${incompleteLine.slice(0, incompleteLine.indexOf('é'))}`;
    writeFileSync(rollout, `${completeLine}\n${incompleteLine}\n`);
    const storage = createLocalHistoryStorage(home);

    const result = await Effect.runPromise(
      collectCodexRolloutQuotaBatch(
        {
          from: new Date('2026-07-01T00:00:00.000Z'),
          machineId: 'machine-1',
        },
        { maximumBytes: Buffer.byteLength(completePrefix) + 1, maximumFiles: 1 },
      ).pipe(Effect.provideService(LocalHistoryStorage, storage)),
    );

    expect(result.observations).toHaveLength(1);
    expect(result.checkpoints[0]).toEqual({
      key: rollout,
      value: expect.objectContaining({ offset: Buffer.byteLength(`${completeLine}\n`) }),
    });
    expect(result.hasMore).toBe(true);
  });

  describe('compressed rollouts', () => {
    const request = { from: new Date('2026-07-01T00:00:00.000Z'), machineId: 'machine-1' };
    const lines = [
      event('2026-07-15T10:00:00.000Z', 20),
      event('2026-07-15T10:10:00.000Z', 30),
      event('2026-07-15T10:20:00.000Z', 40),
    ];
    const homes: string[] = [];
    afterEach(() => {
      for (const home of homes.splice(0)) {
        rmSync(home, { force: true, recursive: true });
      }
    });
    const sessionsDirectory = () => {
      const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-quota-archive-'));
      homes.push(home);
      const sessions = path.join(home, '.codex', 'sessions', '2026', '07', '15');
      mkdirSync(sessions, { recursive: true });
      return { sessions, storage: createLocalHistoryStorage(home) };
    };
    const batch = (
      storage: ReturnType<typeof createLocalHistoryStorage>,
      cursors: Record<string, unknown> = {},
      options: CodexRolloutQuotaOptions = {},
    ) =>
      Effect.runPromise(
        collectCodexRolloutQuotaBatch({ ...request, cursors }, options).pipe(
          Effect.provideService(LocalHistoryStorage, storage),
        ),
      );
    const cursorsOf = (...batches: ProviderQuotaBatch[]) =>
      Object.fromEntries(batches.flatMap(({ checkpoints }) => checkpoints.map(({ key, value }) => [key, value])));
    const keysOf = (result: ProviderQuotaBatch) => result.sourceEvents.map(({ key }) => key);

    test('reads the quota snapshots of a rollout present only as an archive', async () => {
      const { sessions, storage } = sessionsDirectory();
      const archive = path.join(sessions, 'rollout.jsonl.zst');
      writeFileSync(archive, Bun.zstdCompressSync(`${lines[0]}\n${lines[1]}\n`));
      const result = await batch(storage);
      expect(result.observations.map(({ observedAt }) => observedAt)).toEqual([
        '2026-07-15T10:00:00.000Z',
        '2026-07-15T10:10:00.000Z',
      ]);
      expect(result.checkpoints.map(({ key }) => key)).toEqual([archive]);
      expect(result.hasMore).toBe(false);
    });

    test('keys the events of an archive as its plain file did, and reads an archive once', async () => {
      const { sessions, storage } = sessionsDirectory();
      const plain = path.join(sessions, 'rollout.jsonl');
      const content = `${lines[0]}\n${lines[1]}\n`;
      writeFileSync(plain, content);
      const first = await batch(storage);
      rmSync(plain);
      writeFileSync(`${plain}.zst`, Bun.zstdCompressSync(content));
      const second = await batch(storage, cursorsOf(first));
      expect(keysOf(first)).toHaveLength(2);
      expect(keysOf(second)).toEqual(keysOf(first));
      expect(second.checkpoints[0]?.value).toMatchObject({ decodedBytes: Buffer.byteLength(content) });
      const third = await batch(storage, cursorsOf(first, second));
      expect(third.observations).toEqual([]);
      expect(third.checkpoints).toEqual([]);
    });

    test('reads only the plain file of a rollout that also has an archive', async () => {
      const { sessions, storage } = sessionsDirectory();
      const plain = path.join(sessions, 'rollout.jsonl');
      writeFileSync(plain, `${lines[0]}\n`);
      writeFileSync(`${plain}.zst`, Bun.zstdCompressSync(`${lines[0]}\n${lines[1]}\n`));
      const result = await batch(storage);
      expect(result.observations).toHaveLength(1);
      expect(keysOf(result)).toEqual([`${plain}:0`]);
      expect(result.checkpoints.map(({ key }) => key)).toEqual([plain]);
    });

    test('reads a whole archive in one batch past the byte budget and never again', async () => {
      const { sessions, storage } = sessionsDirectory();
      const archive = path.join(sessions, 'a-rollout.jsonl.zst');
      const plain = path.join(sessions, 'b-rollout.jsonl');
      writeFileSync(archive, Bun.zstdCompressSync(`${lines[0]}\n${lines[1]}\n`));
      writeFileSync(plain, `${lines[2]}\n`);
      const options = { maximumBytes: 64 };
      const first = await batch(storage, {}, options);
      expect(first.observations).toHaveLength(2);
      expect(first.hasMore).toBe(true);
      const second = await batch(storage, cursorsOf(first), options);
      expect(second.observations.map(({ observedAt }) => observedAt)).toEqual(['2026-07-15T10:20:00.000Z']);
      expect(second.checkpoints.map(({ key }) => key)).toEqual([plain]);
      const third = await batch(storage, cursorsOf(first, second), options);
      expect(third.observations).toEqual([]);
      expect(cursorsOf(first)[archive]).toMatchObject({ decodedBytes: expect.any(Number) });
      const keys = [first, second, third].flatMap(keysOf);
      expect(new Set(keys).size).toBe(keys.length);
      expect(keys).toHaveLength(3);
    });

    test('skips an archive last changed before the backfill window', async () => {
      const { sessions, storage } = sessionsDirectory();
      const archive = path.join(sessions, 'rollout.jsonl.zst');
      writeFileSync(archive, Bun.zstdCompressSync(`${lines[0]}\n`));
      const before = new Date('2026-06-01T00:00:00.000Z');
      utimesSync(archive, before, before);
      const result = await batch(storage);
      expect(result.observations).toEqual([]);
      expect(result.checkpoints).toEqual([]);
    });

    test('fails rather than guess the offsets of an archive with a carriage return', async () => {
      const { sessions, storage } = sessionsDirectory();
      const plain = path.join(sessions, 'rollout.jsonl');
      const archive = `${plain}.zst`;
      // LF only, final line unterminated: the archive reproduces the plain file's keys.
      writeFileSync(plain, `${lines.join('\n')}\n`);
      const plainKeys = keysOf(await batch(storage));
      rmSync(plain);
      writeFileSync(archive, Bun.zstdCompressSync(lines.join('\n')));
      expect(keysOf(await batch(storage))).toEqual(plainKeys);
      // One CRLF line: the reader strips the carriage return, so later offsets cannot be recovered.
      writeFileSync(archive, Bun.zstdCompressSync(`${lines[0]}\n${lines[1]}\r\n${lines[2]}`));
      const failed = await Effect.runPromise(
        Effect.result(collectCodexRolloutQuotaBatch(request).pipe(Effect.provideService(LocalHistoryStorage, storage))),
      );
      expect(Result.isFailure(failed) && failed.failure).toMatchObject({
        operation: 'quotaHistoryArchiveOffsets',
        path: archive,
      });
      // A byte-order mark the decoder drops shifts every offset the same way.
      writeFileSync(archive, Bun.zstdCompressSync(`\uFEFF${lines.join('\n')}\n`));
      const shifted = await Effect.runPromise(
        Effect.result(collectCodexRolloutQuotaBatch(request).pipe(Effect.provideService(LocalHistoryStorage, storage))),
      );
      expect(Result.isFailure(shifted) && shifted.failure).toMatchObject({ operation: 'quotaHistoryArchiveOffsets' });
    });

    test('fails a batch on an archive record over the line budget, as on a plain one', async () => {
      const { sessions, storage } = sessionsDirectory();
      const archive = path.join(sessions, 'rollout.jsonl.zst');
      const oversized = JSON.stringify({ payload: { type: 'message', text: 'x'.repeat(HISTORY_LINE_MAX_BYTES) } });
      writeFileSync(archive, Bun.zstdCompressSync(`${lines[0]}\n${oversized}\n${lines[1]}\n`));
      const failed = await Effect.runPromise(
        Effect.result(collectCodexRolloutQuotaBatch(request).pipe(Effect.provideService(LocalHistoryStorage, storage))),
      );
      expect(Result.isFailure(failed) && failed.failure).toMatchObject({
        operation: 'quotaHistoryLineBudget',
        path: archive,
      });
    });

    const lineBytes = Buffer.byteLength(`${lines[1]}\n`);
    const plainKey = (archive: string, offset: number) => `${archive.slice(0, -'.zst'.length)}:${offset}`;

    test("fills a batch up to the store's bound and resumes an archive at the first snapshot it left", async () => {
      const { sessions, storage } = sessionsDirectory();
      const plain = path.join(sessions, 'a-rollout.jsonl');
      const archive = path.join(sessions, 'b-rollout.jsonl.zst');
      writeFileSync(plain, `${lines[0]}\n`);
      writeFileSync(archive, Bun.zstdCompressSync(`${lines[1]}\n`.repeat(10_000)));
      const first = await batch(storage);
      expect(first.observations).toHaveLength(10_000);
      expect(first.hasMore).toBe(true);
      // The archive gave 9,999 snapshots; its cursor holds the decoded start of the next one and is not done.
      expect(cursorsOf(first)[archive]).toMatchObject({ offset: 9999 * lineBytes });
      expect(cursorsOf(first)[archive]).not.toHaveProperty('decodedBytes');
      const second = await batch(storage, cursorsOf(first));
      expect(keysOf(second)).toEqual([plainKey(archive, 9999 * lineBytes)]);
      expect(second.hasMore).toBe(false);
      expect(cursorsOf(second)[archive]).toMatchObject({ decodedBytes: 10_000 * lineBytes });
      const third = await batch(storage, cursorsOf(first, second));
      expect(third.checkpoints).toEqual([]);
      const keys = [first, second].flatMap(keysOf);
      expect(new Set(keys).size).toBe(10_001);
    });

    test("reads an archive that alone holds more snapshots than the store's bound across batches", async () => {
      const { sessions, storage } = sessionsDirectory();
      const archive = path.join(sessions, 'a-rollout.jsonl.zst');
      const later = path.join(sessions, 'b-rollout.jsonl');
      writeFileSync(archive, Bun.zstdCompressSync(`${lines[1]}\n`.repeat(10_001)));
      writeFileSync(later, `${lines[2]}\n`);
      const first = await batch(storage);
      expect(first.observations).toHaveLength(10_000);
      expect(first.hasMore).toBe(true);
      expect(first.checkpoints.map(({ key }) => key)).toEqual([archive]);
      expect(first.checkpoints[0]?.value).toMatchObject({ offset: 10_000 * lineBytes });
      expect(first.checkpoints[0]?.value).not.toHaveProperty('decodedBytes');
      const second = await batch(storage, cursorsOf(first));
      expect(keysOf(second)).toEqual([plainKey(archive, 10_000 * lineBytes), `${later}:0`]);
      expect(second.hasMore).toBe(false);
      expect(cursorsOf(second)[archive]).toMatchObject({ decodedBytes: 10_001 * lineBytes });
      const third = await batch(storage, cursorsOf(first, second));
      expect(third.observations).toEqual([]);
      expect(third.checkpoints).toEqual([]);
    });
  });

  test("stops a plain rollout at the store's bound and resumes at the first snapshot it left", async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-quota-plain-bound-'));
    const sessions = path.join(home, '.codex', 'sessions');
    mkdirSync(sessions, { recursive: true });
    const file = path.join(sessions, 'rollout.jsonl');
    const line = `${event('2026-07-15T10:10:00.000Z', 30)}\n`;
    const lineBytes = Buffer.byteLength(line);
    writeFileSync(file, line.repeat(10_002));
    const storage = createLocalHistoryStorage(home);
    const request = { from: new Date('2026-07-01T00:00:00.000Z'), machineId: 'machine-1' };
    // The byte budget holds every snapshot, so only the observation bound can cut the read short.
    const options = { maximumBytes: lineBytes * 10_002 };
    const first = await Effect.runPromise(
      collectCodexRolloutQuotaBatch(request, options).pipe(Effect.provideService(LocalHistoryStorage, storage)),
    );
    expect(first.observations).toHaveLength(10_000);
    expect(first.hasMore).toBe(true);
    expect(first.checkpoints).toEqual([{ key: file, value: expect.objectContaining({ offset: 10_000 * lineBytes }) }]);
    const second = await Effect.runPromise(
      collectCodexRolloutQuotaBatch(
        { ...request, cursors: Object.fromEntries(first.checkpoints.map(({ key, value }) => [key, value])) },
        options,
      ).pipe(Effect.provideService(LocalHistoryStorage, storage)),
    );
    expect(second.sourceEvents.map(({ key }) => key)).toEqual([
      `${file}:${10_000 * lineBytes}`,
      `${file}:${10_001 * lineBytes}`,
    ]);
    expect(second.hasMore).toBe(false);
    rmSync(home, { force: true, recursive: true });
  });
});
