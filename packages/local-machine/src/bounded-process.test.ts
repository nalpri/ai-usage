import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Cause, Effect, Exit } from 'effect';
import {
  BOUNDED_PROCESS_STDERR_CLASSIFICATION_BYTES,
  BoundedProcessError,
  boundedProcessEnvironment,
  executeBoundedProcess,
  runBoundedProcess,
  STDIO_DRAIN_CEILING_MS,
} from './bounded-process';

const STDERR_SENTINEL = 'PRIVATE_BOUNDED_PROCESS_STDERR_SENTINEL';
const LEAKED_VARIABLE = 'AI_USAGE_BOUNDED_PROCESS_TEST_SECRET';

const script = (source: string) => ({ args: ['-e', source], command: process.execPath });

const run = (options: Parameters<typeof runBoundedProcess>[0]) => Effect.runPromise(runBoundedProcess(options));

const failure = async (options: Parameters<typeof runBoundedProcess>[0]): Promise<BoundedProcessError> => {
  const exit = await Effect.runPromiseExit(runBoundedProcess(options));
  if (Exit.isFailure(exit)) {
    const error = Cause.findErrorOption(exit.cause);
    if (error._tag === 'Some') {
      return error.value;
    }
  }
  throw new Error(`Expected a bounded process failure, received ${JSON.stringify(exit)}`);
};

/**
 * A grandchild that inherits the script's stdout (as a tool `git` or `gh` might start) and records
 * its pid in a file, so the test can kill it. It sleeps, or prints `tick` every 500 ms when
 * `ticking`; both end on their own after 30 s so a failed run leaves no orphan.
 */
const grandchildHolder = (ticking = false) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'ai-usage-bounded-process-grandchild-'));
  const pidFile = path.join(directory, 'pid');
  const grandchild = ticking
    ? "setInterval(() => console.log('tick'), 500); setTimeout(() => process.exit(0), 30_000)"
    : 'setTimeout(() => {}, 30_000)';
  const source = [
    `const grandchild = Bun.spawn([process.execPath, '-e', ${JSON.stringify(grandchild)}], { stdout: 'inherit', stderr: 'ignore', stdin: 'ignore' });`,
    `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(grandchild.pid));`,
  ].join('\n');
  return {
    cleanup: (): void => {
      if (existsSync(pidFile)) {
        try {
          process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGKILL');
        } catch {
          // Already gone.
        }
      }
      rmSync(directory, { force: true, recursive: true });
    },
    source,
  };
};

describe('bounded process runner', () => {
  beforeEach(() => {
    process.env[LEAKED_VARIABLE] = 'must-not-leak';
  });
  afterEach(() => {
    delete process.env[LEAKED_VARIABLE];
  });

  test('returns stdout, the exit code and a duration for a completed process', async () => {
    const result = await run({
      ...script("process.stdout.write('ok'); process.exit(3)"),
      maximumOutputBytes: 16,
      timeoutMs: 5000,
    });
    expect(result.stdout).toBe('ok');
    expect(result.exitCode).toBe(3);
    expect(Number.isSafeInteger(result.durationMs) && result.durationMs >= 0).toBe(true);
  });

  test('passes only the allow-listed environment plus the explicit variables', async () => {
    const result = await run({
      ...script('process.stdout.write(JSON.stringify(Object.keys(process.env).sort()))'),
      env: { GH_TOKEN_TEST_ONLY: 'explicit' },
      maximumOutputBytes: 64 * 1024,
      timeoutMs: 5000,
    });
    const names = JSON.parse(result.stdout) as string[];
    expect(names).toContain('PATH');
    expect(names).toContain('GH_TOKEN_TEST_ONLY');
    expect(names).not.toContain(LEAKED_VARIABLE);
    for (const name of names) {
      // Bun itself may add a few runtime variables to a child; nothing inherited may be outside
      // the allow-list or the explicit set.
      expect(
        ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TZ', 'GH_TOKEN_TEST_ONLY'].includes(name) ||
          name.startsWith('XDG_') ||
          name.startsWith('BUN_') ||
          name === '_',
      ).toBe(true);
    }
    expect(boundedProcessEnvironment({ EXPLICIT: '1' }, { HOME: '/h', OTHER: 'x', XDG_CONFIG_HOME: '/c' })).toEqual({
      EXPLICIT: '1',
      HOME: '/h',
      XDG_CONFIG_HOME: '/c',
    });
  });

  test('never retains stderr', async () => {
    const result = await run({
      ...script(`process.stderr.write(${JSON.stringify(STDERR_SENTINEL)}); process.stdout.write('out')`),
      maximumOutputBytes: 16,
      timeoutMs: 5000,
    });
    expect(result.stdout).toBe('out');
    expect(JSON.stringify(result)).not.toContain(STDERR_SENTINEL);
    const error = await failure({
      ...script(`process.stderr.write(${JSON.stringify(STDERR_SENTINEL)}); setInterval(() => undefined, 1000)`),
      maximumOutputBytes: 16,
      timeoutMs: 50,
    });
    expect(error.kind).toBe('timed-out');
    expect(JSON.stringify(error)).not.toContain(STDERR_SENTINEL);
  });

  test('hands a bounded stderr once to a caller classifier and returns only its answer', async () => {
    const seen: string[] = [];
    const classified = await run({
      ...script(`process.stderr.write(${JSON.stringify(`Logged in using ChatGPT ${STDERR_SENTINEL}`)})`),
      classifyStderr: (stderr) => {
        seen.push(stderr);
        return stderr.includes('ChatGPT') ? 'chatgpt' : null;
      },
      maximumOutputBytes: 16,
      timeoutMs: 5000,
    });
    expect(classified.stderrClass).toBe('chatgpt');
    expect(seen).toHaveLength(1);
    expect(JSON.stringify(classified)).not.toContain(STDERR_SENTINEL);
    const oversized = await run({
      ...script(`process.stderr.write('x'.repeat(${BOUNDED_PROCESS_STDERR_CLASSIFICATION_BYTES + 1}))`),
      classifyStderr: () => 'never',
      maximumOutputBytes: 16,
      timeoutMs: 5000,
    });
    expect(oversized.stderrClass).toBeNull();
    const unclassified = await run({ ...script("process.stderr.write('e')"), maximumOutputBytes: 16, timeoutMs: 5000 });
    expect('stderrClass' in unclassified).toBe(false);
  });

  test('kills the process at the output ceiling', async () => {
    const error = await failure({
      ...script("setInterval(() => process.stdout.write('x'.repeat(4096)), 1)"),
      maximumOutputBytes: 1024,
      timeoutMs: 5000,
    });
    expect(error.kind).toBe('output-limit');
  });

  test('kills the process at the deadline', async () => {
    const startedAt = performance.now();
    const error = await failure({
      ...script('setInterval(() => undefined, 1000)'),
      maximumOutputBytes: 16,
      timeoutMs: 100,
    });
    expect(error.kind).toBe('timed-out');
    expect(performance.now() - startedAt).toBeLessThan(4000);
  });

  test('reports a missing executable as unavailable without spawning a shell', async () => {
    const error = await failure({
      args: ['--version'],
      command: 'ai-usage-definitely-missing-executable',
      maximumOutputBytes: 16,
      timeoutMs: 1000,
    });
    expect(error.kind).toBe('unavailable');
    const notExecutable = mkdtempSync(path.join(tmpdir(), 'ai-usage-bounded-process-'));
    try {
      const filePath = path.join(notExecutable, 'tool');
      writeFileSync(filePath, '#!/bin/sh\necho hi\n');
      chmodSync(filePath, 0o600);
      expect((await failure({ args: [], command: filePath, maximumOutputBytes: 16, timeoutMs: 1000 })).kind).toBe(
        'unavailable',
      );
    } finally {
      rmSync(notExecutable, { force: true, recursive: true });
    }
  });

  test('rejects output that is not valid UTF-8', async () => {
    const error = await failure({
      ...script('process.stdout.write(Buffer.from([0xff, 0xfe, 0x41]))'),
      maximumOutputBytes: 16,
      timeoutMs: 5000,
    });
    expect(error.kind).toBe('failed');
    expect(error.failure).toBe('undecodable');
  });

  test('tells a process killed by a signal it was not sent from undecodable output', async () => {
    const error = await failure({
      ...script('process.kill(process.pid, "SIGKILL")'),
      maximumOutputBytes: 16,
      timeoutMs: 5000,
    });
    expect(error.kind).toBe('failed');
    expect(error.failure).toBe('signalled');
  });

  test('interrupts the effect and kills the child when the signal aborts', async () => {
    const controller = new AbortController();
    const running = Effect.runPromiseExit(
      runBoundedProcess({
        ...script('setInterval(() => undefined, 1000)'),
        maximumOutputBytes: 16,
        signal: controller.signal,
        timeoutMs: 10_000,
      }),
    );
    setTimeout(() => controller.abort(), 20);
    const exit = await running;
    expect(Exit.hasInterrupts(exit)).toBe(true);
    const alreadyAborted = await Effect.runPromiseExit(
      runBoundedProcess({
        ...script('setInterval(() => undefined, 1000)'),
        maximumOutputBytes: 16,
        signal: AbortSignal.abort(),
        timeoutMs: 10_000,
      }),
    );
    expect(Exit.hasInterrupts(alreadyAborted)).toBe(true);
  });

  test('fails as stdio-held, never as a short success, when a grandchild keeps stdout open after the exit', async () => {
    const holder = grandchildHolder();
    try {
      const startedAt = performance.now();
      const outcome = executeBoundedProcess({
        ...script(`console.log('line');\n${holder.source}\nprocess.exit(0);`),
        maximumOutputBytes: 1024,
        timeoutMs: 10_000,
      });
      await expect(outcome).rejects.toMatchObject({ failure: 'stdio-held', kind: 'failed' });
      expect(performance.now() - startedAt).toBeLessThan(3000);
    } finally {
      holder.cleanup();
    }
  });

  test('still reports the deadline when a hung parent left a grandchild holding stdout', async () => {
    const holder = grandchildHolder();
    try {
      const startedAt = performance.now();
      const outcome = executeBoundedProcess({
        ...script(`${holder.source}\nsetInterval(() => undefined, 1000);`),
        maximumOutputBytes: 1024,
        timeoutMs: 200,
      });
      await expect(outcome).rejects.toMatchObject({ kind: 'timed-out' });
      expect(performance.now() - startedAt).toBeLessThan(3000);
    } finally {
      holder.cleanup();
    }
  });

  test('returns the full stdout of a process that writes many chunks and exits', async () => {
    const result = await executeBoundedProcess({
      ...script("for (let index = 0; index < 1024; index++) { process.stdout.write('x'.repeat(1024)); }"),
      maximumOutputBytes: 2 * 1024 * 1024,
      timeoutMs: 10_000,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toHaveLength(1024 * 1024);
  });

  test(
    'fails as stdio-held at the drain ceiling when a grandchild keeps writing after the exit',
    async () => {
      const holder = grandchildHolder(true);
      try {
        const outcome = executeBoundedProcess({
          ...script(`${holder.source}\nprocess.exit(0);`),
          maximumOutputBytes: 64 * 1024,
          timeoutMs: 30_000,
        });
        const startedAt = performance.now();
        await expect(outcome).rejects.toMatchObject({ failure: 'stdio-held', kind: 'failed' });
        expect(performance.now() - startedAt).toBeLessThan(STDIO_DRAIN_CEILING_MS + 2000);
      } finally {
        holder.cleanup();
      }
    },
    STDIO_DRAIN_CEILING_MS + 10_000,
  );

  test('promise form rejects with the abort reason, never with a stray error type', async () => {
    const controller = new AbortController();
    const running = executeBoundedProcess({
      ...script('setInterval(() => undefined, 1000)'),
      maximumOutputBytes: 16,
      signal: controller.signal,
      timeoutMs: 10_000,
    });
    queueMicrotask(() => controller.abort());
    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
    await expect(
      executeBoundedProcess({ ...script("process.stdout.write('too much')"), maximumOutputBytes: 2, timeoutMs: 1000 }),
    ).rejects.toBeInstanceOf(BoundedProcessError);
  });
});
