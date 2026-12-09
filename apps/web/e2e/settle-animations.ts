import type { Page } from '@playwright/test';

/**
 * Ambient drift and indeterminate progress never settle; await only finite transitions.
 * A cancelled animation or transition (an interrupted colour change, an unmounted node) rejects
 * its `finished` promise with AbortError and no longer runs, so it counts as settled. An
 * interrupted transition can be replaced by a new one on the same element, hence the bounded
 * passes: each pass waits for whatever is still running until nothing is.
 */
export const settleAnimations = async (page: Page): Promise<void> => {
  await page.evaluate(async () => {
    for (let pass = 0; pass < 8; pass += 1) {
      const running = document
        .getAnimations()
        .filter(
          (animation) =>
            animation.effect?.getTiming().iterations !== Number.POSITIVE_INFINITY &&
            (animation.playState === 'running' || animation.pending),
        );
      if (running.length === 0) {
        return;
      }
      await Promise.all(running.map((animation) => animation.finished.catch(() => undefined)));
    }
  });
};
