/**
 * Work of a known size, to see that the instruments see it: `bun known-work.ts` with the amounts as JSON on standard
 * input. Everything it takes it takes at once, and holds until it ends.
 */
import { closeSync, fsyncSync, openSync, readSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const MEBIBYTE = 1024 * 1024;
const HOLD_MS = 200;

interface Amounts {
  readonly allocatedMegabytes: number;
  readonly child?: readonly string[];
  readonly spinMs: number;
  readonly writtenMegabytes: number;
}

const { allocatedMegabytes, child, spinMs, writtenMegabytes } = JSON.parse(await Bun.stdin.text()) as Amounts;
const held = new Uint8Array(allocatedMegabytes * MEBIBYTE).fill(1);
if (writtenMegabytes > 0) {
  const file = path.join(tmpdir(), 'known-work');
  const descriptor = openSync(file, 'w+', 0o600);
  const chunk = new Uint8Array(MEBIBYTE).fill(1);
  for (let written = 0; written < writtenMegabytes; written += 1) {
    writeSync(descriptor, chunk);
  }
  fsyncSync(descriptor);
  for (let read = 0; read < writtenMegabytes; read += 1) {
    readSync(descriptor, chunk, 0, MEBIBYTE, read * MEBIBYTE);
  }
  closeSync(descriptor);
}
const spinUntil = performance.now() + spinMs;
while (performance.now() < spinUntil) {
  // Nothing but processor time.
}
if (child !== undefined) {
  await Bun.spawn([...child], { stdio: ['ignore', 'ignore', 'inherit'] }).exited;
}
await Bun.sleep(HOLD_MS);
process.exitCode = held[0] === 1 || allocatedMegabytes === 0 ? 0 : 1;
