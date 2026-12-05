import { readFile } from 'node:fs/promises';
import { createUsageMergeBundle, serializeUsageMergeBundle } from '@ai-usage/report-core/merge-bundle';
import type { Page } from '@playwright/test';
import { expect, openHydratedSkills, test } from './browser-test';

/**
 * The Manage surfaces on the production path: the supervised engine and the disposable HOME that
 * `production-server.ts` seeds for the default profile, with no fixture service in between. Each test
 * asserts a fact that crossed the real server: a SKILL.md written to the disposable shared source, a
 * route context written to the configuration, and a merge bundle imported into the store.
 *
 * Run it with: `AI_USAGE_WORK_ATTEMPT_E2E=1 AI_USAGE_PRODUCTION_HOME_RECORD=<file> bun --bun playwright
 * test --config playwright.production.config.ts e2e/manage-production.spec.ts`. The work-attempt
 * fixture declares the route the Delegation test edits; the record names the seeded skill and its file.
 */
const HOME_RECORD_ENV = 'AI_USAGE_PRODUCTION_HOME_RECORD';
const PEER_MACHINE = { id: 'production-peer-machine', label: 'Production peer machine' };

test.describe.configure({ mode: 'serial' });

const fixtureRecord = async (): Promise<{ managedSkillMarkdownPath: string; managedSkillName: string }> => {
  const recordPath = process.env[HOME_RECORD_ENV];
  if (!recordPath) {
    throw new Error(`manage-production.spec.ts needs ${HOME_RECORD_ENV} to name the production fixture record`);
  }
  return JSON.parse(await readFile(recordPath, 'utf8')) as {
    managedSkillMarkdownPath: string;
    managedSkillName: string;
  };
};

const waitForDelegation = async (page: Page): Promise<void> => {
  await expect(page.locator('main[data-delegation-hydrated="true"]')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-delegation-workbench]')).toBeVisible();
};

test('a managed SKILL.md saved through the real server is on disk and shown after a reload', async ({ page }) => {
  const { managedSkillMarkdownPath, managedSkillName } = await fixtureRecord();
  const editorIn = (target: Page) =>
    target
      .getByRole('dialog', { name: `${managedSkillName} detail` })
      .getByRole('textbox', { name: `${managedSkillName} SKILL.md` });
  const edited = `# ${managedSkillName}\n\nSaved through the production server.\n`;

  await openHydratedSkills(page, `/skills/global/${managedSkillName}`);
  await expect(editorIn(page)).toHaveValue(`# ${managedSkillName}\n\nProduction fixture.\n`);
  await editorIn(page).fill(edited);
  const drawer = page.getByRole('dialog', { name: `${managedSkillName} detail` });
  await drawer.getByRole('button', { exact: true, name: 'Save' }).click();
  await expect(drawer.getByText('Saved', { exact: true })).toBeVisible();

  expect(await readFile(managedSkillMarkdownPath, 'utf8')).toBe(edited);
  await openHydratedSkills(page, `/skills/global/${managedSkillName}`);
  await expect(editorIn(page)).toHaveValue(edited);
});

test('a route context saved through the real server is shown after a reload', async ({ page }) => {
  if (process.env.AI_USAGE_WORK_ATTEMPT_E2E !== '1') {
    throw new Error(
      'manage-production.spec.ts needs AI_USAGE_WORK_ATTEMPT_E2E=1: its fixture declares the route this test edits',
    );
  }
  const labelIn = (target: Page) =>
    target.locator('[data-delegation-form="route-annotations"]').getByRole('textbox', { name: 'Label' }).first();

  await page.goto('/delegation');
  await waitForDelegation(page);
  await labelIn(page).fill('Production route context');
  const form = page.locator('[data-delegation-form="route-annotations"]');
  await form.getByRole('button', { name: 'Save route contexts' }).click();
  await expect(form.getByRole('status')).toContainText('Saved. The configuration is now at revision');

  await page.reload();
  await waitForDelegation(page);
  await expect(labelIn(page)).toHaveValue('Production route context');
});

test('a merge bundle from a second machine is previewed, confirmed and then listed in the fleet', async ({ page }) => {
  const bundle = createUsageMergeBundle({
    generatedAt: new Date('2026-07-03T10:00:00.000Z'),
    machine: PEER_MACHINE,
    rows: [
      {
        calls: 2,
        costActual: null,
        costApprox: 0,
        costKnown: true,
        date: new Date('2026-07-02T09:00:00.000Z'),
        durationMs: 600_000,
        endDate: new Date('2026-07-02T09:10:00.000Z'),
        harness: 'Codex',
        linesAdded: null,
        linesDeleted: null,
        model: 'gpt-5',
        name: 'Peer machine session',
        project: 'peer-project',
        provider: 'OpenAI',
        source: { harnessKey: 'codex', sourceSessionId: 'production-peer-session-1' },
        tokCr: 0,
        tokCw: 0,
        tokIn: 1200,
        tokOut: 300,
        tools: 1,
        turns: 2,
      },
    ],
  });

  await page.goto('/sync');
  const mergeInput = page.locator('input[type="file"][accept=".json,application/json"]');
  await expect(mergeInput).toBeEnabled();
  await mergeInput.setInputFiles({
    buffer: Buffer.from(serializeUsageMergeBundle(bundle)),
    mimeType: 'application/json',
    name: 'peer.json',
  });
  await expect(page.getByText('Preview ready. Review the changes before confirming.')).toBeVisible();
  await page.getByRole('button', { name: 'Confirm import' }).click();
  await expect(page.getByText('Imported usage: 1 changed, 0 unchanged.')).toBeVisible();

  await page.reload();
  await expect(
    page.getByRole('region', { name: 'Machine fleet' }).getByRole('heading', { level: 3, name: PEER_MACHINE.label }),
  ).toBeVisible();
});
