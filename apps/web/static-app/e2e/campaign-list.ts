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
    let isAtEnd = false;
    while (!isAtEnd) {
      for (const card of element.querySelectorAll<HTMLElement>('[data-campaign-card]')) {
        titles.set(card.dataset.campaignKey, card.querySelector(':scope > span')?.textContent ?? '');
      }
      isAtEnd = element.scrollTop + element.clientHeight >= element.scrollHeight - 1;
      element.scrollBy({ behavior: 'instant', top: element.clientHeight * 0.8 });
      await drawn();
    }
    return [...titles.values()];
  });
