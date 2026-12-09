import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { parseWorkAttentionOutput } from '@ai-usage/web-contract/work';
import { parseWorkRoutingContext } from '@ai-usage/web-contract/work-routing';
import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './browser-test';
import { decodeRpcResponseBody, encodeRpcResponseBody } from './rpc-test-transport';

/**
 * The Work resume surface in the e2e runtime (no demo header): the page reads `work.attention`
 * through the contract client, and the server answers the representative seeded registry
 * parsed by the collector's own normalizer and assembled by the production read model
 * (`work-attention-e2e-fixture.server.ts`), held in memory, with synthetic external facts shaped
 * as the engine's producers store them: an open pull request awaiting review, one merged after
 * the request that asked for it, a dirty shared worktree, a pull request GitHub refused to read,
 * and three Jira issues (a reply that arrived, a status that differs, a read that failed), plus
 * three served Codex families shaped as the store read returns them (ADR 0059). Only the SQLite
 * round trip and the Desktop served-revision join are absent here; the production path is
 * `work-production.spec.ts`.
 *
 * Titles and questions are the generator's; ages read against the fixture's fixed clock
 * (2026-10-20T12:00Z) in UTC.
 */

const WORK_ATTENTION_PATH = '/rpc/work/attention';
/** The oRPC GET shape the browser link emits for an empty input. */
const ROUTING_CONTEXT_URL = '/rpc/workRouting/context?data=%7B%22json%22%3A%7B%7D%7D';
/** 30 seeded roots; the one older root without a pending declaration stays behind the 30-day window. */
const DESKTOP_ROOTS_SHOWN = 29;
/** Three served Codex families, after every Desktop root, wait unknown. */
const CODEX_ROOTS = 3;
const ROOTS_SHOWN = DESKTOP_ROOTS_SHOWN + CODEX_ROOTS;
const HIDDEN_ROOTS = 1;
const MINIMUM_ROOTS = 20;
/**
 * Three current blocks, the review-ready root kept by a Jira reply (it asks nothing, so its
 * request reads `none`), and eight older declarations to reconsider: a dated message, two later
 * pull requests, two linked continuations, and three dormant requests. None establishes an answer.
 * The orphan child's `review_ready` declaration names no action: a report, not a request (plan 137
 * decision 1 (a), ADR 0082). The review-ready root stays for the Jira reply that arrived after it.
 */
const NEEDS_YOU_ROOTS = 12;
const RECONSIDER_ROOTS = 8;
const WAITING_ROOTS = 1;
const LEAD_ROOTS = 2;
const RESTING_ROOTS = DESKTOP_ROOTS_SHOWN - NEEDS_YOU_ROOTS - WAITING_ROOTS - LEAD_ROOTS;
const RESTING_TITLE = 'Recent · no pending declaration read';
const CODEX_TITLE = 'Codex · no declared wait read';
const CODEX_ROOT_TITLE = 'Fixture Codex: refactor the collector';
const CODEX_WORKTREE_TITLE = 'Fixture Codex: checkout 3 follow-up';
const CODEX_ORPHAN_TITLE = 'Fixture Codex: orphaned delegate';
const CODEX_COVERAGE =
  'Codex · sessions only, no declared waits: 3 of 3 Codex campaigns shown, active in the last 30 days (served report)';
const CODEX_CHIP_PATTERN = /^Codex\s*3$/;
const BLOCKED_ROOT_ID = 'local_fixture-blocked-root';
const BLOCKED_TITLE = 'Fixture: investigate checkout 3';
const BLOCKED_QUESTION = 'Confirm whether the fixture should keep checkout 3 or delete it.';
const BLOCKED_CHILD_TITLES = ['Fixture: child two', 'Fixture: grandchild of checkout 3'];
const BLOCKED_DECLARED_AT = 'Oct 20, 2026, 11:00 UTC';
const DIRTY_WORKTREE_INTERPRETATION =
  '2 modified · 1 untracked · 1 ahead, observed at 2026-10-20T11:20:00.000Z on fixture/checkout-3 in checkout-3; since when is unknown; validation and delivery unobserved. Checkout shared by 5 roots.';
const STALE_TITLE = 'Fixture: stale declaration';
const COMPLETED_TITLE = 'Fixture: ship the collector';
const COMPLETED_INTERPRETATION =
  'fixture/ai-usage#118 is open and awaiting review (no review decision; checks pending) as of 2026-10-20T10:00:00.000Z.';
const MERGED_BEFORE_ROOT_ID = 'local_fixture-merged-before-root';
const MERGED_BEFORE_TITLE = 'Fixture: push the merged fix';
const MERGED_BEFORE_INTERPRETATION =
  'Possibly answered elsewhere: fixture/ai-usage#90 (MERGED, merged at 2026-10-20T10:00:00.000Z) observed on GitHub at 2026-10-20T11:00:00.000Z, after the question.';
const RECONSIDERED_UNCERTAINTY = 'This does not prove it is the same work; the question stays yours until you confirm.';
const MERGED_INTERPRETATION =
  'fixture/ai-usage#90 merged at 2026-10-20T10:00:00.000Z; merge does not prove deployment.';
const JIRA_DIFFERS_INTERPRETATION =
  'XYZ-2101 is still To Do (Jira status To Do, observed 2026-10-20T11:00:00.000Z) while fixture/ai-usage#90 is MERGED (GitHub 2026-10-20T10:00:00.000Z); a different status is not automatically an error.';
const SATISFIED_TITLE = 'Fixture: collector branch awaiting a pull request';
const SATISFIED_INTERPRETATION =
  'Possibly answered elsewhere: fixture/ai-usage#117 (OPEN) listed by a child session (last active at 2026-10-20T09:00:00.000Z), after the question.';
const REVIEW_READY_ROOT_ID = 'local_fixture-review-ready-root';
const REVIEW_READY_TITLE = 'Fixture: review the store migration';
const JIRA_REPLY_INTERPRETATION =
  "1 comment arrived on XYZ-2090 after this session family's last activity (2026-10-20T01:00:00.000Z); no resumption observed.";
const PROPOSAL_TITLE = 'Fixture: proposals pending';
const CONTINUED_TITLE = 'Fixture: toolbar refresh';

const waitForHydratedWork = async (page: Page): Promise<void> => {
  await expect(page.locator('main[data-route-shell="work"][data-work-hydrated="true"]')).toBeVisible({
    timeout: 15_000,
  });
};
const rowNamed = (page: Page, title: string): Locator =>
  page.locator('[data-work-root]').filter({ has: page.getByText(title, { exact: true }) });
const sectionRows = (page: Page, kind: string): Locator =>
  page.getByRole('main').locator(`[data-work-section="${kind}"] [data-work-root]`);
const expectAxeClean = async (page: Page): Promise<void> => {
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([]);
};
const searchParam = (page: Page, name: string): string | null => new URL(page.url()).searchParams.get(name);
const openWorkRoot = async (page: Page, rootId: string): Promise<Locator> => {
  await page.goto(`/work/sessions?root=${rootId}`);
  await waitForHydratedWork(page);
  const aside = page.getByRole('main').locator('[data-work-aside]');
  await expect(aside.locator('[data-work-detail]')).toHaveAttribute('data-work-detail', rootId);
  return aside;
};

test('reads the seeded registry through work.attention and renders its roots, facts, question and detail', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // The page load's one read is the server-rendered one: the collection-facts policy refetches on
  // mount only a stale answer, so hydration does not post work.attention a second time.
  const browserReads: string[] = [];
  page.on('request', (sent) => {
    if (sent.method() === 'POST' && new URL(sent.url()).pathname === WORK_ATTENTION_PATH) {
      browserReads.push(sent.url());
    }
  });
  await page.goto('/work/sessions');
  await waitForHydratedWork(page);
  const response = await request.post(WORK_ATTENTION_PATH, {
    data: encodeRpcResponseBody({ limit: 100, machineId: null }),
    headers: { 'content-type': 'application/json' },
  });
  expect(response.status()).toBe(200);
  const output = parseWorkAttentionOutput(decodeRpcResponseBody(await response.text()));
  expect(output.roots.length).toBe(ROOTS_SHOWN);
  expect(output.roots.length).toBeGreaterThanOrEqual(MINIMUM_ROOTS);
  expect(output.coverage.desktopSessions).toMatchObject({ filesParsed: 49, filesSeen: 50, unsupported: 1 });
  expect(output.coverage.pullRequests).toMatchObject({ disabled: false, failed: 1, observed: 4 });
  expect(output.coverage.checkouts).toMatchObject({ failed: 0, observed: 1 });
  expect(output.coverage.jira).toMatchObject({ disabled: false, failed: 1, observed: 2 });
  expect(output.coverage.window).toEqual({ excludedRoots: HIDDEN_ROOTS, sinceDays: 30 });

  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { level: 1, name: 'Session intake', exact: true })).toBeVisible();
  await expect(main.getByText('Declared outcomes are unavailable')).toHaveCount(0);
  const coverage = main.locator('[data-work-coverage]');
  await expect(coverage).toContainText('Claude Desktop registry · declared waits: collected');
  await expect(coverage.locator('[data-work-harness-coverage="codex"]')).toHaveText(CODEX_COVERAGE);
  await expect(coverage).toContainText('49 of 50 files parsed · 1 unsupported');
  await expect(coverage).toContainText('Pull requests: 4 observed, 1 failed 30m ago');
  await expect(coverage).toContainText('Checkouts: 1 observed 40m ago');
  await expect(coverage.locator('[data-work-jira-coverage]')).toContainText('Jira: 2 observed, 1 failed 30m ago');
  await expect(coverage.locator('[data-work-window]')).toContainText(
    `${HIDDEN_ROOTS} older root without pending declarations hidden (30-day window)`,
  );
  // A failed or partial read stays on the line; a source that read normally folds behind the summary.
  await expect(coverage.locator('[data-work-jira-coverage]')).toBeVisible();
  await expect(coverage.locator('[data-work-harness-coverage="claude-desktop"]')).toBeVisible();
  const folded = coverage.locator('[data-work-coverage-details]');
  await expect(folded.locator('[data-work-checkout-coverage]')).toBeHidden();
  await folded.locator('summary').click();
  await expect(folded.locator('[data-work-checkout-coverage]')).toBeVisible();
  await expect(folded.locator('[data-work-window]')).toBeVisible();
  expect((await new AxeBuilder({ page }).include('[data-work-coverage]').analyze()).violations).toEqual([]);
  // The e2e composition is the served read model, not the demo's synthetic dataset.
  await expect(coverage).not.toContainText('Synthetic dataset');
  await expect(main.getByRole('status').filter({ hasText: `${ROOTS_SHOWN} roots shown` })).toBeVisible();
  for (const name of ['Needs you', 'Waiting on others', 'Leads', RESTING_TITLE, CODEX_TITLE]) {
    await expect(main.getByRole('heading', { level: 2, name, exact: true })).toBeVisible();
  }
  // Hydrated and rendered from the server's answer: the browser has not read the dataset again.
  expect(browserReads).toEqual([]);
  await expect(main.locator('[data-work-section="human-request"] header')).toContainText(
    'Older declarations to reconsider follow: something later may have answered them, without proof, or nothing happened in their session for over 7 days.',
  );
  await expect(main.locator('[data-work-section="none"] header')).toContainText(
    'Nothing pending was read here; that is not proof that nothing is pending.',
  );
  await expect(sectionRows(page, 'human-request')).toHaveCount(NEEDS_YOU_ROOTS);
  await expect(sectionRows(page, 'external-wait')).toHaveCount(WAITING_ROOTS);
  await expect(sectionRows(page, 'optional-lead')).toHaveCount(LEAD_ROOTS);
  await expect(sectionRows(page, 'not-observable')).toHaveCount(CODEX_ROOTS);
  await main
    .locator('[data-work-section="none"] button', { hasText: `Show all ${RESTING_ROOTS} in ${RESTING_TITLE}` })
    .click();
  await expect(main.locator('[data-work-root]')).toHaveCount(ROOTS_SHOWN);
  for (const title of BLOCKED_CHILD_TITLES) {
    await expect(rowNamed(page, title)).toHaveCount(0);
  }

  // A question is never demoted: the requests something later may have answered stay in "Needs
  // you", under their own heading after the current blocks, and so do the ones nothing touched for
  // more than a week, dated; a 40-day-old question is kept, last.
  const needsYou = sectionRows(page, 'human-request');
  await expect(main.locator('[data-work-reconsider] [data-work-root]')).toHaveCount(RECONSIDER_ROOTS);
  await expect(main.locator('[data-work-reconsider-heading]')).toHaveText(
    `Older declarations to reconsider · ${RECONSIDER_ROOTS}`,
  );
  const reconsidered = main.locator('[data-work-reconsider] [data-work-root]');
  for (const [index, title] of [
    REPLIED_TITLE,
    SATISFIED_TITLE,
    MERGED_BEFORE_TITLE,
    CONTINUED_TITLE,
    LINKED_COMPLETION_TITLE,
    'Fixture: routine session 5',
    'Fixture: routine session 10',
    STALE_TITLE,
  ].entries()) {
    await expect(reconsidered.nth(index)).toContainText(title);
  }
  await expect(rowNamed(page, REPLIED_TITLE)).toContainText(
    'Message observed in Claude Desktop at 2026-10-20T10:00:00.000Z',
  );
  await expect(rowNamed(page, REPLIED_TITLE).locator('[data-work-decision]')).toHaveCount(0);
  await expect(rowNamed(page, CONTINUED_TITLE)).toContainText('work continued in a linked session');
  await expect(rowNamed(page, SATISFIED_TITLE)).toContainText('possibly answered · PR #117');
  await expect(rowNamed(page, SATISFIED_TITLE)).toContainText(
    'PR #117 read failed (unauthenticated) · observed 30m ago',
  );
  await expect(rowNamed(page, MERGED_BEFORE_TITLE)).toContainText('possibly answered · PR #90');
  await expect(rowNamed(page, MERGED_BEFORE_TITLE)).toContainText('PR #90 merged · observed 1h ago');
  await expect(rowNamed(page, MERGED_BEFORE_TITLE)).toContainText('Jira XYZ-2101 · To Do · observed 1h ago');
  await expect(main.locator('[data-work-reconsider]').locator(rowNamed(page, STALE_TITLE))).toHaveCount(1);
  await expect(needsYou.last()).toContainText(STALE_TITLE);
  await expect(rowNamed(page, STALE_TITLE)).toContainText('blocked · 40d ago, no activity since');
  await expect(rowNamed(page, STALE_TITLE)).toContainText(
    'Next: Nothing happened in it for over 7 days; answer or archive the session in Claude Desktop to settle it.',
  );
  await expect(rowNamed(page, STALE_TITLE)).not.toContainText('possibly answered');
  await expect(rowNamed(page, REVIEW_READY_TITLE)).toContainText(
    'Jira XYZ-2090 · In Progress · 1 new reply · newest reply 6h ago',
  );

  // The pull request GitHub showed awaiting review waits on others; the dirty worktree marks its roots.
  const completed = rowNamed(page, COMPLETED_TITLE);
  await expect(main.locator('[data-work-section="external-wait"]').locator(completed)).toHaveCount(1);
  await expect(completed).toContainText('PR #118 checks pending · observed 2h ago');
  const blocked = rowNamed(page, BLOCKED_TITLE);
  await expect(main.locator('[data-work-section="human-request"]').locator(blocked)).toHaveCount(1);
  await expect(blocked).toContainText(BLOCKED_QUESTION);
  await expect(blocked).toContainText('blocked · 1h ago');
  await expect(blocked).toContainText('checkout 2 modified · 1 untracked · 1 ahead · observed 40m ago');
  await expect(blocked).not.toContainText('auto title');
  await expect(main.locator('[data-work-section="optional-lead"]').locator(rowNamed(page, PROPOSAL_TITLE))).toHaveCount(
    1,
  );
  await expect(rowNamed(page, PROPOSAL_TITLE)).toContainText(
    'Jira XYZ-1998 read failed (unauthenticated) · observed 30m ago',
  );
  await expectAxeClean(page);

  await blocked.click();
  await expect.poll(() => searchParam(page, 'root')).toBe(BLOCKED_ROOT_ID);
  const aside = main.locator('[data-work-aside]');
  await expect(aside.locator('[data-work-detail]')).toHaveAttribute('data-work-detail', BLOCKED_ROOT_ID);
  await expect(aside.getByText('title: automatic', { exact: true })).toBeVisible();
  await expect(aside.locator('[data-work-question]')).toHaveText(BLOCKED_QUESTION);
  await expect(aside).toContainText(
    `Declared by the session at ${BLOCKED_DECLARED_AT}; its current state is unobserved.`,
  );
  await expect(aside).toContainText(DIRTY_WORKTREE_INTERPRETATION);
  await expect(aside.getByRole('heading', { level: 4, name: 'Claude Desktop metadata' })).toBeVisible();
  await expect(aside.getByRole('heading', { level: 4, name: 'Local checkout' })).toBeVisible();
  await expect(aside).toContainText('on fixture/checkout-3: 2 modified · 1 untracked · 1 ahead');
  await expect(aside).toContainText('3 child sessions · 0 blocked · 1 review ready · 2 completed');
  // This composition serves no revision, so no root joins a Session: the detail says so instead of
  // offering a transcript or a review target, and the routing simulation stays unreachable here.
  await expect(aside).toContainText('Transcript not collected yet; there is no session detail to open.');
  await expect(aside).toContainText('No collected transcript identifies a review target for this root.');
  await expect(aside.getByRole('button', { name: 'Run simulation' })).toHaveCount(0);
  await expectAxeClean(page);
});

test('names the pull requests and Jira issues that may answer, wait on or contradict a declaration', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const main = page.getByRole('main');

  // GitHub showed the merge after the request to push and merge: a possible answer, never a closure.
  const mergedBefore = await openWorkRoot(page, MERGED_BEFORE_ROOT_ID);
  await expect(mergedBefore.getByRole('heading', { level: 2, name: MERGED_BEFORE_TITLE })).toBeVisible();
  await expect(mergedBefore).toContainText('The session stopped on a question: Push the fix and merge it.');
  await expect(mergedBefore).toContainText(MERGED_BEFORE_INTERPRETATION);
  await expect(mergedBefore).toContainText(RECONSIDERED_UNCERTAINTY);
  await expect(mergedBefore).toContainText(MERGED_INTERPRETATION);
  await expect(mergedBefore).toContainText(JIRA_DIFFERS_INTERPRETATION);
  await expect(mergedBefore.getByRole('heading', { level: 4, name: 'GitHub' })).toBeVisible();
  await expect(mergedBefore.getByRole('heading', { level: 4, name: 'Jira' })).toBeVisible();
  await expect(mergedBefore).toContainText(
    'Declared PR #90 merged on fixture/ai-usage (fix/XYZ-2101/earlier-merged-fix)',
  );
  await expect(mergedBefore).toContainText('PR #90 merged, checks success, approved');
  await expect(mergedBefore).toContainText('Jira XYZ-2101 To Do, 0 comments');
  await expect(main.locator('[data-work-section="human-request"] [data-work-root][aria-current="true"]')).toHaveCount(
    1,
  );

  // A child declared the pull request the root asked for, after the question.
  await rowNamed(page, SATISFIED_TITLE).click();
  const aside = main.locator('[data-work-aside]');
  await expect(aside).toContainText(SATISFIED_INTERPRETATION);
  await expect(aside).toContainText(
    'GitHub rejected the read of fixture/ai-usage#117 as unauthenticated at 2026-10-20T11:30:00.000Z.',
  );
  await expect(aside).toContainText('PR #117 read failed: unauthenticated');

  // A reply arrived on the issue the review-ready branch names, after the family's last activity.
  const reviewReady = await openWorkRoot(page, REVIEW_READY_ROOT_ID);
  await expect(reviewReady).toContainText(JIRA_REPLY_INTERPRETATION);
  await expect(reviewReady).toContainText(
    'Jira XYZ-2090 In Progress, 2 comments, 1 new reply since the latest activity on this key',
  );
  // Its review_ready declaration names no action: the session asks nothing, the reply is the next step.
  await expect(reviewReady.locator('[data-work-request]')).toHaveAttribute('data-work-request', 'none');
  await expect(reviewReady.locator('#work-detail-request')).toHaveText('Request · Nothing asked');
  await expect(reviewReady.locator('[data-work-next]')).toHaveText(
    'Next: Read the new Jira reply, then resume the session.',
  );

  // The open pull request awaiting review, with GitHub's own state beside the declaration.
  await rowNamed(page, COMPLETED_TITLE).click();
  await expect(aside).toContainText(COMPLETED_INTERPRETATION);
  await expect(aside).toContainText('PR #118 open, checks pending');
  await expectAxeClean(page);
});

test('serves the e2e routing context with one declared, signed-in Claude Code route', async ({ request }) => {
  const response = await request.get(ROUTING_CONTEXT_URL);
  expect(response.status()).toBe(200);
  const context = parseWorkRoutingContext(decodeRpcResponseBody(await response.text()));
  expect(context.declarations).toHaveLength(1);
  expect(context.declarations[0]).toMatchObject({
    authorization: 'allowed',
    capabilities: ['read-only-review'],
    harness: 'claude-code',
    quality: 'review-capable',
    subscription: 'verified',
  });
  expect(context.executorObservations).toHaveLength(1);
  expect(context.executorObservations[0]).toMatchObject({ authState: 'logged-in', harness: 'claude-code' });
  expect(context.declarationErrors).toEqual([]);
});

const CAPTURES_DIRECTORY_ENV = 'AI_USAGE_WORK_CAPTURES_DIR';
/** Screenshots are a review artefact, written only where the operator asks; the assertions never read them. */
const capture = async (page: Page, name: string, fullPage = true): Promise<void> => {
  const directory = process.env[CAPTURES_DIRECTORY_ENV];
  if (!directory) {
    return;
  }
  await mkdir(directory, { recursive: true });
  await page.screenshot({ fullPage, path: path.join(directory, name) });
};

const REPLACED_ROOT_ID = 'local_fixture-answered-root';
const REPLACED_TITLE = 'Fixture: settle the layout';
const REPLACED_CURRENT_QUESTION = 'Delete the superseded layout branch now?';
const REPLACED_EARLIER_INTERPRETATION =
  'Declaration replaced: the question “Keep the compact layout or the airy one?” (asked 2026-10-20T07:00:00.000Z) was replaced by the session’s declaration at 2026-10-20T09:00:00.000Z.';
const REPLIED_TITLE = 'Fixture: export column wording';
const UNRELATED_TITLE = 'Fixture: settings panel naming';
const OFFERS_TITLE = 'Fixture: follow-ups after the import';
const LINKED_COMPLETION_ROOT_ID = 'local_fixture-handled-root';
const LINKED_COMPLETION_TITLE = 'Fixture: release checklist';
const OLD_SUBJECT_QUERY = 'routine session 11';

test('keeps questions pending after dated messages, replacement declarations and linked completion', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/work/sessions');
  await waitForHydratedWork(page);
  const main = page.getByRole('main');
  // Per harness, what was read: declared waits from the Desktop registry only (ADR 0059).
  await expect(main.locator('[data-work-coverage] [data-work-harness-coverage="claude-desktop"]')).toContainText(
    'Claude Desktop registry · declared waits: collected',
  );
  await expect(main.locator('[data-work-coverage] [data-work-harness-coverage="codex"]')).toHaveText(CODEX_COVERAGE);
  await expect(main.locator('[data-work-coverage] [data-work-harness-coverage="other"]')).toHaveText(
    'Other harnesses: not read here',
  );

  // Q2 replaced Q1. The replacement is observed activity and establishes no answer or decision.
  const replacement = rowNamed(page, REPLACED_TITLE);
  await expect(main.locator('[data-work-section="human-request"]').locator(replacement)).toHaveCount(1);
  await expect(replacement).toHaveAttribute('data-work-standing', 'current');
  await expect(replacement).toContainText(REPLACED_CURRENT_QUESTION);
  await expect(replacement.locator('[data-work-decision]')).toHaveCount(0);
  await expect(replacement.locator('[data-work-observed-activity]')).toContainText(REPLACED_EARLIER_INTERPRETATION);
  await expect(replacement.locator('[data-work-next]')).toHaveText('Next: Answer in Claude Desktop.');

  // An unrelated pull request merged after the question changes nothing: a current block.
  const unrelated = rowNamed(page, UNRELATED_TITLE);
  await expect(unrelated).toHaveAttribute('data-work-standing', 'current');
  await expect(unrelated).toContainText('PR #131 merged · observed 1h ago');
  await expect(main.locator('[data-work-reconsider]').locator(unrelated)).toHaveCount(0);

  // A dated message and a completed linked session do not establish an answer.
  const replied = rowNamed(page, REPLIED_TITLE);
  await expect(main.locator('[data-work-section="human-request"]').locator(replied)).toHaveCount(1);
  await expect(replied).toHaveAttribute('data-work-standing', 'reconsider');
  await expect(main.locator('[data-work-reconsider]').locator(replied)).toHaveCount(1);
  await expect(replied).toContainText('Rename the export column to “cost (approx.)”?');
  await expect(replied).not.toContainText('Answered in Claude Desktop');
  await expect(replied.locator('[data-work-decision]')).toHaveCount(0);
  // The replay's frameHoursAgo=2 dates the message at 10:00, after its 09:30 question.
  await expect(replied.locator('[data-work-observed-activity]')).toContainText('2026-10-20T10:00:00.000Z');
  await expect(replied.locator('[data-work-observed-activity]')).toContainText('asked 2026-10-20T09:30:00.000Z');
  const linkedCompletion = rowNamed(page, LINKED_COMPLETION_TITLE);
  await expect(main.locator('[data-work-reconsider]').locator(linkedCompletion)).toHaveCount(1);
  await expect(linkedCompletion.locator('[data-work-standing-marker]')).toHaveText('Older declaration to reconsider');
  await expect(linkedCompletion.locator('[data-work-decision]')).toHaveCount(0);

  // A later message does not resolve an offer; only the expired offer stops being pending.
  const offers = rowNamed(page, OFFERS_TITLE);
  await expect(main.locator('[data-work-section="optional-lead"]').locator(offers)).toHaveCount(1);
  await expect(offers).toContainText('proposals 2 open / 0 resolved / 1 no longer pending');
  await capture(page, 'work-e2e-1440-arrival.png');
  await expectAxeClean(page);

  // The detail reads request, context, dated activity and next action before the diagnostics.
  const aside = await openWorkRoot(page, REPLACED_ROOT_ID);
  await expect(aside.locator('[data-work-request]')).toHaveAttribute('data-work-request', 'current');
  await expect(aside.locator('[data-work-question]')).toHaveText(REPLACED_CURRENT_QUESTION);
  await expect(aside.locator('[data-work-decision]')).toHaveCount(0);
  await expect(aside).toContainText(REPLACED_EARLIER_INTERPRETATION);
  await expect(aside).toContainText('Earlier declaration, blocked: Keep the compact layout or the airy one?');
  const order = await aside.evaluate((element) =>
    [
      '[data-work-question]',
      '[data-work-context]',
      '[data-work-observed-activity]',
      '[data-work-next]',
      '#work-detail-facts',
    ].map((selector) => element.querySelector(selector)?.getBoundingClientRect().top ?? Number.NaN),
  );
  expect(order.every((top) => Number.isFinite(top))).toBe(true);
  expect([...order].sort((left, right) => left - right)).toEqual(order);
  await capture(page, 'work-e2e-1440-detail-replaced.png');
  const linkedDetail = await openWorkRoot(page, LINKED_COMPLETION_ROOT_ID);
  await expect(linkedDetail.locator('[data-work-request]')).toHaveAttribute('data-work-request', 'reconsider');
  await expect(linkedDetail).toContainText(
    'Older declaration to reconsider: work continued after the question in “Fixture: fix the flaky export test”',
  );
  await expect(linkedDetail).toContainText('Linked session declared completed: Finished the requested change.');
  await expectAxeClean(page);
});

test('shows Codex sessions apart: wait unknown, never folded under a Desktop root, never a request (ADR 0059)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/work/sessions');
  await waitForHydratedWork(page);
  const main = page.getByRole('main');
  const section = main.locator('[data-work-section="not-observable"]');
  await expect(section.getByRole('heading', { level: 2, name: CODEX_TITLE, exact: true })).toBeVisible();
  await expect(section.locator('header')).toContainText(
    'Whether one waits on you is unknown — not declared by this harness, which is not the same as nothing pending.',
  );
  await expect(section.locator('header')).not.toContainText('Declared by the session; current state unobserved.');
  // Most recently active first; every row says its wait is unknown, in words.
  await expect(sectionRows(page, 'not-observable')).toHaveCount(CODEX_ROOTS);
  await expect(sectionRows(page, 'not-observable').nth(0)).toContainText(CODEX_WORKTREE_TITLE);
  await expect(sectionRows(page, 'not-observable').nth(1)).toContainText(CODEX_ROOT_TITLE);
  await expect(sectionRows(page, 'not-observable').nth(2)).toContainText(CODEX_ORPHAN_TITLE);
  for (const index of [0, 1, 2]) {
    const row = sectionRows(page, 'not-observable').nth(index);
    await expect(row).toHaveAttribute('data-work-standing', 'not-declared');
    await expect(row.locator('[data-work-not-declared]')).toHaveText('wait not declared');
    await expect(row).toContainText('wait unknown · not declared by Codex');
  }
  // The dirty shared worktree is a fact on the Codex row too; it does not make it a request.
  const worktree = rowNamed(page, CODEX_WORKTREE_TITLE);
  // Codex records the directory alone: the row is labelled by it, no origin checkout is inferred.
  await expect(worktree).toContainText('checkout-3 · fixture/checkout-3');
  await expect(worktree).toContainText('checkout 2 modified · 1 untracked · 1 ahead · observed 40m ago');
  await expect(main.locator('[data-work-section="human-request"]').locator(worktree)).toHaveCount(0);
  await expect(rowNamed(page, CODEX_ROOT_TITLE)).toContainText('children 2');
  await capture(page, 'work-e2e-1440-codex-section.png');
  await expectAxeClean(page);

  // The harness filter narrows to Codex alone and says what it searched.
  await main.locator('[data-work-filters]').getByRole('button', { name: CODEX_CHIP_PATTERN }).click();
  await expect.poll(() => searchParam(page, 'harness')).toBe('codex');
  await expect(main.locator('[data-work-root]')).toHaveCount(CODEX_ROOTS);
  await expect(main.locator('[data-work-search-coverage]')).toContainText(
    `${CODEX_ROOTS} of ${ROOTS_SHOWN} roots match,`,
  );

  // The detail: unknown standing, the children Codex linked, the gap of a parent never collected.
  await rowNamed(page, CODEX_ROOT_TITLE).click();
  const aside = main.locator('[data-work-aside]');
  await expect(aside.locator('[data-work-request]')).toHaveAttribute('data-work-request', 'not-declared');
  await expect(aside).toContainText('Request · Unknown — not declared by this harness');
  await expect(aside.locator('[data-work-not-declared-detail]')).toContainText(
    'Codex records no turn declaration for its sessions: whether this one waits on you is unknown — not declared by this harness.',
  );
  await expect(aside).toContainText(
    '2 child sessions · linked by their declared parent in Codex; their outcomes are not declared',
  );
  await expect(aside).not.toContainText('0 blocked · 0 review ready');
  await expect(aside.locator('[data-work-next]')).toHaveText(
    'Next: Check the session in Codex; this view cannot tell whether it waits on you.',
  );
  await expect(aside.getByRole('link', { name: 'Open session detail' })).toBeVisible();
  await capture(page, 'work-e2e-1440-codex-detail.png');
  await expectAxeClean(page);
  await rowNamed(page, CODEX_ORPHAN_TITLE).click();
  await expect(aside).toContainText(
    'Started from a Codex session that is not in the served report; it stands as its own root.',
  );
});

test('a search covers the ranking and says what it did not search; earlier questions are searchable', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/work/sessions');
  await waitForHydratedWork(page);
  const main = page.getByRole('main');
  const status = main.locator('[data-work-search-coverage]');
  await expect(status).toHaveText(`${ROOTS_SHOWN} roots shown · ${HIDDEN_ROOTS} older root hidden (30-day window).`);

  // The old subject sits behind the window: the empty result is a statement about the ranking.
  await page.getByRole('searchbox').fill(OLD_SUBJECT_QUERY);
  await expect.poll(() => searchParam(page, 'q')).toBe(OLD_SUBJECT_QUERY);
  await expect(status).toHaveText(
    `0 of ${ROOTS_SHOWN} roots match, searched among the ${ROOTS_SHOWN} shown · not searched: ${HIDDEN_ROOTS} older root hidden (30-day window).`,
  );
  await expect(
    main.getByText('No root in this ranking matches these filters; what was not searched is listed above.'),
  ).toBeVisible();
  await capture(page, 'work-e2e-1440-search-old-subject.png', false);

  // An earlier replaced question remains searchable by its own words; replacement is not an answer.
  await page.getByRole('searchbox').fill('compact layout');
  await expect(status).toContainText(`1 of ${ROOTS_SHOWN} roots match,`);
  await expect(rowNamed(page, REPLACED_TITLE)).toHaveCount(1);

  // Keyboard: from the last row before them, ArrowDown continues into the roots to reconsider. That
  // row is the review-ready root a Jira reply keeps: it asks nothing, so it is no current block.
  await page.getByRole('searchbox').fill('');
  await expect(status).toContainText(`${ROOTS_SHOWN} roots shown`);
  const current = main.locator('[data-work-section="human-request"] ul').first().locator('[data-work-root]');
  await expect(current.last()).toHaveAttribute('data-work-root', REVIEW_READY_ROOT_ID);
  await current.last().focus();
  await page.keyboard.press('ArrowDown');
  await expect(main.locator('[data-work-reconsider] [data-work-root]').first()).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(() => searchParam(page, 'root')).not.toBeNull();
  await expect(main.locator('[data-work-aside] [data-work-request]')).toHaveAttribute(
    'data-work-request',
    'reconsider',
  );
  await capture(page, 'work-e2e-1440-detail-reconsider.png');
});

test('a failed declared-outcomes read names its cause, and its Retry keeps focus until the read answers', async ({
  page,
}) => {
  await page.goto('/work/sessions');
  await waitForHydratedWork(page);
  let failing = true;
  let releaseRetry: (() => void) | undefined;
  const retryHeld = new Promise<void>((resolve) => {
    releaseRetry = resolve;
  });
  await page.route(`**${WORK_ATTENTION_PATH}`, async (route) => {
    if (failing) {
      failing = false;
      // The procedure's declared error, as the server answers a store this version cannot read.
      await route.fulfill({
        body: encodeRpcResponseBody({
          code: 'IncompatibleStore',
          data: {},
          defined: true,
          message: 'The usage store is not compatible with this version of the application.',
          status: 500,
        }),
        contentType: 'application/json',
        headers: { 'x-ai-usage-expected-error': 'shell-route' },
        status: 500,
      });
      return;
    }
    await retryHeld;
    await route.continue();
  });
  // A new history window is a read the browser asks for itself.
  const main = page.getByRole('main');
  await main.locator('[data-work-project-context] > summary').click();
  await main.getByRole('combobox', { name: 'History window' }).selectOption('180');
  await main.getByRole('button', { name: 'Read project context', exact: true }).click();
  await expect(main.getByText('Declared outcomes are unavailable', { exact: true })).toBeVisible();
  const failure = main.locator('[data-work-read-failure]');
  await expect(failure.getByRole('alert')).toContainText(
    'The usage store is not compatible with this version of the application.',
  );
  const retry = failure.getByRole('region', { name: 'Declared outcomes' }).getByRole('button', { name: 'Retry' });
  await retry.focus();
  await page.keyboard.press('Enter');
  await expect(retry).toHaveAttribute('aria-disabled', 'true');
  await expect(retry).toBeFocused();
  await expect(failure.getByRole('alert')).toContainText('not compatible with this version');
  await expectAxeClean(page);
  releaseRetry?.();
  await expect(main.getByText('Declared outcomes are unavailable', { exact: true })).toHaveCount(0);
  await expect(rowNamed(page, BLOCKED_TITLE)).toHaveCount(1);
});

test('declared outcomes whose refresh fails keep the last ranking and say it may be out of date, with a Retry', async ({
  page,
}) => {
  await page.clock.install();
  await page.goto('/work/sessions');
  await waitForHydratedWork(page);
  await expect(rowNamed(page, BLOCKED_TITLE)).toHaveCount(1);
  let failing = true;
  await page.route(`**${WORK_ATTENTION_PATH}`, async (route) => {
    if (failing) {
      await route.fulfill({
        body: encodeRpcResponseBody({
          code: 'Unavailable',
          data: {},
          defined: true,
          message: 'Work attention is unavailable.',
          status: 500,
        }),
        contentType: 'application/json',
        headers: { 'x-ai-usage-expected-error': 'shell-route' },
        status: 500,
      });
      return;
    }
    await route.continue();
  });
  // The collection-facts policy asks declared outcomes again once a minute.
  await page.clock.fastForward('01:05');
  const main = page.getByRole('main');
  const failure = main.locator('[data-work-read-failure]');
  await expect(failure.getByRole('alert')).toContainText('Work attention is unavailable.');
  await expect(failure.getByRole('alert')).toContainText('may be out of date');
  await expect(rowNamed(page, BLOCKED_TITLE)).toHaveCount(1);
  await expectAxeClean(page);
  failing = false;
  await failure.getByRole('region', { name: 'Declared outcomes' }).getByRole('button', { name: 'Retry' }).click();
  await expect(main.locator('[data-work-read-failure]')).toHaveCount(0);
  await expect(rowNamed(page, BLOCKED_TITLE)).toHaveCount(1);
});

test("one history window's failed declared outcomes are not shown while another window is read", async ({ page }) => {
  await page.goto('/work/sessions');
  await waitForHydratedWork(page);
  await expect(rowNamed(page, BLOCKED_TITLE)).toHaveCount(1);
  let failing = true;
  let releaseNext: (() => void) | undefined;
  const nextHeld = new Promise<void>((resolve) => {
    releaseNext = resolve;
  });
  await page.route(`**${WORK_ATTENTION_PATH}`, async (route) => {
    if (failing) {
      failing = false;
      await route.fulfill({
        body: encodeRpcResponseBody({
          code: 'Unavailable',
          data: {},
          defined: true,
          message: 'Work attention is unavailable.',
          status: 500,
        }),
        contentType: 'application/json',
        headers: { 'x-ai-usage-expected-error': 'shell-route' },
        status: 500,
      });
      return;
    }
    await nextHeld;
    await route.continue();
  });
  const main = page.getByRole('main');
  await main.locator('[data-work-project-context] > summary').click();
  const windowSelect = main.getByRole('combobox', { name: 'History window' });
  const readContext = main.getByRole('button', { name: 'Read project context', exact: true });
  await windowSelect.selectOption('180');
  await readContext.click();
  const failure = main.locator('[data-work-read-failure]');
  await expect(failure.getByRole('alert')).toContainText('Work attention is unavailable.');
  await windowSelect.selectOption('365');
  await readContext.click();
  // The 365-day window is being read: the 180-day failure and its Retry are not its own.
  await expect(main.getByText('Reading declared outcomes…', { exact: true })).toBeVisible();
  await expect(failure).toHaveCount(0);
  releaseNext?.();
  await expect(rowNamed(page, BLOCKED_TITLE)).toHaveCount(1);
  await expect(failure).toHaveCount(0);
});

test("the server's declared-outcomes failure is not shown while the browser reads another window", async ({ page }) => {
  // A document load whose history window is out of bounds: the server load hands the page its failure.
  await page.goto('/work/sessions?context-days=0');
  await waitForHydratedWork(page);
  const main = page.getByRole('main');
  const serverMessage = 'Choose a history window from 1 to 3650 days.';
  await expect(main.getByText('Declared outcomes are unavailable', { exact: true })).toBeVisible();
  let releaseNext: (() => void) | undefined;
  const nextHeld = new Promise<void>((resolve) => {
    releaseNext = resolve;
  });
  await page.route(`**${WORK_ATTENTION_PATH}`, async (route) => {
    await nextHeld;
    await route.continue();
  });
  await main.locator('[data-work-project-context] > summary').click();
  await main.getByRole('combobox', { name: 'History window' }).selectOption('180');
  await main.getByRole('button', { name: 'Read project context', exact: true }).click();
  // The 180-day window is being read in the browser: the server's failure named another request.
  await expect(main.getByText('Reading declared outcomes…', { exact: true })).toBeVisible();
  await expect(main.getByText('Declared outcomes are unavailable', { exact: true })).toHaveCount(0);
  await expect(main.getByText(serverMessage)).toHaveCount(0);
  releaseNext?.();
  await expect(rowNamed(page, BLOCKED_TITLE)).toHaveCount(1);
  await expect(main.getByText(serverMessage)).toHaveCount(0);
});

test('a declared-outcomes refresh that fails while the root drawer is open is said in the drawer, with its Retry', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 900 });
  await page.clock.install();
  await page.goto('/work/sessions');
  await waitForHydratedWork(page);
  await rowNamed(page, BLOCKED_TITLE).click();
  const dialog = page.getByRole('dialog', { name: 'Selected root', exact: true });
  await expect(dialog).toBeVisible();
  let failing = true;
  await page.route(`**${WORK_ATTENTION_PATH}`, async (route) => {
    if (failing) {
      await route.fulfill({
        body: encodeRpcResponseBody({
          code: 'Unavailable',
          data: {},
          defined: true,
          message: 'Work attention is unavailable.',
          status: 500,
        }),
        contentType: 'application/json',
        headers: { 'x-ai-usage-expected-error': 'shell-route' },
        status: 500,
      });
      return;
    }
    await route.continue();
  });
  // The collection-facts policy asks declared outcomes again once a minute.
  await page.clock.fastForward('01:05');
  const failure = dialog.locator('[data-work-read-failure]');
  await expect(failure.getByRole('alert')).toContainText('Work attention is unavailable.');
  await expect(failure.getByRole('alert')).toContainText('may be out of date');
  // One region only: the modal drawer hides the page behind it.
  await expect(page.locator('[data-work-read-failure]')).toHaveCount(1);
  await expect(dialog.locator('[data-work-question]')).toContainText(BLOCKED_QUESTION);
  await expectAxeClean(page);
  failing = false;
  const retry = failure.getByRole('region', { name: 'Declared outcomes' }).getByRole('button', { name: 'Retry' });
  await retry.focus();
  await expect(retry).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-work-read-failure]')).toHaveCount(0);
  await expect(dialog).toBeVisible();
});

// A Retry that held focus hands it to what came back when its failure leaves the page, whether the Retry or
// another read made the read answer; focus the reader moved elsewhere stays there.
test.describe('focus after a declared-outcomes failure leaves', () => {
  const attentionUnavailable = {
    body: encodeRpcResponseBody({
      code: 'Unavailable',
      data: {},
      defined: true,
      message: 'Work attention is unavailable.',
      status: 500,
    }),
    contentType: 'application/json',
    headers: { 'x-ai-usage-expected-error': 'shell-route' },
    status: 500,
  };
  /** Fails declared-outcome reads until released; with `hold`, the read after the release waits for it. */
  const attentionOutage = async (page: Page) => {
    let failing = true;
    let releaseHeld: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      releaseHeld = resolve;
    });
    let holding = false;
    await page.route(`**${WORK_ATTENTION_PATH}`, async (route) => {
      if (failing) {
        await route.fulfill(attentionUnavailable);
        return;
      }
      if (holding) {
        await held;
      }
      await route.continue();
    });
    return {
      /** The reads answer again; the next one waits for `answer`. */
      hold: () => {
        failing = false;
        holding = true;
      },
      answer: () => releaseHeld?.(),
      release: () => {
        failing = false;
      },
    };
  };
  const ranking = (page: Page): Locator =>
    page.getByRole('main').getByRole('region', { name: 'Declared outcomes ranking', exact: true });
  /** A first read of a new history window fails: no ranking is on screen yet. */
  const failFirstRead = async (page: Page) => {
    await page.goto('/work/sessions');
    await waitForHydratedWork(page);
    const outage = await attentionOutage(page);
    const main = page.getByRole('main');
    await main.locator('[data-work-project-context] > summary').click();
    await main.getByRole('combobox', { name: 'History window' }).selectOption('180');
    await main.getByRole('button', { name: 'Read project context', exact: true }).click();
    await expect(main.getByText('Declared outcomes are unavailable', { exact: true })).toBeVisible();
    const retry = main
      .locator('[data-work-read-failure]')
      .getByRole('region', { name: 'Declared outcomes' })
      .getByRole('button', { name: 'Retry' });
    return { outage, retry };
  };
  /** A refresh of the ranking on screen fails: the collection-facts policy asks again once a minute. */
  const failRefresh = async (page: Page) => {
    await page.clock.install();
    await page.goto('/work/sessions');
    await waitForHydratedWork(page);
    await expect(rowNamed(page, BLOCKED_TITLE)).toHaveCount(1);
    const outage = await attentionOutage(page);
    await page.clock.fastForward('01:05');
    const failure = page.getByRole('main').locator('[data-work-read-failure]');
    await expect(failure.getByRole('alert')).toContainText('Work attention is unavailable.');
    const retry = failure.getByRole('region', { name: 'Declared outcomes' }).getByRole('button', { name: 'Retry' });
    return { failure, outage, retry };
  };

  test('a first read that answers on Retry puts focus on the ranking', async ({ page }) => {
    const { outage, retry } = await failFirstRead(page);
    outage.release();
    await retry.focus();
    await page.keyboard.press('Enter');
    await expect(rowNamed(page, BLOCKED_TITLE)).toHaveCount(1);
    await expect(ranking(page)).toBeFocused();
    await expectAxeClean(page);
  });

  test('a first read that answers on Retry leaves focus where the reader moved it meanwhile', async ({ page }) => {
    const { outage, retry } = await failFirstRead(page);
    outage.hold();
    await retry.focus();
    await page.keyboard.press('Enter');
    await expect(retry).toHaveAttribute('aria-disabled', 'true');
    const windowSelect = page.getByRole('main').getByRole('combobox', { name: 'History window' });
    await windowSelect.focus();
    outage.answer();
    await expect(rowNamed(page, BLOCKED_TITLE)).toHaveCount(1);
    await expect(windowSelect).toBeFocused();
  });

  test('a refresh that answers on Retry puts focus on the ranking kept below', async ({ page }) => {
    const { failure, outage, retry } = await failRefresh(page);
    outage.release();
    await retry.focus();
    await page.keyboard.press('Enter');
    await expect(failure).toHaveCount(0);
    await expect(ranking(page)).toBeFocused();
  });

  test('a refresh that answers on its own while Retry has focus puts focus on the ranking', async ({ page }) => {
    const { failure, outage, retry } = await failRefresh(page);
    await retry.focus();
    outage.release();
    await page.clock.fastForward('01:05');
    await expect(failure).toHaveCount(0);
    await expect(ranking(page)).toBeFocused();
  });

  test('a refresh that answers on its own leaves focus on the control the reader is on', async ({ page }) => {
    const { failure, outage } = await failRefresh(page);
    const search = page.getByRole('searchbox', { name: 'Search title, project, question, branch or PR' });
    await search.focus();
    outage.release();
    await page.clock.fastForward('01:05');
    await expect(failure).toHaveCount(0);
    await expect(search).toBeFocused();
  });

  test('a refresh that answers on Retry inside the root drawer puts focus on the drawer, not the page', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 900 });
    await page.clock.install();
    await page.goto('/work/sessions');
    await waitForHydratedWork(page);
    await rowNamed(page, BLOCKED_TITLE).click();
    const dialog = page.getByRole('dialog', { name: 'Selected root', exact: true });
    await expect(dialog).toBeVisible();
    const outage = await attentionOutage(page);
    await page.clock.fastForward('01:05');
    const failure = dialog.locator('[data-work-read-failure]');
    await expect(failure.getByRole('alert')).toContainText('Work attention is unavailable.');
    outage.release();
    await failure.getByRole('region', { name: 'Declared outcomes' }).getByRole('button', { name: 'Retry' }).focus();
    await page.keyboard.press('Enter');
    await expect(failure).toHaveCount(0);
    await expect(dialog).toBeFocused();
  });
});
