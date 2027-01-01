import { expect, type Locator, type Page } from '@playwright/test';
import { ENGINES, type Machine } from './machine';
import { test as machineTest, quietMachineTest as test } from './machine-test';
import { answersReader } from './quiet-page';
import { LOST, sessionIn, settingsFor, storeAllowance, storeLostReview } from './review-commands-fixture';
import { DELEGATED, storeReviews } from './review-fixture';

/** What a person has the engine do from the pages about reviews and delegations, with the keyboard. */

/** Longer than an engine that has just started needs before it takes a command. */
const SOON_ENOUGH = { timeout: 60_000 };
const STARTED = /^Review attempt [0-9a-f]{8} started /u;
const RECORDED = /^Recorded as accepted by you /u;
const CHANGED = /The configuration changed elsewhere \(revision [0-9a-f]{16}\)/u;
const REFUSED = /^Refused: /u;
const ELSEWHERE = '/fixture/atlas';

test.setTimeout(180_000);
machineTest.setTimeout(180_000);

const press = async (page: Page, control: Locator): Promise<void> => {
  // A control that waits for an answer takes no key, and says nothing of it.
  await expect(control).toBeEnabled();
  await control.focus();
  await page.keyboard.press('Enter');
};
const button = (within: Locator, name: string): Locator => within.getByRole('button', { exact: true, name });
const status = (within: Locator, words: RegExp | string): Locator =>
  within.getByRole('status').filter({ hasText: words });

/** The machine has this Session, and these settings, before its engine starts. */
const prepare = async (machine: Machine, checkoutPath: string): Promise<void> => {
  await machine.configure(settingsFor(checkoutPath, 'The atlas'));
  await machine.collect(sessionIn(checkoutPath));
};

/** Goes with an arrow from the section that is open to the one beside it. */
const turnTo = async (page: Page, arrow: 'ArrowLeft' | 'ArrowRight', name: string): Promise<void> => {
  const sections = page.getByRole('tablist', { name: 'Delegation sections' });
  await sections.getByRole('tab', { selected: true }).focus();
  await page.keyboard.press(arrow);
  await expect(sections.getByRole('tab', { name, selected: true })).toBeFocused();
};

/** The Session beside the list. */
const openSession = async (page: Page): Promise<Locator> => {
  await page.goto('/work/sessions');
  await answersReader(page);
  await press(page, page.locator('[data-work-root]').filter({ hasText: 'Rebuild the parser' }));
  const detail = page.getByRole('complementary', { name: 'Selected root' });
  await expect(detail.getByRole('heading', { level: 3, name: 'Review this work' })).toBeVisible();
  return detail;
};

for (const kind of ENGINES) {
  test.describe(`beside the ${kind} engine`, () => {
    test('the engine qualifies an account, has it review a Session, and stops the review', async ({
      machine,
      page,
    }) => {
      const checkoutPath = await machine.checkout();
      await prepare(machine, checkoutPath);
      await machine.store(storeAllowance);
      await machine.codexReviews();
      await machine.startEngine(kind);
      const detail = await openSession(page);

      await press(page, button(detail, 'Qualify now with the engine'));
      await expect(detail.locator('[data-work-qualification="real"]')).toBeVisible(SOON_ENOUGH);
      await expect(detail.locator('[data-work-launch="open"]')).toContainText(checkoutPath);
      await press(page, button(detail, 'Start read-only review (Codex)'));
      await expect(status(detail, STARTED)).toBeVisible(SOON_ENOUGH);
      const review = detail.locator('[data-work-attempt]');
      await expect(review).toHaveCount(1);
      await expect(review).toHaveAttribute('data-work-attempt-state', 'running', SOON_ENOUGH);

      await press(page, button(review, 'Request stop (Codex)'));
      await expect(status(review, 'Stop requested; waiting for native confirmation.')).toBeVisible();
      await expect(review).toHaveAttribute('data-work-attempt-state', 'failed', SOON_ENOUGH);
      await expect(review).toContainText('Codex confirmed this turn interrupted');
    });

    test('a review that no engine holds is declared ended', async ({ machine, page }) => {
      await prepare(machine, ELSEWHERE);
      await machine.store(storeLostReview);
      await machine.startEngine(kind);
      const review = (await openSession(page)).locator(`[data-work-attempt="${LOST}"]`);
      await press(page, button(review, 'Declare the review ended'));
      await expect(review.locator('[data-work-attempt-reservation="released"]')).toBeVisible(SOON_ENOUGH);
      await expect(button(review, 'Declare the review ended')).toHaveCount(0);
    });

    test('a delegation has the verdict of the person at the machine', async ({ machine, page }) => {
      await prepare(machine, ELSEWHERE);
      await machine.store(storeReviews);
      await machine.startEngine(kind);
      await page.goto('/work/sessions');
      await answersReader(page);
      const delegation = page.locator(`[data-work-delegation="${DELEGATED.finished}"]`);
      await expect(delegation).toContainText('Accepted: rejected (recorded ');
      await delegation.getByLabel('Note (optional)').fill('The finding is right.');
      await press(page, button(delegation, 'Accept'));
      await expect(status(delegation, RECORDED)).toBeVisible(SOON_ENOUGH);
      await expect(delegation).toContainText('Accepted: accepted (recorded ');
      await delegation.locator('summary').press('Enter');
      await expect(delegation).toContainText('The finding is right.');
    });

    // The browser writes to its console that the second save was refused.
    machineTest('a setting is tried, saved, and never written over a later one', async ({ machine, page }) => {
      await prepare(machine, ELSEWHERE);
      await machine.startEngine(kind);
      await page.goto('/delegation');
      await answersReader(page);
      await turnTo(page, 'ArrowRight', 'Rules');
      const simulator = page.locator('[data-delegation-form="simulator"]');
      await simulator.getByRole('textbox', { exact: true, name: 'Checkout path' }).fill(ELSEWHERE);
      await page.keyboard.press('Enter');
      await expect(status(simulator, REFUSED)).toBeVisible(SOON_ENOUGH);

      await turnTo(page, 'ArrowLeft', 'Routes and accounts');
      const targets = page.locator('[data-delegation-form="review-targets"]');
      const label = targets.getByRole('textbox', { exact: true, name: 'Label' });
      await label.fill('The parser');
      await page.keyboard.press('Enter');
      await expect(status(targets, 'Saved. The configuration is now at revision ')).toBeVisible(SOON_ENOUGH);
      expect(await machine.settings()).toMatchObject(settingsFor(ELSEWHERE, 'The parser'));

      const theirs = settingsFor(ELSEWHERE, 'Theirs');
      await machine.configure(theirs);
      await label.fill('Mine');
      await page.keyboard.press('Enter');
      const conflict = targets.locator('[data-delegation-conflict]');
      await expect(conflict.getByRole('alert')).toContainText(CHANGED);
      await expect(label).toHaveValue('Mine');
      expect(await machine.settings()).toEqual(theirs);
      await press(page, button(conflict, 'Discard my edits and load the latest'));
      await expect(label).toHaveValue('Theirs');
    });
  });
}
