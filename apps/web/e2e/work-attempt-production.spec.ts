import { parseWorkAttentionOutput } from '@ai-usage/web-contract/work';
import { parseWorkAttemptsListOutput, parseWorkAttemptsStartOutput } from '@ai-usage/web-contract/work-attempts';
import { parseWorkRoutingContext } from '@ai-usage/web-contract/work-routing';
import AxeBuilder from '@axe-core/playwright';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from './browser-test';
import { decodeRpcResponseBody, encodeRpcResponseBody } from './rpc-test-transport';
import {
  WORK_ATTEMPT_FIXTURE_COMMIT_SUBJECT,
  WORK_ATTEMPT_FIXTURE_ENVIRONMENT_KEY,
  workAttemptFixtureCandidateId,
} from './work-attempt-fixture';

/**
 * Scenario 7 of the campaign acceptance (ADR 0053) on the production path: the supervised engine,
 * the disposable HOME seeded by `production-server.ts` with `AI_USAGE_WORK_ATTEMPT_E2E=1`, and a
 * fake `claude` first on the engine's PATH. The browser clicks once; the engine decides, records
 * and launches; the page follows the attempt to `finished` and still shows it after a reload. A
 * second request while the attempt is live returns the same attempt instead of a twin.
 *
 * Run it with: `AI_USAGE_WORK_ATTEMPT_E2E=1 bun --bun playwright test --config
 * playwright.production.config.ts e2e/work-attempt-production.spec.ts`. Without the flag the
 * production config leaves this file out (`testIgnore`): the fixture then seeds no route, target
 * or fake harness, and the spec would have nothing to prove.
 */
const MACHINE_ID = 'production-e2e-machine';
const BLOCKED_ROOT_ID = 'local_fixture-blocked-root';
/** The transcript the seeded Claude home carries (`seedHarnessHome` FIXTURE_IDS.claude); the blocked root joins to it. */
const SEEDED_TRANSCRIPT_ID = 'claude-fixture-025';
const WORK_ATTENTION_PATH = '/rpc/work/attention';
const ROUTING_CONTEXT_PATH = '/rpc/workRouting/context';
const ATTEMPTS_LIST_PATH = '/rpc/workAttempts/list';
const ATTEMPTS_START_PATH = '/rpc/workAttempts/start';
const QUALIFY_PATH = '/rpc/workRouting/qualify';
const COLLECTION_TIMEOUT_MS = 60_000;
const ATTEMPT_TIMEOUT_MS = 45_000;
const START_LABEL = 'Start read-only review (Claude Code)';
const STARTED_STATUS = /Review attempt [0-9a-f]{8} started/u;
const ATTEMPT_ID = /^[0-9a-f-]{36}$/u;
// The real CLI reports the `--session-id` the engine chose; the instrumented fake does the same.
const NATIVE_SESSION = /Native session: [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/u;
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const REVIEWED_COMMIT = new RegExp(
  `Reviewed commit [0-9a-f]{12} "${WORK_ATTEMPT_FIXTURE_COMMIT_SUBJECT}" against its first parent [0-9a-f]{12}, one revision only\\. Patch complete`,
  'u',
);

const waitForHydratedWork = async (page: Page): Promise<void> => {
  await expect(page.locator('main[data-route-shell="work"][data-work-hydrated="true"]')).toBeVisible({
    timeout: 15_000,
  });
};
const expectAxeClean = async (page: Page): Promise<void> => {
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([]);
};

const postRpc = async (request: APIRequestContext, pathname: string, input: unknown) =>
  await request.post(pathname, {
    data: encodeRpcResponseBody(input),
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
  });

/** The engine must have collected the Desktop registry, published a revision, and observed the fake Claude Code. */
const waitForEngineFacts = async (request: APIRequestContext): Promise<string> => {
  await expect
    .poll(
      async () => {
        const response = await postRpc(request, WORK_ATTENTION_PATH, { limit: 100, machineId: null });
        if (!response.ok()) {
          return { status: response.status() };
        }
        const output = parseWorkAttentionOutput(decodeRpcResponseBody(await response.text()));
        return {
          collected: output.coverage.desktopSessions.collectedAt !== null,
          joined: output.coverage.sessions.revision !== null,
        };
      },
      {
        message: 'The engine must collect the Desktop registry and publish a served revision',
        timeout: COLLECTION_TIMEOUT_MS,
      },
    )
    .toEqual({ collected: true, joined: true });
  let generatedAt = '';
  await expect
    .poll(
      async () => {
        // A GET procedure carries its (empty) input the way the oRPC client sends it: `?data=<serialized>`.
        const response = await request.get(
          `${ROUTING_CONTEXT_PATH}?data=${encodeURIComponent(encodeRpcResponseBody({}))}`,
        );
        if (!response.ok()) {
          return { status: response.status() };
        }
        const context = parseWorkRoutingContext(decodeRpcResponseBody(await response.text()));
        generatedAt = context.generatedAt;
        return {
          declared: context.declarations.length,
          loggedIn: context.executorObservations.some(
            (observation) => observation.harness === 'claude-code' && observation.authState === 'logged-in',
          ),
          targets: context.reviewTargets?.length ?? 0,
        };
      },
      {
        message: 'The engine must observe the fake Claude Code signed in and read the declared route',
        timeout: COLLECTION_TIMEOUT_MS,
      },
    )
    .toEqual({ declared: 1, loggedIn: true, targets: 1 });
  return generatedAt;
};

test('launches one read-only review from the cockpit, follows it to its result and never starts a twin', async ({
  page,
  request,
}) => {
  // The fixture is opt-in: without the flag the production server seeds no route, target or fake harness.
  expect(
    process.env[WORK_ATTEMPT_FIXTURE_ENVIRONMENT_KEY],
    `set ${WORK_ATTEMPT_FIXTURE_ENVIRONMENT_KEY}=1 so production-server.ts seeds the review fixture`,
  ).toBe('1');
  await page.setViewportSize({ width: 1440, height: 900 });
  const serverNow = await waitForEngineFacts(request);
  // The production fixture pins the server clock; the browser judges freshness against its own
  // clock, so it is aligned with the server's before the page loads (it keeps flowing from there).
  await page.clock.install({ time: serverNow });
  await page.goto(`/work/sessions?root=${BLOCKED_ROOT_ID}`);
  await waitForHydratedWork(page);
  const aside = page.getByRole('main').locator('[data-work-aside]');
  await expect(aside.locator('[data-work-detail]')).toHaveAttribute('data-work-detail', BLOCKED_ROOT_ID);
  await expect(aside.getByRole('heading', { level: 3, name: 'Review this work' })).toBeVisible();

  // Before any click: the attempts list exists and is empty; no button exists before a simulation.
  const attempts = aside.locator('[data-work-attempts]');
  await expect(attempts).toContainText('No review attempt for this session yet.');
  await expect(aside.getByRole('button', { name: START_LABEL })).toHaveCount(0);

  // The simulation is real: declared route, fake Claude Code observed signed in, fresh stored quota.
  await aside.getByRole('button', { name: 'Run simulation', exact: true }).click();
  const result = aside.getByRole('region', { name: 'Routing result' });
  await expect(result).toContainText('Chosen: Claude Code');
  await expect(result).toContainText('Real recommendation');
  const start = aside.getByRole('button', { name: START_LABEL });
  await expect(start).toBeVisible();
  await expect(aside.locator('[data-work-launch="open"]')).toContainText('.claude/worktrees/checkout-3');

  // Double click: the second click lands on a disabled button; the engine would reuse anyway.
  await start.dblclick();
  await expect(aside.getByRole('status').filter({ hasText: STARTED_STATUS })).toBeVisible({
    timeout: ATTEMPT_TIMEOUT_MS,
  });
  const item = attempts.locator('[data-work-attempt]');
  await expect(item).toHaveCount(1, { timeout: ATTEMPT_TIMEOUT_MS });
  const attemptId = await item.getAttribute('data-work-attempt');
  expect(attemptId).toMatch(ATTEMPT_ID);

  // A second request on the same target while it is live returns the same attempt, launching nothing.
  const twin = await postRpc(request, ATTEMPTS_START_PATH, {
    action: 'read-only-review',
    candidateId: workAttemptFixtureCandidateId(MACHINE_ID),
    target: { harness: 'claude', sourceSessionId: SEEDED_TRANSCRIPT_ID },
  });
  expect(twin.ok()).toBe(true);
  const twinOutput = parseWorkAttemptsStartOutput(decodeRpcResponseBody(await twin.text()));
  expect(twinOutput).toMatchObject({ data: { attemptId, reused: true }, ok: true });

  // The fake harness answers after its pause; the list polls while the attempt is live and stops after.
  await expect(item).toHaveAttribute('data-work-attempt-state', 'finished', { timeout: ATTEMPT_TIMEOUT_MS });
  await expect(item).toContainText('finished · attempt');
  await expect(item).toContainText('Finding 1: packages/fixture/a.ts:1 (low) The fixture change has no test.');
  await expect(item).toContainText('Result (review) · 2 turns · 2.5 s · exit 0:');
  await expect(item).toContainText(NATIVE_SESSION);
  // The review was given one commit with its patch, and ran with no settings source in safe mode.
  await expect(item.locator('[data-work-attempt-scope]')).toContainText(REVIEWED_COMMIT);
  await expect(item.locator('[data-work-attempt-guarantee]')).toContainText(
    'Ran under Claude Code 2.1.306: settings loaded none (user, project and local settings, and their hooks, were not loaded); safe mode on; tools Read, Grep, Glob',
  );
  await expect(item).toContainText('not collected yet');
  await expect(item).toContainText('Launched with account fixture · model unknown · effort unknown.');
  await expect(item).toContainText('Checkout: ');
  await expect(item).toContainText('(Desktop session worktree)');
  await expect(item).toContainText('Validations executed: none (read-only review).');
  await expect(item).toContainText('Acceptance: pending — not reviewed by you.');
  await expect(item.getByRole('link', { name: 'Open session detail' })).toHaveCount(0);
  await expectAxeClean(page);

  // The store is the memory: a reload shows the same single attempt, finished, with the same id.
  await page.reload();
  await waitForHydratedWork(page);
  const reloaded = page.getByRole('main').locator('[data-work-aside] [data-work-attempt]');
  await expect(reloaded).toHaveCount(1);
  await expect(reloaded).toHaveAttribute('data-work-attempt', attemptId ?? '');
  await expect(reloaded).toHaveAttribute('data-work-attempt-state', 'finished');

  // And the read procedure agrees: exactly one attempt for the target, with the native session id.
  const listed = await postRpc(request, ATTEMPTS_LIST_PATH, {
    limit: 20,
    target: { harness: 'claude', sourceSessionId: SEEDED_TRANSCRIPT_ID },
  });
  const listOutput = parseWorkAttemptsListOutput(decodeRpcResponseBody(await listed.text()));
  expect(listOutput.attempts.map((attempt) => [attempt.attemptId, attempt.state])).toEqual([[attemptId, 'finished']]);
  expect(listOutput.attempts[0]?.nativeSessionId).toMatch(SESSION_ID);
  expect(listOutput.attempts[0]?.scope).toMatchObject({
    base: 'first-parent',
    kind: 'commit',
    subject: WORK_ATTEMPT_FIXTURE_COMMIT_SUBJECT,
    truncated: false,
  });
  expect(listOutput.attempts[0]?.reservation).toEqual({
    held: false,
    releaseEvidence: null,
    releasedAt: null,
  });
  expect(listOutput.target).toMatchObject({ admitted: true, checkoutOrigin: 'desktop-worktree' });
});

test('a routing context the server cannot read says so with a Retry that keeps focus and asks it again', async ({
  page,
  request,
}) => {
  expect(
    process.env[WORK_ATTEMPT_FIXTURE_ENVIRONMENT_KEY],
    `set ${WORK_ATTEMPT_FIXTURE_ENVIRONMENT_KEY}=1 so production-server.ts seeds the review fixture`,
  ).toBe('1');
  await page.setViewportSize({ width: 1440, height: 900 });
  const serverNow = await waitForEngineFacts(request);
  await page.clock.install({ time: serverNow });
  let answer: 'fail' | 'hold-then-fail' | 'pass' = 'fail';
  let releaseRetry: (() => void) | undefined;
  const retryHeld = new Promise<void>((resolve) => {
    releaseRetry = resolve;
  });
  const failContext = async (route: Parameters<Parameters<Page['route']>[1]>[0]) =>
    // The procedure's declared error, as the server answers a context it could not read.
    await route.fulfill({
      body: encodeRpcResponseBody({
        code: 'Unavailable',
        data: { reason: 'work-routing-context-unavailable' },
        defined: true,
        message: 'Review routing context could not be read safely.',
        status: 500,
      }),
      contentType: 'application/json',
      headers: { 'x-ai-usage-expected-error': 'shell-route' },
      status: 500,
    });
  await page.route(`**${ROUTING_CONTEXT_PATH}*`, async (route) => {
    if (answer === 'pass') {
      await route.continue();
      return;
    }
    if (answer === 'hold-then-fail') {
      await retryHeld;
    }
    await failContext(route);
  });
  await page.goto(`/work/sessions?root=${BLOCKED_ROOT_ID}`);
  await waitForHydratedWork(page);
  const aside = page.getByRole('main').locator('[data-work-aside]');
  await expect(aside.getByRole('heading', { level: 3, name: 'Review this work' })).toBeVisible();

  const failure = aside.locator('[data-work-read-failure]').filter({ hasText: 'Routing context unavailable' });
  await expect(failure.getByRole('alert')).toContainText(
    'Routing context unavailable (Unavailable: Review routing context could not be read safely.). No candidate can be qualified: declarations and executor observations are unknown.',
  );
  await expect(failure.getByRole('alert')).toContainText('This does not establish that no candidate qualifies.');
  await expect(aside.getByText('Reading routing declarations and executor observations…')).toHaveCount(0);
  const retry = failure.getByRole('region', { name: 'Routing context' }).getByRole('button', { name: 'Retry' });
  await expectAxeClean(page);

  // A Retry that fails again keeps the region and its focused button, and says so.
  answer = 'hold-then-fail';
  await retry.focus();
  await page.keyboard.press('Enter');
  await expect(retry).toHaveAttribute('aria-disabled', 'true');
  await expect(retry).toBeFocused();
  releaseRetry?.();
  await expect(failure.getByRole('alert')).toContainText('Retry failed.');
  await expect(retry).not.toHaveAttribute('aria-disabled', 'true');
  await expect(retry).toBeFocused();
  await expectAxeClean(page);

  // With the server answering again, the Retry reads the context and the routing summary returns, and the
  // focus the Retry held goes to the section that holds it.
  answer = 'pass';
  await page.keyboard.press('Enter');
  await expect(aside.locator('[data-work-read-failure]').filter({ hasText: 'Routing context' })).toHaveCount(0);
  await expect(aside.getByText('Routing qualification on this machine', { exact: true })).toBeVisible();
  await expect(aside.getByRole('region', { name: 'Review this work', exact: true })).toBeFocused();
});

test('a failed refresh keeps the attempts and routing read, says they may be out of date and closes the launch', async ({
  page,
  request,
}) => {
  expect(
    process.env[WORK_ATTEMPT_FIXTURE_ENVIRONMENT_KEY],
    `set ${WORK_ATTEMPT_FIXTURE_ENVIRONMENT_KEY}=1 so production-server.ts seeds the review fixture`,
  ).toBe('1');
  await page.setViewportSize({ width: 1440, height: 900 });
  const serverNow = await waitForEngineFacts(request);
  await page.clock.install({ time: serverNow });
  let failReads = false;
  const failWith = async (route: Parameters<Parameters<Page['route']>[1]>[0], body: Record<string, unknown>) =>
    await route.fulfill({
      body: encodeRpcResponseBody({ data: {}, defined: true, status: 500, ...body }),
      contentType: 'application/json',
      headers: { 'x-ai-usage-expected-error': 'shell-route' },
      status: 500,
    });
  await page.route(`**${ATTEMPTS_LIST_PATH}*`, async (route) => {
    if (!failReads) {
      await route.continue();
      return;
    }
    await failWith(route, { code: 'Unavailable', message: 'Review attempts could not be read from the usage store.' });
  });
  await page.route(`**${ROUTING_CONTEXT_PATH}*`, async (route) => {
    if (!failReads) {
      await route.continue();
      return;
    }
    await failWith(route, {
      code: 'Unavailable',
      data: { reason: 'work-routing-context-unavailable' },
      message: 'Review routing context could not be read safely.',
    });
  });
  // The start answers the engine's refusal, so nothing launches; its refresh of the list is what fails.
  await page.route(`**${ATTEMPTS_START_PATH}*`, async (route) => {
    await route.fulfill({
      body: encodeRpcResponseBody({
        error: { message: 'A review is already live for this target.', reason: 'attempt-already-live', tag: 'Refused' },
        ok: false,
      }),
      contentType: 'application/json',
      status: 200,
    });
  });
  await page.route(`**${QUALIFY_PATH}*`, async (route) => {
    await failWith(route, {
      code: 'EngineUnavailable',
      message: 'The engine could not qualify the routing; it may be stopped or busy.',
    });
  });
  await page.goto(`/work/sessions?root=${BLOCKED_ROOT_ID}`);
  await waitForHydratedWork(page);
  const aside = page.getByRole('main').locator('[data-work-aside]');
  await expect(aside.getByText('Routing qualification on this machine', { exact: true })).toBeVisible();
  const attempts = aside.locator('[data-work-attempts]');
  await expect(attempts.getByText('Reading review attempts…')).toHaveCount(0);
  const keptAttempts = await attempts.locator('[data-work-attempt]').count();
  await aside.getByRole('button', { name: 'Run simulation', exact: true }).click();
  const start = aside.getByRole('button', { name: START_LABEL });
  await expect(start).toBeVisible();

  // The list read again after the refused start fails: the list stays, the failure is said, the launch closes.
  failReads = true;
  await start.click();
  await expect(aside.getByRole('status').filter({ hasText: 'Not started: A review is already live' })).toBeVisible();
  const attemptsFailure = attempts.locator('[data-work-read-failure]');
  await expect(attemptsFailure.getByRole('alert')).toContainText(
    'Review attempts unavailable (Unavailable: Review attempts could not be read from the usage store.). The review attempts below are the last answer read and may be out of date.',
  );
  await expect(attempts.locator('[data-work-attempt]')).toHaveCount(keptAttempts);
  await expect(start).toHaveCount(0);
  await expect(aside.getByText('Launch is not possible: review attempts are unavailable (Unavailable).')).toBeVisible();

  // The context read again after a qualification fails: the summary stays and the failure is said beside it.
  await aside.getByRole('button', { name: 'Qualify now with the engine' }).click();
  await expect(aside.getByText('Engine qualification unavailable (EngineUnavailable:')).toBeVisible();
  const contextFailure = aside.locator('[data-work-read-failure]').filter({ hasText: 'Routing context unavailable' });
  await expect(contextFailure.getByRole('alert')).toContainText(
    'Routing context unavailable (Unavailable: Review routing context could not be read safely.). The routing context below is the last answer read and may be out of date.',
  );
  await expect(aside.getByText('Routing qualification on this machine', { exact: true })).toBeVisible();
  await expectAxeClean(page);

  // With the reads answering again, each Retry asks its read and the failure goes; the launch reopens. The
  // focus each Retry held goes to the section that holds what came back.
  failReads = false;
  await contextFailure.getByRole('region', { name: 'Routing context' }).getByRole('button', { name: 'Retry' }).focus();
  await page.keyboard.press('Enter');
  await expect(contextFailure).toHaveCount(0);
  await expect(aside.getByRole('region', { name: 'Review this work', exact: true })).toBeFocused();
  await attemptsFailure.getByRole('region', { name: 'Review attempts' }).getByRole('button', { name: 'Retry' }).focus();
  await page.keyboard.press('Enter');
  await expect(attemptsFailure).toHaveCount(0);
  await expect(attempts).toBeFocused();
  // The failed qualification dropped the simulation; simulated again, the launch is offered again.
  await aside.getByRole('button', { name: 'Run simulation', exact: true }).click();
  await expect(start).toBeVisible();
});

test('a failed context re-read after a real qualification keeps the context, says it may be out of date and closes the launch', async ({
  page,
  request,
}) => {
  expect(
    process.env[WORK_ATTEMPT_FIXTURE_ENVIRONMENT_KEY],
    `set ${WORK_ATTEMPT_FIXTURE_ENVIRONMENT_KEY}=1 so production-server.ts seeds the review fixture`,
  ).toBe('1');
  await page.setViewportSize({ width: 1440, height: 900 });
  const serverNow = await waitForEngineFacts(request);
  await page.clock.install({ time: serverNow });
  let failContext = false;
  await page.route(`**${ROUTING_CONTEXT_PATH}*`, async (route) => {
    if (!failContext) {
      await route.continue();
      return;
    }
    await route.fulfill({
      body: encodeRpcResponseBody({
        code: 'Unavailable',
        data: { reason: 'work-routing-context-unavailable' },
        defined: true,
        message: 'Review routing context could not be read safely.',
        status: 500,
      }),
      contentType: 'application/json',
      headers: { 'x-ai-usage-expected-error': 'shell-route' },
      status: 500,
    });
  });
  await page.goto(`/work/sessions?root=${BLOCKED_ROOT_ID}`);
  await waitForHydratedWork(page);
  const aside = page.getByRole('main').locator('[data-work-aside]');
  await expect(aside.getByText('Routing qualification on this machine', { exact: true })).toBeVisible();

  // The engine answers a real recommendation; the context it invalidates is read again and that read fails.
  failContext = true;
  await aside.getByRole('button', { name: 'Qualify now with the engine' }).click();
  await expect(aside.locator('[data-work-qualification="real"]')).toBeVisible({ timeout: ATTEMPT_TIMEOUT_MS });
  const contextFailure = aside.locator('[data-work-read-failure]').filter({ hasText: 'Routing context unavailable' });
  await expect(contextFailure.getByRole('alert')).toContainText(
    'Routing context unavailable (Unavailable: Review routing context could not be read safely.). The routing context below is the last answer read and may be out of date.',
  );
  await expect(aside.getByText('Routing qualification on this machine', { exact: true })).toBeVisible();
  // The candidate and the declared targets come from the kept context: the launch stays closed and says why.
  await expect(aside.getByRole('button', { name: START_LABEL })).toHaveCount(0);
  await expect(aside.locator('[data-work-launch="closed"]')).toContainText(
    'Launch is not possible: routing context is unavailable (Unavailable).',
  );
  await expectAxeClean(page);

  // With the context answering again, the Retry reads it, the failure goes, and a new simulation offers the launch.
  failContext = false;
  await contextFailure.getByRole('region', { name: 'Routing context' }).getByRole('button', { name: 'Retry' }).click();
  await expect(contextFailure).toHaveCount(0);
  await aside.getByRole('button', { name: 'Run simulation', exact: true }).click();
  await expect(aside.getByRole('button', { name: START_LABEL })).toBeVisible();
});
