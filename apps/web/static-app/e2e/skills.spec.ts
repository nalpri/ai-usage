import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import { quietMachineTest as test } from './machine-test';
import { makeSkillLibrary, type SkillLibrary, skillText } from './skills-fixture';

const NOTES = 'write-notes';
const NOTES_PURPOSE = 'write notes';
const PURPOSES = { 'plan-work': 'plan the work', [NOTES]: NOTES_PURPOSE };

const row = (page: Page, skill: string): Locator => page.locator(`[data-worktable-row="${skill}"]`);
const drawer = (page: Page, skill: string): Locator => page.getByRole('dialog', { name: `${skill} detail` });
const editor = (page: Page, skill: string): Locator =>
  drawer(page, skill).getByRole('textbox', { name: `${skill} SKILL.md` });

const press = async (page: Page, control: Locator): Promise<void> => {
  // A control that waits for an answer takes no key, and says nothing of it.
  await expect(control).toBeEnabled();
  await control.focus();
  await page.keyboard.press('Enter');
};

const answers = (page: Page): Promise<void> =>
  expect(page.locator('[data-skills-workspace][data-skills-hydrated="true"]')).toBeVisible();

/** As a person does it whose settings name no library yet. */
const nameLibrary = async (page: Page, { directory }: SkillLibrary): Promise<void> => {
  await page.goto('/skills');
  await answers(page);
  await expect(row(page, NOTES)).toHaveCount(0);
  await page.getByText('Configuration & runtimes').click();
  await page.getByRole('textbox', { name: 'Source repository' }).fill(directory);
  await press(page, page.getByRole('button', { name: 'Save source' }));
  await expect(page.getByText('Skill source saved.')).toBeVisible();
  await expect(row(page, NOTES)).toBeVisible();
};

/** Asks what a reconciliation would do, and gives the button that does it. */
const plannedWith = async (page: Page, actions: string): Promise<Locator> => {
  await press(page, page.getByRole('button', { name: 'Reconcile links…' }));
  const plan = page.getByRole('region', { name: 'Reconcile plan' });
  const apply = plan.getByRole('button', { exact: true, name: `Apply ${actions}` });
  await expect(apply).toBeVisible();
  return apply;
};

test.beforeEach(async ({ machine }) => {
  await machine.createStore();
});

/** What the page says of the use of a Skill that no history has. */
const verdictOf = async (page: Page, skill: string): Promise<Locator> => {
  await press(page, row(page, skill).getByRole('link', { exact: true, name: skill }));
  const detail = drawer(page, skill).getByRole('region', { name: 'Skill observations' });
  const verdict = detail.locator('[data-skill-observations-verdict="never-observed"]');
  await expect(verdict).toBeVisible();
  return verdict;
};

test('a Skill with no producer passes has only a provisional verdict', async ({ machine, page }) => {
  await nameLibrary(page, await makeSkillLibrary(machine.home, PURPOSES));
  const verdict = await verdictOf(page, NOTES);
  await expect(verdict).toHaveAttribute('data-verdict-provisional', 'true');
  await expect(verdict).toContainText('invocation history is incomplete');
});

// While it asks again the page doubts every verdict by itself, so only the server can take the doubt away.
test('a Skill that every producer looked for in vain has a firm verdict', async ({ machine, page }) => {
  await machine.passProducers();
  await nameLibrary(page, await makeSkillLibrary(machine.home, PURPOSES));
  const verdict = await verdictOf(page, NOTES);
  await expect(verdict).toHaveAttribute('data-verdict-provisional', 'false');
  await expect(verdict).not.toContainText('invocation history is incomplete');
});

test('the Skills of a library are linked, and one is switched off and on again', async ({ machine, page }) => {
  const library = await makeSkillLibrary(machine.home, PURPOSES);
  const linkOf = (skill: string): Readonly<Record<string, string>> => ({
    [skill]: path.dirname(library.fileOf(skill)),
  });
  await nameLibrary(page, library);

  const both = await plannedWith(page, '2 actions');
  expect(await library.linked()).toEqual({});
  await press(page, both);
  await expect.poll(library.linked).toEqual({ ...linkOf('plan-work'), ...linkOf(NOTES) });

  await press(page, row(page, NOTES).getByRole('switch', { name: `Disable ${NOTES}` }));
  const isOff = row(page, NOTES).getByRole('switch', { name: `Enable ${NOTES}` });
  await expect(isOff).toBeVisible();
  await expect(row(page, NOTES)).toContainText('Kept in source');
  expect(await library.linked()).toEqual(linkOf('plan-work'));

  await page.reload();
  await answers(page);
  await press(page, isOff);
  await expect(row(page, NOTES).getByRole('switch', { name: `Disable ${NOTES}` })).toBeVisible();
  // Its link does not come back before somebody asks for it.
  const one = await plannedWith(page, '1 action');
  expect(await library.linked()).toEqual(linkOf('plan-work'));
  await press(page, one);
  await expect.poll(library.linked).toEqual({ ...linkOf('plan-work'), ...linkOf(NOTES) });
});

test('a text is saved, and one that another program changed meanwhile is not replaced', async ({ machine, page }) => {
  const library = await makeSkillLibrary(machine.home, PURPOSES);
  await nameLibrary(page, library);
  await press(page, row(page, NOTES).getByRole('link', { exact: true, name: NOTES }));
  await expect(editor(page, NOTES)).toHaveValue(skillText(NOTES, NOTES_PURPOSE));
  const save = drawer(page, NOTES).getByRole('button', { exact: true, name: 'Save' });

  const corrected = skillText(NOTES, 'write short notes — 短い');
  await editor(page, NOTES).fill(corrected);
  await press(page, save);
  await expect(drawer(page, NOTES).getByText('Saved', { exact: true })).toBeVisible();
  expect(await readFile(library.fileOf(NOTES), 'utf8')).toBe(corrected);

  const elsewhere = skillText(NOTES, 'write notes in an editor');
  await writeFile(library.fileOf(NOTES), elsewhere);
  const draft = skillText(NOTES, 'write long notes');
  await editor(page, NOTES).fill(draft);
  await press(page, save);
  await expect(drawer(page, NOTES).getByRole('alert')).toHaveText('Changed on disk');
  await expect(editor(page, NOTES)).toHaveValue(draft);
  expect(await readFile(library.fileOf(NOTES), 'utf8')).toBe(elsewhere);

  await press(page, drawer(page, NOTES).getByRole('button', { name: 'Revert changes' }));
  await page.reload();
  await answers(page);
  await expect(editor(page, NOTES)).toHaveValue(elsewhere);
  await editor(page, NOTES).fill(draft);
  await press(page, save);
  await expect(drawer(page, NOTES).getByText('Saved', { exact: true })).toBeVisible();
  expect(await readFile(library.fileOf(NOTES), 'utf8')).toBe(draft);
});
