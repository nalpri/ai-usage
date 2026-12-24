import type { JsonValue } from '../digest';
import { VerificationRefusal } from '../refusal';
import { INNER } from '../sandbox/environment';
import { killIfRunning } from '../sandbox/processes';
import type { Sandbox } from '../sandbox/sandbox';

/** The programs of `sandbox/` that a scenario may start beside the application. */
export type CompanionProgram = 'opencode-writer.ts';

/** A program that works on its own files while the application reads them, as a coding tool does. */
export interface Companion {
  /** Asks it to end, and waits until it has. Refused, as `kill` is, for one that something else ended before. */
  readonly close: () => Promise<void>;
  /** Ends it where it stands. */
  readonly kill: () => Promise<void>;
}

export interface Companions {
  /** Ends what an action left running, and tells how many processes that were. Companions are none of them. */
  readonly endLeftovers: () => Promise<number>;
  /** Waits until nothing but companions runs, for `patienceMs` at most, and tells how many other processes still do. */
  readonly othersAfter: (patienceMs: number) => Promise<number>;
  /** How many still run. A scenario ends each one that it starts. */
  readonly running: () => number;
  /** Starts one. It is there once it has done what `request` asks of it, and stays. */
  readonly start: (program: CompanionProgram, request: JsonValue) => Promise<Companion>;
}

type Inside = Pick<Sandbox, 'endLeftovers' | 'members' | 'run'>;

const START_TIMEOUT_MS = 15_000;
const END_TIMEOUT_MS = 5000;
/** What a process that is ending is given before it counts as one that goes on. */
const GRACE_MS = 1000;
const LOOK_EVERY_MS = 20;

const waitFor = async (isDone: () => boolean, patienceMs: number): Promise<boolean> => {
  const until = performance.now() + patienceMs;
  while (!isDone()) {
    if (performance.now() > until) {
      return false;
    }
    await Bun.sleep(LOOK_EVERY_MS);
  }
  return true;
};

export const companionsIn = (sandbox: Inside): Companions => {
  const companions = new Set<number>();
  const others = (): number[] => sandbox.members().filter((pid) => !companions.has(pid));

  const end = async (pids: readonly number[], signal: 'SIGKILL' | 'SIGTERM'): Promise<void> => {
    const isGone = () => sandbox.members().every((pid) => !pids.includes(pid));
    if (signal === 'SIGTERM') {
      for (const pid of pids) {
        process.kill(pid, signal);
      }
    } else {
      pids.forEach(killIfRunning);
    }
    if (!(await waitFor(isGone, END_TIMEOUT_MS))) {
      throw new VerificationRefusal('replay.program-goes-on', 'A program that the scenario ended still runs.');
    }
    for (const pid of pids) {
      companions.delete(pid);
    }
  };

  /** One that is gone was ended by an action, or with one that did not end in time. What it was still to do is missing. */
  const endCompanion = async (pids: readonly number[], signal: 'SIGKILL' | 'SIGTERM'): Promise<void> => {
    const running = sandbox.members();
    if (!pids.every((pid) => running.includes(pid))) {
      throw new VerificationRefusal(
        'replay.program-ended',
        'A program that the scenario started was ended by an action.',
      );
    }
    await end(pids, signal);
  };

  const othersAfter = async (patienceMs: number): Promise<number> => {
    await waitFor(() => others().length === 0, patienceMs);
    return others().length;
  };

  return {
    endLeftovers: async () => {
      if (companions.size === 0) {
        return await sandbox.endLeftovers();
      }
      const found = await othersAfter(GRACE_MS);
      while (others().length > 0) {
        await end(others(), 'SIGKILL');
      }
      return found;
    },
    othersAfter,
    running: () => companions.size,
    start: async (program, request) => {
      const before = sandbox.members();
      // The program leaves a process of its own behind, which is what stays.
      const { ending, exitCode, stderr } = await sandbox.run({
        command: [INNER.bun, `${INNER.verifier}/${program}`],
        stdin: JSON.stringify(request),
        timeoutMs: START_TIMEOUT_MS,
      });
      const started = sandbox.members().filter((pid) => !before.includes(pid));
      if (ending !== 'exited' || exitCode !== 0 || started.length === 0) {
        throw new VerificationRefusal('replay.program-not-started', `${program} did not do what it was asked.`, {
          detail: stderr,
        });
      }
      for (const pid of started) {
        companions.add(pid);
      }
      return { close: () => endCompanion(started, 'SIGTERM'), kill: () => endCompanion(started, 'SIGKILL') };
    },
  };
};
