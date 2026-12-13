import { expect, openHydratedReport, reportViewsFor, test, waitForFocusedReportSettled } from './browser-test';

const OPEN_BUILD_REPORT_UI_PATTERN = /^Open details for Build report UI\./;
const COMPETING_MEMBER_PATTERN = /Review analytics model/;

test('uses one token magnitude and accessible drawer explanations', async ({ page }) => {
  await openHydratedReport(page, '/?origin=%5B%5D');
  const topSessionTrigger = page.getByRole('button', { name: OPEN_BUILD_REPORT_UI_PATTERN });
  await topSessionTrigger.click();

  const drawer = page.getByRole('dialog', { name: 'Session details' });
  // The Overview row is the campaign aggregate (203,500 + 76,600 + 120,800 tokens),
  // and the drawer states which scope its values cover.
  await expect(drawer.locator('[data-session-drawer-scope="campaign"]')).toHaveCount(1);
  const totalTokens = drawer.locator('[data-detail-item="Total tokens"]');
  await expect(totalTokens).toContainText('401k');
  await expect(totalTokens).not.toContainText('400,900');

  // Subscription value is a Cursor-only field; this campaign is Codex, so the Summary tab must not
  // list it, and the hint geometry is read from the API value item, which every row carries.
  await drawer.getByRole('tab', { name: 'Summary' }).click();
  await expect(drawer.locator('[data-detail-item="Started"]')).toBeVisible();
  await expect(drawer.locator('[data-detail-item="Subscription value"]')).toHaveCount(0);
  // The competing action below is a campaign member button, which the Members tab renders.
  await drawer.getByRole('tab', { name: 'Members · 3' }).click();
  await expect(drawer.getByRole('button', { name: COMPETING_MEMBER_PATTERN })).toBeVisible();
  const subValueHelp = drawer.getByRole('button', {
    name: 'About API value',
  });
  await expect(subValueHelp).toHaveAttribute('aria-haspopup', 'dialog');
  const hintGeometry = await subValueHelp.evaluate((button) => {
    const glyph = button.querySelector('[data-detail-hint-glyph]');
    const row = button.parentElement;
    if (!(glyph instanceof HTMLElement && row instanceof HTMLElement)) {
      throw new Error('Expected the hint glyph inside its label row');
    }
    const style = getComputedStyle(button);
    // Painted alpha rather than the serialized colour: Panda 2 resolves the transparent token to
    // oklch(0 0 0 / 0), Panda 1 to rgba(0, 0, 0, 0); both leave the hint without a fill.
    const swatch = document.createElement('canvas').getContext('2d');
    if (!swatch) {
      throw new Error('Expected a 2D canvas context to resolve the hint background');
    }
    swatch.fillStyle = style.backgroundColor;
    swatch.fillRect(0, 0, 1, 1);
    return {
      backgroundAlpha: swatch.getImageData(0, 0, 1, 1).data[3],
      borderWidth: style.borderTopWidth,
      glyphWidth: Math.round(glyph.getBoundingClientRect().width),
      hitHeight: Math.round(button.getBoundingClientRect().height),
      hitWidth: Math.round(button.getBoundingClientRect().width),
      rowHeight: Math.round(row.getBoundingClientRect().height),
    };
  });
  expect(hintGeometry.hitWidth).toBeGreaterThanOrEqual(44);
  expect(hintGeometry.hitHeight).toBeGreaterThanOrEqual(44);
  expect(hintGeometry.borderWidth).toBe('0px');
  expect(hintGeometry.backgroundAlpha).toBe(0);
  expect(hintGeometry.glyphWidth).toBeLessThanOrEqual(16);
  expect(hintGeometry.rowHeight).toBeLessThanOrEqual(24);
  await subValueHelp.click();
  await expect(page.getByText('Estimated API-equivalent value at standard prices')).toBeVisible();
  await subValueHelp.click();

  const taskOpenHelp = drawer.getByRole('button', {
    name: 'About Root task-open time',
  });
  await expect(taskOpenHelp).toHaveAttribute('aria-haspopup', 'dialog');
  await taskOpenHelp.focus();
  await taskOpenHelp.press('Enter');
  const taskOpenExplanation = page.getByText(
    'Sum of recorded Codex task-open spans. This includes time waiting for tools and subagents; it is not model runtime.',
  );
  await expect(taskOpenExplanation).toBeVisible();

  // The duration hint is still open when the close starts, so closing must wait for its exit.
  await expect(taskOpenExplanation).toBeVisible();
  await drawer.getByRole('button', { name: 'Close session details' }).evaluate(async (button) => {
    if (!(button instanceof HTMLButtonElement)) {
      throw new Error('Expected the Drawer close control to be a button');
    }
    const detailSlot = document.querySelector<HTMLElement>('[data-session-detail-slot]');
    const selectedRowBeforeClose = detailSlot?.dataset.selectedRowId;
    const competingSession = [...document.querySelectorAll<HTMLButtonElement>('button')].find((candidate) =>
      candidate.textContent?.includes('Review analytics model'),
    );
    if (!(detailSlot && selectedRowBeforeClose && competingSession)) {
      throw new Error('Expected a selected session and a competing Overview session action');
    }
    button.click();
    window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'j' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
    competingSession.click();
    await Promise.resolve();
    if (detailSlot.dataset.selectedRowId !== selectedRowBeforeClose) {
      throw new Error('Session selection changed while the Drawer was closing');
    }
    button.click();
  });
  await expect(drawer).not.toBeVisible();
  await expect(taskOpenExplanation).not.toBeVisible();
  await expect(topSessionTrigger).toBeFocused();
  await page.locator('[data-dashboard-filter-stack] .period summary').click();
  await page
    .getByRole('region', { name: 'Report period' })
    .getByRole('button', { exact: true, name: 'All time' })
    .click();
  await waitForFocusedReportSettled(page);
  await reportViewsFor(page).getByRole('link', { exact: true, name: 'Sessions' }).click();
  await waitForFocusedReportSettled(page);
  const partialSessionRow = page.locator('tbody tr').filter({ hasText: 'Explore report sketch' });
  await partialSessionRow.locator('td').first().click();
  // Partial coverage is a Summary detail; the tab choice survives moving to the neighbour row.
  await drawer.getByRole('tab', { name: 'Summary' }).click();

  const partialHelp = drawer.getByRole('button', { name: 'About Partial' });
  await expect(partialHelp).toHaveAttribute('aria-haspopup', 'dialog');
  await partialHelp.click();
  const partialExplanation = page.getByText(
    'This row may be missing part of the session data for counters and aggregate metrics.',
  );
  await expect(partialExplanation).toBeVisible();

  // Reopening from Sessions after Overview switches from local rows to a served neighbor query.
  await expect(drawer.getByRole('button', { name: 'Previous session (k)' })).toBeEnabled();
  await drawer.getByRole('button', { name: 'Previous session (k)' }).click();
  await expect(drawer.getByText('Inspect OpenCode root', { exact: true }).first()).toBeVisible();
  await expect(partialHelp).toHaveCount(0);
  await drawer.getByRole('button', { name: 'Close session details' }).evaluate((button) => {
    if (!(button instanceof HTMLButtonElement)) {
      throw new Error('Expected the Drawer close control to be a button');
    }
    button.click();
    button.click();
  });
  await expect(drawer).not.toBeVisible();
  await expect(partialExplanation).not.toBeVisible();
  await expect(partialSessionRow).toBeFocused();
});
