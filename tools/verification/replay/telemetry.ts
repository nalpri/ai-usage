import { valueAt } from './action';
import { readWire } from './wire';

/** A line of structured telemetry, as opposed to what a person or a script is told. */
const isTelemetry = (line: string): boolean => valueAt(readWire(line), ['event']) === 'wide-event';

export const withoutTelemetry = (text: string): string =>
  text
    .split('\n')
    .filter((line) => !isTelemetry(line))
    .join('\n');
