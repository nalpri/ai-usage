/** Stops the clock of whoever loads it, so that `make-reads.js` gets the same answers each time. Timers still run. */
import { setSystemTime } from 'bun:test';

export const NOW = '2026-10-20T12:00:00.000Z';
setSystemTime(new Date(NOW));
