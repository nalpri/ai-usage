import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { withLease } from './lease';

const enter = (resource: string): Promise<unknown> =>
  withLease(resource, 'busy', () => Promise.resolve('entered')).catch((error: unknown) => error);

describe('a lease', () => {
  test('excludes a second holder of the same resource only, until it ends', async () => {
    const resource = randomUUID();
    await withLease(resource, 'busy', async () => {
      expect(await enter(resource)).toMatchObject({ code: 'busy' });
      expect(await enter(`${resource}-other`)).toBe('entered');
    });
    expect(await enter(resource)).toBe('entered');
  });

  test('is free again when its work fails', async () => {
    const resource = randomUUID();
    const failing = withLease(resource, 'busy', () => Promise.reject(new Error('boom')));
    expect(await failing.catch((error: unknown) => error)).toMatchObject({ message: 'boom' });
    expect(await enter(resource)).toBe('entered');
  });

  test('is held against another process, and free once that process is killed', async () => {
    const resource = randomUUID();
    const script = `import { withLease } from ${JSON.stringify(path.join(import.meta.dir, 'lease.ts'))};
await withLease(${JSON.stringify(resource)}, 'busy', async () => { console.log('held'); await Bun.sleep(60_000); });`;
    const holder = Bun.spawn([process.execPath, '-e', script], { stderr: 'inherit', stdout: 'pipe' });
    await holder.stdout.getReader().read();
    expect(await enter(resource)).toMatchObject({ code: 'busy' });
    holder.kill('SIGKILL');
    await holder.exited;
    expect(await enter(resource)).toBe('entered');
  });
});
