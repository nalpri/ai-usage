import { describe, expect, test } from 'bun:test';
import { seedOnce } from './work-journal-e2e-fixture.server';

describe('seedOnce', () => {
  test('seeds once for concurrent and later reads', async () => {
    let seeded = 0;
    const home = seedOnce(() => {
      seeded++;
      return Promise.resolve('home');
    });
    expect(await Promise.all([home(), home()])).toEqual(['home', 'home']);
    expect(await home()).toBe('home');
    expect(seeded).toBe(1);
  });

  test('a failed seeding is not kept: the next read seeds again', async () => {
    let attempts = 0;
    const home = seedOnce(() => {
      attempts++;
      if (attempts === 1) {
        return Promise.reject(new Error('The temporary directory is full.'));
      }
      return Promise.resolve('home');
    });
    await expect(home()).rejects.toThrow('The temporary directory is full.');
    expect(await home()).toBe('home');
    expect(attempts).toBe(2);
  });
});
