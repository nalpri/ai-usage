import { afterEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  constants,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Cause, Effect, Exit, Layer } from 'effect';
import { runBoundaryEffect } from '../boundary';
import type { WideEventSnapshot } from '../model';
import { makeTestWideEventSinkLayer, WideEventSink } from '../sink';
import {
  appendLineToOwnedFile,
  appendLineToOwnedHandle,
  createFileWideEventSink,
  type FileWideEventWarning,
  makeFileWideEventSinkLayer,
} from './file-sink';
import { makeEngineWideEventSinkLayer } from './index';
import { acquireCooperativeLock, ensureOwnedLogDirectory, withCooperativeLock } from './lock';
import { LogEnvironmentError } from './log-environment';
import { DISTINCT_REFUSED_VALUES, differencesBetweenRefusals } from './log-refusal.test-helper';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const directory = mkdtempSync(path.join(tmpdir(), 'ai-usage-wide-event-'));
  tempDirs.push(directory);
  return directory;
};

afterEach(() => {
  for (const directory of tempDirs.splice(0)) {
    rmSync(directory, { force: true, recursive: true });
  }
});

const sampleEvent = (id: string): WideEventSnapshot => ({
  schemaVersion: 2,
  event: 'wide-event',
  eventId: id,
  boundary: 'test.boundary',
  startedAt: '2026-07-21T00:00:00.000Z',
  emittedAt: '2026-07-21T00:00:01.000Z',
  traceId: 'trace',
  spanId: 'span',
  outcome: 'success',
  durationMs: 1,
  error: null,
  resource: {
    instanceId: 'fixture-instance',
    runtimeMode: 'test',
    serviceName: 'ai-usage',
    serviceVersion: '0.1.0-test',
    surface: 'web',
  },
  annotations: { sourceId: 'cursor' },
  services: [],
});

const SYMLINK_ERROR = /symlink/;
const permissionBits = (mode: number): number => mode % 0o1000;
describe('node wide-event sinks', () => {
  test('fails to build the file sink layer when AI_USAGE_LOG_DIR is relative, instead of using the default', async () => {
    // The layer reads the process environment (the CLI passes no directory), so this test sets it.
    const previous = process.env.AI_USAGE_LOG_DIR;
    const layerFailureFor = async (value: string): Promise<unknown> => {
      process.env.AI_USAGE_LOG_DIR = value;
      const exit = await Effect.runPromise(Effect.exit(Effect.scoped(Layer.build(makeFileWideEventSinkLayer()))));
      // A typed failure in the layer's error channel, not a defect.
      return Exit.isFailure(exit) ? exit.cause.reasons.find(Cause.isFailReason)?.error : undefined;
    };
    try {
      const [first, second] = [
        await layerFailureFor(DISTINCT_REFUSED_VALUES[0]),
        await layerFailureFor(DISTINCT_REFUSED_VALUES[1]),
      ];
      expect(first).toBeInstanceOf(LogEnvironmentError);
      expect((first as LogEnvironmentError).variable).toBe('AI_USAGE_LOG_DIR');
      expect(differencesBetweenRefusals(first, second)).toEqual([]);
    } finally {
      if (previous === undefined) {
        delete process.env.AI_USAGE_LOG_DIR;
      } else {
        process.env.AI_USAGE_LOG_DIR = previous;
      }
    }
  });

  test('creates owned directory as 0700 and log files as 0600', async () => {
    const directory = makeTempDir();
    const sink = createFileWideEventSink({ directory });
    await Effect.runPromise(sink.submit(sampleEvent('perm-1')));
    await sink.drain();
    const mode = permissionBits(lstatSync(directory).mode);
    expect(mode).toBe(0o700);
    const files = readdirSync(directory).filter((name) => name.endsWith('.ndjson'));
    expect(files.length).toBeGreaterThan(0);
    const fileMode = permissionBits(lstatSync(path.join(directory, files[0]!)).mode);
    expect(fileMode).toBe(0o600);
    await sink.dispose();
  });

  test('fails closed when POSIX directory-mode repair fails', () => {
    const directory = makeTempDir();
    const repairMode = () => {
      throw new Error('fixture directory chmod failure');
    };

    expect(() => ensureOwnedLogDirectory(directory, repairMode, 'linux')).toThrow('fixture directory chmod failure');
    expect(() => ensureOwnedLogDirectory(directory, repairMode, 'win32')).not.toThrow();
  });

  test('repairs an existing log file to 0600 before appending', async () => {
    const directory = makeTempDir();
    const filePath = path.join(directory, 'wide-events-2026-07-21.ndjson');
    writeFileSync(filePath, 'existing\n', { mode: 0o644 });
    chmodSync(filePath, 0o644);
    const sink = createFileWideEventSink({
      directory,
      now: () => new Date('2026-07-21T12:00:00.000Z'),
    });

    await Effect.runPromise(sink.submit(sampleEvent('perm-existing')));
    await sink.drain();

    expect(permissionBits(lstatSync(filePath).mode)).toBe(0o600);
    expect(readFileSync(filePath, 'utf8')).toContain('perm-existing');
    await sink.dispose();
  });

  test('does not append when file-mode repair fails', async () => {
    const operations: string[] = [];
    const handle = {
      appendFile: () => {
        operations.push('append');
        return Promise.resolve();
      },
      chmod: () => {
        operations.push('chmod');
        return Promise.reject(new Error('fixture chmod failure'));
      },
      stat: () =>
        Promise.resolve({
          isFile: () => true,
          nlink: 1,
        }),
    };

    await expect(
      appendLineToOwnedHandle(handle, '/fixture/wide-events.ndjson', 'sensitive\n', new AbortController().signal),
    ).rejects.toThrow('fixture chmod failure');
    expect(operations).toEqual(['chmod']);
  });

  test('opens with no-follow and closes after rejecting an unsafe owned handle', async () => {
    let closed = false;
    let openedFlags = 0;
    let repaired = false;
    let wrote = false;

    await expect(
      appendLineToOwnedFile('/fixture/wide-events.ndjson', 'sensitive\n', new AbortController().signal, {
        openHandle: (_filePath, flags, mode) => {
          openedFlags = flags;
          expect(mode).toBe(0o600);
          return Promise.resolve({
            appendFile: () => {
              wrote = true;
              return Promise.resolve();
            },
            chmod: () => {
              repaired = true;
              return Promise.resolve();
            },
            close: () => {
              closed = true;
              return Promise.resolve();
            },
            stat: () => Promise.resolve({ isFile: () => true, nlink: 2 }),
          });
        },
      }),
    ).rejects.toThrow('Refusing unsafe wide-event log file');

    // biome-ignore lint/suspicious/noBitwiseOperators: verifies the security-critical open flag.
    expect(openedFlags & constants.O_NOFOLLOW).toBe(constants.O_NOFOLLOW);
    expect({ closed, repaired, wrote }).toEqual({ closed: true, repaired: false, wrote: false });
  });

  test('keeps the event loop responsive and the circuit bounded while pre-write open is pending', async () => {
    const directory = makeTempDir();
    let markOpenStarted!: () => void;
    const openStarted = new Promise<void>((resolve) => {
      markOpenStarted = resolve;
    });
    let releaseOpen!: () => void;
    const openBlocked = new Promise<void>((resolve) => {
      releaseOpen = resolve;
    });
    let markAppendTimedOut!: () => void;
    const appendTimedOut = new Promise<void>((resolve) => {
      markAppendTimedOut = resolve;
    });
    const sink = createFileWideEventSink({
      appendLine: (filePath, line, signal) =>
        appendLineToOwnedFile(filePath, line, signal, {
          openHandle: async () => {
            markOpenStarted();
            await openBlocked;
            return {
              appendFile: () => Promise.resolve(),
              chmod: () => Promise.resolve(),
              close: () => Promise.resolve(),
              stat: () => Promise.resolve({ isFile: () => true, nlink: 1 }),
            };
          },
        }),
      appendTimeoutMs: 20,
      directory,
      warn: ({ kind }) => {
        if (kind === 'append-timeout') {
          markAppendTimedOut();
        }
      },
    });

    await Effect.runPromise(sink.submit(sampleEvent('blocked-open')));
    await openStarted;
    const outcome = await Promise.race([
      appendTimedOut.then(() => 'timed-out' as const),
      Bun.sleep(100).then(() => 'event-loop-blocked' as const),
    ]);

    expect(outcome).toBe('timed-out');
    expect(await withCooperativeLock(directory, async () => 'acquired', 20)).toBeNull();
    releaseOpen();
    await sink.drain();
    expect(await withCooperativeLock(directory, async () => 'acquired', 200)).toBe('acquired');
    expect(await Effect.runPromise(sink.diagnostics())).toEqual({
      accepted: 0,
      circuit: 'open',
      dropped: 0,
      failed: 1,
    });
    await sink.dispose();
  });

  test('refuses symlink and multi-link log files without changing their targets', async () => {
    const directory = makeTempDir();
    const target = path.join(directory, 'target.ndjson');
    const symbolic = path.join(directory, 'symbolic.ndjson');
    const hard = path.join(directory, 'hard.ndjson');
    writeFileSync(target, 'existing\n', { mode: 0o600 });
    try {
      symlinkSync(target, symbolic);
      linkSync(target, hard);
    } catch {
      // Skip on platforms without link permission.
      return;
    }

    await expect(appendLineToOwnedFile(symbolic, 'symlink-write\n', new AbortController().signal)).rejects.toThrow();
    await expect(appendLineToOwnedFile(hard, 'hardlink-write\n', new AbortController().signal)).rejects.toThrow(
      'Refusing unsafe wide-event log file',
    );
    expect(readFileSync(target, 'utf8')).toBe('existing\n');
  });

  test('rejects symlink log directories', () => {
    const root = makeTempDir();
    const real = path.join(root, 'real');
    const link = path.join(root, 'link');
    mkdirSync(real, { recursive: true });
    try {
      symlinkSync(real, link);
    } catch {
      // Skip on platforms without symlink permission.
      return;
    }
    expect(() => ensureOwnedLogDirectory(link)).toThrow(SYMLINK_ERROR);
  });

  test('queue-full drops records without blocking and preserves diagnostics', async () => {
    const directory = makeTempDir();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sink = createFileWideEventSink({
      directory,
      queueCapacity: 2,
      drainTimeoutMs: 100,
      appendLine: async () => {
        await gate;
      },
    });

    await Effect.runPromise(sink.submit(sampleEvent('q1')));
    await Effect.runPromise(sink.submit(sampleEvent('q2')));
    await Effect.runPromise(sink.submit(sampleEvent('q3')));
    const diagnostics = await Effect.runPromise(sink.diagnostics());
    expect(diagnostics.dropped).toBeGreaterThanOrEqual(1);
    release();
    await sink.drain();
    await sink.dispose();
  });

  test('append timeout opens the circuit and later submits are dropped', async () => {
    const directory = makeTempDir();
    const sink = createFileWideEventSink({
      directory,
      appendTimeoutMs: 20,
      appendLine: async (_filePath, _line, signal) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve(), { once: true });
        }),
    });
    await Effect.runPromise(sink.submit(sampleEvent('slow')));
    await sink.drain();
    await Effect.runPromise(sink.submit(sampleEvent('after')));
    const diagnostics = await Effect.runPromise(sink.diagnostics());
    expect(diagnostics.failed + diagnostics.dropped).toBeGreaterThan(0);
    await sink.dispose();
  });

  test('finishes an engaged local append across one busy event-loop interval', async () => {
    const directory = makeTempDir();
    const filePath = path.join(directory, 'wide-events-2026-07-21.ndjson');
    const warnings: FileWideEventWarning[] = [];
    const sink = createFileWideEventSink({
      appendTimeoutMs: 40,
      directory,
      now: () => new Date('2026-07-21T12:00:00.000Z'),
      warn: (warning) => warnings.push(warning),
    });

    await Effect.runPromise(sink.submit(sampleEvent('busy-loop')));
    for (let attempts = 0; attempts < 100 && !existsSync(filePath); attempts++) {
      await Bun.sleep(1);
    }
    expect(existsSync(filePath)).toBe(true);

    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 80);
    await sink.drain();

    expect(warnings).toEqual([]);
    expect(await Effect.runPromise(sink.diagnostics())).toEqual({
      accepted: 1,
      circuit: 'closed',
      dropped: 0,
      failed: 0,
    });
    expect(readFileSync(filePath, 'utf8')).toContain('busy-loop');
    await sink.dispose();
  });

  test('lets an engaged append callback settle before a delayed timeout check', async () => {
    const directory = makeTempDir();
    let markAppendEngaged!: () => void;
    const appendEngaged = new Promise<void>((resolve) => {
      markAppendEngaged = resolve;
    });
    const warnings: FileWideEventWarning[] = [];
    const sink = createFileWideEventSink({
      appendLine: () =>
        new Promise<void>((resolve) => {
          markAppendEngaged();
          setTimeout(resolve, 40);
        }),
      appendTimeoutMs: 40,
      directory,
      warn: (warning) => warnings.push(warning),
    });

    await Effect.runPromise(sink.submit(sampleEvent('engaged-before-stall')));
    await appendEngaged;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 80);
    await sink.drain();

    expect(warnings).toEqual([]);
    expect(await Effect.runPromise(sink.diagnostics())).toEqual({
      accepted: 1,
      circuit: 'closed',
      dropped: 0,
      failed: 0,
    });
    await sink.dispose();
  });

  test('holds the cooperative lock until a timed-out append has settled', async () => {
    const directory = makeTempDir();
    let appendInFlight = false;
    const sink = createFileWideEventSink({
      directory,
      appendTimeoutMs: 10,
      appendLine: async () => {
        appendInFlight = true;
        await Bun.sleep(60);
        appendInFlight = false;
      },
    });

    await Effect.runPromise(sink.submit(sampleEvent('slow-lock-holder')));
    await sink.drain();
    const observedInFlightUnderNextLock = await withCooperativeLock(directory, async () => appendInFlight, 200);

    expect(observedInFlightUnderNextLock).toBe(false);
    await sink.dispose();
  });

  test('opens the circuit at the deadline while a non-cooperative append keeps the lock', async () => {
    const directory = makeTempDir();
    let appendCount = 0;
    let releaseAppend!: () => void;
    let signalAppendTimeout!: () => void;
    const blocked = new Promise<void>((resolve) => {
      releaseAppend = resolve;
    });
    const appendTimedOut = new Promise<void>((resolve) => {
      signalAppendTimeout = resolve;
    });
    const sink = createFileWideEventSink({
      directory,
      appendTimeoutMs: 15,
      appendLine: async () => {
        appendCount++;
        await blocked;
      },
      warn: ({ kind }) => {
        if (kind === 'append-timeout') {
          signalAppendTimeout();
        }
      },
    });

    await Effect.runPromise(sink.submit(sampleEvent('non-cooperative')));
    await appendTimedOut;
    await Effect.runPromise(sink.submit(sampleEvent('after-deadline')));

    expect((await Effect.runPromise(sink.diagnostics())).dropped).toBe(1);
    expect(await withCooperativeLock(directory, async () => 'acquired', 20)).toBeNull();
    expect(appendCount).toBe(1);

    releaseAppend();
    await sink.drain();
    expect(await withCooperativeLock(directory, async () => 'acquired', 200)).toBe('acquired');
    expect(await Effect.runPromise(sink.diagnostics())).toEqual({
      accepted: 0,
      circuit: 'open',
      dropped: 1,
      failed: 1,
    });
    await sink.dispose();
  });

  test('recovers after the cool-down: a fast append closes the circuit and later events are written', async () => {
    const directory = makeTempDir();
    let current = new Date('2026-07-21T12:00:00.000Z');
    const written: string[] = [];
    const warnings: FileWideEventWarning[] = [];
    let slow = true;
    let signalAppendTimeout!: () => void;
    const appendTimedOut = new Promise<void>((resolve) => {
      signalAppendTimeout = resolve;
    });
    const sink = createFileWideEventSink({
      appendLine: async (_filePath, line, signal) => {
        if (slow) {
          await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => resolve(), { once: true });
          });
          return;
        }
        written.push((JSON.parse(line) as WideEventSnapshot).eventId);
      },
      appendTimeoutMs: 20,
      circuitCooldownMs: 30_000,
      directory,
      monotonicNowMs: () => current.getTime(),
      now: () => current,
      warn: (warning) => {
        warnings.push(warning);
        if (warning.kind === 'append-timeout') {
          signalAppendTimeout();
        }
      },
    });

    // The slow append opens the circuit and the two events queued behind it are dropped.
    await Effect.runPromise(sink.submit(sampleEvent('slow')));
    await Effect.runPromise(sink.submit(sampleEvent('pending-1')));
    await Effect.runPromise(sink.submit(sampleEvent('pending-2')));
    await appendTimedOut;
    await sink.drain();
    expect(await Effect.runPromise(sink.diagnostics())).toEqual({
      accepted: 0,
      circuit: 'open',
      dropped: 2,
      failed: 1,
    });

    // Inside the cool-down nothing is attempted: the event is dropped and counted.
    slow = false;
    current = new Date('2026-07-21T12:00:29.000Z');
    await Effect.runPromise(sink.submit(sampleEvent('inside-cool-down')));
    await sink.drain();
    expect(written).toEqual([]);
    expect(await Effect.runPromise(sink.diagnostics())).toEqual({
      accepted: 0,
      circuit: 'open',
      dropped: 3,
      failed: 1,
    });

    // After the cool-down the next event is the probe; its fast append closes the circuit.
    current = new Date('2026-07-21T12:00:30.000Z');
    await Effect.runPromise(sink.submit(sampleEvent('probe')));
    await sink.drain();
    await Effect.runPromise(sink.submit(sampleEvent('after-recovery')));
    await sink.drain();

    expect(written).toEqual(['probe', 'after-recovery']);
    expect(await Effect.runPromise(sink.diagnostics())).toEqual({
      accepted: 2,
      circuit: 'closed',
      dropped: 3,
      failed: 1,
    });
    expect(warnings.map(({ kind }) => kind)).toEqual(['append-timeout', 'circuit-open', 'circuit-closed']);
    expect(warnings.at(-1)?.counters).toEqual({ dropped: 3, failed: 1 });
    await sink.dispose();
  });

  test('measures the cool-down on the monotonic clock: a stepped wall clock neither cuts nor stretches it', async () => {
    const directory = makeTempDir();
    let wallClock = new Date('2026-07-21T12:00:00.000Z');
    let monotonicMs = 5000;
    let slow = true;
    const written: string[] = [];
    const sink = createFileWideEventSink({
      appendLine: async (_filePath, line, signal) => {
        if (slow) {
          await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => resolve(), { once: true });
          });
          return;
        }
        written.push((JSON.parse(line) as WideEventSnapshot).eventId);
      },
      appendTimeoutMs: 15,
      circuitCooldownMs: 1000,
      directory,
      drainTimeoutMs: 10_000,
      monotonicNowMs: () => monotonicMs,
      now: () => wallClock,
    });

    const submit = async (id: string) => {
      await Effect.runPromise(sink.submit(sampleEvent(id)));
      await sink.drain();
      return { diagnostics: await Effect.runPromise(sink.diagnostics()), written: [...written] };
    };

    expect(await submit('slow')).toEqual({
      diagnostics: { accepted: 0, circuit: 'open', dropped: 0, failed: 1 },
      written: [],
    });
    slow = false;

    // The wall clock steps two hours back while the circuit is open. The cool-down still ends one
    // second after the timeout: not before, and not two hours later.
    wallClock = new Date('2026-07-21T10:00:00.000Z');
    monotonicMs = 5999;
    expect(await submit('inside-cool-down')).toEqual({
      diagnostics: { accepted: 0, circuit: 'open', dropped: 1, failed: 1 },
      written: [],
    });
    monotonicMs = 6000;
    expect(await submit('probe-after-step-back')).toEqual({
      diagnostics: { accepted: 1, circuit: 'closed', dropped: 1, failed: 1 },
      written: ['probe-after-step-back'],
    });

    // A wall clock that jumps ahead does not cut the next cool-down short either.
    slow = true;
    monotonicMs = 7000;
    expect(await submit('slow-again')).toEqual({
      diagnostics: { accepted: 1, circuit: 'open', dropped: 1, failed: 2 },
      written: ['probe-after-step-back'],
    });
    slow = false;
    wallClock = new Date('2026-07-21T13:00:00.000Z');
    monotonicMs = 7999;
    expect(await submit('inside-second-cool-down')).toEqual({
      diagnostics: { accepted: 1, circuit: 'open', dropped: 2, failed: 2 },
      written: ['probe-after-step-back'],
    });
    monotonicMs = 8000;
    expect(await submit('probe-after-jump-ahead')).toEqual({
      diagnostics: { accepted: 2, circuit: 'closed', dropped: 2, failed: 2 },
      written: ['probe-after-step-back', 'probe-after-jump-ahead'],
    });
    await sink.dispose();
  });

  test('a probe that misses its deadline doubles the cool-down, and the cap bounds the doubling', async () => {
    const directory = makeTempDir();
    let monotonicMs = 0;
    let appendCount = 0;
    const sink = createFileWideEventSink({
      appendLine: async (_filePath, _line, signal) => {
        appendCount += 1;
        await new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
      },
      appendTimeoutMs: 15,
      circuitCooldownMs: 1000,
      circuitMaxCooldownMs: 3000,
      directory,
      drainTimeoutMs: 10_000,
      monotonicNowMs: () => monotonicMs,
    });
    // A probe is an append attempt: it shows in the append count and, once it has missed its
    // deadline, in the failed counter. A record inside the cool-down only adds to the dropped
    // counter. The `append-timeout` warning is rate-limited, so it cannot tell the two apart here.
    const submitAt = async (atMs: number, id: string) => {
      monotonicMs = atMs;
      await Effect.runPromise(sink.submit(sampleEvent(id)));
      await sink.drain();
      const { dropped, failed } = await Effect.runPromise(sink.diagnostics());
      return { appends: appendCount, dropped, failed };
    };

    expect(await submitAt(0, 'opens')).toEqual({ appends: 1, dropped: 0, failed: 1 });
    // First cool-down, 1 s: it ends at 1,000.
    expect(await submitAt(999, 'inside-first-cool-down')).toEqual({ appends: 1, dropped: 1, failed: 1 });
    expect(await submitAt(1000, 'probe-1')).toEqual({ appends: 2, dropped: 1, failed: 2 });
    // Doubled to 2 s: it ends at 3,000.
    expect(await submitAt(2999, 'inside-doubled-cool-down')).toEqual({ appends: 2, dropped: 2, failed: 2 });
    expect(await submitAt(3000, 'probe-2')).toEqual({ appends: 3, dropped: 2, failed: 3 });
    // Doubling again would give 4 s and end at 7,000. The cap makes it 3 s: it ends at 6,000, and
    // the record submitted then is a probe.
    expect(await submitAt(5999, 'inside-capped-cool-down')).toEqual({ appends: 3, dropped: 3, failed: 3 });
    expect(await submitAt(6000, 'probe-3')).toEqual({ appends: 4, dropped: 3, failed: 4 });
    // It stays at the cap: the next cool-down is 3 s again and ends at 9,000.
    expect(await submitAt(8999, 'inside-second-capped-cool-down')).toEqual({ appends: 4, dropped: 4, failed: 4 });
    expect(await submitAt(9000, 'probe-4')).toEqual({ appends: 5, dropped: 4, failed: 5 });

    expect(await Effect.runPromise(sink.diagnostics())).toEqual({
      accepted: 0,
      circuit: 'open',
      dropped: 4,
      failed: 5,
    });
    await sink.dispose();
  });

  test('does not probe while the blocked append still holds the worker', async () => {
    const directory = makeTempDir();
    let current = new Date('2026-07-21T12:00:00.000Z');
    let appendCount = 0;
    const written: string[] = [];
    let releaseAppend!: () => void;
    const blocked = new Promise<void>((resolve) => {
      releaseAppend = resolve;
    });
    let signalAppendTimeout!: () => void;
    const appendTimedOut = new Promise<void>((resolve) => {
      signalAppendTimeout = resolve;
    });
    const sink = createFileWideEventSink({
      appendLine: async (_filePath, line) => {
        appendCount += 1;
        if (appendCount === 1) {
          await blocked;
          return;
        }
        written.push((JSON.parse(line) as WideEventSnapshot).eventId);
      },
      appendTimeoutMs: 15,
      circuitCooldownMs: 1000,
      directory,
      monotonicNowMs: () => current.getTime(),
      now: () => current,
      warn: ({ kind }) => {
        if (kind === 'append-timeout') {
          signalAppendTimeout();
        }
      },
    });

    await Effect.runPromise(sink.submit(sampleEvent('non-cooperative')));
    await appendTimedOut;
    current = new Date('2026-07-21T12:01:00.000Z');
    await Effect.runPromise(sink.submit(sampleEvent('worker-still-blocked')));

    expect(appendCount).toBe(1);
    expect(await Effect.runPromise(sink.diagnostics())).toMatchObject({ circuit: 'open', dropped: 1 });

    releaseAppend();
    await sink.drain();
    await Effect.runPromise(sink.submit(sampleEvent('probe-after-release')));
    await sink.drain();

    expect(written).toEqual(['probe-after-release']);
    expect(await Effect.runPromise(sink.diagnostics())).toEqual({
      accepted: 1,
      circuit: 'closed',
      dropped: 1,
      failed: 1,
    });
    await sink.dispose();
  });

  test('an ordinary probe failure keeps the circuit half-open until an append succeeds', async () => {
    const directory = makeTempDir();
    let current = new Date('2026-07-21T12:00:00.000Z');
    let mode: 'slow' | 'failing' | 'fast' = 'slow';
    const written: string[] = [];
    let signalAppendTimeout!: () => void;
    const appendTimedOut = new Promise<void>((resolve) => {
      signalAppendTimeout = resolve;
    });
    const sink = createFileWideEventSink({
      appendLine: async (_filePath, line, signal) => {
        if (mode === 'slow') {
          await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => resolve(), { once: true });
          });
          return;
        }
        if (mode === 'failing') {
          throw new Error('disk refused the write');
        }
        written.push((JSON.parse(line) as WideEventSnapshot).eventId);
      },
      appendTimeoutMs: 15,
      circuitCooldownMs: 1000,
      directory,
      monotonicNowMs: () => current.getTime(),
      now: () => current,
      warn: ({ kind }) => {
        if (kind === 'append-timeout') {
          signalAppendTimeout();
        }
      },
    });

    await Effect.runPromise(sink.submit(sampleEvent('slow')));
    await appendTimedOut;
    await sink.drain();
    mode = 'failing';
    current = new Date('2026-07-21T12:00:01.000Z');
    await Effect.runPromise(sink.submit(sampleEvent('failed-probe')));
    await sink.drain();
    expect(await Effect.runPromise(sink.diagnostics())).toEqual({
      accepted: 0,
      circuit: 'half-open',
      dropped: 0,
      failed: 2,
    });

    mode = 'fast';
    await Effect.runPromise(sink.submit(sampleEvent('next-probe')));
    await sink.drain();
    expect(written).toEqual(['next-probe']);
    expect(await Effect.runPromise(sink.diagnostics())).toEqual({
      accepted: 1,
      circuit: 'closed',
      dropped: 0,
      failed: 2,
    });
    await sink.dispose();
  });

  test('the shutdown loss summary reports the circuit state beside the counters', async () => {
    const directory = makeTempDir();
    const consoleLines: string[] = [];
    let signalAppendTimeout!: () => void;
    const appendTimedOut = new Promise<void>((resolve) => {
      signalAppendTimeout = resolve;
    });
    const layer = makeEngineWideEventSinkLayer({
      appendLine: async (_filePath, _line, signal) => {
        await new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
      },
      appendTimeoutMs: 15,
      consoleWrite: (line) => {
        consoleLines.push(line);
        if (line.startsWith('[wide-event:file] append-timeout ')) {
          signalAppendTimeout();
        }
      },
      directory,
      resource: {
        instanceId: 'fixture-instance',
        runtimeMode: 'test',
        serviceName: 'ai-usage',
        serviceVersion: '0.1.0-test',
        surface: 'engine',
      },
      silenceConsole: true,
    });

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const sink = yield* WideEventSink;
          yield* sink.submit(sampleEvent('slow'));
          yield* Effect.promise(() => appendTimedOut);
          yield* sink.submit(sampleEvent('dropped-while-open'));
        }).pipe(Effect.provide(layer)),
      ),
    );

    expect(consoleLines).toContain(
      '[wide-event] delivery summary file(dropped=1,failed=1,circuit=open) console(dropped=0,failed=0)',
    );
  });

  test('rate-limits typed warning kinds without exposing append errors', async () => {
    const directory = makeTempDir();
    let current = new Date('2026-07-21T12:00:00.000Z');
    const warnings: FileWideEventWarning[] = [];
    const sink = createFileWideEventSink({
      directory,
      appendLine: () => Promise.reject(new Error('credential Bearer fixture-secret')),
      now: () => current,
      warn: (warning) => warnings.push(warning),
    });

    for (const [index, seconds] of [0, 10, 31].entries()) {
      current = new Date(`2026-07-21T12:00:${seconds.toString().padStart(2, '0')}.000Z`);
      await Effect.runPromise(sink.submit(sampleEvent(`warning-${index}`)));
      await sink.drain();
    }

    expect(warnings.map(({ kind }) => kind)).toEqual(['append-failure', 'append-failure']);
    expect(warnings.every(({ message }) => !message.includes('fixture-secret'))).toBe(true);
    await sink.dispose();
  });

  test('sweeps once per selected target and retries a failed sweep', async () => {
    const directory = makeTempDir();
    let current = new Date('2026-07-21T12:00:00.000Z');
    let sweepCount = 0;
    let failFirstSweep = true;
    const sink = createFileWideEventSink({
      directory,
      now: () => current,
      sweepFiles: () => {
        sweepCount++;
        if (failFirstSweep) {
          failFirstSweep = false;
          return Promise.reject(new Error('fixture sweep failure'));
        }
        return Promise.resolve();
      },
    });

    for (const id of ['steady-1', 'steady-2', 'steady-3']) {
      await Effect.runPromise(sink.submit(sampleEvent(id)));
      await sink.drain();
    }
    expect(sweepCount).toBe(2);

    current = new Date('2026-07-22T12:00:00.000Z');
    await Effect.runPromise(sink.submit(sampleEvent('next-day')));
    await sink.drain();
    expect(sweepCount).toBe(3);
    await sink.dispose();

    const rotationDirectory = makeTempDir();
    let rotationSweeps = 0;
    const rotationSink = createFileWideEventSink({
      directory: rotationDirectory,
      maxSizeMb: 0.0001,
      now: () => new Date('2026-07-21T12:00:00.000Z'),
      sweepFiles: () => {
        rotationSweeps++;
        return Promise.resolve();
      },
    });
    for (const id of ['rotation-1', 'rotation-2']) {
      await Effect.runPromise(rotationSink.submit(sampleEvent(id)));
      await rotationSink.drain();
    }
    expect(rotationSweeps).toBe(2);
    await rotationSink.dispose();
  });

  test('rotates before exceeding max size and retains newest files', async () => {
    const directory = makeTempDir();
    const sink = createFileWideEventSink({
      directory,
      maxSizeMb: 0.0001,
      maxFiles: 2,
      now: () => new Date('2026-07-21T12:00:00.000Z'),
    });
    for (const index of Array.from({ length: 8 }, (_, itemIndex) => itemIndex)) {
      await Effect.runPromise(sink.submit(sampleEvent(`rot-${index}`)));
      await sink.drain();
    }
    const files = readdirSync(directory).filter((name) => name.endsWith('.ndjson'));
    expect(files.length).toBeLessThanOrEqual(2);
    await sink.dispose();
  });

  test('lock timeout never appends unlocked', async () => {
    const directory = makeTempDir();
    ensureOwnedLogDirectory(directory);
    const held = await acquireCooperativeLock(directory, 50);
    expect(held).not.toBeNull();
    const second = await withCooperativeLock(directory, async () => 'wrote', 30);
    expect(second).toBeNull();
    held?.release();
  });

  test('filesystem failure leaves the business Effect result unchanged', async () => {
    const sink = createFileWideEventSink({
      directory: makeTempDir(),
      appendLine: () => Promise.reject(new Error('disk full')),
    });
    const result = await Effect.runPromise(
      runBoundaryEffect({ boundary: 'fs-fail' }, Effect.succeed('ok')).pipe(
        Effect.provide(makeTestWideEventSinkLayer(sink)),
      ),
    );
    expect(result).toBe('ok');
    await sink.dispose();
  });

  test('scoped file sink drains before explicit process exit style completion', async () => {
    const directory = makeTempDir();
    const sink = createFileWideEventSink({ directory });
    await Effect.runPromise(sink.submit(sampleEvent('exit-1')));
    await sink.dispose();
    const files = readdirSync(directory).filter((name) => name.endsWith('.ndjson'));
    const body = readFileSync(path.join(directory, files[0]!), 'utf8');
    expect(body).toContain('exit-1');
  });

  test('dispose drains every event accepted before shutdown', async () => {
    const directory = makeTempDir();
    let releaseFirstWrite!: () => void;
    const firstWriteBlocked = new Promise<void>((resolve) => {
      releaseFirstWrite = resolve;
    });
    const writtenEventIds: string[] = [];
    const sink = createFileWideEventSink({
      directory,
      appendLine: async (_filePath, line) => {
        const event = JSON.parse(line) as WideEventSnapshot;
        writtenEventIds.push(event.eventId);
        if (event.eventId === 'exit-first') {
          await firstWriteBlocked;
        }
      },
    });

    await Effect.runPromise(sink.submit(sampleEvent('exit-first')));
    await Effect.runPromise(sink.submit(sampleEvent('exit-second')));
    const disposal = sink.dispose();
    releaseFirstWrite();
    await disposal;

    expect(writtenEventIds).toEqual(['exit-first', 'exit-second']);
    expect(await Effect.runPromise(sink.diagnostics())).toEqual({
      accepted: 2,
      circuit: 'closed',
      dropped: 0,
      failed: 0,
    });
  });

  test('dispose aborts an active append when the drain deadline expires', async () => {
    const directory = makeTempDir();
    let appendAborted = false;
    let markAppendStarted!: () => void;
    const appendStarted = new Promise<void>((resolve) => {
      markAppendStarted = resolve;
    });
    const sink = createFileWideEventSink({
      directory,
      appendTimeoutMs: 5000,
      drainTimeoutMs: 20,
      appendLine: async (_filePath, _line, signal) => {
        markAppendStarted();
        await new Promise<void>((resolve) => {
          const fallback = setTimeout(resolve, 100);
          signal.addEventListener(
            'abort',
            () => {
              clearTimeout(fallback);
              appendAborted = true;
              resolve();
            },
            { once: true },
          );
        });
      },
    });

    await Effect.runPromise(sink.submit(sampleEvent('shutdown-timeout')));
    await appendStarted;
    await sink.dispose();

    expect(appendAborted).toBe(true);
    expect(await withCooperativeLock(directory, async () => 'acquired', 200)).toBe('acquired');
  });

  test('dispose respects its deadline when an active append ignores cancellation', async () => {
    const directory = makeTempDir();
    let markAppendStarted!: () => void;
    const appendStarted = new Promise<void>((resolve) => {
      markAppendStarted = resolve;
    });
    let releaseAppend!: () => void;
    const appendBlocked = new Promise<void>((resolve) => {
      releaseAppend = resolve;
    });
    const sink = createFileWideEventSink({
      directory,
      appendTimeoutMs: 5000,
      drainTimeoutMs: 20,
      appendLine: async () => {
        markAppendStarted();
        await appendBlocked;
      },
    });

    await Effect.runPromise(sink.submit(sampleEvent('shutdown-ignores-abort')));
    await appendStarted;
    const disposalOutcome = await Promise.race([
      sink.dispose().then(() => 'disposed' as const),
      Bun.sleep(100).then(() => 'deadline-exceeded' as const),
    ]);

    expect(disposalOutcome).toBe('disposed');
    releaseAppend();
    await sink.drain();
  });

  test('stale lock recovery allows a later writer', async () => {
    const directory = makeTempDir();
    ensureOwnedLogDirectory(directory);
    const lockPath = path.join(directory, 'wide-events.lock');
    writeFileSync(lockPath, '999999999\n0\n', { mode: 0o600 });
    // Backdate mtime into the stale window.
    const past = new Date(Date.now() - 60_000);
    utimesSync(lockPath, past, past);
    const lock = await acquireCooperativeLock(directory, 200);
    expect(lock).not.toBeNull();
    lock?.release();
  });

  test('does not steal an old lock from a process that is still alive', async () => {
    const directory = makeTempDir();
    const lockPath = path.join(directory, 'wide-events.lock');
    const owner = await acquireCooperativeLock(directory, 50);
    expect(owner).not.toBeNull();
    const past = new Date(Date.now() - 60_000);
    utimesSync(lockPath, past, past);

    const contender = await acquireCooperativeLock(directory, 30);
    try {
      expect(contender).toBeNull();
    } finally {
      contender?.release();
      owner?.release();
    }
  });

  test('concurrent subprocess writers append under the lock', async () => {
    const directory = makeTempDir();
    const scriptPath = path.join(import.meta.dir, `writer-${process.pid}.ts`);
    writeFileSync(
      scriptPath,
      `
import { Effect } from 'effect';
import { createFileWideEventSink } from './file-sink.ts';

const directory = process.argv[2]!;
const sink = createFileWideEventSink({ directory, lockTimeoutMs: 5_000, appendTimeoutMs: 5_000 });
for (const index of Array.from({ length: 5 }, (_, itemIndex) => itemIndex)) {
  await Effect.runPromise(sink.submit({
    schemaVersion: 2,
    event: 'wide-event',
    eventId: \`\${process.pid}-\${index}\`,
    boundary: 'subprocess',
    startedAt: new Date().toISOString(),
    emittedAt: new Date().toISOString(),
    traceId: 't',
    spanId: 's',
    outcome: 'success',
    durationMs: 1,
    error: null,
    resource: {
      instanceId: 'subprocess-fixture',
      runtimeMode: 'test',
      serviceName: 'ai-usage',
      serviceVersion: '0.1.0-test',
      surface: 'web',
    },
    annotations: {},
    services: [],
  }));
  await sink.drain();
}
await sink.dispose();
`,
    );
    const spawnWriter = () => Bun.spawn(['bun', scriptPath, directory], { stdout: 'pipe', stderr: 'pipe' });
    const left = spawnWriter();
    const right = spawnWriter();
    const [leftCode, rightCode] = await Promise.all([left.exited, right.exited]);
    expect(leftCode).toBe(0);
    expect(rightCode).toBe(0);
    const files = readdirSync(directory).filter((name) => name.endsWith('.ndjson'));
    const lines = files.flatMap((name) =>
      readFileSync(path.join(directory, name), 'utf8').trim().split('\n').filter(Boolean),
    );
    expect(lines.length).toBe(10);
    rmSync(scriptPath, { force: true });
  });
});
