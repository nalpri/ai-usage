/**
 * Keeps a file from being written for a while, as another writer of it would: `bun held-file.ts` with a plan as JSON on
 * standard input. Whoever writes a configuration file of the application first makes a lock beside it, and waits as long
 * as there is one. The lock is taken once, by a process that watches it until somebody else looks at it, and let go
 * once by another one.
 */
import { dlopen, FFIType, ptr } from 'bun:ffi';
import { closeSync, existsSync, linkSync, openSync, readSync, unlinkSync, utimesSync } from 'node:fs';
import { connect } from 'node:net';

type Plan =
  /** Prints whether somebody looked at the lock before time was up. */
  | { readonly take: string; readonly timeoutMs: number }
  /** Until the lock is there, from when on nobody can look at it unseen. */
  | { readonly awaited: string; readonly timeoutMs: number }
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

/** Asks the system itself for everybody who opens the file: the watchers of Node tell of writing only. */
const watchOpenings = (file: string): number => {
  const { symbols } = dlopen('libc.so.6', {
    inotify_add_watch: { args: [FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
    inotify_init1: { args: [FFIType.i32], returns: FFIType.i32 },
  });
  const events = symbols.inotify_init1(WITHOUT_WAITING);
  if (events < 0 || symbols.inotify_add_watch(events, ptr(Buffer.from(`${file}\0`)), IS_OPENED) < 0) {
    throw new Error('The system does not let the lock be watched.');
  }
  return events;
};

/** Whoever finds a lock opens it to see whose it is, and nobody else has a reason to. */
const isWaitedFor = async (events: number, timeoutMs: number): Promise<boolean> => {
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
  // Under another name first: it is watched before anybody can find it. A lock that is there already is not replaced.
  const made = `${plan.take}.made`;
  closeSync(openSync(made, 'wx', OWNER_ONLY));
  // One that is a minute old counts as left behind, by the clock the application is given.
  const now = new Date();
  utimesSync(made, now, now);
  const events = watchOpenings(made);
  linkSync(made, plan.take);
  unlinkSync(made);
  process.stdout.write(JSON.stringify(await isWaitedFor(events, plan.timeoutMs)));
} else if ('awaited' in plan) {
  const deadline = performance.now() + plan.timeoutMs;
  while (!existsSync(plan.awaited)) {
    if (performance.now() > deadline) {
      throw new Error('The lock was never taken.');
    }
    await Bun.sleep(POLL_MS);
  }
} else {
  const deadline = performance.now() + plan.timeoutMs;
  while (performance.now() < deadline && (await isListening(plan.port))) {
    await Bun.sleep(POLL_MS);
  }
  await Bun.sleep(plan.afterMs);
  unlinkSync(plan.letGo);
}
