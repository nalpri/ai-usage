/**
 * Preloaded into every Bun process of a sandbox (`--preload`): wall-clock time starts at the instant the
 * scenario declares. `frozen` holds it; `advancing` follows the monotonic clock, so a jump of the host's wall
 * clock never reaches the fixture. Timers and `performance.now()` stay real: only dates are synthetic.
 */
export const CLOCK_VARIABLE = 'AI_USAGE_VERIFICATION_CLOCK';

const CLOCK_SPEC = /^(advancing|frozen):(\d{1,15})$/;

const installClock = (spec: string): void => {
  const [, mode, epochText] = CLOCK_SPEC.exec(spec) ?? [];
  if (mode === undefined || epochText === undefined) {
    throw new Error(`${CLOCK_VARIABLE} must be advancing:<ms> or frozen:<ms>.`);
  }
  const epochMs = Number(epochText);
  const RealDate = Date;
  const startedAt = performance.now();
  const now = (): number => (mode === 'frozen' ? epochMs : epochMs + Math.trunc(performance.now() - startedAt));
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
