import { valueAt } from './action';
import { readWire } from './wire';

/** A line of structured telemetry, as opposed to what a person or a script is told. */
const isTelemetry = (line: string): boolean => valueAt(readWire(line), ['event']) === 'wide-event';

/**
 * The log of the reference gives a write up after one second of the clock on the wall and then writes nothing for a
 * while. That tells how busy the machine was, and it says so in lines for a person, each with all it has lost so far.
 */
const SLOW_WRITE = 'append-timeout Wide-event file append exceeded its deadline; the circuit is open.';
const WARNINGS = new Map([
  [SLOW_WRITE, 'slow-write'],
  ['circuit-open Wide-event file delivery is suspended while its circuit is open.', 'suspended'],
  ['circuit-closed Wide-event file delivery resumed; the circuit is closed.', 'resumed'],
] as const);
const WARNING = /^\[wide-event:file\] (?<text>.+) dropped=(?<dropped>\d+) failed=(?<failed>\d+)$/;
/** The last line of a process that lost anything. What the console lost has nothing to do with a file. */
const SUMMARY =
  /^\[wide-event\] delivery summary file\(dropped=(?<dropped>\d+),failed=(?<failed>\d+),circuit=(?<circuit>\S+)\) console\(dropped=0,failed=0\)$/;

interface Loss {
  readonly dropped: number;
  readonly failed: number;
}

interface Said extends Loss {
  readonly what: 'ended' | 'ended-suspended' | 'resumed' | 'slow-write' | 'suspended';
}

const readLoss = ({ dropped, failed }: Readonly<Record<string, string | undefined>>): Loss => ({
  dropped: Number(dropped),
  failed: Number(failed),
});

const readSaid = (line: string): Said | undefined => {
  const summary = SUMMARY.exec(line)?.groups;
  if (summary !== undefined) {
    return { ...readLoss(summary), what: summary.circuit === 'closed' ? 'ended' : 'ended-suspended' };
  }
  const warning = WARNING.exec(line)?.groups;
  const what = (WARNINGS as ReadonlyMap<string | undefined, Said['what']>).get(warning?.text);
  return warning === undefined || what === undefined ? undefined : { ...readLoss(warning), what };
};

/**
 * Without what a slow write alone explains: itself, one failure, and the records dropped until the log writes again. A
 * number that says more than that tells of another loss, and its line is kept. So is all that names no slow write.
 */
const withoutSlowWrites = (lines: readonly string[]): readonly string[] => {
  /** All that is lost by the slow writes so far. While the log is suspended more is dropped, and nothing more fails. */
  let lost: Loss = { dropped: 0, failed: 0 };
  let isSuspended = false;
  const isExplained = ({ dropped, failed, what }: Said): boolean => {
    switch (what) {
      case 'slow-write':
        return !isSuspended && dropped === lost.dropped && failed === lost.failed;
      case 'ended':
        return !isSuspended && failed > 0 && dropped === lost.dropped && failed === lost.failed;
      case 'resumed':
        return isSuspended && dropped >= lost.dropped && failed === lost.failed;
      default:
        // The write that was given up counts as failed once it is over, and may still go on here.
        return isSuspended && dropped >= lost.dropped && (failed === lost.failed || failed === lost.failed - 1);
    }
  };
  return lines.filter((line) => {
    const said = readSaid(line);
    if (said === undefined || !isExplained(said)) {
      return true;
    }
    if (said.what === 'slow-write') {
      isSuspended = true;
      lost = { dropped: said.dropped, failed: said.failed + 1 };
    } else {
      isSuspended &&= said.what !== 'resumed';
      lost = { dropped: said.dropped, failed: lost.failed };
    }
    return false;
  });
};

export const withoutTelemetry = (text: string): string =>
  withoutSlowWrites(text.split('\n').filter((line) => !isTelemetry(line))).join('\n');

/**
 * Whether a log says that a write of its was slow, also where a program of the harness hands on what another one said.
 * A busy machine does that to one run or another. One implementation that says so in every run may lose its whole log.
 */
export const saysSlowWrite = (text: string): boolean => text.includes(SLOW_WRITE);
