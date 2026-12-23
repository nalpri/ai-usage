import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { withLease } from './lease';

let root = '';
let leasePath = '';

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'verification-lease-'));
  leasePath = path.join(root, 'work.lock');
});

afterEach(() => rm(root, { force: true, recursive: true }));

describe('a lease', () => {
  test('excludes a second owner while the first lives, and leaves nothing behind', async () => {
    await withLease(leasePath, 'busy', async () => {
      const second = withLease(leasePath, 'busy', async () => 'entered').catch((error: unknown) => error);
      expect(await second).toMatchObject({ code: 'busy' });
    });
    expect(await readdir(root)).toEqual([]);
  });

  test('is taken over from a process that was killed', async () => {
    const script = `import { withLease } from ${JSON.stringify(path.join(import.meta.dir, 'lease.ts'))};
await withLease(${JSON.stringify(leasePath)}, 'busy', async () => { console.log('held'); await Bun.sleep(60_000); });`;
    const holder = Bun.spawn([process.execPath, '-e', script], { stderr: 'inherit', stdout: 'pipe' });
    await holder.stdout.getReader().read();
    holder.kill('SIGKILL');
    await holder.exited;
    expect(await readFile(leasePath, 'utf8')).toStartWith(`${holder.pid} `);
    expect(await withLease(leasePath, 'busy', async () => 'entered')).toBe('entered');
  });

  test('is not held by an unrelated process that reuses the PID', async () => {
    await writeFile(leasePath, `${process.pid} 1`);
    expect(await withLease(leasePath, 'busy', async () => 'entered')).toBe('entered');
  });
});
