import type {
  DelegationQualification,
  DelegationRequest,
  DelegationStartAnswer,
} from '@ai-usage/report-core/delegation-contracts';
import type { DelegationJobView } from '@ai-usage/report-core/delegation-job';
import { expect, type Locator, type Page } from '@playwright/test';
import { ENGINES, type Machine } from './machine';
import { answersReader } from './quiet-page';
import { ASSISTANT, type Assistant, commandLine, prepare, REVIEW, test } from './review-programs-fixture';
import { IS_CURRENT_APPLICATION } from './web-program';

/** What a person and their assistant hand to a client, and that every program of the candidate tells the same of it. */

/** Longer than the page waits before it asks again by itself. */
const SOON_ENOUGH = { timeout: 60_000 };
const STATE = 'data-work-delegation-state';
/** The engine writes down that a client has ended, and then what it makes of the answer. */
const CHECKED = '1 automated check)';
const VERIFIED = `Verified: confirmed (1 by the calling model, ${CHECKED}.`;

test.setTimeout(180_000);

const press = async (page: Page, control: Locator): Promise<void> => {
  // A control that waits for an answer takes no key, and says nothing of it.
  await expect(control).toBeEnabled();
  await control.focus();
  await page.keyboard.press('Enter');
};
const button = (within: Locator, name: string): Locator => within.getByRole('button', { exact: true, name });
const status = (within: Locator, words: string): Locator => within.getByRole('status').filter({ hasText: words });
const delegation = (page: Page, id: string): Locator => page.locator(`[data-work-delegation="${id}"]`);

const open = async (page: Page): Promise<void> => {
  await page.goto('/work/sessions');
  await answersReader(page);
};

/** The page comes to say this without being loaded again, and so does one that is only opened now, beside it. */
const says = async (page: Page, jobId: string, ...verdicts: readonly string[]): Promise<void> => {
  for (const verdict of verdicts) {
    await expect(delegation(page, jobId)).toContainText(verdict, SOON_ENOUGH);
  }
  const beside = await page.context().newPage();
  await open(beside);
  for (const verdict of verdicts) {
    await expect(delegation(beside, jobId)).toContainText(verdict);
  }
  await beside.close();
};

/** The person asks on the command line who may review, and takes the one account that may. */
const choose = async (machine: Machine, request: DelegationRequest) => {
  const qualified = await commandLine<DelegationQualification>(machine, ['qualify'], request);
  expect(qualified).toMatchObject({
    admissibleRouteIds: [expect.any(String)],
    outcome: 'routes-available',
    refusal: null,
    routes: [{ admissible: true }],
  });
  const { admissibleRouteIds, qualificationId } = qualified;
  return {
    kind: 'choice',
    qualificationId,
    routeId: admissibleRouteIds[0] ?? '',
    selectorVersion: 'person/1',
  } as const;
};

const idOf = (answer: DelegationStartAnswer): string => {
  expect(answer).toMatchObject({ job: { reused: false }, refusal: null });
  return answer.job?.jobId ?? '';
};

/** The assistant starts what the person chose. */
const start = async (assistant: Assistant, machine: Machine, request: DelegationRequest): Promise<string> => {
  const selection = await choose(machine, request);
  return idOf(await assistant.uses('delegation.start', { idempotencyKey: 'assistant:one', request, selection }));
};

/** What the person is told of a delegation that has ended. The assistant is told the same. */
const toldOf = async (assistant: Assistant, machine: Machine, jobId: string): Promise<DelegationJobView> => {
  const told = await commandLine<DelegationJobView>(machine, ['status', jobId]);
  expect(told.jobId).toBe(jobId);
  const { job } = await assistant.uses<{ readonly job: DelegationJobView }>('delegation.status', { jobId });
  expect(job).toEqual(told);
  return told;
};

const isRunning = (pid: number): boolean => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

// The programs of the candidate have no part in the application in use.
for (const kind of IS_CURRENT_APPLICATION ? [] : ENGINES) {
  test.describe(`beside the ${kind} engine`, () => {
    test('a review that the assistant starts once is the same for every program', async ({
      assistant,
      machine,
      page,
    }) => {
      const request = await prepare(machine, kind);
      await open(page);
      await expect(page.locator('[data-work-delegations]')).toContainText('No delegation yet.');

      const submission = { idempotencyKey: 'assistant:one', request, selection: await choose(machine, request) };
      const jobId = idOf(await assistant.uses('delegation.start', submission));
      expect(await assistant.uses('delegation.start', submission)).toMatchObject({
        job: { jobId, reused: true },
        refusal: null,
      });

      // The page is not loaded again.
      const review = delegation(page, jobId);
      await expect(review).toHaveAttribute(STATE, 'running', SOON_ENOUGH);
      await machine.claudeEnds();
      await expect(review).toHaveAttribute(STATE, 'finished', SOON_ENOUGH);
      await expect(review).toContainText(CHECKED, SOON_ENOUGH);

      expect(await toldOf(assistant, machine, jobId)).toMatchObject({
        result: { ...REVIEW, kind: 'review' },
        state: 'finished',
        usage: { cachedInputTokens: 50, inputTokens: 1000, outputTokens: 200 },
      });
      await press(page, review.locator('summary'));
      await expect(review.locator('[data-work-delegation-finding]')).toHaveText(
        'minor: The number of tokens is not explained. — Nothing says why there are two. (parser.ts:1)',
      );
      await expect(review).toContainText('input 1,000 · cached input 50 · output 200 tokens.');
      expect(await machine.claudeReviewers()).toHaveLength(1);
    });

    test('the assistant verifies a review, the person accepts it, and every program tells both', async ({
      assistant,
      machine,
      page,
    }) => {
      const request = await prepare(machine, kind);
      await machine.claudeEnds();
      const jobId = await start(assistant, machine, request);
      await open(page);
      const review = delegation(page, jobId);
      // What the engine checks by itself verifies nothing.
      await expect(review).toContainText(`Verified: not verified (0 by the calling model, ${CHECKED}.`, SOON_ENOUGH);
      expect(await toldOf(assistant, machine, jobId)).toMatchObject({
        evaluations: { automatedChecks: [{ author: 'automated-check' }], verifications: [] },
        status: { accepted: 'pending', verified: 'not-verified' },
      });

      const evaluation = { kind: 'verification', note: 'Line 1 is as it says.', verdict: 'confirmed' };
      expect(await assistant.uses('delegation.evaluate', { evaluation, jobId })).toEqual({
        evaluationId: expect.any(String),
        refusal: null,
      });
      // Nobody has accepted anything.
      await says(page, jobId, VERIFIED, 'Accepted: pending — not recorded by you.');
      const verifications = [{ author: 'calling-model', authorLabel: ASSISTANT, ...evaluation }];
      expect(await toldOf(assistant, machine, jobId)).toMatchObject({
        evaluations: { acceptance: null, acceptances: [], verifications },
        status: { accepted: 'pending', executed: 'succeeded', verified: 'confirmed' },
      });

      await review.getByLabel('Note (optional)').fill('The next commit explains it.');
      await press(page, button(review, 'Accept'));
      await expect(status(review, 'Recorded as accepted by you ')).toBeVisible(SOON_ENOUGH);
      await says(page, jobId, 'Accepted: accepted (recorded ', VERIFIED);

      const acceptance = { author: 'operator', authorLabel: 'web', note: 'The next commit explains it.' };
      expect(await toldOf(assistant, machine, jobId)).toMatchObject({
        evaluations: { acceptances: [{ ...acceptance, verdict: 'accepted' }], verifications },
        status: { accepted: 'accepted', executed: 'succeeded', verified: 'confirmed' },
      });
    });

    test('the command line starts another review, the page cancels it, and no client is left', async ({
      assistant,
      machine,
      page,
    }) => {
      const request = await prepare(machine, kind);
      await machine.claudeEnds();
      const first = await start(assistant, machine, request);
      const stateOfFirst = async () => (await commandLine<DelegationJobView>(machine, ['status', first])).state;
      await expect.poll(stateOfFirst, SOON_ENOUGH).toBe('finished');

      const { qualificationId, routeId } = await choose(machine, request);
      const chosen = ['--qualification', qualificationId, '--route', routeId, '--key', 'person:two'];
      const second = idOf(await commandLine(machine, ['start', ...chosen], request));
      await open(page);
      const review = delegation(page, second);
      await expect(review).toHaveAttribute(STATE, 'running', SOON_ENOUGH);
      await press(page, button(review, 'Cancel delegation'));
      await expect(status(review, 'Cancellation requested: ')).toBeVisible(SOON_ENOUGH);
      await expect(review).toHaveAttribute(STATE, 'cancelled', SOON_ENOUGH);
      await expect(review).toContainText(CHECKED, SOON_ENOUGH);

      expect(await toldOf(assistant, machine, second)).toMatchObject({
        state: 'cancelled',
        status: { executed: 'cancelled' },
      });
      expect(await toldOf(assistant, machine, first)).toMatchObject({
        state: 'finished',
        status: { executed: 'succeeded' },
      });
      await expect(delegation(page, first)).toHaveAttribute(STATE, 'finished');
      const reviewers = await machine.claudeReviewers();
      expect(reviewers).toHaveLength(2);
      expect(reviewers.filter(isRunning)).toEqual([]);
    });
  });
}
