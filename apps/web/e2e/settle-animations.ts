import type { Page } from '@playwright/test';

const SETTLE_PASSES = 8;

/**
 * Ambient drift and indeterminate progress never settle; await only finite transitions.
 * A cancelled animation or transition (an interrupted colour change, an unmounted node) rejects
 * its `finished` promise with AbortError and no longer runs, so it counts as settled. An
 * interrupted transition can be replaced by a new one on the same element, hence the bounded
 * passes: each pass waits for whatever is still running until nothing is. Animations still
 * running after the last pass fail the call, so a restart loop surfaces instead of a flake.
 */
export const settleAnimations = async (page: Page): Promise<void> => {
  const unsettled = await page.evaluate(async (passes) => {
    const runningFinite = () =>
      document
        .getAnimations()
        .filter(
          (animation) =>
            animation.effect?.getTiming().iterations !== Number.POSITIVE_INFINITY &&
            (animation.playState === 'running' || animation.pending),
        );
    for (let pass = 0; pass < passes; pass += 1) {
      const running = runningFinite();
      if (running.length === 0) {
        return [];
      }
      await Promise.all(running.map((animation) => animation.finished.catch(() => undefined)));
    }
    return runningFinite().map((animation) => {
      const target = animation.effect instanceof KeyframeEffect ? animation.effect.target : null;
      return `${animation.constructor.name} on ${target?.nodeName ?? 'no target'}`;
    });
  }, SETTLE_PASSES);
  if (unsettled.length > 0) {
    throw new Error(`Animations still running after ${SETTLE_PASSES} passes: ${unsettled.join(', ')}`);
  }
};
