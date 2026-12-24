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
