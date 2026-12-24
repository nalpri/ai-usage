/**
 * Keeps a file from being written for a while, as another writer of it would: `bun held-file.ts` with a plan as JSON on
 * standard input. Whoever writes a configuration file of the application first makes a lock beside it, and waits as long
 * as there is one. The lock is taken once and let go once, each by a process of its own.
 */
import { closeSync, openSync, unlinkSync, utimesSync } from 'node:fs';
import { connect } from 'node:net';

type Plan =
  | { readonly take: string }
  /** Once nobody listens at the port any more, or time is up, and then a moment later. */
  | { readonly afterMs: number; readonly letGo: string; readonly port: number; readonly timeoutMs: number };

const POLL_MS = 5;
const OWNER_ONLY = 0o600;

const isListening = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('error', () => resolve(false));
  });

const plan = JSON.parse(await Bun.stdin.text()) as Plan;
if ('take' in plan) {
  closeSync(openSync(plan.take, 'wx', OWNER_ONLY));
  // One that is a minute old counts as left behind, by the clock the application is given.
  const now = new Date();
  utimesSync(plan.take, now, now);
} else {
  const deadline = performance.now() + plan.timeoutMs;
  while (performance.now() < deadline && (await isListening(plan.port))) {
    await Bun.sleep(POLL_MS);
  }
  await Bun.sleep(plan.afterMs);
  unlinkSync(plan.letGo);
}
