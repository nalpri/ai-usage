import { expect } from '@playwright/test';
import { test } from './machine-test';
import { answersReader } from './quiet-page';

const ANOTHER_VERSION = /incompatible|newer version of ai-usage/i;
const RETRY = /^Retry/;

/** The pages that ask the server for something before they are shown. */
for (const address of ['/', '/campaigns', '/observatory', '/sync']) {
  test(`${address} tells a refusal of the server as one`, async ({ machine, page }) => {
    await machine.createStore();
    machine.upgradeStore();
    await page.goto(address);
    await answersReader(page);
    const main = page.getByRole('main');
    await expect(main.getByRole('button', { name: RETRY }).first()).toBeVisible();
    await expect(main).not.toContainText('failed in the browser');
    await expect(main).toContainText(ANOTHER_VERSION);
  });
}
