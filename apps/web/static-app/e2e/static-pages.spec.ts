import { expect, type Page, test } from '@playwright/test';

const SCRIPTS_BY_HASH = /^script-src 'self'(?: 'sha256-[A-Za-z0-9+/]{43}=')+$/;
const PROVIDER_OF_THE_RAIL = /Codex.*71/;
const IMPORT_OF_A_FILE = /^Import Drop a merge file here/;
const OF_CLAUDE = /[?&]provider=claude\b/;

/** What the browser refused because of the policy, and what the application did not handle. */
const troubles = (page: Page): readonly string[] => {
  const seen: string[] = [];
  page.on('pageerror', (error) => seen.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && message.text().includes('Content Security Policy')) {
      seen.push(message.text());
    }
  });
  return seen;
};

/** A window of one provider, as the page names it for assistive technology. */
const reading = (page: Page, name: string) =>
  page.getByRole('region', { name: 'Current quotas' }).getByRole('button', { name });

/** A part of the shell, on every page, that asks for itself. */
const quotaRail = (page: Page) => page.getByRole('link', { name: PROVIDER_OF_THE_RAIL }).first();

test('the Quotas page opens at its address, under a policy without open scripts', async ({ page }) => {
  const seen = troubles(page);
  const response = await page.goto('/quotas');
  expect(response?.status()).toBe(200);
  const headers = response?.headers() ?? {};
  expect(headers['cache-control']).toBe('no-cache');
  expect(headers['content-encoding']).toBe('br');
  const scripts = headers['content-security-policy']?.split('; ').find((rule) => rule.startsWith('script-src '));
  expect(scripts).toMatch(SCRIPTS_BY_HASH);

  await expect(page).toHaveTitle('Quotas · ai-usage');
  await expect(reading(page, 'Claude Code · Weekly 30% used')).toBeVisible();
  await expect(reading(page, 'Codex · Weekly 71% used')).toBeVisible();
  await expect(reading(page, 'Codex · Weekly 48% used')).toHaveAttribute('aria-pressed', 'true');
  await expect(reading(page, 'Codex · 5 hours 53% used')).toBeVisible();
  await expect(quotaRail(page)).toBeVisible();

  await page.reload();
  await expect(reading(page, 'Codex · Weekly 48% used')).toBeVisible();
  expect(seen).toEqual([]);
});

test('the theme that was chosen is there before the application', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('ai-usage-theme', 'dark'));
  await page.route('**/_app/**', (route) => route.abort());
  await page.goto('/quotas', { waitUntil: 'commit' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('Quotas shows its forecast, its history and its resets', async ({ page }) => {
  await page.goto('/quotas');
  await expect(page.getByRole('heading', { name: 'Weekly quotas' })).toBeVisible();
  await expect(page.getByText('16% left at reset')).toBeVisible();
  await expect(page.getByText('70% left at reset')).toBeVisible();

  await page.getByRole('button', { name: 'History', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Codex · Weekly', exact: true })).toBeVisible();
  await expect(page.getByRole('article').getByText('48% used')).toBeVisible();
  await expect(page.getByText('16% left at reset')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Reset history' })).toContainText('90% → 0%');
  await expect(page.getByText('2 saved resets')).toBeVisible();
});

test('Quotas follows the provider, the machine and the period of its address', async ({ page }) => {
  await page.goto('/quotas');
  await reading(page, 'Claude Code · Weekly').click();
  await expect(page).toHaveURL(OF_CLAUDE);
  await expect(page.getByRole('heading', { name: 'Claude Code Weekly' })).toBeVisible();

  await page.goto('/quotas?machine=machine-two');
  await expect(reading(page, 'Codex · Weekly 71% used')).toBeVisible();
  await expect(reading(page, 'Codex · Weekly 48% used')).toHaveCount(0);
  await expect(reading(page, 'Claude Code · Weekly')).toHaveCount(0);

  await page.goto('/quotas?range=7d');
  const quotas = page.locator('[data-quota-history]');
  await expect(reading(page, 'Codex · Weekly 48% used')).toBeVisible();
  const recent = await quotas.getAttribute('data-quota-window-from');
  await page.getByRole('button', { name: 'All time' }).click();
  await expect(quotas).not.toHaveAttribute('data-quota-window-from', recent ?? '');
  await expect(reading(page, 'Codex · Weekly 48% used')).toBeVisible();
});

const NOT_ANSWERED = [
  ['/delegation', 'This server does not answer delegation.settings yet.'],
  ['/work/sessions', 'This server does not answer delegation.jobs yet.'],
  ['/skills', 'This server does not answer skills.observations yet.'],
] as const;

for (const [address, message] of NOT_ANSWERED) {
  test(`${address} says in its place what the server does not answer`, async ({ page }) => {
    const seen = troubles(page);
    const response = await page.goto(address);
    expect(response?.status()).toBe(200);
    await expect(page.getByRole('main').getByText(message).first()).toBeVisible();
    await expect(quotaRail(page)).toBeVisible();
    expect(seen).toEqual([]);
  });
}

const LEAD_TO_THE_SKILLS = [
  // Pages of earlier versions.
  '/skills/global',
  '/skills/matrix',
  '/skills/projects/one',
  // Skills that are not there.
  '/skills/global/one',
  '/skills/projects/one/two',
];

for (const address of LEAD_TO_THE_SKILLS) {
  test(`${address} leads to the page of the Skills`, async ({ page }) => {
    const seen = troubles(page);
    const response = await page.goto(address);
    expect(response?.status()).toBe(200);
    await expect(page.locator('[data-skills-workspace]')).toBeVisible();
    await expect(page).toHaveURL('/skills');
    expect(seen).toEqual([]);
  });
}

for (const way of ['by its address', 'by a link'] as const) {
  test(`Sync, reached ${way}, takes in no file while no engine runs`, async ({ page }) => {
    const seen = troubles(page);
    if (way === 'by a link') {
      await page.goto('/quotas');
      await page.getByRole('link', { exact: true, name: 'Sync' }).first().click();
    } else {
      await page.goto('/sync');
    }
    await expect(page.getByRole('region', { name: 'Machine fleet' })).toContainText('Current machine');
    await expect(page.getByRole('button', { name: 'Export current machine' })).toBeEnabled();
    for (const name of [IMPORT_OF_A_FILE, 'Import a Cursor usage CSV']) {
      await expect(page.getByRole('button', { name })).toBeDisabled();
    }
    await expect(page.locator('[data-sync-engine-notice]')).toHaveText(
      'The usage engine is disconnected. Imports are disabled while reconnecting; exports and stored fleet reads remain available.',
    );
    expect(seen).toEqual([]);
  });
}

test('the panel of a campaign says in its place what the server does not answer', async ({ page }) => {
  const seen = troubles(page);
  await page.goto('/campaigns/machine-one:codex:parser');
  const panel = page.getByRole('dialog');
  await expect(panel).toContainText('Rebuild the parser');
  await expect(panel).toContainText('This server does not answer session.detail yet.');
  expect(seen).toEqual([]);
});

test('Sources says that no engine runs, and the rest of the application goes on', async ({ page }) => {
  const seen = troubles(page);
  await page.goto('/sources');
  await expect(page.getByRole('main').getByText('The usage engine is unreachable.')).toBeVisible();
  await expect(quotaRail(page)).toBeVisible();
  expect(seen).toEqual([]);
});

test('an address that no page has is not found, in the words of the application', async ({ page }) => {
  const response = await page.goto('/quotas/unknown');
  expect(response?.status()).toBe(404);
  await expect(page.getByRole('main')).toContainText('This page could not be found.');
});

test('an address is read as the application reads it, or refused when it cannot be', async ({ page }) => {
  const encoded = await page.goto('/%71uotas');
  expect(encoded?.status()).toBe(200);
  await expect(reading(page, 'Codex · Weekly 48% used')).toBeVisible();

  const malformed = await page.goto('/sessions/%ff');
  expect(malformed?.status()).toBe(400);
  await expect(page.getByText('This address cannot be read.')).toBeVisible();
});

test('a fragment that cannot be read does not stop the application', async ({ page }) => {
  const seen = troubles(page);
  await page.goto('/quotas?provider=claude#%ff');
  await expect(page.getByRole('heading', { name: 'Claude Code Weekly' })).toBeVisible();
  await expect(page).toHaveURL('/quotas?provider=claude');
  await page.evaluate(() => document.body.setAttribute('data-first-document', ''));
  await page.getByRole('link', { name: 'Sources', exact: true }).first().click();
  await expect(page.getByRole('heading', { name: 'Sources', exact: true })).toBeVisible();
  await expect(page.locator('body[data-first-document]')).toHaveCount(1);
  expect(seen).toEqual([]);
});

test('a page leaves its closing slash and keeps its selection', async ({ page }) => {
  const response = await page.goto('/quotas/?provider=claude');
  expect(response?.request().redirectedFrom()).not.toBeNull();
  await expect(page).toHaveURL('/quotas?provider=claude');
  await expect(page.getByRole('heading', { name: 'Claude Code Weekly' })).toBeVisible();
});
