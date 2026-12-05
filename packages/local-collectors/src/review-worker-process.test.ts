import { describe, expect, test } from 'bun:test';
import {
  type BoundedJsonlProcessHandlers,
  type BoundedJsonlProcessSpec,
  STDOUT_DRAIN_CEILING_MS,
  STDOUT_DRAIN_GRACE_MS,
  spawnBoundedJsonlProcess,
  TERMINATE_GRACE_MS,
} from './review-worker-process';

/**
 * The runner against real child processes (Bun scripts): what it reports when the child ends on its
 * own, when the engine stops it, and when a stop arrives after the child has already exited.
 */
const bun = process.execPath;

const spawnScript = (
  script: string,
  handlers: BoundedJsonlProcessHandlers,
  overrides: Partial<BoundedJsonlProcessSpec> = {},
) =>
  spawnBoundedJsonlProcess(
    {
      args: ['-e', script],
      cwd: process.cwd(),
      env: { HOME: process.env.HOME ?? '/', PATH: process.env.PATH ?? '' },
      executable: bun,
      heartbeatMs: 10_000,
      maxOutputBytes: 64 * 1024,
      stdin: null,
      timeoutMs: 10_000,
      ...overrides,
    },
    handlers,
  );

/** A line handler the test releases by hand, so the end stays unsettled while the child is already gone. */
const heldHandler = () => {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const lines: string[] = [];
  const handlers: BoundedJsonlProcessHandlers = {
    onLine: async (line) => {
      lines.push(line);
      await held;
    },
  };
  return { handlers, lines, release: () => release() };
};

const untilFirstLine = async (lines: readonly string[]): Promise<void> => {
  const deadline = Date.now() + 5000;
  while (lines.length === 0) {
    if (Date.now() > deadline) {
      throw new Error('the child printed nothing within 5 s');
    }
    await Bun.sleep(5);
  }
};

/**
 * Child source that starts a grandchild inheriting its stdout (a tool a harness would start) and
 * prints `grandchild <pid>`. The grandchild sleeps, or prints `tick` every 500 ms when `ticking`.
 */
const withGrandchild = (ticking = false): string => {
  // Both end on their own after 30 s, so a failed run leaves no orphan behind.
  const grandchild = ticking
    ? "setInterval(() => console.log('tick'), 500); setTimeout(() => process.exit(0), 30_000)"
    : 'setTimeout(() => {}, 30_000)';
  return [
    `const grandchild = Bun.spawn([process.execPath, '-e', ${JSON.stringify(grandchild)}], { stdout: 'inherit', stderr: 'ignore', stdin: 'ignore' });`,
    "console.log('grandchild ' + grandchild.pid);",
  ].join('\n');
};

const grandchildPid = (lines: readonly string[]): number | null => {
  const line = lines.find((entry) => entry.startsWith('grandchild '));
  return line === undefined ? null : Number(line.slice('grandchild '.length));
};

const killGrandchild = (lines: readonly string[]): void => {
  const pid = grandchildPid(lines);
  if (pid !== null) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  }
};

describe('spawnBoundedJsonlProcess', () => {
  test('a child that ends on its own reports its exit code and no stop', async () => {
    const lines: string[] = [];
    const child = spawnScript('console.log("one"); console.log("two"); process.exit(3)', {
      onLine: (line) => {
        lines.push(line);
      },
    });
    expect(child.pid).toBeGreaterThan(0);
    const end = await child.end;
    expect(lines).toEqual(['one', 'two']);
    expect(end).toMatchObject({ exitCode: 3, stop: null });
    expect(end.wallMs).toBeGreaterThanOrEqual(0);
  });

  test('a stop requested after the child exited does not relabel its outcome', async () => {
    const { handlers, lines, release } = heldHandler();
    const child = spawnScript('console.log("final")', handlers);
    await untilFirstLine(lines);
    // The child exits right after printing; the end is held open by the line handler only.
    await Bun.sleep(400);
    child.stop('cancel');
    release();
    const end = await child.end;
    expect(end).toEqual({ exitCode: 0, stop: null, wallMs: expect.any(Number) });
  });

  test('the deadline is ignored once the child exited on its own', async () => {
    const { handlers, lines, release } = heldHandler();
    const child = spawnScript('console.log("final")', handlers, { timeoutMs: 150 });
    await untilFirstLine(lines);
    // The deadline fires while the handler still holds the end; the child is long gone.
    await Bun.sleep(500);
    release();
    const end = await child.end;
    expect(end).toMatchObject({ exitCode: 0, stop: null });
  });

  test('a stop while the child runs is recorded once; the first reason wins and the child is terminated', async () => {
    const child = spawnScript('await Bun.sleep(30_000)', { onLine: () => undefined });
    await Bun.sleep(50);
    child.stop('cancel');
    child.stop('shutdown');
    const end = await child.end;
    expect(end.stop).toBe('cancel');
    expect(end.exitCode).not.toBe(0);
  });

  test(
    'a stopped worker ends even when a grandchild keeps its stdout open',
    async () => {
      const lines: string[] = [];
      const child = spawnScript(`${withGrandchild()}\nawait Bun.sleep(30_000);`, {
        onLine: (line) => {
          lines.push(line);
        },
      });
      try {
        await untilFirstLine(lines);
        const stoppedAt = performance.now();
        child.stop('cancel');
        const end = await child.end;
        expect(performance.now() - stoppedAt).toBeLessThan(TERMINATE_GRACE_MS + STDOUT_DRAIN_GRACE_MS + 2000);
        expect(end.stop).toBe('cancel');
        expect(grandchildPid(lines)).toBeGreaterThan(0);
      } finally {
        killGrandchild(lines);
      }
    },
    TERMINATE_GRACE_MS + STDOUT_DRAIN_GRACE_MS + 10_000,
  );

  test(
    'a worker that exits on its own while a grandchild holds stdout ends with its own outcome',
    async () => {
      const lines: string[] = [];
      const child = spawnScript(`console.log('one');\n${withGrandchild()}\nprocess.exit(0);`, {
        onLine: (line) => {
          lines.push(line);
        },
      });
      try {
        const end = await child.end;
        expect(end).toMatchObject({ exitCode: 0, stop: null });
        expect(lines).toHaveLength(2);
        expect(lines[0]).toBe('one');
        expect(grandchildPid(lines)).toBeGreaterThan(0);
      } finally {
        killGrandchild(lines);
      }
    },
    STDOUT_DRAIN_GRACE_MS + 10_000,
  );

  test(
    'a line handler slower than the drain grace still receives every line after the exit',
    async () => {
      const lines: string[] = [];
      const child = spawnScript("console.log('init'); console.log('result'); process.exit(0)", {
        onLine: async (line) => {
          lines.push(line);
          if (line === 'init') {
            await Bun.sleep(STDOUT_DRAIN_GRACE_MS + 1000);
          }
        },
      });
      const end = await child.end;
      expect(lines).toEqual(['init', 'result']);
      expect(end).toMatchObject({ exitCode: 0, stop: null });
    },
    STDOUT_DRAIN_GRACE_MS + 10_000,
  );

  test(
    'a grandchild that keeps writing cannot hold the end past the drain ceiling',
    async () => {
      const lines: string[] = [];
      let exitedAt: number | null = null;
      const child = spawnScript(`${withGrandchild(true)}\nprocess.exit(0);`, {
        onLine: (line) => {
          lines.push(line);
          if (line.startsWith('grandchild ')) {
            exitedAt = performance.now();
          }
        },
      });
      try {
        const end = await child.end;
        expect(exitedAt).not.toBeNull();
        expect(performance.now() - (exitedAt ?? 0)).toBeLessThan(STDOUT_DRAIN_CEILING_MS + 2000);
        expect(end).toMatchObject({ exitCode: 0, stop: null });
        expect(lines).toContain('tick');
      } finally {
        killGrandchild(lines);
      }
    },
    STDOUT_DRAIN_CEILING_MS + 10_000,
  );
});
