import { describe, expect, test } from 'bun:test';
import { assertOutsideDemo, runOutsideDemo } from './demo-boundary.server';
import { resolveUsageEngineControlClientForServer } from './usage-engine-control-resolver.server';
import { resolveUsageReadModelForServer } from './usage-read-model-resolver.server';

describe('demo server boundary', () => {
  test('does not construct a live handler in demo mode', async () => {
    let handlerConstructions = 0;
    const response = await runOutsideDemo(() => {
      handlerConstructions += 1;
      return new Response('live');
    }, 'demo');

    expect(handlerConstructions).toBe(0);
    expect(response).toBeInstanceOf(Response);
    expect((response as Response).status).toBe(404);
  });

  test('throws the same boundary response before a protected adapter can load', () => {
    try {
      assertOutsideDemo('demo');
      throw new Error('Expected the demo boundary to reject the operation.');
    } catch (error) {
      expect(error).toBeInstanceOf(Response);
      expect((error as Response).status).toBe(404);
    }
  });

  test('does not load the live SQLite reader or engine client in demo mode', async () => {
    let liveControlLoads = 0;
    let liveReaderLoads = 0;
    const control = resolveUsageEngineControlClientForServer('demo', () => {
      liveControlLoads += 1;
      return Promise.reject(new Error('The live engine client loader must remain unreachable.'));
    });
    const reader = resolveUsageReadModelForServer('demo', () => {
      liveReaderLoads += 1;
      return Promise.reject(new Error('The live SQLite reader loader must remain unreachable.'));
    });

    const [controlResult, readerResult] = await Promise.allSettled([control, reader]);
    expect(controlResult.status).toBe('rejected');
    expect(readerResult.status).toBe('rejected');
    if (controlResult.status === 'rejected') {
      expect(controlResult.reason).toBeInstanceOf(Response);
      expect((controlResult.reason as Response).status).toBe(404);
    }
    if (readerResult.status === 'rejected') {
      expect(readerResult.reason).toBeInstanceOf(Response);
      expect((readerResult.reason as Response).status).toBe(404);
    }
    expect({ liveControlLoads, liveReaderLoads }).toEqual({ liveControlLoads: 0, liveReaderLoads: 0 });
  });
});
