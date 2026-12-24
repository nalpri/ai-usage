import { valueAt } from './action';
import { readWire } from './wire';

/** A line of structured telemetry, as opposed to what a person or a script is told. */
const isTelemetry = (line: string): boolean => valueAt(readWire(line), ['event']) === 'wide-event';

/**
 * The log of the reference gives a write up after one second of the clock on the wall and then writes nothing for a
 * while. That tells how busy the machine was, and it says so in lines for a person.
 */
const IS_SLOW =
  /^\[wide-event:file\] append-timeout Wide-event file append exceeded its deadline; the circuit is open\. dropped=\d+ failed=\d+$/;

/** What it says from then on because of it: that it writes nothing, that it writes again, and what it lost meanwhile. */
const FOLLOWS_FROM_IT = [
  /^\[wide-event:file\] circuit-open Wide-event file delivery is suspended while its circuit is open\. dropped=\d+ failed=\d+$/,
  /^\[wide-event:file\] circuit-closed Wide-event file delivery resumed; the circuit is closed\. dropped=\d+ failed=\d+$/,
  /^\[wide-event\] delivery summary file\(dropped=\d+,failed=\d+,circuit=\S+\) console\(dropped=0,failed=0\)$/,
];

/** Without the consequences of a slow machine. Where the log names no slow write, all it says is kept. */
const withoutSlowLog = (lines: readonly string[]): readonly string[] => {
  const since = lines.findIndex((line) => IS_SLOW.test(line));
  return since === -1
    ? lines
    : lines.filter((line, index) => index < since || ![IS_SLOW, ...FOLLOWS_FROM_IT].some((said) => said.test(line)));
};

export const withoutTelemetry = (text: string): string =>
  withoutSlowLog(text.split('\n').filter((line) => !isTelemetry(line))).join('\n');
