import { expect, type Locator, type Page } from '@playwright/test';

export const cards = (page: Page) => page.locator('[data-campaign-card]');

/** Every card that is in the page, by its title and in its order. */
export const showsTitles = (page: Page, titles: readonly string[]) =>
  expect(cards(page).locator('> span:first-child')).toHaveText([...titles]);

/** The titles of the whole list in their order, read on the way from its start to its end. */
export const titlesFromStartToEnd = (list: Locator): Promise<string[]> =>
  list.evaluate(async (element) => {
    const titles = new Map<string | undefined, string>();
    const drawn = () =>
      new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      });
    element.scrollTo({ behavior: 'instant', top: 0 });
    await drawn();
    let isWhole = false;
    while (!isWhole) {
      const known = titles.size;
      const drawnCards = [...element.querySelectorAll<HTMLElement>('[data-campaign-card]')];
      for (const card of drawnCards) {
        titles.set(card.dataset.campaignKey, card.querySelector(':scope > span')?.textContent ?? '');
      }
      isWhole = titles.size === known && element.scrollTop + element.clientHeight >= element.scrollHeight - 1;
      // The last card that is drawn comes first in the next step, however few there are, so none is left out.
      const step = (drawnCards.at(-1)?.getBoundingClientRect().top ?? 0) - element.getBoundingClientRect().top;
      element.scrollBy({ behavior: 'instant', top: Math.max(0, step) });
      await drawn();
    }
    return [...titles.values()];
  });

/** With the wheel, as a reader does it: a list asks for a little more after each gesture, and never by itself. */
export const wheelUntilLoaded = async (page: Page, list: Locator, count: number): Promise<void> => {
  await list.hover();
  await expect(async () => {
    await page.mouse.wheel(0, 1_000_000);
    await expect
      .poll(async () => Number(await list.getAttribute('data-loaded-rows')), { timeout: 100 })
      .toBeGreaterThanOrEqual(count);
  }).toPass({ intervals: [0], timeout: 150_000 });
};

/** What a reload restores at most: the first page of 40, and 32 after it. */
export const FAR = 1320;

/** Reads the list to exactly there, so that a restoration has no page to spare. */
export const readFar = async (page: Page, list: Locator): Promise<void> => {
  // What a gesture asked for can still be on its way, so a number counts when it is the same a moment later.
  const loaded = async (): Promise<number> => {
    let last = -1;
    await expect
      .poll(
        async () => {
          const before = last;
          last = Number(await list.getAttribute('data-loaded-rows'));
          return last === before;
        },
        { intervals: [300] },
      )
      .toBe(true);
    return last;
  };
  await wheelUntilLoaded(page, list, FAR - 200);
  // One gesture asks for one page when nothing else is on its way.
  while ((await loaded()) < FAR) {
    await page.mouse.wheel(0, 1_000_000);
  }
  await expect(list).toHaveAttribute('data-loaded-rows', String(FAR));
};
