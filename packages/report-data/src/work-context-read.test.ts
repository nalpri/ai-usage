import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { canonicalInstantFromDate } from '@ai-usage/report-core/canonical-instant';
import type { FocusedReportSupport } from '@ai-usage/report-core/focused-report-query';
import type { SerializedRow } from '@ai-usage/report-core/report-data';
import {
  CLAUDE_DESKTOP_FIXTURE_PROMPT_SENTINEL,
  type ClaudeDesktopFixtureDocument,
  claudeDesktopFixtureRegistry,
} from '@ai-usage/report-core/test-fixtures/claude-desktop-sessions';
import {
  type CheckoutStatusObservation,
  type ClaudeDesktopSessionObservation,
  type PullRequestObservation,
  WORK_ATTENTION_BOUNDS,
} from '@ai-usage/report-core/work-attention';
import { parseClaudeDesktopSessionFile } from '@ai-usage/report-core/work-attention-native';
import { branchLinkKey } from '@ai-usage/report-core/work-thread';
import {
  applyWorkThreadCommand,
  importCheckoutStatusObservations,
  importClaudeDesktopSessions,
  importPullRequestObservations,
  initializeUsageStore,
  publishServedReportRevision,
  reconcileWorkBranches,
  recordWorkFactRun,
  setUsageStoreConnectionsForTesting,
  updateUsageMachineLabel,
} from '@ai-usage/usage-store/testing';
import { Effect } from 'effect';
import { assembleWorkAttention, NO_EXTERNAL_FACTS, NO_SERVED_REVISION } from './work-attention-read';
import {
  normalizeWorkContextScope,
  projectWorkContext,
  queryWorkContext,
  readWorkContext,
  WORK_CONTEXT_BOUNDS,
  WORK_CONTEXT_COVERAGE_NOTES,
  WORK_CONTEXT_DECISION_KINDS,
  type WorkContextDataset,
  type WorkContextThreadRead,
} from './work-context-read';

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

const MACHINE = 'machine-work-context';
const OTHER_MACHINE = 'machine-work-context-other';
const EPOCH = new Date('2026-10-20T12:00:00.000Z');
const REPOSITORY = '/fixture/home/work/fixture';
/** A sibling whose path shares the repository's prefix: it is another checkout, never inside it. */
const OTHER_REPOSITORY = '/fixture/home/work/fixture-elsewhere';
const SHARED_WORKTREE = `${REPOSITORY}/.claude/worktrees/checkout-3`;
const hoursBefore = (hours: number) => canonicalInstantFromDate(new Date(EPOCH.getTime() - hours * 3_600_000));

const registryOf = (repository: string, variant: 'minimal' | 'representative') =>
  claudeDesktopFixtureRegistry({
    cliSessionIdWithTranscript: 'cli-fixture-transcript',
    epoch: EPOCH,
    repository,
    variant,
  });

const parse = (entry: ClaudeDesktopFixtureDocument, machineId: string): ClaudeDesktopSessionObservation | null => {
  const result = parseClaudeDesktopSessionFile(entry.document, {
    accountDirectory: entry.account,
    fileModifiedAt: entry.modifiedAt.toISOString(),
    machineId,
    observedAt: entry.modifiedAt.toISOString(),
    organizationDirectory: entry.organization,
    relativeFilePath: `.config/Claude/claude-code-sessions/${entry.account}/${entry.organization}/${entry.fileName}`,
  });
  return result.kind === 'observation' ? result.observation : null;
};

/** One sweep of the registry as the collector would normalize it, imported the way the engine does. */
const sweep = async (
  dbPath: string,
  machineId: string,
  documents: readonly ClaudeDesktopFixtureDocument[],
  at: Date,
): Promise<void> => {
  const observations = documents.flatMap((entry) => {
    const observation = parse(entry, machineId);
    return observation === null ? [] : [observation];
  });
  await Effect.runPromise(
    importClaudeDesktopSessions({
      collectedAt: at,
      completeness: {
        filesParsed: observations.length,
        filesSeen: documents.length,
        rejected: 0,
        truncated: false,
        unsupported: documents.length - observations.length,
      },
      dbPath,
      machineId,
      observations,
    }),
  );
};

const pullRequestObservation = (number: number, overrides: Partial<PullRequestObservation> = {}) =>
  ({
    accountLabel: null,
    baseRef: 'fixture-main',
    checksRollup: 'pending',
    draft: false,
    headRef: `fixture/pr-${String(number)}`,
    host: 'github.com',
    machineId: MACHINE,
    mergedAt: null,
    number,
    observedAt: hoursBefore(2),
    outcome: 'observed',
    outcomeMessage: null,
    repository: 'fixture/ai-usage',
    reviewDecision: null,
    state: 'OPEN',
    title: `Fixture pull request ${String(number)}`,
    updatedAt: hoursBefore(3),
    url: `https://github.com/fixture/ai-usage/pull/${String(number)}`,
    ...overrides,
  }) satisfies PullRequestObservation;

const dirtyWorktree: CheckoutStatusObservation = {
  ahead: 1,
  behind: 0,
  branch: 'fixture/checkout-3',
  checkoutPath: SHARED_WORKTREE,
  dirty: true,
  headSha: 'e'.repeat(40),
  lastCommitAt: hoursBefore(5),
  machineId: MACHINE,
  modifiedCount: 2,
  observedAt: hoursBefore(0.5),
  outcome: 'observed',
  stagedCount: 0,
  untrackedCount: 1,
  upstream: null,
};

/**
 * The representative registry (two sweeps, so earlier questions are recorded, ADR 0056) on one
 * machine, a minimal registry of another project on a second machine, one GitHub observation of
 * a declared pull request, one checkout status, and the two producers' run states.
 */
const createStore = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'work-context-read-'));
  temporaryRoots.push(root);
  const dbPath = path.join(root, 'usage-store.sqlite');
  await Effect.runPromise(initializeUsageStore({ dbPath }));
  const registry = registryOf(REPOSITORY, 'representative');
  await sweep(dbPath, MACHINE, registry.history, new Date(EPOCH.getTime() - 2.4 * 3_600_000));
  await sweep(dbPath, MACHINE, registry.documents, EPOCH);
  await sweep(dbPath, OTHER_MACHINE, registryOf(OTHER_REPOSITORY, 'minimal').documents, EPOCH);
  await Effect.runPromise(importPullRequestObservations({ dbPath, observations: [pullRequestObservation(118)] }));
  await Effect.runPromise(importCheckoutStatusObservations({ dbPath, observations: [dirtyWorktree] }));
  for (const sourceId of ['github.pull-requests', 'checkouts.status'] as const) {
    await Effect.runPromise(
      recordWorkFactRun({
        dbPath,
        disabled: false,
        failed: 0,
        machineId: MACHINE,
        message: null,
        observed: 1,
        ranAt: hoursBefore(0.5),
        sourceId,
      }),
    );
  }
  return dbPath;
};

const read = async (dbPath: string, scope: Parameters<typeof queryWorkContext>[0]['scope']) =>
  await Effect.runPromise(queryWorkContext({ dbPath, now: EPOCH, scope }));

const titles = (items: readonly { readonly root: { readonly title: string } }[]) => items.map(({ root }) => root.title);

describe('WORK_CONTEXT_DECISION_KINDS', () => {
  test('lists every settling kind as a decision, in the order work.context reports them', () => {
    expect([...WORK_CONTEXT_DECISION_KINDS]).toEqual([
      'request-answered',
      'request-handled-elsewhere',
      'request-archived',
      'earlier-request-answered',
      'earlier-request-superseded',
    ]);
  });
});

describe('queryWorkContext', () => {
  test('answers what waits, what was decided and what is linked for one checkout, with coverage', async () => {
    const dbPath = await createStore();
    const context = await read(dbPath, { checkoutPath: REPOSITORY, kind: 'checkout' });

    expect(context.schemaVersion).toBe(2);
    expect(context.generatedAt).toBe(canonicalInstantFromDate(EPOCH));
    expect(context.scope).toEqual({ checkoutPath: REPOSITORY, kind: 'checkout', match: 'same-or-inside' });
    // The other project is filtered before the read budget; the stale request is kept at any age.
    expect(context.coverage.roots.inScope).toBe(context.coverage.roots.read);
    expect(context.waiting.every(({ root }) => root.project.label === 'fixture')).toBe(true);
    expect(titles(context.waiting)).toContain('Fixture: stale declaration');
    expect(titles(context.waiting)).toContain('Fixture: export column wording');

    // A current request carries its own declaration, dated, with the registry file as provenance.
    const blocked = context.waiting.find(({ root }) => root.title === 'Fixture: investigate checkout 3');
    expect(blocked?.attention).toBe('human-request');
    expect(blocked?.declared?.needsAction).toBe('Confirm whether the fixture should keep checkout 3 or delete it.');
    expect(blocked?.declaredProvenance).toMatchObject({ machineId: MACHINE, source: 'claude-desktop' });
    expect(blocked?.readings[0]?.kind).toBe('request-open');
    expect(blocked?.root.project.checkoutPath).toBe(SHARED_WORKTREE);
    // An open pull request GitHub shows awaiting review is an external wait; an open proposal is
    // an optional lead and never listed as waiting.
    const shipping = context.waiting.find(({ root }) => root.title === 'Fixture: ship the collector');
    expect(shipping?.attention).toBe('external-wait');
    expect(shipping?.readings.map(({ kind }) => kind)).toContain('external-review-pending');
    expect(titles(context.waiting)).not.toContain('Fixture: proposals pending');
    expect(context.waiting.map(({ attention }) => attention as string)).not.toContain('optional-lead');
    // Plan 137 decision 1 (a), ADR 0082: a review-ready declaration without an action is a report,
    // so the root that declared one is not waiting on the person.
    expect(titles(context.waiting)).not.toContain('Fixture: review the store migration');

    // Activity after a request and a linked child's completion are observations, not answers.
    const kinds = new Set(context.decisions.map(({ kind }) => kind));
    expect(kinds.has('earlier-request-answered')).toBe(false);
    expect(kinds.has('request-answered')).toBe(false);
    expect(kinds.has('request-handled-elsewhere')).toBe(false);
    expect(
      context.decisions.every(({ kind }) => (WORK_CONTEXT_DECISION_KINDS as readonly string[]).includes(kind)),
    ).toBe(true);
    const wording = context.waiting.find(({ root }) => root.title === 'Fixture: export column wording');
    expect(wording?.readings.map(({ kind }) => kind)).toContain('request-message-observed');
    expect(wording?.reconsidered).toBe(true);
    expect(wording?.readings.some(({ kind }) => kind === 'request-answered')).toBe(false);
    for (const wait of context.waiting) {
      expect(wait.readings.some(({ kind }) => (WORK_CONTEXT_DECISION_KINDS as readonly string[]).includes(kind))).toBe(
        false,
      );
    }

    // Linked facts: the observed pull request and its declarations, the dirty worktree, newest first.
    const observed = context.linked.pullRequests.find(({ fact }) => fact.kind === 'pull-request');
    expect(observed?.fact).toMatchObject({ number: 118, outcome: 'observed', state: 'OPEN' });
    expect(observed?.roots).toEqual(['local_fixture-completed-root']);
    const declaredNumbers = context.linked.pullRequests
      .filter(({ fact }) => fact.kind === 'declared-pull-request')
      .map(({ fact }) => fact.number);
    expect(new Set(declaredNumbers)).toEqual(new Set([90, 117, 118, 131]));
    expect(context.linked.checkouts).toHaveLength(1);
    expect(context.linked.checkouts[0]?.fact).toMatchObject({ checkoutPath: SHARED_WORKTREE, dirty: true });
    expect(context.linked.checkouts[0]?.roots.length).toBeGreaterThan(1);
    expect(context.linked.jiraIssues).toEqual([]);

    // Coverage says what was scanned and what is out of scope.
    expect(context.coverage.notes).toEqual(WORK_CONTEXT_COVERAGE_NOTES);
    expect(context.coverage.notes.map(({ code }) => code)).toContain('claude-desktop-only');
    expect(context.coverage.attention.pullRequests).toMatchObject({ lastRunAt: hoursBefore(0.5), observed: 1 });
    expect(context.coverage.attention.desktopSessions.sessionsStored).toBeGreaterThan(0);
    expect(context.coverage.attention.window.sinceDays).toBe(30);
    expect(context.truncated).toBe(true);
    expect(context.truncation).toEqual({
      bytes: false,
      dataset: false,
      omitted: {
        checkouts: 0,
        decisions: 0,
        jiraIssues: 0,
        pullRequests: 0,
        threads: 0,
        waits: 0,
        sessions: context.coverage.roots.inScope - WORK_CONTEXT_BOUNDS.maxSessions,
      },
    });

    // Bounded and private: within the byte ceiling; no proposal brief, report or note text copied.
    const encoded = JSON.stringify(context);
    expect(new TextEncoder().encode(encoded).byteLength).toBeLessThanOrEqual(WORK_CONTEXT_BOUNDS.maxOutputBytes);
    expect(encoded).not.toContain(CLAUDE_DESKTOP_FIXTURE_PROMPT_SENTINEL);
    expect(encoded).not.toContain('Fixture child report');
    // Proposals are cited by id and date only, never by title (ADR 0058).
    for (const proposalTitle of [
      'Fixture: offer before your message',
      'Fixture: expired offer',
      'Fixture: latest offer',
    ]) {
      expect(encoded).not.toContain(proposalTitle);
    }
    expect(encoded).not.toContain(OTHER_REPOSITORY);
  });

  test('a worktree path scopes to the roots that worked in it, a sibling path to nothing', async () => {
    const dbPath = await createStore();
    const worktree = await read(dbPath, { checkoutPath: `${SHARED_WORKTREE}/`, kind: 'checkout' });
    expect(worktree.scope).toMatchObject({ checkoutPath: SHARED_WORKTREE });
    expect(worktree.coverage.roots.inScope).toBeGreaterThan(0);
    expect(titles(worktree.waiting)).toContain('Fixture: investigate checkout 3');
    expect(titles(worktree.waiting)).not.toContain('Fixture: collector branch awaiting a pull request');

    // `fixture-other` shares a prefix with `fixture` but is not inside it.
    const sibling = await read(dbPath, { checkoutPath: `${REPOSITORY}-other`, kind: 'checkout' });
    expect(sibling.coverage.roots.inScope).toBe(0);
    expect(sibling.waiting).toEqual([]);
    expect(sibling.decisions).toEqual([]);
    expect(sibling.linked).toEqual({ checkouts: [], jiraIssues: [], pullRequests: [] });
    expect(sibling.coverage.notes).toEqual(WORK_CONTEXT_COVERAGE_NOTES);
  });

  test('a project label matches the project directory name exactly, worktrees included', async () => {
    const dbPath = await createStore();
    const byLabel = await read(dbPath, { kind: 'project-label', projectLabel: 'fixture' });
    const byCheckout = await read(dbPath, { checkoutPath: REPOSITORY, kind: 'checkout' });
    expect(byLabel.scope).toEqual({ kind: 'project-label', match: 'exact', projectLabel: 'fixture' });
    expect(titles(byLabel.waiting)).toEqual(titles(byCheckout.waiting));
    expect(byLabel.decisions.length).toBe(byCheckout.decisions.length);

    const other = await read(dbPath, { kind: 'project-label', projectLabel: 'fixture-elsewhere' });
    expect(titles(other.waiting)).toEqual(['Fixture: investigate checkout 3']);
    expect(other.waiting[0]?.root.key.machineId).toBe(OTHER_MACHINE);
    expect((await read(dbPath, { kind: 'project-label', projectLabel: 'fix' })).coverage.roots.inScope).toBe(0);
  });

  test('refuses a relative path or a label that is a path, as invalid input', async () => {
    const dbPath = await createStore();
    for (const scope of [
      { checkoutPath: 'work/fixture', kind: 'checkout' as const },
      { checkoutPath: '', kind: 'checkout' as const },
      { kind: 'project-label' as const, projectLabel: '   ' },
      { kind: 'project-label' as const, projectLabel: 'work/fixture' },
    ]) {
      const result = await Effect.runPromise(Effect.result(queryWorkContext({ dbPath, now: EPOCH, scope })));
      expect(result._tag).toBe('Failure');
      if (result._tag === 'Failure') {
        expect(result.failure.reason).toBe('invalid-input');
      }
    }
  });

  test('refuses out-of-range attention bounds as invalid input before it opens the store', async () => {
    const dbPath = await createStore();
    const missingPath = path.join(path.dirname(dbPath), 'never-created', 'usage-store.sqlite');
    const scope = { checkoutPath: REPOSITORY, kind: 'checkout' as const };
    for (const bounds of [{ sinceDays: 0 }, { now: new Date(Number.NaN) }]) {
      const result = await Effect.runPromise(
        Effect.result(queryWorkContext({ dbPath: missingPath, ...bounds, scope })),
      );
      expect(result._tag).toBe('Failure');
      if (result._tag === 'Failure') {
        expect(result.failure.reason).toBe('invalid-input');
      }
    }
    expect(await Bun.file(missingPath).exists()).toBe(false);
  });
});

describe('readWorkContext', () => {
  test('returns the dataset, or a typed path-free failure for a missing store and an invalid scope', async () => {
    const dbPath = await createStore();
    const success = await readWorkContext({
      dbPath,
      now: EPOCH,
      scope: { checkoutPath: REPOSITORY, kind: 'checkout' },
    });
    expect(success.kind).toBe('success');

    const missingPath = path.join(path.dirname(dbPath), 'never-created', 'usage-store.sqlite');
    const missing = await readWorkContext({
      dbPath: missingPath,
      scope: { checkoutPath: REPOSITORY, kind: 'checkout' },
    });
    expect(missing).toEqual({
      failure: {
        code: 'store-missing',
        message: 'No usage store exists yet; the usage engine creates it on its first run.',
      },
      kind: 'error',
    });
    expect(await Bun.file(missingPath).exists()).toBe(false);

    const invalid = await readWorkContext({ dbPath, scope: { checkoutPath: 'relative', kind: 'checkout' } });
    expect(invalid.kind === 'error' && invalid.failure.code).toBe('invalid-input');
    expect(JSON.stringify(invalid)).not.toContain(dbPath);

    const controller = new AbortController();
    controller.abort();
    const cancelled = await readWorkContext({
      dbPath,
      scope: { checkoutPath: REPOSITORY, kind: 'checkout' },
      signal: controller.signal,
    });
    expect(cancelled.kind === 'error' && cancelled.failure.code).toBe('cancelled');
  });
});

describe('projectWorkContext recorded paths', () => {
  test('a recorded path that is not absolute never matches a checkout scope, and is counted', () => {
    const registry = registryOf(REPOSITORY, 'minimal');
    const template = parse(registry.documents[0] as ClaudeDesktopFixtureDocument, MACHINE);
    if (template === null) {
      throw new Error('the minimal blocked root must parse');
    }
    const dataset = assembleWorkAttention({
      collectionStates: [],
      externalFacts: NO_EXTERNAL_FACTS,
      limit: 200,
      now: EPOCH,
      observations: [template],
      sessions: NO_SERVED_REVISION,
    });
    const [root] = dataset.roots;
    if (root === undefined) {
      throw new Error('the blocked root must be read');
    }
    const recorded = (checkoutPath: string, id: string) => ({
      ...root,
      desktopSessionId: id,
      key: { ...root.key, sourceSessionId: id },
      project: { ...root.project, checkoutPath },
      title: `Fixture: recorded ${id}`,
    });
    const foreign = {
      ...dataset,
      roots: [recorded('work/fixture', 'relative'), recorded('C:\\fixture\\home\\work\\fixture', 'windows')],
    };
    // Resolved against this process's working directory, the relative path would match its scope.
    for (const checkoutPath of [process.cwd(), path.parse(process.cwd()).root]) {
      const context = projectWorkContext(foreign, { checkoutPath, kind: 'checkout' });
      expect(context.waiting).toEqual([]);
      expect(context.coverage.roots).toMatchObject({ inScope: 0, unscopedPaths: 2 });
    }
    // A project label still matches them: the label is not a path.
    const byLabel = projectWorkContext(foreign, { kind: 'project-label', projectLabel: root.project.label });
    expect(byLabel.coverage.roots).toMatchObject({ inScope: 2, unscopedPaths: 0 });
  });
});

describe('projectWorkContext proposals', () => {
  test('a waiting root cites its superseded or expired proposals by id, date and kind, never by title', () => {
    const registry = registryOf(REPOSITORY, 'minimal');
    const template = parse(registry.documents[0] as ClaudeDesktopFixtureDocument, MACHINE);
    if (template === null) {
      throw new Error('the minimal blocked root must parse');
    }
    const secretTitle = 'Fixture proposal title sentinel 7f3c';
    const blocked: ClaudeDesktopSessionObservation = {
      ...template,
      latestUserFrameAt: null,
      openSuggestions: [
        {
          createdAt: hoursBefore(400),
          expiresAt: hoursBefore(200),
          id: 'suggestion-expired',
          title: secretTitle,
          tldr: `Synopsis of ${secretTitle}`,
        },
      ],
    };
    const dataset = assembleWorkAttention({
      collectionStates: [],
      externalFacts: NO_EXTERNAL_FACTS,
      limit: 200,
      now: EPOCH,
      observations: [blocked],
      sessions: NO_SERVED_REVISION,
    });
    // The browser dataset carries the title inside its sentence; the context must not.
    expect(JSON.stringify(dataset)).toContain(secretTitle);
    const context = projectWorkContext(dataset, { checkoutPath: REPOSITORY, kind: 'checkout' });
    const wait = context.waiting.find(({ root }) => root.title === blocked.title);
    const expired = wait?.readings.find(({ kind }) => kind === 'proposal-expired');
    expect(expired?.evidence.map(({ kind }) => kind)).toEqual(['proposal']);
    expect(expired?.evidence[0]?.at).not.toBeNull();
    expect(JSON.stringify(context)).not.toContain(secretTitle);
  });
});

describe('projectWorkContext with Codex sessions in scope (ADR 0059)', () => {
  const codexFamily = (index: number, checkoutPath: string) => ({
    campaignKey: `codex-campaign-${String(index)}`,
    lastActiveAt: EPOCH.getTime() - index * 3_600_000,
    memberCount: 1,
    members: [
      {
        activeAt: EPOCH.getTime() - index * 3_600_000,
        branch: 'fixture/codex',
        campaignRoot: true,
        checkoutPath,
        machineId: MACHINE,
        origin: 'human',
        parentSourceSessionId: null,
        projectLabel: 'fixture',
        rowId: `row-codex-${String(index)}`,
        sourceSessionId: `codex-${String(index)}`,
        startedAt: hoursBefore(index + 1),
        title: `Fixture Codex: session ${String(index)}`,
      },
    ],
  });

  test('a Codex root is never a wait, and the coverage names per harness what was read', () => {
    const registry = registryOf(REPOSITORY, 'minimal');
    const observations = registry.documents
      .map((document) => parse(document as ClaudeDesktopFixtureDocument, MACHINE))
      .filter((observation): observation is ClaudeDesktopSessionObservation => observation !== null);
    const dataset = assembleWorkAttention({
      collectionStates: [],
      externalFacts: NO_EXTERNAL_FACTS,
      harnessSessions: {
        families: [codexFamily(1, REPOSITORY), codexFamily(2, OTHER_REPOSITORY)],
        familiesInWindow: 5,
        generatedAt: EPOCH.toISOString(),
        harness: 'codex',
        refusedRows: 0,
        revision: 'revision-1',
      },
      limit: 200,
      now: EPOCH,
      observations,
      sessions: NO_SERVED_REVISION,
    });
    expect(dataset.roots.some((root) => root.attention === 'not-observable')).toBe(true);

    const context = projectWorkContext(dataset, { checkoutPath: REPOSITORY, kind: 'checkout' });
    expect(context.waiting.every((wait) => wait.root.title !== 'Fixture Codex: session 1')).toBe(true);
    expect(context.waiting.length).toBeGreaterThan(0);
    expect(context.coverage.harnesses).toEqual({
      claudeDesktop: { inScope: context.coverage.roots.inScope - 1, reads: 'declared-waits' },
      codex: { campaignsInWindow: 5, campaignsRead: 2, cutByPage: 0, inScope: 1, reads: 'native-requests' },
    });

    // Desktop roots fill the page: the Codex roots are cut before scoping, and the context says so
    // instead of reporting them as absent from the scope.
    const desktopCount = dataset.roots.filter((root) => root.attention !== 'not-observable').length;
    const fullPage = assembleWorkAttention({
      collectionStates: [],
      externalFacts: NO_EXTERNAL_FACTS,
      harnessSessions: {
        families: [codexFamily(1, REPOSITORY), codexFamily(2, OTHER_REPOSITORY)],
        familiesInWindow: 2,
        generatedAt: EPOCH.toISOString(),
        harness: 'codex',
        refusedRows: 0,
        revision: 'revision-1',
      },
      limit: desktopCount,
      now: EPOCH,
      observations,
      sessions: NO_SERVED_REVISION,
    });
    const cut = projectWorkContext(fullPage, { checkoutPath: REPOSITORY, kind: 'checkout' });
    expect(cut.coverage.harnesses.codex).toEqual({
      campaignsInWindow: 2,
      campaignsRead: 2,
      cutByPage: 2,
      inScope: 0,
      reads: 'native-requests',
    });
    expect(cut.truncation.dataset).toBe(true);
    const notes = context.coverage.notes.map(({ code }) => code);
    expect(notes).toContain('desktop-waits-codex-sessions');
    expect(notes).not.toContain('claude-desktop-only');
    expect(context.coverage.notes.find(({ code }) => code === 'desktop-waits-codex-sessions')?.text).toContain(
      'Codex sessions include supported native structured requests',
    );

    // Without any Codex campaign read, the sentence stays the Claude Desktop one.
    const desktopOnly = projectWorkContext(
      assembleWorkAttention({
        collectionStates: [],
        externalFacts: NO_EXTERNAL_FACTS,
        limit: 200,
        now: EPOCH,
        observations,
        sessions: NO_SERVED_REVISION,
      }),
      { checkoutPath: REPOSITORY, kind: 'checkout' },
    );
    expect(desktopOnly.coverage.notes.map(({ code }) => code)).toContain('claude-desktop-only');
    expect(desktopOnly.coverage.harnesses.codex).toEqual({
      campaignsInWindow: 0,
      campaignsRead: 0,
      cutByPage: 0,
      inScope: 0,
      reads: 'native-requests',
    });
  });
});

describe('projectWorkContext bounds', () => {
  /** Thirty blocked roots in one checkout, each declaring the longest question and detail the contract admits. */
  const crowdedDataset = () => {
    const registry = registryOf(REPOSITORY, 'minimal');
    const template = parse(registry.documents[0] as ClaudeDesktopFixtureDocument, MACHINE);
    if (template === null) {
      throw new Error('the minimal blocked root must parse');
    }
    const observations: ClaudeDesktopSessionObservation[] = Array.from({ length: 30 }, (_value, index) => ({
      ...template,
      cliSessionId: `cli-crowded-${String(index)}`,
      desktopSessionId: `local_crowded-${String(index)}`,
      lastActivityAt: hoursBefore(1 + index),
      // No message after the question: each one is still a request.
      latestUserFrameAt: null,
      sideSessionNotes: [],
      spawnedFrom: null,
      title: `Fixture: crowded ${String(index)}`,
      turnSummary: {
        detail: 'd'.repeat(WORK_ATTENTION_BOUNDS.maxDetailText),
        needsAction: `${String(index)} ${'q'.repeat(WORK_ATTENTION_BOUNDS.maxDetailText - 4)}`,
        status: 'blocked',
        summarizesUuid: null,
      },
    }));
    return assembleWorkAttention({
      collectionStates: [],
      externalFacts: NO_EXTERNAL_FACTS,
      limit: 200,
      now: EPOCH,
      observations,
      sessions: NO_SERVED_REVISION,
    });
  };

  test('cuts each list at its count bound and the whole answer at its byte ceiling, and says so', () => {
    const dataset = crowdedDataset();
    expect(dataset.roots).toHaveLength(30);
    const context: WorkContextDataset = projectWorkContext(dataset, { checkoutPath: REPOSITORY, kind: 'checkout' });
    expect(context.coverage.roots.inScope).toBe(30);
    expect(context.waiting.length).toBeLessThanOrEqual(WORK_CONTEXT_BOUNDS.maxWaits);
    expect(context.waiting.length + context.truncation.omitted.waits).toBe(30);
    expect(context.truncated).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(context)).byteLength).toBeLessThanOrEqual(
      WORK_CONTEXT_BOUNDS.maxOutputBytes,
    );
    // The most recent requests are the ones kept.
    expect(context.waiting[0]?.root.title).toBe('Fixture: crowded 0');
  });

  test('drops the least urgent items first when the encoding is over the ceiling', () => {
    const dataset = crowdedDataset();
    // Inflate every root's interpretation texts so twenty waits no longer fit.
    const inflated = {
      ...dataset,
      roots: dataset.roots.map((root) => ({
        ...root,
        interpretations: root.interpretations.map((interpretation) => ({
          ...interpretation,
          text: `${interpretation.text} ${'x'.repeat(2000)}`,
        })),
      })),
    };
    const context = projectWorkContext(inflated, { checkoutPath: REPOSITORY, kind: 'checkout' });
    expect(context.truncation.bytes).toBe(true);
    expect(context.waiting.length).toBeLessThan(WORK_CONTEXT_BOUNDS.maxWaits);
    expect(context.waiting.length + context.truncation.omitted.waits).toBe(30);
    expect(new TextEncoder().encode(JSON.stringify(context)).byteLength).toBeLessThanOrEqual(
      WORK_CONTEXT_BOUNDS.maxOutputBytes,
    );
  });

  test('throws a RangeError for a scope it cannot apply', () => {
    expect(() => projectWorkContext(crowdedDataset(), { checkoutPath: 'relative/path', kind: 'checkout' })).toThrow(
      RangeError,
    );
  });
});

describe('project context scope before read budgets', () => {
  test('finds a project behind 600 unrelated roots and keeps its scoped coverage honest', async () => {
    const dbPath = await createStore();
    const template = parse(registryOf(REPOSITORY, 'minimal').documents[0] as ClaudeDesktopFixtureDocument, MACHINE);
    if (template === null) {
      throw new Error('fixture must parse');
    }
    const observations = Array.from({ length: 600 }, (_, index) => ({
      ...template,
      cliSessionId: `cli-crowd-${index}`,
      desktopSessionId: `local_crowd-${index}`,
      cwd: OTHER_REPOSITORY,
      originCwd: OTHER_REPOSITORY,
      worktreePath: null,
      lastActivityAt: hoursBefore(0.01),
      latestUserFrameAt: null,
      spawnedFrom: null,
      title: `Other project ${index}`,
    }));
    await Effect.runPromise(
      importClaudeDesktopSessions({
        dbPath,
        machineId: MACHINE,
        collectedAt: EPOCH,
        completeness: {
          filesParsed: observations.length,
          filesSeen: observations.length,
          rejected: 0,
          truncated: false,
          unsupported: 0,
        },
        observations,
      }),
    );
    const context = await read(dbPath, { checkoutPath: REPOSITORY, kind: 'checkout' });
    expect(titles(context.waiting)).toContain('Fixture: investigate checkout 3');
    const byLabel = await read(dbPath, { kind: 'project-label', projectLabel: 'fixture' });
    expect(titles(byLabel.waiting)).toContain('Fixture: investigate checkout 3');
    expect(context.coverage.scopeAppliedBeforeBounds).toBe(true);
    expect(context.coverage.roots.read).toBeLessThan(WORK_ATTENTION_BOUNDS.maxRoots);
    expect(context.truncation.dataset).toBe(false);
  });
});

describe('explicit historical and multi-checkout context', () => {
  test('exposes an old exploration with an explicit window and known worktrees without merging sessions', async () => {
    const dbPath = await createStore();
    const template = parse(registryOf(REPOSITORY, 'minimal').documents[0] as ClaudeDesktopFixtureDocument, MACHINE);
    if (template === null) {
      throw new Error('fixture must parse');
    }
    const observations: ClaudeDesktopSessionObservation[] = [
      '/fixture/worktree-a',
      '/other/worktree-b',
      '/other/worktree-b-sibling',
    ].map((cwd, index) => ({
      ...template,
      cliSessionId: `cli-exploration-${index}`,
      desktopSessionId: `local_exploration-${index}`,
      cwd,
      originCwd: null,
      worktreePath: null,
      createdAt: hoursBefore(120 * 24 + 1),
      lastActivityAt: hoursBefore(120 * 24),
      latestUserFrameAt: null,
      spawnedFrom: null,
      title: `Existing exploration ${index}`,
      turnSummary: null,
      declaredPullRequests: [],
    }));
    await Effect.runPromise(
      importClaudeDesktopSessions({
        dbPath,
        machineId: MACHINE,
        collectedAt: EPOCH,
        completeness: {
          filesParsed: observations.length,
          filesSeen: observations.length,
          rejected: 0,
          truncated: false,
          unsupported: 0,
        },
        observations,
      }),
    );
    const scope = { checkoutPaths: ['/fixture/worktree-a', '/other/worktree-b'], kind: 'checkouts' as const };
    const recent = await Effect.runPromise(queryWorkContext({ dbPath, now: EPOCH, scope }));
    expect(recent.sessions).toEqual([]);
    expect(recent.coverage.attention.window.excludedRoots).toBe(2);
    const historical = await Effect.runPromise(queryWorkContext({ dbPath, now: EPOCH, scope, sinceDays: 180 }));
    expect(new Set(titles(historical.sessions))).toEqual(new Set(['Existing exploration 0', 'Existing exploration 1']));
    expect(historical.waiting).toEqual([]);
    expect(historical.scope).toEqual({ ...scope, match: 'same-or-inside' });
    expect(historical.coverage.attention.window.sinceDays).toBe(180);
    expect(historical.sessions.every(({ root }) => root.key.sourceSessionId.startsWith('cli-exploration-'))).toBe(true);
    expect(historical.truncated).toBe(false);
  });

  test('refuses unbounded checkout scopes and invalid exploration windows with typed failures', async () => {
    const dbPath = await createStore();
    for (const checkoutPaths of [[], Array.from({ length: 11 }, (_, index) => `/fixture/${index}`), ['relative']]) {
      const result = await readWorkContext({ dbPath, scope: { kind: 'checkouts', checkoutPaths } });
      expect(result).toMatchObject({ kind: 'error', failure: { code: 'invalid-input' } });
    }
    for (const sinceDays of [0, 3651, 0.5]) {
      const result = await readWorkContext({
        dbPath,
        scope: { kind: 'checkout', checkoutPath: REPOSITORY },
        sinceDays,
      });
      expect(result).toMatchObject({ kind: 'error', failure: { code: 'invalid-input' } });
    }
  });
});

describe('candidate Work threads (plan 151)', () => {
  const THREAD_REPO = '/fixture/threads/repo';
  const branchKey = (ref: string) => branchLinkKey({ host: 'git.fixture.test', repository: 'owner/repo', ref });

  const threadStore = async (): Promise<string> => {
    const root = await mkdtemp(path.join(tmpdir(), 'work-context-threads-'));
    temporaryRoots.push(root);
    const dbPath = path.join(root, 'usage-store.sqlite');
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine: { id: MACHINE, label: 'Thread fixture' } }));
    return dbPath;
  };

  const createThread = async (dbPath: string, title: string, refs: readonly string[], note: string | null = null) => {
    const created = await Effect.runPromise(
      applyWorkThreadCommand({
        command: {
          commandId: randomUUID(),
          intent: 'change',
          links: refs.map((ref) => ({ key: branchKey(ref), kind: 'branch' as const })),
          objective: `Objective of ${title}`,
          op: 'create',
          projectLabel: 'repo',
          title,
        },
        dbPath,
        machineId: MACHINE,
        now: hoursBefore(48),
      }),
    );
    if (!created.ok) {
      throw new Error(created.failure);
    }
    if (note !== null) {
      await Effect.runPromise(
        applyWorkThreadCommand({
          command: { commandId: randomUUID(), note, op: 'set-note', threadId: created.threadId },
          dbPath,
          machineId: MACHINE,
          now: hoursBefore(47),
        }),
      );
    }
    return created.threadId;
  };

  /** Served Codex rows that recorded `owner/repo` and one branch each, then the engine's branch index. */
  const publishSessions = async (
    dbPath: string,
    sessions: readonly { readonly id: string; readonly ref: string; readonly sourcePath: string }[],
  ) => {
    const rows: SerializedRow[] = sessions.map(({ id, ref, sourcePath }) => ({
      activeDate: hoursBefore(1),
      calls: 1,
      costActual: null,
      costApprox: 0,
      costKnown: true,
      date: hoursBefore(2),
      durationMs: 1,
      endDate: hoursBefore(1),
      freshTokens: 0,
      harness: 'codex',
      lineDelta: null,
      linesAdded: null,
      linesDeleted: null,
      model: 'fixture',
      name: id,
      origin: 'human',
      project: 'repo',
      provider: 'fixture',
      sessionLabel: id,
      source: {
        harnessKey: 'codex',
        launchMode: 'interactive',
        machineId: MACHINE,
        machineLabel: 'Thread fixture',
        rootSourceSessionId: id,
        sourcePath,
        sourceSessionId: id,
        vcs: {
          branches: [
            {
              firstObservedAt: hoursBefore(2),
              lastObservedAt: hoursBefore(2),
              name: ref,
              provenance: 'harness-recorded',
              webUrl: null,
            },
          ],
          headCommit: null,
          partial: false,
          pullRequests: [],
          repository: {
            host: 'git.fixture.test',
            ownerPath: 'owner/repo',
            provenance: 'harness-recorded',
            webUrl: null,
          },
        },
      },
      tokCr: 0,
      tokCw: 0,
      tokIn: 0,
      tokOut: 0,
      tokenTotal: 0,
      tools: 0,
      turns: 1,
    }));
    const support: FocusedReportSupport = {
      analytics: {
        averageDurationMs: null,
        byHarness: [],
        byModel: [],
        byProvider: [],
        costPer100Lines: null,
        durationMs: 0,
        durationRows: 0,
        lineCount: 0,
        linesA: 0,
        linesD: 0,
        meanCost: 0,
        medianCost: 0,
        pricedCount: 0,
        recentSessions: 0,
        sessionCount: rows.length,
        tools: 0,
        totalCost: 0,
        turns: 0,
        unpricedCount: 0,
      },
      filters: { limit: null, minTokens: 0, project: null, since: null, sort: 'date' },
      generatedAt: hoursBefore(0),
      machineFreshness: {
        kind: 'available',
        machines: [{ id: MACHINE, label: 'Thread fixture', lastSeenAt: hoursBefore(0) }],
        observedAt: hoursBefore(0),
        omittedMachines: 0,
        skippedRows: 0,
      },
      omittedRows: 0,
      timeZone: 'UTC',
    };
    await Effect.runPromise(
      publishServedReportRevision({
        assemble: () => ({
          configFingerprint: 'c'.repeat(64),
          generatedAt: hoursBefore(0),
          projectAliases: [],
          projectGroupConfigs: [],
          rows,
          sourceAuthorities: rows.map(() => 'local-observed'),
          support,
        }),
        dbPath,
        now: EPOCH.getTime(),
        revision: `threads-${randomUUID()}`,
        ttlMs: 300_000,
      }),
    );
    await Effect.runPromise(reconcileWorkBranches({ dbPath, machineId: MACHINE, now: hoursBefore(0) }));
  };

  const tableCounts = (dbPath: string) => {
    const db = new Database(dbPath, { readonly: true });
    try {
      return ['work_threads', 'work_thread_links', 'work_thread_events', 'work_session_branches'].map(
        (table) => (db.query(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count,
      );
    } finally {
      db.close();
    }
  };

  test('a checkout scope lists its candidate thread with schemaVersion 2, the note and no write', async () => {
    const dbPath = await threadStore();
    const threadId = await createThread(dbPath, 'Parser', ['feat/parser'], 'Continue with the error paths.');
    await publishSessions(dbPath, [{ id: 'parser-session', ref: 'feat/parser', sourcePath: `${THREAD_REPO}/pkg` }]);
    const before = tableCounts(dbPath);
    const context = await read(dbPath, { checkoutPath: THREAD_REPO, kind: 'checkout' });
    expect(tableCounts(dbPath)).toEqual(before);

    expect(context.schemaVersion).toBe(2);
    expect(context.coverage.notes.map(({ code }) => code)).toContain('threads-by-branch-evidence');
    expect(context.threads).toMatchObject({
      applicability: 'checkout-scope',
      index: { state: 'built' },
      resolutions: [
        {
          checkoutBranch: null,
          narrowedByCheckoutBranch: false,
          omitted: 0,
          outcome: 'one-candidate',
          reason: null,
          scopeIndex: 0,
          branchSupplied: false,
          threadIds: [threadId],
        },
      ],
    });
    expect(context.threads.items).toEqual([
      {
        doneAt: null,
        evidence: [
          {
            branchKey: branchKey('feat/parser'),
            latestSessionStartedAt: hoursBefore(2),
            scopeIndex: 0,
            sessionCount: 1,
          },
        ],
        evidenceOmitted: 0,
        followState: 'following',
        intent: 'change',
        links: [{ key: branchKey('feat/parser'), kind: 'branch', provenance: 'user' }],
        linksOmitted: 0,
        note: 'Continue with the error paths.',
        objective: 'Objective of Parser',
        projectLabel: 'repo',
        threadId,
        title: 'Parser',
        updatedAt: hoursBefore(47),
        waitingFor: null,
        waitingOn: null,
      },
    ]);
    expect(context.truncation.omitted.threads).toBe(0);
    // Resolutions and evidence name the scope path by index; the path itself appears in the scope only.
    expect(JSON.stringify(context.threads)).not.toContain(THREAD_REPO);

    // A supplied branch no session recorded never falls back to the recorded one.
    const supplied = await read(dbPath, { branch: 'feat/other', checkoutPath: THREAD_REPO, kind: 'checkout' });
    expect(supplied.scope).toMatchObject({ branch: 'feat/other' });
    expect(supplied.threads.resolutions[0]).toMatchObject({
      outcome: 'no-candidate',
      reason: 'supplied-branch-not-recorded',
      branchSupplied: true,
    });
    expect(supplied.threads.items).toEqual([]);
  });

  test('the attention and the candidate threads come from one reader, so from one snapshot', async () => {
    const dbPath = await threadStore();
    await createThread(dbPath, 'Parser', ['feat/parser']);
    await publishSessions(dbPath, [{ id: 'parser-session', ref: 'feat/parser', sourcePath: `${THREAD_REPO}/pkg` }]);
    const scope = { checkoutPath: THREAD_REPO, kind: 'checkout' } as const;
    const expected = await read(dbPath, scope);
    expect(expected.threads.items).toHaveLength(1);
    let opens = 0;
    // A real reader per call: a read-only `query_only` connection to the test store, closed after use.
    const dispose = setUsageStoreConnectionsForTesting(dbPath, {
      withUsageStoreReader: (storePath, use) =>
        Effect.acquireUseRelease(
          Effect.sync(() => {
            opens += 1;
            const db = new Database(storePath, { readonly: true });
            db.exec('PRAGMA query_only = ON');
            return db;
          }),
          (db) => use(db as unknown as Parameters<typeof use>[0]),
          (db) => Effect.sync(() => db.close(true)),
        ),
    });
    try {
      expect(await read(dbPath, scope)).toEqual(expected);
      expect(opens).toBe(1);
    } finally {
      dispose();
    }
  });

  test('a project label resolves no thread and never reads the Work thread tables', async () => {
    const dbPath = await threadStore();
    await createThread(dbPath, 'Parser', ['feat/parser']);
    await publishSessions(dbPath, [{ id: 'parser-session', ref: 'feat/parser', sourcePath: THREAD_REPO }]);
    const db = new Database(dbPath);
    try {
      db.exec('DROP TABLE work_session_branch_builds');
    } finally {
      db.close();
    }
    const context = await read(dbPath, { kind: 'project-label', projectLabel: 'repo' });
    expect(context.threads).toEqual({
      applicability: 'not-applicable-for-project-label',
      index: null,
      items: [],
      resolutions: [],
    });
    // A checkout scope does read them: the missing table is a typed failure, never an empty section.
    const checkout = await readWorkContext({
      dbPath,
      now: EPOCH,
      scope: { checkoutPath: THREAD_REPO, kind: 'checkout' },
    });
    expect(checkout).toMatchObject({ failure: { code: 'store-not-upgraded' }, kind: 'error' });
  });

  test('refuses branches that are not one valid branch per checkout path', async () => {
    const dbPath = await threadStore();
    for (const scope of [
      { branch: 'bad..ref', checkoutPath: THREAD_REPO, kind: 'checkout' as const },
      { branches: ['feat/a'], checkoutPaths: [THREAD_REPO, '/fixture/other'], kind: 'checkouts' as const },
      { branches: ['feat/a', 'feat/b'], checkoutPaths: [THREAD_REPO, `${THREAD_REPO}/`], kind: 'checkouts' as const },
    ]) {
      expect(await readWorkContext({ dbPath, scope })).toMatchObject({
        failure: { code: 'invalid-input' },
        kind: 'error',
      });
    }
  });

  test('ten checkout paths at the path bound fit the answer and are named by index only', async () => {
    const dbPath = await threadStore();
    const paths = Array.from(
      { length: 10 },
      (_value, index) => `/fixture/${String(index)}${'p'.repeat(WORK_ATTENTION_BOUNDS.maxPath - 12)}`,
    );
    const threadId = await createThread(dbPath, 'Long', ['feat/long'], 'n'.repeat(2000));
    await publishSessions(dbPath, [{ id: 'long-session', ref: 'feat/long', sourcePath: paths[3] ?? '' }]);
    const context = await read(dbPath, {
      branches: paths.map(() => 'feat/long'),
      checkoutPaths: paths,
      kind: 'checkouts',
    });
    const encoded = JSON.stringify(context);
    expect(new TextEncoder().encode(encoded).byteLength).toBeLessThanOrEqual(WORK_CONTEXT_BOUNDS.maxOutputBytes);
    expect(context.threads.resolutions.map(({ scopeIndex }) => scopeIndex)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(context.threads.resolutions[3]?.threadIds).toEqual([threadId]);
    expect(context.threads.items[0]?.evidence.map(({ scopeIndex }) => scopeIndex)).toEqual([3]);
    expect(JSON.stringify(context.threads)).not.toContain('pppp');
  });

  /** Each path observed on its own branch, as the engine's checkout status probe records it. */
  const observeBranches = async (dbPath: string, observed: readonly (readonly [string, string])[]) => {
    const result = await Effect.runPromise(
      importCheckoutStatusObservations({
        dbPath,
        observations: observed.map(([checkoutPath, branch]) => ({
          ahead: null,
          behind: null,
          branch,
          checkoutPath,
          dirty: false,
          headSha: null,
          lastCommitAt: null,
          machineId: MACHINE,
          modifiedCount: null,
          observedAt: hoursBefore(1),
          outcome: 'observed' as const,
          stagedCount: null,
          untrackedCount: null,
          upstream: null,
        })),
      }),
    );
    if (result.inserted !== observed.length) {
      throw new Error('the checkout observation fixtures must be stored');
    }
  };

  test('ten paths at the path bound with multi-byte supplied and observed branches at their bounds still fit', async () => {
    const dbPath = await threadStore();
    const paths = Array.from(
      { length: 10 },
      (_value, index) => `/fixture/${String(index)}${'p'.repeat(WORK_ATTENTION_BOUNDS.maxPath - 12)}`,
    );
    // Three UTF-8 bytes per character: each branch is at its character bound and far above it in bytes.
    const supplied = paths.map((_value, index) => `${String(index)}${'中'.repeat(253)}`);
    await observeBranches(
      dbPath,
      paths.map((value, index) => [value, `o${String(index)}${'文'.repeat(WORK_ATTENTION_BOUNDS.maxShortText - 2)}`]),
    );
    const result = await readWorkContext({
      dbPath,
      now: EPOCH,
      scope: { branches: supplied, checkoutPaths: paths, kind: 'checkouts' },
    });
    if (result.kind !== 'success') {
      throw new Error(`expected a bounded answer, got ${result.failure.code}`);
    }
    expect(new TextEncoder().encode(JSON.stringify(result.value)).byteLength).toBeLessThanOrEqual(
      WORK_CONTEXT_BOUNDS.maxOutputBytes,
    );
    // The supplied branch is carried once, in the scope; a resolution only says it was supplied.
    expect(result.value.threads.resolutions.map(({ branchSupplied }) => branchSupplied)).toEqual(paths.map(() => true));
    expect(JSON.stringify(result.value.threads)).not.toContain(supplied[0]);
  });

  test('without a published local machine the resolution says so instead of asserting no branch evidence', async () => {
    const dbPath = await threadStore();
    await createThread(dbPath, 'Parser', ['feat/parser']);
    await publishSessions(dbPath, [{ id: 'parser-session', ref: 'feat/parser', sourcePath: THREAD_REPO }]);
    const db = new Database(dbPath);
    try {
      db.exec('DELETE FROM usage_local_machine');
    } finally {
      db.close();
    }
    const context = await read(dbPath, { checkoutPath: THREAD_REPO, kind: 'checkout' });
    expect(context.threads.resolutions).toMatchObject([{ outcome: 'no-candidate', reason: 'local-machine-unknown' }]);
    expect(context.threads.items).toEqual([]);
  });

  test('a scope whose own encoding cannot fit the answer is a typed scope-too-large failure that says so', async () => {
    const dbPath = await threadStore();
    // A quote encodes as two bytes: ten such paths at the path bound alone exceed the 64 KiB answer.
    const paths = Array.from(
      { length: 10 },
      (_value, index) => `/fixture/${String(index)}${'"'.repeat(WORK_ATTENTION_BOUNDS.maxPath - 12)}`,
    );
    expect(await readWorkContext({ dbPath, now: EPOCH, scope: { checkoutPaths: paths, kind: 'checkouts' } })).toEqual({
      // Names no path and no stored value; the cause can be stored data, so it is not "bounds are invalid".
      failure: {
        code: 'scope-too-large',
        message:
          'The Work context scope is too large to answer within its output bound; pass fewer or shorter checkout paths, or no branches.',
      },
      kind: 'error',
    });
  });

  test('a scope that fits the bound alone but not with its coverage fails the same way', async () => {
    const dbPath = await threadStore();
    // The longest quoted paths whose scope alone still fits: the coverage every answer carries pushes it over, so
    // it is refused before the store opens (the refusal table covers the edge and the overflow after the read).
    const pathsOf = (count: number) =>
      Array.from({ length: 10 }, (_value, index) => `/fixture/${String(index)}${'"'.repeat(count)}`);
    const scopeBytes = (count: number) =>
      new TextEncoder().encode(
        JSON.stringify(normalizeWorkContextScope({ checkoutPaths: pathsOf(count), kind: 'checkouts' })),
      ).byteLength;
    let quotes = WORK_ATTENTION_BOUNDS.maxPath - 12;
    while (scopeBytes(quotes) > WORK_CONTEXT_BOUNDS.maxOutputBytes - 16) {
      quotes -= 1;
    }
    expect(scopeBytes(quotes)).toBeLessThanOrEqual(WORK_CONTEXT_BOUNDS.maxOutputBytes);
    expect(
      await readWorkContext({ dbPath, now: EPOCH, scope: { checkoutPaths: pathsOf(quotes), kind: 'checkouts' } }),
    ).toMatchObject({
      failure: { code: 'scope-too-large' },
      kind: 'error',
    });
  });

  test('cuts sessions before threads and threads before waits, keeping cut thread ids in the resolutions', () => {
    const registry = registryOf(REPOSITORY, 'minimal');
    const template = parse(registry.documents[0] as ClaudeDesktopFixtureDocument, MACHINE);
    if (template === null) {
      throw new Error('the minimal blocked root must parse');
    }
    const observations: ClaudeDesktopSessionObservation[] = Array.from({ length: 30 }, (_value, index) => ({
      ...template,
      cliSessionId: `cli-cut-${String(index)}`,
      desktopSessionId: `local_cut-${String(index)}`,
      lastActivityAt: hoursBefore(1 + index),
      latestUserFrameAt: null,
      sideSessionNotes: [],
      spawnedFrom: null,
      title: `Fixture: cut ${String(index)}`,
      turnSummary: {
        detail: 'd'.repeat(WORK_ATTENTION_BOUNDS.maxDetailText),
        needsAction: `${String(index)} ${'q'.repeat(WORK_ATTENTION_BOUNDS.maxDetailText - 4)}`,
        status: 'blocked',
        summarizesUuid: null,
      },
    }));
    const dataset = assembleWorkAttention({
      collectionStates: [],
      externalFacts: NO_EXTERNAL_FACTS,
      limit: 200,
      now: EPOCH,
      observations,
      sessions: NO_SERVED_REVISION,
    });
    const ids = Array.from({ length: 5 }, (_value, index) => `00000000-0000-4000-8000-00000000000${String(index)}`);
    const threadRead: WorkContextThreadRead = {
      omitted: 2,
      threads: {
        applicability: 'checkout-scope',
        index: { builtAt: hoursBefore(0), state: 'built' },
        items: ids.map((threadId) => ({
          doneAt: null,
          evidence: [],
          evidenceOmitted: 0,
          followState: 'following',
          intent: 'change',
          links: [],
          linksOmitted: 0,
          note: 'n'.repeat(2000),
          objective: 'o'.repeat(512),
          projectLabel: 'fixture',
          threadId,
          title: 'A long-running task',
          updatedAt: hoursBefore(1),
          waitingFor: null,
          waitingOn: null,
        })),
        resolutions: [
          {
            checkoutBranch: null,
            narrowedByCheckoutBranch: false,
            omitted: 2,
            outcome: 'several-candidates',
            reason: null,
            scopeIndex: 0,
            branchSupplied: false,
            threadIds: ids,
          },
        ],
      },
    };
    const scope = { checkoutPath: REPOSITORY, kind: 'checkout' as const };
    // Inflated readings: twenty waits no longer fit, so sessions go first, then every thread, then waits.
    const inflated = {
      ...dataset,
      roots: dataset.roots.map((root) => ({
        ...root,
        interpretations: root.interpretations.map((interpretation) => ({
          ...interpretation,
          text: `${interpretation.text} ${'x'.repeat(2000)}`,
        })),
      })),
    };
    const crowded = projectWorkContext(inflated, scope, 'project-dataset', threadRead);
    expect(crowded.truncation.bytes).toBe(true);
    expect(crowded.waiting.length).toBeLessThan(WORK_CONTEXT_BOUNDS.maxWaits);
    expect(crowded.sessions).toEqual([]);
    expect(crowded.threads.items).toEqual([]);
    expect(crowded.truncation.omitted.threads).toBe(7);
    expect(crowded.threads.resolutions[0]?.threadIds).toEqual(ids);
    expect(crowded.waiting.length + crowded.truncation.omitted.waits).toBe(30);

    // Without the inflation the waits fit: sessions are cut, and threads only as far as needed.
    const full = projectWorkContext(dataset, scope, 'project-dataset', threadRead);
    expect(full.sessions).toEqual([]);
    expect(full.waiting).toHaveLength(WORK_CONTEXT_BOUNDS.maxWaits);
    expect(full.threads.items.length + full.truncation.omitted.threads).toBe(7);

    // With fewer waits, the threads survive once the sessions are gone.
    const quiet = projectWorkContext(
      { ...dataset, roots: dataset.roots.slice(0, 3) },
      scope,
      'project-dataset',
      threadRead,
    );
    expect(quiet.threads.items.map(({ threadId }) => threadId)).toEqual(ids);
    expect(quiet.truncation.omitted.threads).toBe(2);
    expect(quiet.truncated).toBe(true);

    // A supplied dataset projected without a thread read says so; it never asserts "no candidate".
    expect(projectWorkContext(dataset, scope).threads).toEqual({
      applicability: 'not-read',
      index: null,
      items: [],
      resolutions: [],
    });
  });
});
