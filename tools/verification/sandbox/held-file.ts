/**
 * Keeps a file from being written for a while, as another writer of it would: `bun held-file.ts` with a plan as JSON on
 * standard input. Whoever writes a configuration file of the application first makes a lock beside it, and waits as long
 * as there is one. The lock is taken once, watched until somebody waits for it, and let go once, each by a process of
 * its own.
 */
import { dlopen, FFIType, ptr } from 'bun:ffi';
import { closeSync, openSync, readSync, unlinkSync, utimesSync } from 'node:fs';
import { connect } from 'node:net';

type Plan =
  | { readonly take: string }
  /** Prints whether somebody looked at the lock before time was up. */
  | { readonly timeoutMs: number; readonly watch: string }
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

/** `IN_NONBLOCK` and `IN_OPEN` of `<sys/inotify.h>`. */
const WITHOUT_WAITING = 0o4000;
const IS_OPENED = 0x20;
/** Larger than one event of a file that is watched by its own name. */
const EVENT_BYTES = 512;

/**
 * Whether somebody opened the lock. Whoever finds one opens it to see whose it is, every time it looks again, and nobody
 * else has a reason to. The watchers of Node tell of writing only, so the system is asked itself.
 */
const isWaitedFor = async (lock: string, timeoutMs: number): Promise<boolean> => {
  const { symbols } = dlopen('libc.so.6', {
    inotify_add_watch: { args: [FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
    inotify_init1: { args: [FFIType.i32], returns: FFIType.i32 },
  });
  const events = symbols.inotify_init1(WITHOUT_WAITING);
  if (events < 0 || symbols.inotify_add_watch(events, ptr(Buffer.from(`${lock}\0`)), IS_OPENED) < 0) {
    throw new Error('The system does not let the lock be watched.');
  }
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    try {
      return readSync(events, Buffer.alloc(EVENT_BYTES)) > 0;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EAGAIN') {
        throw error;
      }
    }
    await Bun.sleep(POLL_MS);
  }
  return false;
};

const plan = JSON.parse(await Bun.stdin.text()) as Plan;
if ('take' in plan) {
  closeSync(openSync(plan.take, 'wx', OWNER_ONLY));
  // One that is a minute old counts as left behind, by the clock the application is given.
  const now = new Date();
  utimesSync(plan.take, now, now);
} else if ('watch' in plan) {
  process.stdout.write(JSON.stringify(await isWaitedFor(plan.watch, plan.timeoutMs)));
} else {
  const deadline = performance.now() + plan.timeoutMs;
  while (performance.now() < deadline && (await isListening(plan.port))) {
    await Bun.sleep(POLL_MS);
  }
  await Bun.sleep(plan.afterMs);
  unlinkSync(plan.letGo);
}
