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
  /^\[wide-event\] delivery summary file\(dropped=(?<dropped>\d+),failed=(?<failed>\d+),circuit=(?<circuit>closed|half-open|open)\) console\(dropped=0,failed=0\)$/;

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

/** What a log has said of itself so far. Its numbers only ever grow. */
interface Log extends Loss {
  readonly hasEnded: boolean;
  readonly isSuspended: boolean;
  readonly slowWrites: number;
}

/** Whether the slow writes alone explain a line: one failure each, and the records dropped until the log writes again. */
const isExplained = ({ dropped, failed, what }: Said, log: Log): boolean => {
  const isCounted = failed === log.slowWrites;
  if (log.hasEnded || dropped < log.dropped || failed < log.failed) {
    return false;
  }
  switch (what) {
    case 'slow-write':
      return !log.isSuspended && dropped === log.dropped && isCounted;
    case 'ended':
      return !log.isSuspended && dropped === log.dropped && isCounted && log.slowWrites > 0;
    case 'resumed':
      return log.isSuspended && isCounted;
    default:
      // The write that was given up counts as failed once it is over, and may still go on here.
      return log.isSuspended && (isCounted || failed === log.slowWrites - 1);
  }
};

const after = ({ dropped, failed, what }: Said, { isSuspended, slowWrites }: Log): Log => ({
  dropped,
  failed,
  hasEnded: what === 'ended' || what === 'ended-suspended',
  isSuspended: what === 'slow-write' || (isSuspended && what !== 'resumed'),
  slowWrites: slowWrites + (what === 'slow-write' ? 1 : 0),
});

/** A line that says more than the slow writes explain tells of another loss, and is kept. So is all beside them. */
const withoutSlowWrites = (lines: readonly string[]): readonly string[] => {
  let log: Log = { dropped: 0, failed: 0, hasEnded: false, isSuspended: false, slowWrites: 0 };
  return lines.filter((line) => {
    const said = readSaid(line);
    if (said === undefined || !isExplained(said, log)) {
      return true;
    }
    log = after(said, log);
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
