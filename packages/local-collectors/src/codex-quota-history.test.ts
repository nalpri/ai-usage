import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { HISTORY_LINE_MAX_BYTES } from '@ai-usage/local-machine/history-budgets';
import { createLocalHistoryStorage, LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import { type ProviderQuotaObservation, parseProviderQuotaObservation } from '@ai-usage/report-core/provider-quota';
import {
  createProviderStatusDataset,
  isProviderStatusDataset,
  type ProviderLimitWindow,
  type ProviderStatus,
} from '@ai-usage/report-core/provider-status';
import { Effect, Result } from 'effect';
import { findLatestCodexProviderStatus } from './codex-history';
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

    test('lists the most recently changed rollouts past the listing budget and still returns a batch', async () => {
      const { sessions, storage } = sessionsDirectory();
      const rollouts = ['a-rollout.jsonl', 'b-rollout.jsonl', 'c-rollout.jsonl.zst'].map((name) =>
        path.join(sessions, name),
      );
      const [oldest, middle, newest] = rollouts as [string, string, string];
      writeFileSync(oldest, `${lines[0]}\n`);
      writeFileSync(middle, `${lines[1]}\n`);
      writeFileSync(newest, Bun.zstdCompressSync(`${lines[2]}\n`));
      for (const [index, file] of rollouts.entries()) {
        const changedAt = new Date(Date.UTC(2026, 6, 10 + index));
        utimesSync(file, changedAt, changedAt);
      }
      const listed = await batch(storage, {}, { maximumListedFiles: 2 });
      expect(keysOf(listed)).toEqual([`${middle}:0`, plainKey(newest, 0)]);
      expect(listed.checkpoints.map(({ key }) => key)).toEqual([middle, newest]);
      expect(listed.hasMore).toBe(false);
      // The batch says what the listing left out, so the refresh does not take it for the whole history.
      expect(listed.unlistedFiles).toBe(1);
      // Under the default budget every rollout is listed, keyed by its path and byte offset as before.
      const all = await batch(storage);
      expect(keysOf(all)).toEqual([`${oldest}:0`, `${middle}:0`, plainKey(newest, 0)]);
      expect(all.unlistedFiles).toBe(0);
    });

    // A rollout is read from the copy ADR 0047 picks among all its copies on disk (the plain file over its
    // archive) when the listing budget kept that copy, whatever happened to the other one; when the budget
    // cut that copy, the rollout is left out whole, counted once in `unlistedFiles` (which the refresh
    // turns into a warning), and the other copy is never read in its place.
    const rolloutCopyCases: ReadonlyArray<{
      kept: 'plain' | 'archive';
      other: 'kept' | 'cut' | 'none';
      read: 'plain' | 'archive' | null;
      unlisted: number;
    }> = [
      { kept: 'plain', other: 'kept', read: 'plain', unlisted: 0 },
      { kept: 'plain', other: 'cut', read: 'plain', unlisted: 0 },
      { kept: 'plain', other: 'none', read: 'plain', unlisted: 0 },
      { kept: 'archive', other: 'kept', read: 'plain', unlisted: 0 },
      { kept: 'archive', other: 'cut', read: null, unlisted: 1 },
      { kept: 'archive', other: 'none', read: 'archive', unlisted: 0 },
    ];
    test.each(rolloutCopyCases)('the $kept copy kept, the other copy $other', async (row) => {
      const { sessions, storage } = sessionsDirectory();
      const copies = {
        archive: path.join(sessions, 'a-rollout.jsonl.zst'),
        plain: path.join(sessions, 'a-rollout.jsonl'),
      };
      const otherKind = row.kept === 'plain' ? 'archive' : 'plain';
      const other = path.join(sessions, 'b-rollout.jsonl');
      // Oldest first: a cut copy is the oldest file; a kept other copy is older than the kept one.
      const files = [...(row.other === 'none' ? [] : [copies[otherKind]]), copies[row.kept], other];
      for (const [index, file] of files.entries()) {
        const content = `${lines[index]}\n`;
        writeFileSync(file, file.endsWith('.zst') ? Bun.zstdCompressSync(content) : content);
        const changedAt = new Date(Date.UTC(2026, 6, 10 + index));
        utimesSync(file, changedAt, changedAt);
      }
      const listed = await batch(storage, {}, { maximumListedFiles: row.other === 'cut' ? 2 : files.length });
      const read = row.read === null ? [] : [copies[row.read]];
      expect(listed.checkpoints.map(({ key }) => key)).toEqual([...read, other]);
      expect(listed.unlistedFiles).toBe(row.unlisted);
      expect((listed.unlistedFiles ?? 0) > 0).toBe(row.read === null);
    });

    // Two copies of one kind are ordered by their paths, which the listing does not keep for a cut copy:
    // the cut one might be the pick, so the rollout is left out whole and counted rather than guessed.
    test.each(['plain', 'archive'] as const)(
      'a kept and a cut copy, both %s: the rollout is left out',
      async (kind) => {
        const { sessions, storage } = sessionsDirectory();
        const fileName = kind === 'plain' ? 'a-rollout.jsonl' : 'a-rollout.jsonl.zst';
        const elsewhere = path.join(sessions, '..', '16');
        mkdirSync(elsewhere, { recursive: true });
        const other = path.join(sessions, 'b-rollout.jsonl');
        // Oldest first: the cut copy, then the kept copy, then another rollout.
        const files = [path.join(elsewhere, fileName), path.join(sessions, fileName), other];
        for (const [index, file] of files.entries()) {
          const content = `${lines[index]}\n`;
          writeFileSync(file, file.endsWith('.zst') ? Bun.zstdCompressSync(content) : content);
          const changedAt = new Date(Date.UTC(2026, 6, 10 + index));
          utimesSync(file, changedAt, changedAt);
        }
        const listed = await batch(storage, {}, { maximumListedFiles: 2 });
        expect(listed.checkpoints.map(({ key }) => key)).toEqual([other]);
        expect(listed.unlistedFiles).toBe(1);
      },
    );

    test('a rollout Codex moves into archived_sessions after its import yields no new observation', async () => {
      const { sessions, storage } = sessionsDirectory();
      const plain = path.join(sessions, 'rollout.jsonl');
      writeFileSync(plain, `${lines[0]}\n${lines[1]}\n`);
      const first = await batch(storage);
      expect(keysOf(first)).toEqual([`${plain}:0`, `${plain}:${lineBytes}`]);
      const archived = path.join(storage.home, '.codex', 'archived_sessions');
      mkdirSync(archived, { recursive: true });
      renameSync(plain, path.join(archived, 'rollout.jsonl'));
      const second = await batch(storage, cursorsOf(first));
      expect(second.observations).toEqual([]);
      expect(second.checkpoints).toEqual([]);
    });

    test('reads a snapshot under info, of any payload type, with a numeric timestamp', async () => {
      const { sessions, storage } = sessionsDirectory();
      const plain = path.join(sessions, 'rollout.jsonl');
      const observedAt = '2026-07-15T10:30:00.000Z';
      const limits = JSON.parse(lines[0] ?? '{}').payload.rate_limits;
      writeFileSync(
        plain,
        `${JSON.stringify({ payload: { info: { rate_limits: limits }, type: 'other_event' }, timestamp: Date.parse(observedAt) })}\n`,
      );
      const result = await batch(storage);
      expect(result.observations.map((observation) => observation.observedAt)).toEqual([observedAt]);
      expect(keysOf(result)).toEqual([`${plain}:0`]);
    });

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

describe('the two Codex rate-limit readers', () => {
  const limits = { primary: { resets_at: '2026-07-15T15:00:00.000Z', used_percent: 30, window_minutes: 300 } };
  const at = '2026-07-15T10:10:00.000Z';
  const line = (payload: unknown, timestamp: unknown = at) => JSON.stringify({ payload, timestamp, type: 'event_msg' });
  // A JSON key may spell any of its characters as a `\u` escape; the parsed record is the same.
  const backslash = String.fromCharCode(92);
  const jsonEscape = (char: string, upperCase = false) => {
    const hex = char.charCodeAt(0).toString(16).padStart(4, '0');
    return `${backslash}u${upperCase ? hex.toUpperCase() : hex}`;
  };
  const escapedKey = (index: number, upperCase = false) => {
    const key = 'rate_limits';
    const escaped = `${key.slice(0, index)}${jsonEscape(key.charAt(index), upperCase)}${key.slice(index + 1)}`;
    return line({ rate_limits: limits, type: 'token_count' }).replace(`"${key}"`, `"${escaped}"`);
  };
  const unreadable = { toString: 1, valueOf: 1 };
  const unreadableLimits = {
    credits: unreadable,
    primary: { resets_at: unreadable, used_percent: { toString: null }, window_minutes: unreadable },
  };
  const lines: ReadonlyArray<{ accepted: boolean; name: string; text: string }> = [
    { accepted: true, name: 'a token count with its limits', text: line({ rate_limits: limits, type: 'token_count' }) },
    { accepted: true, name: 'limits under info', text: line({ info: { rate_limits: limits }, type: 'token_count' }) },
    { accepted: true, name: 'another payload type', text: line({ rate_limits: limits, type: 'other_event' }) },
    { accepted: true, name: 'a numeric timestamp', text: line({ rate_limits: limits }, Date.parse(at)) },
    { accepted: true, name: 'an escaped underscore in the key', text: escapedKey(4) },
    { accepted: true, name: 'an escaped first letter in the key', text: escapedKey(0) },
    { accepted: true, name: 'an upper-case escape in the key', text: escapedKey(7, true) },
    {
      accepted: false,
      name: 'an escape that spells no letter of the key',
      // JSON.stringify writes the terminal escape character as a `\u` escape.
      text: line({ text: `${String.fromCharCode(27)}[0m`, type: 'agent_message' }),
    },
    {
      accepted: false,
      name: 'the field name inside a string',
      text: line({ text: 'rate_limits', type: 'agent_message' }),
    },
    {
      accepted: false,
      name: 'limits that are not an object',
      text: line({ rate_limits: 'limits', type: 'token_count' }),
    },
    {
      // Valid JSON whose objects have no callable valueOf/toString: the field is dropped, the line kept.
      accepted: true,
      name: 'limit fields no number or date can be read from',
      text: line({ rate_limits: unreadableLimits, type: 'token_count' }),
    },
    { accepted: false, name: 'no timestamp', text: line({ rate_limits: limits }, null) },
    {
      accepted: false,
      name: 'a timestamp past year 9999',
      text: line({ rate_limits: limits, type: 'token_count' }, '+275760-09-13T00:00:00Z'),
    },
    {
      accepted: false,
      name: 'a numeric timestamp past year 9999',
      text: line({ rate_limits: limits, type: 'token_count' }, 300_000_000_000_000),
    },
    { accepted: false, name: 'malformed JSON', text: line({ rate_limits: limits }).slice(0, -1) },
  ];
  test('a line no number can be read from leaves the next line and the checkpoint to the backfill', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-codex-rate-limit-readers-'));
    try {
      const sessions = path.join(home, '.codex', 'sessions', '2026', '07', '15');
      mkdirSync(sessions, { recursive: true });
      const filePath = path.join(sessions, 'rollout.jsonl');
      const text = `${line({ rate_limits: unreadableLimits, type: 'token_count' })}\n${line({ rate_limits: limits, type: 'token_count' }, '2026-07-15T10:11:00.000Z')}\n`;
      writeFileSync(filePath, text);
      const batch = await Effect.runPromise(
        collectCodexRolloutQuotaBatch({ from: new Date('2026-07-01T00:00:00.000Z'), machineId: 'machine-1' }).pipe(
          Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(home)),
        ),
      );
      expect(batch.observations.map((observation) => observation.windows[0]?.usedPercent)).toEqual([null, 30]);
      expect(batch.checkpoints.map(({ key, value }) => [key, (value as { offset: number }).offset])).toEqual([
        [filePath, Buffer.byteLength(text)],
      ]);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test.each(lines)('$name: both readers agree', async ({ accepted, text }) => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-codex-rate-limit-readers-'));
    try {
      const sessions = path.join(home, '.codex', 'sessions', '2026', '07', '15');
      mkdirSync(sessions, { recursive: true });
      writeFileSync(path.join(sessions, 'rollout.jsonl'), `${text}\n`);
      const storage = createLocalHistoryStorage(home);
      const backfill = await Effect.runPromise(
        collectCodexRolloutQuotaBatch({ from: new Date('2026-07-01T00:00:00.000Z'), machineId: 'machine-1' }).pipe(
          Effect.provideService(LocalHistoryStorage, storage),
        ),
      );
      const latest = await Effect.runPromise(
        findLatestCodexProviderStatus().pipe(Effect.provideService(LocalHistoryStorage, storage)),
      );
      expect({ backfill: backfill.observations.length === 1, latest: latest !== null }).toEqual({
        backfill: accepted,
        latest: accepted,
      });
      expect(latest === null || isProviderStatusDataset(createProviderStatusDataset([latest]))).toBe(true);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });
});

// Cells that need only the validators. The sequences through the real store (import, committed cursor,
// second refresh) live in `usage-engine-runtime/src/codex-quota-backfill.integration.test.ts`, because
// this package does not depend on the store.
describe('what the two Codex rate-limit readers emit is what their consumers accept', () => {
  const at = '2026-07-15T10:10:00.000Z';
  const neighbourAt = '2026-07-15T10:11:00.000Z';
  const from = new Date('2026-07-01T00:00:00.000Z');
  const machineId = 'machine-1';
  const resetsAt = '2026-07-15T15:00:00.000Z';
  const rolloutLine = (rateLimits: unknown, timestamp: string): string =>
    JSON.stringify({ payload: { rate_limits: rateLimits, type: 'token_count' }, timestamp, type: 'event_msg' });
  const neighbourLine = rolloutLine(
    { primary: { resets_at: resetsAt, used_percent: 30, window_minutes: 300 } },
    neighbourAt,
  );

  const poisonValues: ReadonlyArray<{ name: string; value: unknown }> = [
    { name: '1e308', value: 1e308 },
    { name: 'the string 1e400', value: '1e400' },
    { name: 'the string Infinity', value: 'Infinity' },
    { name: 'a negative number', value: -5 },
    { name: 'an empty string', value: '' },
    { name: 'spaces', value: '   ' },
    { name: 'a tab', value: '\t' },
    { name: 'a year-275760 date', value: '+275760-09-13T00:00:00Z' },
    { name: 'a numeric instant past year 9999', value: 300_000_000_000 },
  ];

  interface FieldRule {
    /** The control: a valid value and what both readers make of it. */
    control: { expected: unknown; value: unknown };
    rateLimits: (value: unknown) => Record<string, unknown>;
    /** What a poison value reads as when a valid value can still be read from it; absent otherwise. */
    readable: Readonly<Record<string, unknown>>;
    readStatus: (status: ProviderStatus) => unknown;
    readWindow: ((window: ProviderLimitWindow | undefined) => unknown) | null;
  }

  const windowField = (
    field: string,
    rest: Record<string, unknown>,
    readWindow: (window: ProviderLimitWindow | undefined) => unknown,
  ): Pick<FieldRule, 'rateLimits' | 'readStatus' | 'readWindow'> => ({
    rateLimits: (value) => ({ primary: { ...rest, [field]: value } }),
    readStatus: (status) => readWindow(status.windows[0]),
    readWindow,
  });

  const fields: Readonly<Record<string, FieldRule>> = {
    used_percent: {
      ...windowField('used_percent', { resets_at: resetsAt, window_minutes: 300 }, (window) => window?.usedPercent),
      control: { expected: 20, value: 20 },
      // A readable number is clamped to a percentage, as before.
      readable: { '1e308': 100, 'a negative number': 0, 'a numeric instant past year 9999': 100 },
    },
    window_minutes: {
      ...windowField('window_minutes', { resets_at: resetsAt, used_percent: 20 }, (window) => window?.limitSeconds),
      control: { expected: 18_000, value: 300 },
      readable: { 'a numeric instant past year 9999': 18_000_000_000_000 },
    },
    limit_window_seconds: {
      ...windowField(
        'limit_window_seconds',
        { resets_at: resetsAt, used_percent: 20 },
        (window) => window?.limitSeconds,
      ),
      control: { expected: 18_000, value: 18_000 },
      readable: { '1e308': 1e308, 'a numeric instant past year 9999': 300_000_000_000 },
    },
    resets_at: {
      ...windowField('resets_at', { used_percent: 20, window_minutes: 300 }, (window) => window?.resetsAt),
      control: { expected: resetsAt, value: '2026-07-15T15:00:00Z' },
      readable: { 'a negative number': '1969-12-31T23:59:55.000Z' },
    },
    reset_at: {
      ...windowField('reset_at', { used_percent: 20, window_minutes: 300 }, (window) => window?.resetsAt),
      control: { expected: resetsAt, value: '2026-07-15T15:00:00Z' },
      readable: { 'a negative number': '1969-12-31T23:59:55.000Z' },
    },
    credits: {
      control: { expected: 3, value: 3 },
      rateLimits: (value) => ({
        credits: value,
        primary: { resets_at: resetsAt, used_percent: 20, window_minutes: 300 },
      }),
      readable: { '1e308': 1e308, 'a numeric instant past year 9999': 300_000_000_000 },
      readStatus: (status) => status.resetCreditsAvailable,
      readWindow: null,
    },
  };

  /** Absent: null in a window, no property on the status. */
  const absent = (rule: FieldRule): null | undefined => (rule.readWindow ? null : undefined);

  const cells = Object.entries(fields).flatMap(([field, rule]) => [
    { expected: rule.control.expected, field, name: 'a valid value', rule, value: rule.control.value },
    ...poisonValues.map(({ name, value }) => ({
      expected: Object.hasOwn(rule.readable, name) ? rule.readable[name] : absent(rule),
      field,
      name,
      rule,
      value,
    })),
  ]);

  const writeRollout = (home: string, text: string): string => {
    const sessions = path.join(home, '.codex', 'sessions', '2026', '07', '15');
    mkdirSync(sessions, { recursive: true });
    const filePath = path.join(sessions, 'rollout.jsonl');
    writeFileSync(filePath, text);
    return filePath;
  };

  const collect = (home: string) =>
    Effect.runPromise(
      collectCodexRolloutQuotaBatch({ from, machineId }).pipe(
        Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(home)),
      ),
    );

  /**
   * The observations `importProviderQuotaBatch` would refuse, failing the whole batch and its checkpoints:
   * one its strict validator, `parseProviderQuotaObservation`, refuses, or one with more windows than
   * its per-observation budget of 256.
   */
  const storeRefusals = (batch: ProviderQuotaBatch): ProviderQuotaObservation[] =>
    batch.observations.filter(
      (observation) => parseProviderQuotaObservation(observation) === null || observation.windows.length > 256,
    );

  const offsetsOf = (batch: ProviderQuotaBatch): unknown[] =>
    batch.checkpoints.map(({ value }) => (value as { offset?: unknown }).offset);

  const isExpired = (window: ProviderLimitWindow | undefined): boolean =>
    window?.resetsAt !== null && window?.resetsAt !== undefined && Date.parse(window.resetsAt) <= Date.parse(at);

  test.each(cells)('$field = $name', async ({ expected, rule, value }) => {
    const root = mkdtempSync(path.join(tmpdir(), 'ai-usage-codex-emitted-values-'));
    try {
      const poisonLine = rolloutLine(rule.rateLimits(value), at);

      // The latest status of a rollout holding only the line passes the status validator.
      const statusHome = path.join(root, 'status');
      writeRollout(statusHome, `${poisonLine}\n`);
      const status = await Effect.runPromise(
        findLatestCodexProviderStatus({ machineId }).pipe(
          Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(statusHome)),
        ),
      );
      if (status === null) {
        throw new Error('the latest-status reader refused a line the backfill reads');
      }
      expect(isProviderStatusDataset(createProviderStatusDataset([status], new Date(at)))).toBe(true);
      expect(rule.readStatus(status)).toEqual(expected);
      if (expected === undefined) {
        expect(status).not.toHaveProperty('resetCreditsAvailable');
        expect(status).not.toHaveProperty('creditsBalance');
      }

      // The backfill of the line and its valid neighbour holds nothing the store refuses, keeps the
      // neighbour, and its cursor passes both lines.
      const text = `${poisonLine}\n${neighbourLine}\n`;
      const filePath = writeRollout(path.join(root, 'backfill'), text);
      const batch = await collect(path.join(root, 'backfill'));
      expect(storeRefusals(batch)).toEqual([]);
      expect(batch.checkpoints.map(({ key }) => key)).toEqual([filePath]);
      expect(offsetsOf(batch)).toEqual([Buffer.byteLength(text)]);
      // A reset at or before the line's own time is an expired replay the backfill never kept.
      const expired = isExpired(status.windows[0]);
      expect(batch.observations.map(({ observedAt }) => observedAt)).toEqual(
        expired ? [neighbourAt] : [at, neighbourAt],
      );
      if (!expired) {
        const poison = batch.observations[0];
        // The two readers give the same windows for the same line.
        expect(poison?.windows).toEqual(status.windows);
        if (rule.readWindow) {
          expect(rule.readWindow(poison?.windows[0])).toEqual(expected);
        }
      }
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
});

describe('a machine label from the request never makes a Codex rate-limit reader drop a line', () => {
  const labels: ReadonlyArray<{ label: string; name: string; stored: string | null }> = [
    { label: '  ', name: 'spaces', stored: null },
    { label: '\t', name: 'a tab', stored: null },
    { label: '', name: 'an empty label', stored: null },
    { label: 'Laptop', name: 'an ordinary label', stored: 'Laptop' },
  ];

  test.each(labels)('$name: both readers read both lines', async ({ label, stored }) => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-codex-machine-label-'));
    try {
      const sessions = path.join(home, '.codex', 'sessions', '2026', '07', '15');
      mkdirSync(sessions, { recursive: true });
      writeFileSync(
        path.join(sessions, 'rollout.jsonl'),
        `${event('2026-07-15T10:00:00.000Z', 20)}\n${event('2026-07-15T10:10:00.000Z', 30)}\n`,
      );
      const storage = createLocalHistoryStorage(home);
      const identity = { machineId: 'machine-1', machineLabel: label };
      const backfill = await Effect.runPromise(
        collectCodexRolloutQuotaBatch({ ...identity, from: new Date('2026-07-01T00:00:00.000Z') }).pipe(
          Effect.provideService(LocalHistoryStorage, storage),
        ),
      );
      const latest = await Effect.runPromise(
        findLatestCodexProviderStatus(identity).pipe(Effect.provideService(LocalHistoryStorage, storage)),
      );

      expect(backfill.observations.map(parseProviderQuotaObservation)).toEqual(backfill.observations);
      expect(backfill.observations.map(({ machineLabel, observedAt }) => [observedAt, machineLabel])).toEqual([
        ['2026-07-15T10:00:00.000Z', stored],
        ['2026-07-15T10:10:00.000Z', stored],
      ]);
      // A blank label is carried as no label: the status has none, and it passes the status validator.
      expect(latest === null || isProviderStatusDataset(createProviderStatusDataset([latest]))).toBe(true);
      const last = backfill.observations.at(-1);
      expect({ generatedAt: latest?.generatedAt, label: latest?.machineLabel, windows: latest?.windows }).toEqual({
        generatedAt: last?.observedAt,
        label: stored ?? undefined,
        windows: last?.windows,
      });
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  // A status needs no machine id: a blank one from the request is carried as none. (The backfill, whose
  // observations the store holds only with a machine id, fails instead; see the integration test.)
  test.each(['  ', '\t'])('the latest status carries a blank machine id %j as none', async (machineId) => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-codex-machine-id-'));
    try {
      const sessions = path.join(home, '.codex', 'sessions', '2026', '07', '15');
      mkdirSync(sessions, { recursive: true });
      writeFileSync(path.join(sessions, 'rollout.jsonl'), `${event('2026-07-15T10:10:00.000Z', 30)}\n`);
      const latest = await Effect.runPromise(
        findLatestCodexProviderStatus({ machineId }).pipe(
          Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(home)),
        ),
      );
      expect(latest?.generatedAt).toBe('2026-07-15T10:10:00.000Z');
      expect(latest).not.toHaveProperty('machineId');
      expect(latest === null || isProviderStatusDataset(createProviderStatusDataset([latest]))).toBe(true);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });
});

describe('the instant of a Codex rate-limit line', () => {
  const limits = { primary: { resets_at: '2026-07-15T15:00:00.000Z', used_percent: 30, window_minutes: 300 } };
  const line = (timestamp: unknown) =>
    JSON.stringify({ payload: { rate_limits: limits, type: 'token_count' }, timestamp, type: 'event_msg' });
  const olderAt = '2026-07-15T10:00:00.000Z';
  const validAt = '2026-07-15T10:10:00.000Z';

  const withRollouts = async <A>(
    files: Readonly<Record<string, readonly unknown[]>>,
    read: (storage: ReturnType<typeof createLocalHistoryStorage>) => Promise<A>,
  ): Promise<A> => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-codex-line-instant-'));
    try {
      const sessions = path.join(home, '.codex', 'sessions', '2026', '07', '15');
      mkdirSync(sessions, { recursive: true });
      for (const [name, timestamps] of Object.entries(files)) {
        writeFileSync(path.join(sessions, name), timestamps.map((timestamp) => `${line(timestamp)}\n`).join(''));
      }
      return await read(createLocalHistoryStorage(home));
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  };
  const latestStatus = (storage: ReturnType<typeof createLocalHistoryStorage>) =>
    Effect.runPromise(findLatestCodexProviderStatus().pipe(Effect.provideService(LocalHistoryStorage, storage)));

  // The latest-status reader reads the newest file (by path) that holds a line it accepts, and in it the
  // line with the latest instant. Each cell puts its lines in the newer file `b-rollout.jsonl` and a valid
  // line in the older file `a-rollout.jsonl`: an accepted line gives its own instant, a refused one leaves
  // the reading of the other lines.
  const cells: ReadonlyArray<{ expected: string; name: string; newer: readonly unknown[] }> = [
    { expected: validAt, name: 'a valid line, then one in year 275760', newer: [validAt, '+275760-09-13T00:00:00Z'] },
    { expected: validAt, name: 'a valid line, then a numeric instant past year 9999', newer: [validAt, 3e14] },
    { expected: validAt, name: 'a valid line, then one in year 10000', newer: [validAt, '+010000-01-01T00:00:00Z'] },
    { expected: olderAt, name: 'only a line in a negative year', newer: ['-000001-01-01T00:00:00Z'] },
    {
      expected: '9999-12-31T23:59:59.999Z',
      name: 'the last instant of year 9999',
      newer: ['9999-12-31T23:59:59.999Z'],
    },
    { expected: olderAt, name: 'one millisecond after year 9999', newer: ['+010000-01-01T00:00:00.000Z'] },
    {
      expected: '0000-01-01T00:00:00.000Z',
      name: 'the first instant of year 0000',
      newer: ['0000-01-01T00:00:00.000Z'],
    },
    { expected: olderAt, name: 'one millisecond before year 0000', newer: ['-000001-12-31T23:59:59.999Z'] },
  ];

  test.each(cells)('the latest status of $name', async ({ expected, newer }) => {
    const status = await withRollouts({ 'a-rollout.jsonl': [olderAt], 'b-rollout.jsonl': newer }, latestStatus);
    expect(status?.generatedAt).toBe(expected);
  });

  test.each(['2026-07-15T10:05:00.789Z', '0050-06-01T00:00:00.000Z'])(
    'both readers give the line at %s the same instant',
    async (instant) => {
      const { observedAt, generatedAt } = await withRollouts({ 'rollout.jsonl': [instant] }, async (storage) => {
        // A backfill window open since year 0000, so that the line of year 0050 is inside it.
        const backfill = await Effect.runPromise(
          collectCodexRolloutQuotaBatch({ from: new Date('0000-01-01T00:00:00.000Z'), machineId: 'machine-1' }).pipe(
            Effect.provideService(LocalHistoryStorage, storage),
          ),
        );
        return {
          generatedAt: (await latestStatus(storage))?.generatedAt,
          observedAt: backfill.observations[0]?.observedAt,
        };
      });
      expect(observedAt).toBe(instant);
      expect(generatedAt).toBe(observedAt);
    },
  );
});

describe('one window bound for both Codex rate-limit readers', () => {
  const validAt = '2026-07-15T10:00:00.000Z';
  const wideAt = '2026-07-15T10:10:00.000Z';
  /** A line with `count` model windows: one additional limit carries a primary and a secondary window. */
  const wideLine = (count: number) =>
    JSON.stringify({
      payload: {
        rate_limits: {
          additional_rate_limits: Array.from({ length: Math.ceil(count / 2) }, (_, index) => ({
            limit_name: `model-${index}`,
            rate_limit: {
              primary_window: { limit_window_seconds: 18_000, used_percent: 1 },
              ...(2 * index + 1 < count
                ? { secondary_window: { limit_window_seconds: 604_800, used_percent: 1 } }
                : {}),
            },
          })),
        },
        type: 'token_count',
      },
      timestamp: wideAt,
      type: 'event_msg',
    });

  test.each([
    { accepted: true, count: 256 },
    { accepted: false, count: 257 },
  ])('a line with $count windows after a valid line', async ({ accepted, count }) => {
    const home = mkdtempSync(path.join(tmpdir(), 'ai-usage-codex-window-bound-'));
    try {
      const sessions = path.join(home, '.codex', 'sessions', '2026', '07', '15');
      mkdirSync(sessions, { recursive: true });
      writeFileSync(path.join(sessions, 'rollout.jsonl'), `${event(validAt, 20)}\n${wideLine(count)}\n`);
      const storage = createLocalHistoryStorage(home);
      const backfill = await Effect.runPromise(
        collectCodexRolloutQuotaBatch({ from: new Date('2026-07-01T00:00:00.000Z'), machineId: 'machine-1' }).pipe(
          Effect.provideService(LocalHistoryStorage, storage),
        ),
      );
      const latest = await Effect.runPromise(
        findLatestCodexProviderStatus().pipe(Effect.provideService(LocalHistoryStorage, storage)),
      );

      expect(backfill.observations.map(({ observedAt }) => observedAt)).toEqual(
        accepted ? [validAt, wideAt] : [validAt],
      );
      // The latest status is the wide line when both readers accept it, and the valid line when both leave it out.
      expect(latest?.generatedAt).toBe(accepted ? wideAt : validAt);
      expect(latest?.windows).toEqual(backfill.observations.at(-1)?.windows);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });
});
