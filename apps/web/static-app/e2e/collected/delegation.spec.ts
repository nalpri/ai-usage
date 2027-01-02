import { expect, test } from './browser-test';

test.use({ profile: 'reviews' });

test('a route context that is saved is shown after a reload', async ({ page }) => {
  const workbench = page.locator('main[data-delegation-hydrated="true"] [data-delegation-workbench]');
  const form = page.locator('[data-delegation-form="route-annotations"]');
  const label = form.getByRole('textbox', { name: 'Label' }).first();

  await page.goto('/delegation');
  await expect(workbench).toBeVisible();
  await label.fill('Production route context');
  await form.getByRole('button', { name: 'Save route contexts' }).click();
  await expect(form.getByRole('status')).toContainText('Saved. The configuration is now at revision');

  await page.reload();
  await expect(workbench).toBeVisible();
  await expect(label).toHaveValue('Production route context');
});
