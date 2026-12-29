/** Only the wall clock is frozen. The verification sandbox's advancing clock needs Linux uptime. */
import { setSystemTime } from 'bun:test';

setSystemTime(Number(process.env.AI_USAGE_VERIFICATION_CLOCK.split(':')[1]));

// Exercise the real control client and server handler without a listening socket.
if (process.env.CLI_ENGINE_FIXTURE) {
  const { install } = await import('./work-engine.js');
  await install();
}
