import { readFileSync } from 'node:fs';

/**
 * Preloaded into every Bun process of a sandbox (`--preload`): wall-clock time is what the scenario declares.
 * `frozen` holds the instant; `advancing` starts there when the step starts and follows the time since boot, which
 * every process of the step reads alike and no change of the host's wall clock reaches. Timers and
 * `performance.now()` stay real: only dates are synthetic.
 */
export const CLOCK_VARIABLE = 'AI_USAGE_VERIFICATION_CLOCK';

const CLOCK_SPEC = /^(?:(frozen):(\d{1,15})|advancing:(\d{1,15}):(\d{1,15}))$/;
const WHITESPACE = /\s/;

/** Milliseconds since the host started, to the hundredth of a second the kernel gives. */
export const uptimeMs = (): number =>
  Math.round(Number(readFileSync('/proc/uptime', 'utf8').split(WHITESPACE)[0]) * 1000);

const installClock = (spec: string): void => {
  const match = CLOCK_SPEC.exec(spec);
  if (match === null) {
    throw new Error(`${CLOCK_VARIABLE} must be frozen:<ms> or advancing:<ms>:<uptime ms>.`);
  }
  const [, frozen, frozenAt, advancingFrom, originUptime] = match;
  const RealDate = Date;
  const elapsedAtStart = uptimeMs() - Number(originUptime);
  const startedAt = performance.now();
  const now = (): number =>
    frozen === undefined
      ? Number(advancingFrom) + Math.trunc(elapsedAtStart + performance.now() - startedAt)
      : Number(frozenAt);
  globalThis.Date = new Proxy(RealDate, {
    apply: () => new RealDate(now()).toString(),
    construct: (target, inputs, newTarget) =>
      Reflect.construct(target, inputs.length === 0 ? [now()] : inputs, newTarget),
    get: (target, property, receiver) => (property === 'now' ? now : Reflect.get(target, property, receiver)),
  });
};

const requestedClock = process.env[CLOCK_VARIABLE];
if (requestedClock !== undefined) {
  installClock(requestedClock);
}
